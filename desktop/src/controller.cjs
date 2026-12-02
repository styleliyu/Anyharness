const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { discoverAgents } = require('./discovery.cjs');
const { discoverAgentWorkspaces, normalizeWorkspacePath, workspaceKeyFor } = require('./projects.cjs');
const { AGENTS, readJson, loadConfig, validateConfig, writeJson, ensureToken, buildEnvironment } = require('./config.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}
function isSubpath(root, target) {
    const a = process.platform === 'win32' ? root.toLowerCase() : root;
    const b = process.platform === 'win32' ? target.toLowerCase() : target;
    const relative = path.relative(a, b);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}
class Controller {
    constructor(home, backend, resources = path.join(__dirname, '..', '.runtime', 'distribution')) {
        const pruned = [];
        this.resources = resources; this.home = home; this.backend = backend; this.config = loadConfig(home, pruned);
        this.managerToken = require('node:crypto').randomBytes(32).toString('hex');
        this.hub = null; this.runner = null; this.origin = ''; this.publicUrl = ''; this.token = ensureToken(home);
        this.phase = 'stopped'; this.error = ''; this.logs = []; this.jwt = ''; this.busy = false; this.reloadingRunner = false; this.startedAt = null;
        this.endpointProbe = null;
        if (pruned.length) this.log(`已自动忽略不存在的历史路径：${pruned.join('、')}`);
        this.port = readJson(path.join(home, 'connection.json'), {}).port;
        if (this.port !== undefined && (!Number.isInteger(this.port) || this.port < 1024 || this.port > 65535)) throw new Error('持久连接端口无效');
    }
    log(line) {
        // Hub pairing links/token belong only in the pairing view, never logs.
        const clean = String(line)
            .replaceAll(this.token, '[凭据已隐藏]')
            .replaceAll(this.managerToken, '[管理凭据已隐藏]')
            .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT]')
            .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [已隐藏]')
            .replace(/([?&](?:code|token|accessToken)=)[^&\s]+/gi, '$1[已隐藏]')
            .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[API_KEY]');
        this.logs.push(clean); if (this.logs.length > 160) this.logs.shift();
    }
    child(args) {
        const environment = { ...this.environment };
        if (args[0] === 'hub') environment.HAPI_MANAGER_TOKEN = this.managerToken;
        else delete environment.HAPI_MANAGER_TOKEN;
        const process = spawn(this.backend, args, { env: environment, cwd: this.home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let buffer = '';
        const accept = chunk => {
            buffer += chunk.toString(); let index;
            while ((index = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, index).replace(/\r$/, ''); buffer = buffer.slice(index + 1);
                const match = line.match(/^\[Web\] Public: (https:\/\/\S+)$/);
                if (match) this.publicUrl = match[1];
                if (line.trim() && !/^[\s█▀▄]+$/.test(line)) this.log(line);
            }
        };
        process.stdout.on('data', accept); process.stderr.on('data', accept);
        process.on('error', error => { this.error = error.message; this.phase = 'error'; });
        process.on('exit', code => {
            if ((process === this.hub || process === this.runner) && !['stopping', 'stopped'].includes(this.phase)) {
                this.error = `${process === this.hub ? 'Hub' : 'Runner'} 已退出 (${code})；请查看日志后重新启动`;
                this.phase = 'error'; this.publicUrl = '';
            }
        });
        return process;
    }
    async api(route, body, method) {
        const request = () => fetch(this.origin + route, { method: method ?? (body === undefined ? 'GET' : 'POST'),
            headers: { Authorization: `Bearer ${this.jwt}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(12_000) });
        let response = await request();
        if (response.status === 401 && route !== '/api/manager/auth') {
            if (!this.refreshingManager) this.refreshingManager = this.api('/api/manager/auth', { managerToken: this.managerToken })
                .then(result => { this.jwt = result.token; }).finally(() => { this.refreshingManager = null; });
            await this.refreshingManager;
            response = await request();
        }
        const result = response.headers.get('content-type')?.includes('application/json')
            ? await response.json() : await response.text();
        if (!response.ok) {
            const error = new Error(typeof result === 'string' ? result : typeof result.error === 'string' ? result.error : result.error?.message ?? `HTTP ${response.status}`);
            error.status = response.status; throw error;
        }
        return result;
    }
    async waitFor(probe, timeout = 35_000) {
        const until = Date.now() + timeout;
        while (Date.now() < until) {
            if (this.error) throw new Error(this.error);
            const value = await probe(); if (value) return value;
            await sleep(250);
        }
        throw new Error('服务启动超时，请查看环境与日志');
    }
    async start() {
        if (this.busy || this.phase === 'running') return;
        this.busy = true;
        try {
            await this.stopProcesses(); this.error = ''; this.phase = 'starting'; this.publicUrl = ''; this.endpointProbe = null; this.startedAt = Date.now();
            const port = this.port ?? await freePort(); this.port = port;
            writeJson(path.join(this.home, 'connection.json'), { port });
            this.origin = `http://127.0.0.1:${port}`;
            const discovered = this.discover();
            for (const agent of discovered) {
                if (agent.found && !this.config.agents[agent.id]?.executable) {
                    this.config.agents[agent.id] = { ...this.config.agents[agent.id], executable: agent.executable, args: this.config.agents[agent.id]?.args ?? [] };
                }
            }
            const autoMerged = this.mergeDiscoveredWorkspacesIntoConfig(this.config);
            this.config = autoMerged.config;
            writeJson(path.join(this.home, 'desktop.json'), this.config);
            this.environment = buildEnvironment(this.home, this.config, this.token, port);
            this.environment.ANYHARNESS_UPDATE_DIR = path.join(this.resources, 'updates');
            this.hub = this.child(['hub', this.config.relay && !this.config.publicUrl ? '--relay' : '--no-relay']);
            await this.waitFor(async () => { try { return (await fetch(this.origin + '/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } });
            this.jwt = (await this.api('/api/manager/auth', { managerToken: this.managerToken })).token;
            await this.startRunnerProcess();
            if (!this.config.projectMigrationComplete) {
                const migration = this.config.projects.length ? await this.importProjects(this.config.projects) : { items: [] };
                if (migration.items.some(item => item.status === 'failed')) {
                    this.log('部分旧项目未能导入，已保留原配置，请在工作区页查看并重试。');
                } else {
                    this.config = { ...this.config, projects: [], projectMigrationComplete: true };
                    writeJson(path.join(this.home, 'desktop.json'), this.config);
                }
            }
            if (this.config.workspaceRoots.length) {
                try { await this.importProjects(this.config.workspaceRoots); } catch { /* non-fatal */ }
            }
            if (this.config.publicUrl) this.publicUrl = this.config.publicUrl;
            this.phase = 'running';
            void this.syncLocalSessions().catch(() => {});
            if (this.publicUrl) {
                void this.probePublicEndpoint(this.publicUrl).catch(() => {});
            }
        } catch (error) {
            await this.stopProcesses(); this.error = error.message; this.phase = 'error'; throw error;
        } finally { this.busy = false; }
    }
    async startRunnerProcess() {
        const args = ['runner', 'start-sync'];
        for (const root of this.config.workspaceRoots) args.push('--workspace-root', root);
        this.runner = this.child(args);
        const machine = await this.waitFor(async () => {
            const machine = (await this.api('/api/machines')).machines.find(row => row.active);
            if (!machine || !this.sameRoots(machine.metadata?.workspaceRoots, this.config.workspaceRoots)) return false;
            try { return Array.isArray((await this.api(`/api/machines/${machine.id}/agent-availability`)).agents) ? machine : false; }
            catch (error) {
                if (/RPC handler not registered|offline|not connected/i.test(error.message)) return false;
                throw error;
            }
        });
        this.machineId = machine.id;
        return machine;
    }
    async stopRunnerProcess() {
        // Detach this.runner before stopping so its expected exit does not mark the controller errored.
        const previous = this.runner;
        this.runner = null;
        if (!previous || previous.exitCode !== null) return;
        // Runner's stop operation leaves agent sessions alive. A restart will
        // reconnect them; it never archives tasks or replays unresolved input.
        if (this.origin && this.jwt) {
            try {
                const stopper = this.child(['runner', 'stop']);
                await Promise.race([new Promise(resolve => stopper.once('exit', resolve)), sleep(5000)]);
                if (stopper.exitCode === null) stopper.kill();
            } catch { /* direct owned process cleanup below */ }
        }
        if (previous.exitCode === null) {
            const exited = new Promise(resolve => previous.once('exit', resolve));
            previous.kill();
            await Promise.race([exited, sleep(5000)]);
        }
    }
    async stopProcesses() {
        this.phase = 'stopping'; this.publicUrl = ''; this.endpointProbe = null;
        await this.stopRunnerProcess();
        const hub = this.hub;
        this.hub = null;
        if (hub && hub.exitCode === null) {
            const exited = new Promise(resolve => hub.once('exit', resolve));
            hub.kill(); await Promise.race([exited, sleep(5000)]);
        }
        this.phase = 'stopped'; this.jwt = '';
    }
    async stop() {
        if (this.busy) throw new Error('服务操作进行中，请稍候');
        this.busy = true; try { await this.stopProcesses(); } finally { this.busy = false; }
    }
    save(input) {
        if (this.busy || this.phase !== 'stopped') throw new Error('请先停止连接服务，再修改环境或项目范围；现有任务不会被归档');
        this.config = validateConfig(input); writeJson(path.join(this.home, 'desktop.json'), this.config);
        return this.config;
    }
    discover() {
        return discoverAgents(this.config);
    }
    discoverWorkspaces(options = {}) {
        return discoverAgentWorkspaces({
            extraDshHome: path.join(this.home, 'dsh'),
            ...options
        });
    }
    mergeDiscoveredWorkspacesIntoConfig(baseConfig, discoveryOptions = {}) {
        const discovered = this.discoverWorkspaces(discoveryOptions);
        const hiddenKeys = new Set((baseConfig.hiddenWorkspaces ?? []).map(p => workspaceKeyFor(p)));
        const openByKey = new Map();
        const addOpen = rawPath => {
            const norm = normalizeWorkspacePath(rawPath);
            if (!norm) return;
            if (hiddenKeys.has(norm.key)) return;
            if (!openByKey.has(norm.key)) openByKey.set(norm.key, norm.path);
        };
        for (const p of baseConfig.workspaceRoots ?? []) addOpen(p);
        for (const p of baseConfig.manualWorkspaces ?? []) addOpen(p);
        for (const item of discovered) addOpen(item.path);
        const nextRoots = Array.from(openByKey.values());
        const changed = !this.sameRoots(baseConfig.workspaceRoots ?? [], nextRoots);
        const config = validateConfig({
            ...baseConfig,
            workspaceRoots: nextRoots
        }, { pruneMissing: true });
        return { config, discovered, changed };
    }
    async syncLocalSessions() {
        if (this.phase !== 'running' || !this.jwt || !this.machineId) return { ok: false, synced: 0, created: 0, updated: 0 };
        return this.api(`/api/machines/${encodeURIComponent(this.machineId)}/sync-local-sessions`, {});
    }
    async reconcileDiscoveredWorkspaces(discoveryOptions = {}) {
        const merged = this.mergeDiscoveredWorkspacesIntoConfig(this.config, discoveryOptions);
        let reloaded = 'saved';
        if (merged.changed) {
            const applied = await this.apply(merged.config);
            reloaded = applied.reloaded;
        }
        if (this.phase === 'running' && this.jwt && this.machineId) {
            if (this.config.workspaceRoots.length) {
                try { await this.importProjects(this.config.workspaceRoots); } catch { /* non-fatal */ }
            }
            try { await this.syncLocalSessions(); } catch { /* non-fatal */ }
        }
        return { reloaded, discovered: merged.discovered, workspaceRoots: this.config.workspaceRoots };
    }
    async setWorkspaceVisibility(targetPath, visible, discoveryOptions = {}) {
        const norm = normalizeWorkspacePath(targetPath);
        const key = norm ? norm.key : workspaceKeyFor(targetPath);
        const canonicalPath = norm ? norm.path : String(targetPath ?? '').trim();
        if (!key || !canonicalPath) throw new Error('工作目录路径无效');

        const hiddenByKey = new Map((this.config.hiddenWorkspaces ?? []).map(p => [workspaceKeyFor(p), p]));
        if (visible) {
            hiddenByKey.delete(key);
        } else {
            hiddenByKey.set(key, canonicalPath);
        }
        const rootsByKey = new Map((this.config.workspaceRoots ?? []).map(p => [workspaceKeyFor(p), p]));
        if (visible) {
            if (!norm) throw new Error('目标目录不存在，无法恢复开放');
            rootsByKey.set(key, norm.path);
        } else {
            rootsByKey.delete(key);
        }

        const nextConfig = validateConfig({
            ...this.config,
            hiddenWorkspaces: Array.from(hiddenByKey.values()),
            workspaceRoots: Array.from(rootsByKey.values())
        }, { pruneMissing: true });
        const applied = await this.apply(nextConfig);
        if (this.phase === 'running' && this.jwt && this.machineId) {
            if (visible && norm) {
                try { await this.importProjects([norm.path]); } catch { /* non-fatal */ }
            }
            try { await this.syncLocalSessions(); } catch { /* non-fatal */ }
        }
        return { ...applied, visible, path: canonicalPath, workspaces: await this.listWorkspaces(discoveryOptions) };
    }
    async addManualWorkspace(targetPath, discoveryOptions = {}) {
        const norm = normalizeWorkspacePath(targetPath);
        if (!norm) throw new Error('请选择存在的绝对目录');
        const hidden = (this.config.hiddenWorkspaces ?? []).filter(p => workspaceKeyFor(p) !== norm.key);
        const manualByKey = new Map((this.config.manualWorkspaces ?? []).map(p => [workspaceKeyFor(p), p]));
        manualByKey.set(norm.key, norm.path);
        const rootsByKey = new Map((this.config.workspaceRoots ?? []).map(p => [workspaceKeyFor(p), p]));
        rootsByKey.set(norm.key, norm.path);
        const nextConfig = validateConfig({
            ...this.config,
            hiddenWorkspaces: hidden,
            manualWorkspaces: Array.from(manualByKey.values()),
            workspaceRoots: Array.from(rootsByKey.values())
        }, { pruneMissing: true });
        const applied = await this.apply(nextConfig);
        if (this.phase === 'running' && this.jwt && this.machineId) {
            try { await this.importProjects([norm.path]); } catch { /* non-fatal */ }
            try { await this.syncLocalSessions(); } catch { /* non-fatal */ }
        }
        return { ...applied, path: norm.path, workspaces: await this.listWorkspaces(discoveryOptions) };
    }
    async listWorkspaces(discoveryOptions = {}) {
        const discovered = this.discoverWorkspaces(discoveryOptions);
        const hubProjects = this.phase === 'running' && this.jwt && this.machineId
            ? await this.projects().catch(() => ({ items: [], offline: true }))
            : { items: [], offline: true };
        const projectByKey = new Map();
        for (const proj of hubProjects.items ?? []) {
            const key = workspaceKeyFor(proj.path);
            if (key) projectByKey.set(key, proj);
        }
        const hiddenKeys = new Set((this.config.hiddenWorkspaces ?? []).map(p => workspaceKeyFor(p)));
        const manualKeys = new Set((this.config.manualWorkspaces ?? []).map(p => workspaceKeyFor(p)));
        const openKeys = new Set((this.config.workspaceRoots ?? []).map(p => workspaceKeyFor(p)));

        const byKey = new Map();
        const upsert = (rawPath, patch = {}) => {
            const norm = normalizeWorkspacePath(rawPath);
            const key = norm ? norm.key : workspaceKeyFor(rawPath);
            const displayPath = norm ? norm.path : rawPath;
            if (!key) return;
            const prev = byKey.get(key);
            const sources = [...new Set([...(prev?.sources ?? []), ...(patch.sources ?? [])])];
            const project = projectByKey.get(key) ?? prev?.project ?? null;
            byKey.set(key, {
                path: displayPath,
                key,
                name: path.basename(displayPath) || displayPath,
                sources,
                visible: openKeys.has(key) && !hiddenKeys.has(key),
                hidden: hiddenKeys.has(key),
                manual: manualKeys.has(key) || Boolean(prev?.manual) || Boolean(patch.manual),
                exists: Boolean(norm),
                lastActiveAt: Math.max(prev?.lastActiveAt ?? 0, patch.lastActiveAt ?? 0),
                projectId: project?.projectId ?? null,
                project
            });
        };
        for (const item of discovered) upsert(item.path, { sources: item.sources, lastActiveAt: item.lastActiveAt });
        for (const p of this.config.workspaceRoots ?? []) upsert(p);
        for (const p of this.config.manualWorkspaces ?? []) upsert(p, { manual: true });
        for (const p of this.config.hiddenWorkspaces ?? []) upsert(p);
        for (const proj of hubProjects.items ?? []) upsert(proj.path, { project: proj });

        return Array.from(byKey.values()).sort((a, b) => {
            if (a.visible !== b.visible) return a.visible ? -1 : 1;
            if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
            return a.name.localeCompare(b.name);
        });
    }
    hubConfigChanged(previous, next) {
        return previous.relay !== next.relay
            || previous.relayForceTcp !== next.relayForceTcp
            || (previous.publicUrl || '') !== (next.publicUrl || '');
    }
    runnerConfigChanged(previous, next) {
        return !this.sameRoots(previous.workspaceRoots, next.workspaceRoots)
            || JSON.stringify(previous.agents ?? {}) !== JSON.stringify(next.agents ?? {});
    }
    async reloadRunner(nextConfig) {
        this.busy = true;
        this.reloadingRunner = true;
        this.error = '';
        try {
            this.config = nextConfig;
            writeJson(path.join(this.home, 'desktop.json'), this.config);
            this.environment = buildEnvironment(this.home, this.config, this.token, this.port);
            this.environment.ANYHARNESS_UPDATE_DIR = path.join(this.resources, 'updates');
            this.log('工作区或 CLI 配置已更新，正在平滑重载 Runner（Hub 保持在线不断连）...');
            await this.stopRunnerProcess();
            await this.startRunnerProcess();
            this.log('Runner 平滑重载完成，新目录与环境已生效。');
        } catch (error) {
            this.error = error.message;
            throw error;
        } finally {
            this.reloadingRunner = false;
            this.busy = false;
        }
    }
    async apply(input) {
        const config = validateConfig(input);
        if (this.busy || !['running', 'stopped', 'error'].includes(this.phase)) throw new Error('连接操作进行中，请稍候');
        if (this.phase !== 'running') {
            await this.stop();
            this.save(config);
            return { reloaded: 'saved', hubPid: null };
        }
        const hubRunning = Boolean(this.hub && this.hub.exitCode === null);
        if (!hubRunning || this.hubConfigChanged(this.config, config)) {
            await this.stop();
            this.save(config);
            await this.start();
            return { reloaded: 'full', hubPid: this.hub?.pid ?? null };
        }
        if (this.runnerConfigChanged(this.config, config)) {
            await this.reloadRunner(config);
            return { reloaded: 'runner', hubPid: this.hub?.pid ?? null };
        }
        this.config = config;
        writeJson(path.join(this.home, 'desktop.json'), this.config);
        return { reloaded: 'saved', hubPid: this.hub?.pid ?? null };
    }
    async library() {
        if (this.phase !== 'running') return { sessions: [], machines: [] };
        const [sessions, machines] = await Promise.all([this.api('/api/sessions'), this.api('/api/machines')]);
        return { sessions: sessions.sessions, machines: machines.machines };
    }
    async projects() {
        if (!this.jwt || !this.machineId) return { items: [], offline: true };
        const items = []; let cursor;
        do {
            const query = new URLSearchParams({ machineId: this.machineId });
            if (cursor) query.set('cursor', cursor);
            const page = await this.api(`/api/projects?${query}`);
            items.push(...page.items); cursor = page.nextCursor;
        } while (cursor);
        return { items, offline: false };
    }
    sameRoots(actual, expected) {
        const canonical = values => values.map(value => process.platform === 'win32' ? value.toLowerCase() : value).sort();
        return JSON.stringify(canonical(actual ?? [])) === JSON.stringify(canonical(expected));
    }
    async readiness() {
        const result = { hub: false, runner: false, paired: null, projects: null, unshared: null, activeSessions: 0, pendingApprovals: 0, remote: this.endpointProbe };
        if (!this.hub || !this.origin) return result;
        result.hub = await fetch(this.origin + '/health', { signal: AbortSignal.timeout(1000) })
            .then(response => response.ok).catch(() => false);
        if (!result.hub || !this.jwt) return result;
        const [machines, devices, projects, sessions] = await Promise.allSettled([
            this.api('/api/machines'), this.api('/api/access-devices'), this.projects(),
            this.api('/api/sessions?limit=50')
        ]);
        result.runner = machines.status === 'fulfilled' && machines.value.machines.some(machine =>
            machine.id === this.machineId && machine.active && this.sameRoots(machine.metadata?.workspaceRoots, this.config.workspaceRoots));
        if (devices.status === 'fulfilled') result.paired = devices.value.items.filter(device => !device.revoked_at).length;
        if (projects.status === 'fulfilled' && !projects.value.offline) {
            result.projects = projects.value.items.length;
            result.unshared = this.previewProjects(projects.value.items.map(project => project.path)).filter(item => !item.shared).length;
        }
        if (sessions.status === 'fulfilled' && Array.isArray(sessions.value?.sessions)) {
            const list = sessions.value.sessions;
            result.activeSessions = list.filter(s => s.active).length;
            result.pendingApprovals = list.reduce((sum, s) => sum + Object.keys(s.agentState?.requests ?? {}).length, 0);
        }
        return result;
    }
    resolveAllowedDirectory(targetPath) {
        if (typeof targetPath !== 'string' || !targetPath.trim() || !path.isAbsolute(targetPath)) {
            throw new Error('目录路径无效');
        }
        let canonical;
        try {
            if (!fs.statSync(targetPath).isDirectory()) throw new Error('目标不是目录');
            canonical = fs.realpathSync(targetPath);
        } catch {
            throw new Error('目标目录不存在或无法访问');
        }
        const allowed = this.config.workspaceRoots.some(root => {
            try {
                return isSubpath(fs.realpathSync(root), canonical);
            } catch {
                return false;
            }
        });
        if (!allowed) throw new Error('该目录不在已开放的工作区范围内，已拒绝打开（安全沙箱保护）');
        return canonical;
    }
    async activeSessions() {
        if (this.phase !== 'running' || !this.jwt) return { items: [], offline: true };
        const payload = await this.api('/api/sessions?limit=50');
        const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
        const items = sessions.map(session => {
            const meta = session.metadata ?? {};
            const basePath = meta.worktree?.basePath || meta.path || '';
            const actualPath = meta.path || basePath;
            const pendingCount = Object.keys(session.agentState?.requests ?? {}).length;
            let inWorkspace = false;
            if (actualPath) {
                try { this.resolveAllowedDirectory(actualPath); inWorkspace = true; } catch { inWorkspace = false; }
            }
            const rawTitle = (meta.name || meta.summary?.text || (basePath ? path.basename(basePath) : '') || session.id.slice(0, 8)).trim();
            return {
                id: session.id,
                title: rawTitle.length > 64 ? `${rawTitle.slice(0, 63)}…` : rawTitle,
                flavor: meta.flavor || 'unknown',
                path: actualPath,
                basePath,
                active: Boolean(session.active),
                thinking: Boolean(session.thinking),
                pendingCount,
                updatedAt: session.updatedAt ?? 0,
                inWorkspace,
                origin: meta.sessionOrigin || 'remote',
                agentSessionId: meta.agentSessionId || null,
                hasConversationContent: Boolean(session.hasConversationContent)
            };
        }).sort((a, b) => {
            if (b.pendingCount !== a.pendingCount) return b.pendingCount - a.pendingCount;
            if (a.active !== b.active) return a.active ? -1 : 1;
            if (a.thinking !== b.thinking) return a.thinking ? -1 : 1;
            return b.updatedAt - a.updatedAt;
        });
        return { items, offline: false };
    }
    async probePublicEndpoint(targetUrl = this.publicUrl || this.config.publicUrl, fetchImpl = fetch) {
        const raw = String(targetUrl ?? '').trim().replace(/\/$/, '');
        const localHint = this.port ? `http://127.0.0.1:${this.port}` : '本机 Hub 端口';
        const finalize = result => {
            if (raw && (raw === this.publicUrl || raw === this.config.publicUrl)) {
                this.endpointProbe = result;
            }
            return result;
        };
        if (!raw) {
            return finalize({
                ok: false, state: 'not_configured', category: 'remote', url: '', status: null, latencyMs: null, protocolVersion: null,
                message: '尚未配置固定 HTTPS 域名，且内置中继未就绪',
                hint: `可填写自有固定域名（如 https://hub.still-fantasy.com）转发至 ${localHint}，或开启内置 HTTPS 中继。`,
                checkedAt: Date.now()
            });
        }
        let parsed;
        try {
            parsed = new URL(raw);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
                throw new Error('invalid');
            }
        } catch {
            return finalize({
                ok: false, state: 'invalid_url', category: 'remote', url: raw, status: null, latencyMs: null, protocolVersion: null,
                message: '固定地址格式无效，必须是无路径的 HTTPS 域名（如 https://hub.still-fantasy.com）',
                hint: '请移除末尾路径与查询参数，仅保留协议与主机名。',
                checkedAt: Date.now()
            });
        }
        const origin = parsed.origin;
        const started = Date.now();
        try {
            const response = await fetchImpl(`${origin}/health`, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(5000)
            });
            const latencyMs = Date.now() - started;
            const contentType = response.headers?.get?.('content-type') || '';
            if (response.ok && contentType.includes('application/json')) {
                const payload = await response.json().catch(() => null);
                if (payload && payload.status === 'ok' && payload.protocolVersion !== undefined) {
                    return finalize({
                        ok: true, state: 'reachable', category: 'remote', url: origin, status: response.status, latencyMs,
                        protocolVersion: payload.protocolVersion,
                        message: `远端入口可达（${latencyMs} ms · 协议 v${payload.protocolVersion}）`,
                        hint: '手机在 Wi-Fi 与蜂窝网络下均可直接通过该地址连接并自动重连。',
                        checkedAt: Date.now()
                    });
                }
            }
            if ([502, 503, 504].includes(response.status)) {
                return finalize({
                    ok: false, state: 'upstream_unreachable', category: 'remote', url: origin, status: response.status, latencyMs, protocolVersion: null,
                    message: `域名网关可达，但未连上本机 Hub（HTTP ${response.status}）`,
                    hint: `请确认隧道（Cloudflare Tunnel / frpc / 反向代理）正在运行，且目标指向 ${localHint}。`,
                    checkedAt: Date.now()
                });
            }
            if (response.ok) {
                return finalize({
                    ok: false, state: 'wrong_target', category: 'remote', url: origin, status: response.status, latencyMs, protocolVersion: null,
                    message: '该域名返回了非 AnyHarness 页面（/health 未命中 Hub）',
                    hint: `若主站已部署其他网页，建议单独用子域名（如 https://hub.${parsed.hostname.replace(/^hub\./i, '')}）反向代理至 ${localHint}。`,
                    checkedAt: Date.now()
                });
            }
            return finalize({
                ok: false, state: 'unreachable', category: 'remote', url: origin, status: response.status, latencyMs, protocolVersion: null,
                message: `远端入口响应异常（HTTP ${response.status}）`,
                hint: `请检查反向代理是否将 /health、/api/*、/cli/* 与 SSE 流透传至 ${localHint}。`,
                checkedAt: Date.now()
            });
        } catch (error) {
            const latencyMs = Date.now() - started;
            const code = error?.cause?.code || error?.code || error?.name || '';
            const msg = String(error?.message || '');
            let state = 'unreachable';
            let message = `无法连接到 ${origin}`;
            let hint = `请确认域名 DNS、HTTPS 证书及隧道转发（目标 ${localHint}）已就绪。`;
            if (code === 'TimeoutError' || code === 'AbortError' || /timeout|aborted/i.test(msg)) {
                state = 'timeout';
                message = `连接 ${origin} 超时（>5s）`;
                hint = '请检查外网防火墙、服务器端口 443 或隧道是否在线。';
            } else if (/ENOTFOUND|EAI_AGAIN/i.test(code + ' ' + msg)) {
                state = 'dns_error';
                message = `域名 ${parsed.hostname} 尚未解析（DNS 未找到记录）`;
                hint = '请在域名 DNS 控制台添加 A / CNAME 记录指向隧道或代理服务器。';
            } else if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code + ' ' + msg)) {
                state = 'tls_error';
                message = `${origin} 的 HTTPS 证书校验失败`;
                hint = 'Android 端要求有效受信任 HTTPS 证书（如 Let’s Encrypt / Cloudflare Edge 证书）。';
            } else if (/ECONNREFUSED/i.test(code + ' ' + msg)) {
                state = 'upstream_unreachable';
                message = `${origin} 拒绝连接（443 端口未监听）`;
                hint = `请确认服务器 443 反向代理或隧道已启动并指向 ${localHint}。`;
            }
            return finalize({
                ok: false, state, category: 'remote', url: origin, status: null, latencyMs, protocolVersion: null,
                message, hint, checkedAt: Date.now()
            });
        }
    }
    checkDshEnvironment(options = {}) {
        const platform = options.platform ?? process.platform;
        const userHome = options.home ?? os.homedir();
        const dshHome = path.join(this.home, 'dsh');
        const credentialsPath = path.join(userHome, '.dsh', '.credentials.yaml');
        const credentialsFound = fs.existsSync(credentialsPath);
        let dshHomeWritable = false;
        try {
            fs.mkdirSync(dshHome, { recursive: true });
            fs.accessSync(dshHome, fs.constants.R_OK | fs.constants.W_OK);
            dshHomeWritable = true;
        } catch {
            dshHomeWritable = false;
        }
        const rootIssues = [];
        for (const root of this.config.workspaceRoots) {
            try {
                fs.accessSync(root, fs.constants.R_OK | fs.constants.W_OK);
                if (platform === 'win32' && /^[a-z]:\\(windows|program files|program files \(x86\))(\\|$)/i.test(root)) {
                    rootIssues.push({ path: root, reason: '系统受保护目录，DSH 可能因缺少完全控制（Full Control）权限而拒绝写入' });
                }
            } catch {
                rootIssues.push({ path: root, reason: '当前用户对该工作区缺少读写权限' });
            }
        }
        const issues = [];
        if (!credentialsFound) issues.push('未检测到 ~/.dsh/.credentials.yaml（若首次使用 DSH，请在终端完成一次 dsh 登录）');
        if (!dshHomeWritable) issues.push(`本机 DSH 运行目录不可写：${dshHome}`);
        for (const item of rootIssues) issues.push(`${item.path}：${item.reason}`);
        return {
            ok: dshHomeWritable && rootIssues.length === 0,
            credentialsFound,
            dshHomeWritable,
            rootIssues,
            issues,
            aclHint: platform === 'win32'
                ? '若 DSH 启动或写入文件提示目录权限不足，请在文件夹「属性 → 安全」中确认当前 Windows 用户具备完全读写权限。'
                : '请确认当前用户对工作区目录具备读写执行权限。'
        };
    }
    async diagnostics() {
        const agents = this.discover();
        const primary = agents.filter(agent => agent.primary);
        const ready = await this.readiness();
        const dsh = this.checkDshEnvironment();
        const remote = this.endpointProbe ?? {
            ok: false,
            state: this.publicUrl ? 'unchecked' : 'not_configured',
            category: 'remote',
            url: this.publicUrl || this.config.publicUrl || '',
            message: this.publicUrl ? '尚未探测远端可达性，点击「检测可达性」核验' : '尚未配置固定 HTTPS 域名或中继地址',
            hint: this.port ? `本机 Hub 端口：127.0.0.1:${this.port}` : '启动服务后将分配固定本机端口'
        };
        const items = [
            {
                id: 'hub',
                label: '① 本机 Hub 服务',
                ok: ready.hub,
                level: ready.hub ? 'ok' : 'error',
                message: ready.hub ? `运行正常（${this.origin}${this.hub?.pid ? ` · PID ${this.hub.pid}` : ''}）` : '本机 Hub 未运行',
                hint: ready.hub ? '修改工作区目录或 Agent 路径时 Hub 保持常驻不掉线。' : '请在「连接与配对」点击「启动服务」。'
            },
            {
                id: 'runner',
                label: '② 本机 Runner 执行器',
                ok: ready.runner,
                level: ready.runner ? 'ok' : this.reloadingRunner ? 'warn' : 'error',
                message: this.reloadingRunner ? '正在热重载工作区与 CLI 环境…' : ready.runner ? `已连接，已授权 ${this.config.workspaceRoots.length} 个开放目录` : 'Runner 尚未就绪或目录未同步',
                hint: ready.runner ? '会话进程独立托管，退出前端或手机断网不会终止任务。' : '请检查下方日志确认 Runner 启动状态。'
            },
            {
                id: 'remote',
                label: '③ 远端固定域名 / 隧道',
                ok: Boolean(remote.ok),
                level: remote.ok ? 'ok' : remote.state === 'unchecked' ? 'warn' : 'error',
                message: remote.message,
                hint: remote.hint
            },
            {
                id: 'workspace',
                label: '④ 工作区与 DSH 权限',
                ok: this.config.workspaceRoots.length > 0 && dsh.ok,
                level: this.config.workspaceRoots.length === 0 ? 'warn' : dsh.ok ? 'ok' : 'error',
                message: this.config.workspaceRoots.length === 0
                    ? '尚未添加开放工作区目录（手机将无法浏览或创建窗口）'
                    : dsh.ok ? `已开放 ${this.config.workspaceRoots.length} 个目录，读写权限正常` : dsh.issues[0],
                hint: dsh.aclHint
            },
            {
                id: 'agents',
                label: '⑤ 主力 CLI（AGY / Codex / DSH）',
                ok: primary.some(a => a.found),
                level: primary.every(a => a.found) ? 'ok' : primary.some(a => a.found) ? 'warn' : 'error',
                message: primary.map(a => `${a.label}: ${a.found ? '已就绪' : '未发现'}`).join(' · '),
                hint: primary.some(a => !a.found) ? '缺失的 CLI 可点击「选择程序」手动绑定（如 agy.exe / agy.cmd）。' : '三大主力 CLI 均已就绪。'
            }
        ];
        return { items, dsh, agents };
    }
    previewProjects(paths) {
        if (!Array.isArray(paths)) throw new Error('项目路径列表无效');
        return [...new Map(paths.filter(value => typeof value === 'string').map(input => {
            try {
                if (!path.isAbsolute(input) || !fs.statSync(input).isDirectory()) throw new Error();
                const directory = fs.realpathSync(input);
                const shared = this.config.workspaceRoots.some(root => {
                    try { return isSubpath(fs.realpathSync(root), directory); } catch { return false; }
                });
                return [directory, { path: directory, shared }];
            } catch {
                return [input, { path: input, shared: false, error: '请选择存在的绝对目录' }];
            }
        })).values()];
    }
    machineConfigurationRoute() {
        return '/api/configuration?' + new URLSearchParams({ scope: 'machine', id: this.machineId });
    }
    preparedPi() {
        const bundledRoot = path.join(this.resources, 'runtime', 'pi', 'node_modules', '@earendil-works', 'pi-coding-agent');
        const bundledNode = path.join(this.resources, 'runtime', 'node', 'node.exe');
        const packageRoot = fs.existsSync(bundledNode) ? bundledRoot : path.join(__dirname, '..', '.runtime', 'pi-1.4.0', 'node_modules', '@earendil-works', 'pi-coding-agent');
        const manifest = readJson(path.join(packageRoot, 'package.json'), {});
        const node = fs.existsSync(bundledNode) ? bundledNode : (process.env.PATH || '').split(path.delimiter).map(directory => path.join(directory, process.platform === 'win32' ? 'node.exe' : 'node')).find(file => fs.existsSync(file));
        const entrypoint = manifest.bin?.pi && path.join(packageRoot, manifest.bin.pi);
        return manifest.version === '1.4.0' && node && entrypoint && fs.existsSync(entrypoint) ? { executable: node, entrypoint, args: [] } : null;
    }
    async importProjects(paths, operationId = require('node:crypto').randomUUID()) {
        if (!this.machineId || !this.jwt) throw new Error('请先启动连接服务');
        if (!Array.isArray(paths) || !paths.length || paths.length > 100 || paths.some(value => typeof value !== 'string')) throw new Error('项目路径列表无效');
        return this.api('/api/projects/import', { operationId, machineId: this.machineId,
            entries: paths.map((value, index) => ({ clientEntryId: String(index), path: value })) });
    }
    async patchProject(project, changes) {
        return this.api(`/api/projects/${encodeURIComponent(project.projectId)}`, { expectedRevision: project.revision, ...changes }, 'PATCH');
    }
    async relinkProject(project, directory, operationId) {
        const candidate = this.previewProjects([directory])[0];
        if (!candidate?.shared) throw new Error(candidate?.error || '请先开放所选目录');
        return this.api(`/api/projects/${encodeURIComponent(project.projectId)}/relink`, {
            expectedRevision: project.revision, path: candidate.path, operationId
        });
    }
    snapshot() {
        const activeUrl = this.phase === 'running' ? this.publicUrl : '';
        const probeMatches = Boolean(activeUrl && this.endpointProbe && this.endpointProbe.url === activeUrl);
        let linkState = 'not_started';
        if (this.phase === 'running') {
            if (activeUrl) {
                if (probeMatches) linkState = this.endpointProbe.ok ? 'ready' : 'unreachable';
                else linkState = this.config.publicUrl ? 'manual_unchecked' : 'ready';
            } else if (this.startedAt && Date.now() - this.startedAt > 90000) {
                linkState = 'unavailable';
            } else {
                linkState = this.config.relay ? 'waiting' : 'not_configured';
            }
        }
        return {
            config: this.config,
            phase: this.phase,
            error: this.error,
            origin: this.origin,
            port: this.port ?? null,
            hubPid: this.hub && this.hub.exitCode === null ? this.hub.pid : null,
            publicUrl: activeUrl,
            linkState,
            endpointProbe: this.endpointProbe,
            startedAt: this.startedAt,
            home: this.home,
            reloadingRunner: this.reloadingRunner,
            hubAlive: Boolean(this.hub && this.hub.exitCode === null),
            logs: this.logs.slice(-80)
        };
    }
    async rotatePairing() {
        if (this.busy || this.phase !== 'stopped') throw new Error('请先停止连接服务，再更换旧共享凭据');
        // Rotate both pairing access and existing JWT signing material.
        const { randomBytes } = require('node:crypto');
        const file = path.join(this.home, 'hub', 'settings.json');
        const { readJson } = require('./config.cjs');
        this.token = randomBytes(32).toString('hex');
        writeJson(file, { ...readJson(file, {}), cliApiToken: this.token });
        writeJson(path.join(this.home, 'hub', 'jwt-secret.json'), { secretBase64: randomBytes(32).toString('base64') });
    }
}
module.exports = { Controller, freePort };

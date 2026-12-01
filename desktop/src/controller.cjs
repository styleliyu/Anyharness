const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { discoverAgents } = require('./discovery.cjs');
const { AGENTS, readJson, loadConfig, validateConfig, writeJson, ensureToken, buildEnvironment } = require('./config.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}
class Controller {
    constructor(home, backend, resources = path.join(__dirname, '..', '.runtime', 'distribution')) {
        this.resources = resources; this.home = home; this.backend = backend; this.config = loadConfig(home);
        this.managerToken = require('node:crypto').randomBytes(32).toString('hex');
        this.hub = null; this.runner = null; this.origin = ''; this.publicUrl = ''; this.token = ensureToken(home);
        this.phase = 'stopped'; this.error = ''; this.logs = []; this.jwt = ''; this.busy = false; this.reloadingRunner = false; this.startedAt = null;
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
            await this.stopProcesses(); this.error = ''; this.phase = 'starting'; this.publicUrl = ''; this.startedAt = Date.now();
            const port = this.port ?? await freePort(); this.port = port;
            writeJson(path.join(this.home, 'connection.json'), { port });
            this.origin = `http://127.0.0.1:${port}`;
            if (!this.config.agents.pi?.executable) {
                const bundled = this.preparedPi();
                if (bundled) this.config.agents.pi = bundled;
            }
            const discovered = this.discover();
            for (const agent of discovered) {
                if (agent.found) this.config.agents[agent.id] = { ...this.config.agents[agent.id], executable: agent.executable, args: this.config.agents[agent.id]?.args ?? [] };
            }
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
                    this.log('部分旧项目未能导入，已保留原配置，请在项目页查看并重试。');
                } else {
                    this.config = { ...this.config, projects: [], projectMigrationComplete: true };
                    writeJson(path.join(this.home, 'desktop.json'), this.config);
                }
            }
            if (this.config.publicUrl) this.publicUrl = this.config.publicUrl;
            this.phase = 'running';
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
        this.phase = 'stopping'; this.publicUrl = '';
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
        const result = { hub: false, runner: false, paired: null, projects: null, unshared: null, model: null };
        if (!this.hub || !this.origin) return result;
        result.hub = await fetch(this.origin + '/health', { signal: AbortSignal.timeout(1000) })
            .then(response => response.ok).catch(() => false);
        if (!result.hub || !this.jwt) return result;
        const [machines, devices, projects, defaults, models] = await Promise.allSettled([
            this.api('/api/machines'), this.api('/api/access-devices'), this.projects(),
            this.machineId ? this.api(this.machineConfigurationRoute()) : null,
            this.machineId ? this.api(`/api/machines/${this.machineId}/model-connections`) : null
        ]);
        result.runner = machines.status === 'fulfilled' && machines.value.machines.some(machine =>
            machine.id === this.machineId && machine.active && this.sameRoots(machine.metadata?.workspaceRoots, this.config.workspaceRoots));
        if (devices.status === 'fulfilled') result.paired = devices.value.items.filter(device => !device.revoked_at).length;
        if (projects.status === 'fulfilled' && !projects.value.offline) {
            result.projects = projects.value.items.length;
            result.unshared = this.previewProjects(projects.value.items.map(project => project.path)).filter(item => !item.shared).length;
        }
        const model = defaults.status === 'fulfilled' && defaults.value?.overrides.main?.model?.value;
        if (model) {
            const connection = models.status === 'fulfilled' && models.value?.items.find(item => item.connectionId === model.connectionId);
            const entry = connection && connection.models.find(item => item.modelId === model.modelId && item.providerId === model.providerId);
            result.model = { name: entry?.name ?? model.modelId, connection: connection?.displayName,
                ready: Boolean(entry && connection.credentialStatus === 'configured' && connection.catalogStatus === 'available') };
        }
        return result;
    }
    previewProjects(paths) {
        if (!Array.isArray(paths)) throw new Error('项目路径列表无效');
        return [...new Map(paths.filter(value => typeof value === 'string').map(input => {
            try {
                if (!path.isAbsolute(input) || !fs.statSync(input).isDirectory()) throw new Error();
                const directory = fs.realpathSync(input);
                const shared = this.config.workspaceRoots.some(root => {
                    const relative = path.relative(root, directory);
                    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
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
    async modelServices() {
        if (this.phase !== 'running' || !this.machineId) return { items: [], providers: [] };
        const [connections, defaults] = await Promise.all([
            this.api(`/api/machines/${this.machineId}/model-connections`), this.api(this.machineConfigurationRoute())
        ]);
        let providers = [], error = null;
        try { providers = (await this.api(`/api/machines/${this.machineId}/model-providers`)).items; }
        catch (failure) { error = failure.message; }
        return { ...connections, defaults, providers, error };
    }
    async modelAction(action, input) {
        const id = input.connectionId ? encodeURIComponent(input.connectionId) : null;
        if (action === 'set-default' && id) {
            const { items } = await this.api(`/api/machines/${this.machineId}/model-connections`);
            const connection = items.find(item => item.connectionId === input.connectionId);
            if (!connection || connection.credentialStatus !== 'configured' || connection.catalogStatus !== 'available'
                || !connection.models.some(item => item.modelId === input.modelId && item.providerId === connection.providerId)) {
                throw new Error('模型服务尚未就绪，请刷新目录后重选');
            }
            return this.api(this.machineConfigurationRoute(), { operationId: input.operationId, expectedRevision: input.expectedRevision,
                changes: { main: { model: { mode: 'value', value: {
                    connectionId: connection.connectionId, providerId: connection.providerId, modelId: input.modelId
                } } } } }, 'PATCH');
        }
        if (action === 'create') return this.api('/api/model-connections', { ...input, machineId: this.machineId });
        if (['credential', 'refresh', 'logout', 'auth-sessions'].includes(action) && id) {
            const { connectionId, ...body } = input;
            return this.api(`/api/model-connections/${id}/${action}`, body);
        }
        if (['auth-status', 'auth-respond', 'auth-cancel'].includes(action) && typeof input.authSessionId === 'string') {
            const { authSessionId, ...body } = input;
            const route = `/api/auth-sessions/${encodeURIComponent(authSessionId)}`;
            return action === 'auth-status' ? this.api(route) : this.api(`${route}/${action === 'auth-respond' ? 'respond' : 'cancel'}`, body);
        }
        throw new Error('不支持的模型服务操作');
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
    snapshot() { return { config: this.config, phase: this.phase, error: this.error, origin: this.origin,
        publicUrl: this.phase === 'running' ? this.publicUrl : '', linkState: this.phase !== 'running' ? 'not_started' : this.publicUrl ? (this.config.publicUrl ? 'manual_unchecked' : 'ready') : this.startedAt && Date.now() - this.startedAt > 90000 ? 'unavailable' : this.config.relay ? 'waiting' : 'not_configured', startedAt: this.startedAt, home: this.home, reloadingRunner: this.reloadingRunner, hubAlive: Boolean(this.hub && this.hub.exitCode === null), logs: this.logs.slice(-60) }; }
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

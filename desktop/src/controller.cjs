const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { readJson, loadConfig, validateConfig, writeJson, ensureToken, buildEnvironment } = require('./config.cjs');
const { sleep, redactLogLine, spawnManagedProcess } = require('./runtime/process-runner.cjs');
const { LogRing } = require('./runtime/log-ring.cjs');
const { PowerGuard } = require('./runtime/power-guard.cjs');
const { HubClient } = require('./runtime/hub-client.cjs');
const { HubSupervisor, freePort } = require('./runtime/hub-supervisor.cjs');
const { RunnerSupervisor, sameRoots } = require('./runtime/runner-supervisor.cjs');
const { IngressManager } = require('./network/ingress-manager.cjs');
const { HealthMonitor } = require('./health/health-monitor.cjs');
const { discoverAgents, discoverAgentsAsync } = require('./services/discovery.cjs');
const { WorkspaceService } = require('./services/workspace-service.cjs');
const { normalizeWorkspacePath, workspaceKeyFor } = require('./services/projects.cjs');

const AGENTS_CACHE_TTL_MS = 60_000;
const READINESS_CACHE_TTL_MS = 2_500;

class Controller {
    constructor(home, backend, resources = path.join(__dirname, '..', '.runtime', 'distribution')) {
        const pruned = [];
        this.resources = resources;
        this.home = home;
        this.backend = backend;
        this.config = loadConfig(home, pruned);
        this.managerToken = randomBytes(32).toString('hex');
        this.managerPort = null;
        this.managerOrigin = '';
        this.origin = '';
        this.publicUrl = '';
        this.token = ensureToken(home);
        this.phase = 'stopped';
        this.error = '';
        this.logs = [];
        this.jwt = '';
        this.busy = false;
        this.reloadingRunner = false;
        this.startedAt = null;
        this._agentsCache = null;
        this._agentsPromise = null;
        this._readinessCache = null;
        this._readinessPromise = null;

        this.logRing = new LogRing({
            maxEntries: 1000,
            batchIntervalMs: 150,
            getSecrets: () => [this.token, this.managerToken, this.config?.cloudflaredToken]
        });
        this.powerGuard = new PowerGuard({
            log: entry => this.log(entry)
        });

        this.hubClient = new HubClient({
            getOrigin: () => this.origin,
            getManagerOrigin: () => this.managerOrigin,
            getManagerToken: () => this.managerToken,
            getJwt: () => this.jwt,
            setJwt: token => { this.jwt = token; }
        });
        this.ingress = new IngressManager({
            log: line => this.log({ source: 'tunnel', text: line }),
            onPublicUrlChange: url => {
                this.publicUrl = url || '';
                if (this.phase === 'running' && this.publicUrl) {
                    void this.health.probePublic(this.publicUrl).catch(() => {});
                }
            }
        });
        this.hubSupervisor = new HubSupervisor({
            spawnChild: args => this.child(args),
            waitFor: (probe, timeout) => this.waitFor(probe, timeout),
            checkHealth: timeout => this.hubClient.checkHealth(timeout)
        });
        this.runnerSupervisor = new RunnerSupervisor({
            spawnChild: args => this.child(args),
            api: (route, body, method) => this.api(route, body, method),
            waitFor: (probe, timeout) => this.waitFor(probe, timeout),
            hasActiveHub: () => Boolean(this.origin && this.jwt)
        });
        this.health = new HealthMonitor({ controller: this });
        this.workspaceService = new WorkspaceService({
            home: this.home,
            getConfig: () => this.config,
            isRunning: () => this.phase === 'running',
            hasAuth: () => Boolean(this.jwt),
            api: (route, body, method) => this.api(route, body, method),
            getMachineId: () => this.machineId
        });

        if (pruned.length) this.log(`已自动忽略不存在的历史路径：${pruned.join('、')}`);
        this.port = readJson(path.join(home, 'connection.json'), {}).port;
        if (this.port !== undefined && (!Number.isInteger(this.port) || this.port < 1024 || this.port > 65535)) {
            throw new Error('持久连接端口无效');
        }
    }

    get hub() { return this.hubSupervisor.process; }
    set hub(proc) { this.hubSupervisor.process = proc; }
    get runner() { return this.runnerSupervisor.process; }
    set runner(proc) { this.runnerSupervisor.process = proc; }
    get machineId() { return this.runnerSupervisor.machineId; }
    set machineId(id) { this.runnerSupervisor.machineId = id; }
    get endpointProbe() { return this.health.remoteProbe; }
    set endpointProbe(val) { this.health.remoteProbe = val; }

    log(line, meta = {}) {
        const entry = this.logRing.push(line, meta);
        if (!entry) return;
        this.logs.push(entry.text);
        if (this.logs.length > 160) this.logs.shift();
    }

    attachElectronPower({ powerSaveBlocker, powerMonitor } = {}) {
        if (powerSaveBlocker) {
            this.powerGuard.powerSaveBlocker = powerSaveBlocker;
        }
        if (powerMonitor) {
            this.powerGuard.attachPowerMonitor(powerMonitor, () => this.handleSystemResume());
        }
    }

    updatePowerGuard(activeSessions) {
        return this.powerGuard.update({
            activeSessions,
            preventSleep: this.config.preventSleep !== false
        });
    }

    async handleSystemResume() {
        if (this.phase !== 'running') return;
        this.ingress.lan.refresh({ port: this.port, enabled: this.config.lanEnabled !== false });
        const hubOk = await this.hubClient.checkHealth(1500);
        if (!hubOk && !this.hubSupervisor.isAlive()) {
            this.triggerHubCrashRecovery(-1);
        } else if (hubOk && !this.runnerSupervisor.isAlive() && !this.reloadingRunner) {
            this.triggerRunnerCrashRecovery(-1);
        }
        await this.probeAllChannels().catch(() => {});
    }

    triggerHubCrashRecovery(code) {
        const scheduled = this.hubSupervisor.scheduleAutoRestart(
            async attempt => {
                if (this.phase === 'stopped' || this.phase === 'stopping' || this.busy) return;
                this.log({ source: 'hub', level: 'warn', text: `正在执行 Hub 第 ${attempt} 次自动自愈拉起…` });
                try {
                    await this.hubSupervisor.start({ useRelay: this.ingress.shouldUseHubRelay(this.config) });
                    await this.hubClient.authenticateManager();
                    if (!this.runnerSupervisor.isAlive()) {
                        await this.runnerSupervisor.start(this.workspaceService.runnerWorkspaceRoots(this.config));
                    }
                    this.error = '';
                    this.phase = 'running';
                    this.log({ source: 'hub', level: 'info', text: 'Hub 崩溃自愈成功，已恢复在线。' });
                } catch (err) {
                    this.log({ source: 'hub', level: 'error', text: `Hub 第 ${attempt} 次自愈失败：${err?.message || err}` });
                    this.triggerHubCrashRecovery(-1);
                }
            },
            max => {
                this.error = `Hub 连续崩溃 ${max} 次（退出码 ${code}），已停止自动拉起，请查看日志后手动重启`;
                this.phase = 'error';
                this.log({ source: 'hub', level: 'error', text: this.error });
            }
        );
        if (scheduled) {
            this.log({
                source: 'hub',
                level: 'warn',
                text: `Hub 意外退出 (${code})，将在 ${Math.round(scheduled.delayMs / 1000)}s 后进行第 ${scheduled.attempt} 次自动拉起`
            });
        }
    }

    triggerRunnerCrashRecovery(code) {
        const scheduled = this.runnerSupervisor.scheduleAutoRestart(
            async attempt => {
                if (this.phase === 'stopped' || this.phase === 'stopping' || this.busy || !this.hubSupervisor.isAlive()) return;
                this.log({ source: 'runner', level: 'warn', text: `正在执行 Runner 第 ${attempt} 次自动自愈拉起…` });
                try {
                    await this.runnerSupervisor.start(this.workspaceService.runnerWorkspaceRoots(this.config));
                    this.error = '';
                    this.phase = 'running';
                    this.log({ source: 'runner', level: 'info', text: 'Runner 崩溃自愈成功，已恢复工作区托管。' });
                } catch (err) {
                    this.log({ source: 'runner', level: 'error', text: `Runner 第 ${attempt} 次自愈失败：${err?.message || err}` });
                    this.triggerRunnerCrashRecovery(-1);
                }
            },
            max => {
                this.error = `Runner 连续崩溃 ${max} 次（退出码 ${code}），已停止自动拉起，请查看日志后手动重启`;
                this.phase = 'error';
                this.log({ source: 'runner', level: 'error', text: this.error });
            }
        );
        if (scheduled) {
            this.log({
                source: 'runner',
                level: 'warn',
                text: `Runner 意外退出 (${code})，将在 ${Math.round(scheduled.delayMs / 1000)}s 后进行第 ${scheduled.attempt} 次自动拉起`
            });
        }
    }

    child(args) {
        const role = args[0] === 'hub' ? 'hub' : args[0] === 'runner' ? 'runner' : 'desktop';
        const environment = { ...this.environment };
        if (role === 'hub') {
            environment.HAPI_MANAGER_TOKEN = this.managerToken;
            if (this.managerPort) environment.HAPI_MANAGER_PORT = String(this.managerPort);
        } else {
            delete environment.HAPI_MANAGER_TOKEN;
            delete environment.HAPI_MANAGER_PORT;
        }
        const proc = spawnManagedProcess({
            command: this.backend,
            args,
            env: environment,
            cwd: this.home,
            onLine: line => {
                const relayUrl = this.ingress.acceptHubLogLine(line);
                if (relayUrl) this.publicUrl = relayUrl;
                if (line.trim() && !/^[\s█▀▄]+$/.test(line)) this.log({ source: role, text: line });
            },
            onError: error => {
                this.error = error.message;
                this.phase = 'error';
                this.log({ source: role, level: 'error', text: `进程错误：${error.message}` });
            },
            onExit: code => {
                if (['stopping', 'stopped'].includes(this.phase)) return;
                if (proc === this.hub) {
                    this.publicUrl = '';
                    if (this.phase === 'running') {
                        this.triggerHubCrashRecovery(code);
                    } else {
                        this.error = `Hub 已退出 (${code})；请查看日志后重新启动`;
                        this.phase = 'error';
                    }
                } else if (proc === this.runner && !this.reloadingRunner) {
                    if (this.phase === 'running') {
                        this.triggerRunnerCrashRecovery(code);
                    } else {
                        this.error = `Runner 已退出 (${code})；请查看日志后重新启动`;
                        this.phase = 'error';
                    }
                }
            }
        });
        return proc;
    }

    api(route, body, method) {
        return this.hubClient.request(route, body, method);
    }

    async waitFor(probe, timeout = 35_000) {
        const until = Date.now() + timeout;
        while (Date.now() < until) {
            if (this.error) throw new Error(this.error);
            const value = await probe();
            if (value) return value;
            await sleep(250);
        }
        throw new Error('服务启动超时，请查看环境与日志');
    }

    async start() {
        if (this.busy || this.phase === 'running') return;
        this.busy = true;
        try {
            await this.stopProcesses();
            this.error = '';
            this.phase = 'starting';
            this.publicUrl = '';
            this.health.reset();
            this.startedAt = Date.now();

            const port = this.port ?? await freePort();
            this.port = port;
            writeJson(path.join(this.home, 'connection.json'), { port });
            this.origin = `http://127.0.0.1:${port}`;
            this.managerPort = await freePort();
            this.managerOrigin = `http://127.0.0.1:${this.managerPort}`;
            this.invalidateCaches({ agents: true, workspaces: true, readiness: true });

            const discovered = await this.discoverAsync();
            for (const agent of discovered) {
                if (agent.found && !this.config.agents[agent.id]?.executable) {
                    this.config.agents[agent.id] = {
                        ...this.config.agents[agent.id],
                        executable: agent.executable,
                        args: this.config.agents[agent.id]?.args ?? []
                    };
                }
            }
            const autoMerged = this.mergeDiscoveredWorkspacesIntoConfig(this.config);
            this.config = autoMerged.config;
            writeJson(path.join(this.home, 'desktop.json'), this.config);

            this.environment = buildEnvironment(this.home, this.config, this.token, port);
            this.environment.ANYHARNESS_UPDATE_DIR = path.join(this.resources, 'updates');
            this.environment.ANYHARNESS_SCRATCH_DIR = this.workspaceService.ensureScratchDirectory();
            this.ingress.configureForStart(this.config, port);

            await this.hubSupervisor.start({ useRelay: this.ingress.shouldUseHubRelay(this.config) });
            await this.ingress.startAuxiliary(this.config, port, this.home);
            await this.hubClient.authenticateManager();
            await this.runnerSupervisor.start(this.workspaceService.runnerWorkspaceRoots(this.config));

            if (!this.config.projectMigrationComplete) {
                const migration = this.config.projects.length ? await this.workspaceService.importProjects(this.config.projects) : { items: [] };
                if (migration.items.some(item => item.status === 'failed')) {
                    this.log('部分旧项目未能导入，已保留原配置，请在工作区页查看并重试。');
                } else {
                    this.config = { ...this.config, projects: [], projectMigrationComplete: true };
                    writeJson(path.join(this.home, 'desktop.json'), this.config);
                }
            }
            if (this.config.workspaceRoots.length) {
                try { await this.workspaceService.importProjects(this.config.workspaceRoots); } catch { /* non-fatal */ }
            }
            const resolvedPublic = this.ingress.getPublicUrl(this.config);
            if (resolvedPublic) this.publicUrl = resolvedPublic;
            this.phase = 'running';
            this.health.startHeartbeat(30_000);
            void this.syncLocalSessions().catch(() => {});
            void this.probeAllChannels().catch(() => {});
        } catch (error) {
            await this.stopProcesses();
            this.error = error.message;
            this.phase = 'error';
            throw error;
        } finally {
            this.busy = false;
        }
    }

    async stopProcesses() {
        this.phase = 'stopping';
        this.publicUrl = '';
        this.powerGuard.releaseNow();
        this.health.reset();
        await this.ingress.stop();
        await this.runnerSupervisor.stop();
        await this.hubSupervisor.stop();
        this.phase = 'stopped';
        this.jwt = '';
        this.managerPort = null;
        this.managerOrigin = '';
        this.invalidateCaches({ readiness: true });
    }

    async stop() {
        if (this.busy) throw new Error('服务操作进行中，请稍候');
        this.busy = true;
        try { await this.stopProcesses(); } finally { this.busy = false; }
    }

    invalidateCaches({ agents = false, workspaces = false, readiness = false } = {}) {
        if (agents) { this._agentsCache = null; this._agentsPromise = null; }
        if (workspaces) { this.workspaceService.invalidateCache(); }
        if (readiness) { this._readinessCache = null; this._readinessPromise = null; }
    }

    async setTheme(themeName) {
        const nextTheme = themeName === 'dark' ? 'dark' : 'light';
        if (this.config.theme === nextTheme) return { theme: nextTheme };
        this.config = { ...this.config, theme: nextTheme };
        const file = path.join(this.home, 'desktop.json');
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, `${JSON.stringify(this.config, null, 2)}\n`, 'utf8');
        return { theme: nextTheme };
    }

    save(input) {
        if (this.busy || this.phase !== 'stopped') {
            throw new Error('请先停止连接服务，再修改环境或项目范围；现有任务不会被归档');
        }
        this.config = validateConfig(input);
        writeJson(path.join(this.home, 'desktop.json'), this.config);
        this.invalidateCaches({ agents: true, workspaces: true, readiness: true });
        return this.config;
    }

    discover(options = {}) {
        const force = Boolean(options?.force);
        const key = JSON.stringify(this.config.agents ?? {});
        if (!force && this._agentsCache && this._agentsCache.key === key && Date.now() - this._agentsCache.ts < AGENTS_CACHE_TTL_MS) {
            return this._agentsCache.data;
        }
        const data = discoverAgents(this.config, { force });
        this._agentsCache = { key, ts: Date.now(), data };
        return data;
    }

    async discoverAsync(options = {}) {
        const force = Boolean(options?.force);
        const key = JSON.stringify(this.config.agents ?? {});
        if (!force && this._agentsCache && this._agentsCache.key === key && Date.now() - this._agentsCache.ts < AGENTS_CACHE_TTL_MS) {
            return this._agentsCache.data;
        }
        if (!force && this._agentsPromise && this._agentsPromise.key === key) {
            return this._agentsPromise.promise;
        }
        const promise = discoverAgentsAsync(this.config, { force })
            .then(data => {
                this._agentsCache = { key, ts: Date.now(), data };
                return data;
            })
            .finally(() => {
                if (this._agentsPromise?.promise === promise) this._agentsPromise = null;
            });
        this._agentsPromise = { key, promise };
        return promise;
    }

    discoverWorkspaces(options = {}) { return this.workspaceService.discoverWorkspaces(options); }
    mergeDiscoveredWorkspacesIntoConfig(baseConfig, opts = {}) { return this.workspaceService.mergeDiscoveredWorkspacesIntoConfig(baseConfig, opts); }
    syncLocalSessions() { return this.workspaceService.syncLocalSessions(); }
    listWorkspaces(opts = {}) { return this.workspaceService.listWorkspaces(opts); }
    activeSessions() { return this.workspaceService.activeSessions(); }
    resolveAllowedDirectory(targetPath) { return this.workspaceService.resolveAllowedDirectory(targetPath); }
    previewProjects(paths) { return this.workspaceService.previewProjects(paths); }
    projects() { return this.workspaceService.fetchHubProjects(); }
    importProjects(paths, opId) { return this.workspaceService.importProjects(paths, opId); }
    sameRoots(actual, expected) { return sameRoots(actual, expected); }

    async reconcileDiscoveredWorkspaces(discoveryOptions = {}) {
        this.invalidateCaches({ workspaces: true });
        const merged = this.mergeDiscoveredWorkspacesIntoConfig(this.config, { ...discoveryOptions, force: true });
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
        if (visible) hiddenByKey.delete(key);
        else hiddenByKey.set(key, canonicalPath);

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
        this.invalidateCaches({ workspaces: true, readiness: true });
        if (this.phase === 'running' && this.jwt && this.machineId) {
            try {
                await this.workspaceService.syncProjectVisibility(canonicalPath, visible);
            } catch (err) {
                this.log({ source: 'desktop', level: 'warn', text: `同步目录可见性到 Hub 失败：${err?.message || err}` });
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
        this.invalidateCaches({ workspaces: true, readiness: true });
        if (this.phase === 'running' && this.jwt && this.machineId) {
            try { await this.importProjects([norm.path]); } catch { /* non-fatal */ }
            try { await this.syncLocalSessions(); } catch { /* non-fatal */ }
        }
        return { ...applied, path: norm.path, workspaces: await this.listWorkspaces(discoveryOptions) };
    }

    hubConfigChanged(previous, next) {
        return previous.relay !== next.relay
            || previous.relayForceTcp !== next.relayForceTcp
            || (previous.publicUrl || '') !== (next.publicUrl || '')
            || (previous.lanEnabled !== false) !== (next.lanEnabled !== false)
            || (previous.ingressMode || 'auto') !== (next.ingressMode || 'auto')
            || (previous.cloudflaredBin || '') !== (next.cloudflaredBin || '')
            || (previous.cloudflaredToken || '') !== (next.cloudflaredToken || '');
    }

    runnerConfigChanged(previous, next) {
        return !sameRoots(previous.workspaceRoots, next.workspaceRoots)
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
            this.environment.ANYHARNESS_SCRATCH_DIR = this.workspaceService.ensureScratchDirectory();
            this.log('工作区或 CLI 配置已更新，正在平滑重载 Runner（Hub 保持在线不断连）...');
            await this.runnerSupervisor.stop();
            await this.runnerSupervisor.start(this.workspaceService.runnerWorkspaceRoots(this.config));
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
        if (this.busy || !['running', 'stopped', 'error'].includes(this.phase)) {
            throw new Error('连接操作进行中，请稍候');
        }
        if (this.phase !== 'running') {
            await this.stop();
            this.save(config);
            return { reloaded: 'saved', hubPid: null };
        }
        if (!this.hubSupervisor.isAlive() || this.hubConfigChanged(this.config, config)) {
            await this.stop();
            this.save(config);
            await this.start();
            return { reloaded: 'full', hubPid: this.hubSupervisor.pid };
        }
        if (this.runnerConfigChanged(this.config, config)) {
            await this.reloadRunner(config);
            this.invalidateCaches({ agents: true, workspaces: true, readiness: true });
            return { reloaded: 'runner', hubPid: this.hubSupervisor.pid };
        }
        this.config = config;
        writeJson(path.join(this.home, 'desktop.json'), this.config);
        this.updatePowerGuard(this.powerGuard.activeSessions);
        this.invalidateCaches({ readiness: true });
        return { reloaded: 'saved', hubPid: this.hubSupervisor.pid };
    }

    async readiness(options = {}) {
        const force = Boolean(options?.force);
        if (!force && this._readinessCache && Date.now() - this._readinessCache.ts < READINESS_CACHE_TTL_MS) {
            return this._readinessCache.data;
        }
        if (!force && this._readinessPromise) return this._readinessPromise;
        const run = (async () => {
            const result = {
                hub: false,
                runner: false,
                paired: null,
                projects: null,
                unshared: null,
                activeSessions: 0,
                pendingApprovals: 0,
                remote: this.endpointProbe
            };
            if (!this.hub || !this.origin) return result;
            result.hub = await this.hubClient.checkHealth(1000);
            if (!result.hub || !this.jwt) return result;
            const [machines, devices, projects, sessions] = await Promise.allSettled([
                this.api('/api/machines'),
                this.api('/api/access-devices'),
                this.projects(),
                this.api('/api/sessions?limit=50')
            ]);
            const expectedRunnerRoots = this.workspaceService.runnerWorkspaceRoots(this.config);
            result.runner = machines.status === 'fulfilled' && machines.value.machines.some(machine =>
                machine.id === this.machineId && machine.active && sameRoots(machine.metadata?.workspaceRoots, expectedRunnerRoots));
            if (devices.status === 'fulfilled') result.paired = devices.value.items.filter(device => !device.revoked_at).length;
            if (projects.status === 'fulfilled' && !projects.value.offline) {
                result.projects = projects.value.items.length;
                result.unshared = this.previewProjects(projects.value.items.map(project => project.path)).filter(item => !item.shared).length;
            }
            if (sessions.status === 'fulfilled' && Array.isArray(sessions.value?.sessions)) {
                const list = sessions.value.sessions;
                result.activeSessions = list.filter(s => s.active).length;
                result.pendingApprovals = list.reduce((sum, s) => sum + Object.keys(s.agentState?.requests ?? {}).length, 0);
                this.updatePowerGuard(result.activeSessions);
            }
            this._readinessCache = { ts: Date.now(), data: result };
            return result;
        })().finally(() => {
            if (this._readinessPromise === run) this._readinessPromise = null;
        });
        this._readinessPromise = run;
        return run;
    }

    probePublicEndpoint(targetUrl, fetchImpl = fetch) { return this.health.probePublic(targetUrl, fetchImpl); }
    probeLanEndpoint(targetUrl, fetchImpl = fetch) { return this.health.probeLan(targetUrl, fetchImpl); }
    probeAllChannels(fetchImpl = fetch) { return this.health.probeAll(fetchImpl); }
    checkDshEnvironment(options = {}) { return this.health.checkDsh(options); }
    diagnostics(options = {}) { return this.health.diagnostics(options); }

    snapshot() {
        const activeUrl = this.phase === 'running' ? (this.publicUrl || this.ingress.getPublicUrl(this.config)) : '';
        const lanUrl = this.phase === 'running' ? this.ingress.getLanUrl() : '';
        const probeMatches = Boolean(activeUrl && this.endpointProbe && this.endpointProbe.url === activeUrl);
        let linkState = 'not_started';
        if (this.phase === 'running') {
            if (activeUrl) {
                if (probeMatches) linkState = this.endpointProbe.ok ? 'ready' : 'unreachable';
                else linkState = this.config.ingressMode === 'custom' ? 'manual_unchecked' : 'ready';
            } else if (lanUrl) {
                linkState = this.config.ingressMode === 'auto' && this.config.relay ? 'lan_ready_public_waiting' : 'lan_only';
            } else if (this.startedAt && Date.now() - this.startedAt > 90000) {
                linkState = 'unavailable';
            } else {
                linkState = this.config.relay || this.config.ingressMode === 'cloudflared' ? 'waiting' : 'not_configured';
            }
        }
        return {
            config: this.config,
            phase: this.phase,
            error: this.error,
            origin: this.origin,
            port: this.port ?? null,
            hubPid: this.hubSupervisor.pid,
            publicUrl: activeUrl,
            lanUrl,
            linkState,
            endpointProbe: this.endpointProbe,
            lanProbe: this.health.lanProbe,
            networkHealth: this.health.networkSummary(),
            ingress: this.ingress.snapshot(this.config),
            startedAt: this.startedAt,
            home: this.home,
            scratchDir: this.workspaceService.getScratchDirectory(),
            reloadingRunner: this.reloadingRunner,
            hubAlive: this.hubSupervisor.isAlive(),
            powerGuard: this.powerGuard.status(),
            heartbeat: this.health.heartbeatStats(),
            logs: this.logs.slice(-80),
            structuredLogs: this.logRing.query({ limit: 300 })
        };
    }

    async renameDevice(id, name) {
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('设备身份无效');
        const clean = String(name ?? '').trim();
        if (!clean) throw new Error('设备名称不能为空');
        return this.api(`/api/access-devices/${encodeURIComponent(id)}`, { name: clean }, 'PATCH');
    }

    async buildDiagnosticBundle(appVersion = '') {
        let hubDiag = this.health.heartbeatStats().hubDiagnostics;
        if (!hubDiag && this.phase === 'running' && this.jwt) {
            try { hubDiag = await this.api('/api/diagnostics'); } catch { hubDiag = null; }
        }
        return this.logRing.exportRedactedBundle({
            appVersion,
            platform: process.platform,
            arch: process.arch,
            phase: this.phase,
            port: this.port ?? null,
            networkHealth: this.health.networkSummary(),
            heartbeat: this.health.heartbeatStats(),
            powerGuard: this.powerGuard.status(),
            hubDiagnostics: hubDiag
        });
    }

    async rotatePairing() {
        if (this.busy || this.phase !== 'stopped') throw new Error('请先停止连接服务，再更换旧共享凭据');
        const file = path.join(this.home, 'hub', 'settings.json');
        this.token = randomBytes(32).toString('hex');
        writeJson(file, { ...readJson(file, {}), cliApiToken: this.token });
        writeJson(path.join(this.home, 'hub', 'jwt-secret.json'), { secretBase64: randomBytes(32).toString('base64') });
    }
}

module.exports = { Controller, freePort };

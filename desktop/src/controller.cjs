const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { readJson, loadConfig, validateConfig, writeJson, ensureToken, buildEnvironment } = require('./config.cjs');
const { sleep, redactLogLine, spawnManagedProcess } = require('./runtime/process-runner.cjs');
const { agentStartupSettings, applyAgentStartupEdit } = require('./services/agentStartup.cjs');
const { LogRing } = require('./runtime/log-ring.cjs');
const { PowerGuard } = require('./runtime/power-guard.cjs');
const { HubClient } = require('./runtime/hub-client.cjs');
const { HostSupervisor, freePort, sameRoots } = require('./runtime/host-supervisor.cjs');
const { IngressManager } = require('./network/ingress-manager.cjs');
const { HealthMonitor } = require('./health/health-monitor.cjs');
const { discoverAgents, discoverAgentsAsync } = require('./services/discovery.cjs');
const { WorkspaceService } = require('./services/workspace-service.cjs');
const { loadActivityReview, cancelActivityReview } = require('./services/activity-review.cjs');
const { normalizeWorkspacePath, workspaceKeyFor } = require('./services/projects.cjs');
const {
    inspectAntigravityBridgeStatus,
    relaunchAntigravityWithBridge
} = require('./services/antigravityBridge.cjs');
const { hotSwapBackendExecutable } = require('./services/hotSwapBackend.cjs');

function defaultSpawnDetached(command, args, cwd, options = {}) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const done = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        try {
            const child = spawn(command, args, {
                cwd,
                detached: true,
                stdio: 'ignore',
                windowsHide: options.windowsHide !== undefined ? Boolean(options.windowsHide) : true
            });
            child.once('error', err => done(reject, err));
            child.once('spawn', () => {
                child.unref();
                done(resolve);
            });
        } catch (err) {
            done(reject, err);
        }
    });
}

function bearerTokenMatches(authHeader, expectedToken) {
    if (!authHeader || !expectedToken || typeof authHeader !== 'string') return false;
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match) return false;
    const actualBuf = Buffer.from(match[1], 'utf8');
    const expectedBuf = Buffer.from(expectedToken, 'utf8');
    if (actualBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(actualBuf, expectedBuf);
}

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
        this.desktopControlServer = null;
        this.desktopControlUrl = '';
        this.spawnDetachedFn = defaultSpawnDetached;
        this.discoverAgentsAsyncFn = discoverAgentsAsync;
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
        this.hostSupervisor = new HostSupervisor({
            spawnChild: args => this.child(args),
            api: (route, body, method) => this.api(route, body, method),
            waitFor: (probe, timeout) => this.waitFor(probe, timeout),
            checkHealth: timeout => this.hubClient.checkHealth(timeout),
            authenticateManager: () => this.hubClient.authenticateManager()
        });
        this.hubSupervisor = this.hostSupervisor;
        this.runnerSupervisor = this.hostSupervisor;
        this.health = new HealthMonitor({ controller: this });
        this.workspaceService = new WorkspaceService({
            home: this.home,
            getConfig: () => this.config,
            getSecrets: () => [this.token, this.jwt, this.managerToken, this.config?.cloudflaredToken],
            getHubSource: () => [this.hostProcess, this.startedAt, this.origin, this.token, this.managerToken],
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

    get hub() { return this.hostSupervisor.process; }
    set hub(proc) { this.hostSupervisor.process = proc; }
    get runner() { return this.hostSupervisor.process; }
    set runner(proc) { this.hostSupervisor.process = proc; }
    get hostProcess() { return this.hostSupervisor.process; }
    set hostProcess(proc) { this.hostSupervisor.process = proc; }
    get machineId() { return this.hostSupervisor.machineId; }
    set machineId(id) { this.hostSupervisor.machineId = id; }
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
        this.ingress.lan.refresh({
            port: this.port,
            enabled: this.config.lanEnabled !== false,
            allowOverlayVpn: this.config.allowOverlayVpn === true
        });
        const hostOk = await this.hubClient.checkHealth(1500);
        if (!hostOk && !this.hostSupervisor.isAlive()) {
            this.triggerHostCrashRecovery(-1);
        }
        await this.probeAllChannels().catch(() => {});
    }

    triggerHostCrashRecovery(code) {
        cancelActivityReview(this);
        const scheduled = this.hostSupervisor.scheduleAutoRestart(
            async attempt => {
                if (this.phase === 'stopped' || this.phase === 'stopping' || this.busy) return;
                this.log({ source: 'host', level: 'warn', text: `正在执行后台宿主第 ${attempt} 次自动自愈拉起…` });
                try {
                    await this.hostSupervisor.start({
                        useRelay: this.ingress.shouldUseHubRelay(this.config),
                        workspaceRoots: this.workspaceService.runnerWorkspaceRoots(this.config)
                    });
                    this.error = '';
                    this.phase = 'running';
                    this.log({ source: 'host', level: 'info', text: '后台宿主崩溃自愈成功，已恢复在线。' });
                } catch (err) {
                    this.log({ source: 'host', level: 'error', text: `后台宿主第 ${attempt} 次自愈失败：${err?.message || err}` });
                    this.triggerHostCrashRecovery(-1);
                }
            },
            max => {
                this.error = `后台宿主连续崩溃 ${max} 次（退出码 ${code}），已停止自动拉起，请查看日志后手动重启`;
                this.phase = 'error';
                this.log({ source: 'host', level: 'error', text: this.error });
            }
        );
        if (scheduled) {
            this.log({
                source: 'host',
                level: 'warn',
                text: `后台宿主意外退出 (${code})，将在 ${Math.round(scheduled.delayMs / 1000)}s 后进行第 ${scheduled.attempt} 次自动拉起`
            });
        }
    }

    triggerHubCrashRecovery(code) {
        return this.triggerHostCrashRecovery(code);
    }

    triggerRunnerCrashRecovery(code) {
        return this.triggerHostCrashRecovery(code);
    }

    child(args) {
        const role = args[0] === 'host' ? 'host' : args[0] === 'hub' ? 'hub' : args[0] === 'runner' ? 'runner' : 'desktop';
        const environment = { ...this.environment };
        if (role === 'host' || role === 'hub') {
            environment.HAPI_MANAGER_TOKEN = this.managerToken;
            if (this.managerPort) environment.HAPI_MANAGER_PORT = String(this.managerPort);
            if (this.desktopControlUrl) environment.HAPI_DESKTOP_BRIDGE_URL = this.desktopControlUrl;
            if (role === 'host') environment.HAPI_HOST_MODE = 'unified';
        } else {
            delete environment.HAPI_MANAGER_TOKEN;
            delete environment.HAPI_MANAGER_PORT;
            delete environment.HAPI_DESKTOP_BRIDGE_URL;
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
                if (proc === this.hostProcess) {
                    this.publicUrl = '';
                    if (this.phase === 'running') {
                        this.triggerHostCrashRecovery(code);
                    } else {
                        this.error = `后台服务已退出 (${code})；请查看日志后重新启动`;
                        this.phase = 'error';
                    }
                }
            }
        });
        return proc;
    }

    api(route, body, method, options) {
        return this.hubClient.request(route, body, method, options);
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
            await this.startDesktopControlServer();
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

            await this.hostSupervisor.start({
                useRelay: this.ingress.shouldUseHubRelay(this.config),
                workspaceRoots: this.workspaceService.runnerWorkspaceRoots(this.config)
            });
            await this.ingress.startAuxiliary(this.config, port, this.home);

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
        cancelActivityReview(this);
        this.publicUrl = '';
        this.powerGuard.releaseNow();
        this.health.reset();
        await this.ingress.stop();
        await this.hostSupervisor.stop();
        await this.stopDesktopControlServer();
        this.phase = 'stopped';
        this.jwt = '';
        this.managerPort = null;
        this.managerOrigin = '';
        this.invalidateCaches({ readiness: true });
    }

    async relaunchAntigravityBridge(options = {}) {
        const result = await relaunchAntigravityWithBridge({
            port: options.port,
            forceHungTray: options.forceHungTray === true,
            confirmed: options.confirmed === true,
            allowRemote: options.isRemote ? this.config.allowRemoteAgyBridgeRelaunch !== false : true,
            hasActiveAgyTurn: options.hasActiveAgyTurn === true,
            allowInterruptActive: options.allowInterruptActive === true,
            disableBackgroundThrottle: options.disableBackgroundThrottle !== false,
            directory: options.directory || '',
            controller: this,
            spawnFn: options.spawnFn || this.spawnDetachedFn
        });
        this.log({
            source: 'desktop',
            level: result.ok ? 'info' : 'warn',
            text: `Antigravity 调试端口重挂结果（${result.code || 'unknown'}）：${result.message}`
        });
        if (result.ok) {
            void this.health.probeAgyBridge({ port: result.port }).catch(() => {});
        }
        return result;
    }

    async startDesktopControlServer() {
        await this.stopDesktopControlServer();
        const server = http.createServer(async (req, res) => {
            const sendJson = (status, payload) => {
                const body = JSON.stringify(payload);
                res.writeHead(status, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Length': Buffer.byteLength(body)
                });
                res.end(body);
            };
            if (!bearerTokenMatches(req.headers.authorization, this.managerToken)) {
                sendJson(401, { ok: false, code: 'unauthorized', error: 'Unauthorized' });
                return;
            }
            const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
            try {
                if (req.method === 'GET' && parsedUrl.pathname === '/internal/agy-bridge/status') {
                    const portParam = parsedUrl.searchParams.get('port');
                    const status = await inspectAntigravityBridgeStatus({ port: portParam || undefined });
                    sendJson(200, status);
                    return;
                }
                if (req.method === 'POST' && parsedUrl.pathname === '/internal/agy-bridge/relaunch') {
                    const chunks = [];
                    let total = 0;
                    for await (const chunk of req) {
                        total += chunk.length;
                        if (total > 64 * 1024) {
                            sendJson(413, { ok: false, error: 'Payload too large' });
                            return;
                        }
                        chunks.push(chunk);
                    }
                    const raw = Buffer.concat(chunks).toString('utf8').trim();
                    const body = raw ? JSON.parse(raw) : {};
                    if (typeof body.directory === 'string' && body.directory.trim()) {
                        try {
                            body.directory = this.resolveAllowedDirectory(body.directory.trim());
                        } catch (dirError) {
                            sendJson(403, {
                                ok: false,
                                code: 'directory_forbidden',
                                error: dirError instanceof Error ? dirError.message : '目录超出开放范围'
                            });
                            return;
                        }
                    }
                    const result = await this.relaunchAntigravityBridge({
                        ...body,
                        isRemote: true
                    });
                    sendJson(result.httpStatus || (result.ok ? 200 : 500), result);
                    return;
                }
                if (req.method === 'POST' && parsedUrl.pathname === '/internal/hot-swap-backend') {
                    const chunks = [];
                    let total = 0;
                    for await (const chunk of req) {
                        total += chunk.length;
                        if (total > 64 * 1024) {
                            sendJson(413, { ok: false, error: 'Payload too large' });
                            return;
                        }
                        chunks.push(chunk);
                    }
                    const raw = Buffer.concat(chunks).toString('utf8').trim();
                    const body = raw ? JSON.parse(raw) : {};
                    try {
                        body.stagedExePath = this.resolveAllowedStagedExePath(body.stagedExePath);
                    } catch (stageError) {
                        sendJson(stageError.httpStatus || 403, {
                            ok: false,
                            code: stageError.code || 'staged_path_forbidden',
                            error: stageError instanceof Error ? stageError.message : String(stageError)
                        });
                        return;
                    }
                    const result = await this.hotSwapBackend(body);
                    sendJson(result.httpStatus || (result.ok ? 200 : 500), result);
                    return;
                }
                sendJson(404, { ok: false, error: 'Not found' });
            } catch (error) {
                sendJson(500, { ok: false, error: error instanceof Error ? error.message : String(error) });
            }
        });
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => {
                server.removeListener('error', reject);
                const addr = server.address();
                this.desktopControlServer = server;
                this.desktopControlUrl = addr && typeof addr === 'object' ? `http://127.0.0.1:${addr.port}` : '';
                resolve();
            });
        });
        if (typeof server.unref === 'function') server.unref();
        return this.desktopControlUrl;
    }

    async stopDesktopControlServer() {
        const server = this.desktopControlServer;
        this.desktopControlServer = null;
        this.desktopControlUrl = '';
        if (!server) return;
        await new Promise(resolve => {
            try { server.close(() => resolve()); } catch { resolve(); }
        });
    }

    resolveAllowedStagedExePath(rawPath) {
        const stagingRoot = path.resolve(path.dirname(this.backend), 'staging');
        const defaultStaged = path.join(stagingRoot, path.basename(this.backend));
        const requested = typeof rawPath === 'string' && rawPath.trim()
            ? path.resolve(rawPath.trim())
            : defaultStaged;
        const canonicalRoot = fs.existsSync(stagingRoot)
            ? (typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(stagingRoot) : fs.realpathSync(stagingRoot))
            : stagingRoot;
        const canonicalTarget = fs.existsSync(requested)
            ? (typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(requested) : fs.realpathSync(requested))
            : requested;
        const cmpRoot = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot;
        const cmpTarget = process.platform === 'win32' ? canonicalTarget.toLowerCase() : canonicalTarget;
        const rel = path.relative(cmpRoot, cmpTarget);
        if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
            const err = new Error('stagedExePath 必须位于后端 staging 目录内');
            err.httpStatus = 403;
            err.code = 'staged_path_forbidden';
            throw err;
        }
        return canonicalTarget;
    }

    async hotSwapBackend(options = {}) {
        const stagedExePath = this.resolveAllowedStagedExePath(options.stagedExePath);
        const prevBusy = this.busy;
        this.busy = true;
        try {
            const result = await hotSwapBackendExecutable({
                targetExePath: this.backend,
                stagedExePath,
                expectedSha256: options.expectedSha256 || null,
                stopHost: () => {
                    cancelActivityReview(this);
                    return this.hostSupervisor.stop();
                },
                startHost: () => this.hostSupervisor.start({
                    useRelay: this.ingress.shouldUseHubRelay(this.config),
                    workspaceRoots: this.workspaceService.runnerWorkspaceRoots(this.config)
                }),
                checkHealth: () => this.hubClient.checkHealth(1500),
                healthTimeoutMs: options.healthTimeoutMs
            });
            this.log({
                source: 'desktop',
                level: result.ok ? 'info' : 'error',
                text: result.ok
                    ? `后端热替换成功并验活（sha256=${String(result.sha256 || '').slice(0, 12)}）`
                    : `后端热替换失败${result.rolledBack ? '，已自动回滚至 .bak' : ''}：${result.error}`
            });
            return result;
        } finally {
            this.busy = prevBusy;
        }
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

    mergePreservedSecrets(input) {
        if (!input || typeof input !== 'object') return input;
        if (Object.hasOwn(input, 'agentStartupEdit')) {
            if (Object.keys(input).length !== 1) throw new Error('请单独保存工具设置');
            return { ...this.config, agents: applyAgentStartupEdit(this.config.agents, input.agentStartupEdit) };
        }
        const next = { ...input };
        if (next.preserveAgentSettings === true && !Object.hasOwn(next, 'agents')) next.agents = this.config.agents;
        delete next.preserveAgentSettings;
        if (
            (next.cloudflaredToken === '' || next.cloudflaredToken === undefined)
            && next.clearCloudflaredToken !== true
            && this.config?.cloudflaredToken
        ) {
            next.cloudflaredToken = this.config.cloudflaredToken;
        }
        delete next.clearCloudflaredToken;
        return next;
    }

    async setTheme(themeName) {
        const nextTheme = themeName === 'dark' ? 'dark' : 'light';
        if (this.config.theme === nextTheme) return { theme: nextTheme };
        this.config = { ...this.config, theme: nextTheme };
        writeJson(path.join(this.home, 'desktop.json'), this.config);
        return { theme: nextTheme };
    }

    save(input) {
        if (this.busy || this.phase !== 'stopped') {
            throw new Error('请先停止连接服务，再修改环境或项目范围；现有任务不会被归档');
        }
        this.config = validateConfig(this.mergePreservedSecrets(input));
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
        const promise = this.discoverAgentsAsyncFn(this.config, { force })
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
    activityReview(range) { return loadActivityReview(this, range); }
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
            || (previous.allowOverlayVpn === true) !== (next.allowOverlayVpn === true)
            || (previous.ingressMode || 'auto') !== (next.ingressMode || 'auto')
            || (previous.cloudflaredBin || '') !== (next.cloudflaredBin || '')
            || (previous.cloudflaredToken || '') !== (next.cloudflaredToken || '');
    }

    runnerConfigChanged(previous, next) {
        return !sameRoots(previous.workspaceRoots, next.workspaceRoots)
            || JSON.stringify(previous.agents ?? {}) !== JSON.stringify(next.agents ?? {});
    }

    extractHotReloadEnvOverrides(envObj) {
        const keys = [
            'HAPI_AGY_PATH',
            'HAPI_AGY_ARGS',
            'HAPI_CODEX_PATH',
            'HAPI_CODEX_ARGS',
            'HAPI_DSH_PATH',
            'HAPI_DSH_ACP_COMMAND',
            'HAPI_DSH_ACP_ARGS_JSON',
            'HAPI_DSH_ARGS',
            'DSH_HOME',
            'ANYHARNESS_SCRATCH_DIR'
        ];
        const out = {};
        for (const key of keys) {
            out[key] = typeof envObj[key] === 'string' && envObj[key].length > 0 ? envObj[key] : null;
        }
        return out;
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
            const nextRoots = this.workspaceService.runnerWorkspaceRoots(this.config);
            this.log('工作区或 CLI 配置已更新，正在进程内热更新开放目录（零进程重启、手机端不断连）...');
            await this.hostSupervisor.hotReloadConfig({
                workspaceRoots: nextRoots,
                envOverrides: this.extractHotReloadEnvOverrides(this.environment)
            });
            this.log('开放目录与环境热更新完成。');
        } catch (error) {
            this.error = error.message;
            throw error;
        } finally {
            this.reloadingRunner = false;
            this.busy = false;
        }
    }

    async apply(input) {
        const config = validateConfig(this.mergePreservedSecrets(input));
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
                this.activeSessions()
            ]);
            const expectedRunnerRoots = this.workspaceService.runnerWorkspaceRoots(this.config);
            result.runner = machines.status === 'fulfilled' && machines.value.machines.some(machine =>
                machine.id === this.machineId && machine.active && sameRoots(machine.metadata?.workspaceRoots, expectedRunnerRoots));
            if (devices.status === 'fulfilled') result.paired = devices.value.items.filter(device => !device.revoked_at).length;
            if (projects.status === 'fulfilled' && !projects.value.offline) {
                result.projects = projects.value.items.length;
                result.unshared = this.previewProjects(projects.value.items.map(project => project.path)).filter(item => !item.shared).length;
            }
            if (sessions.status === 'fulfilled' && !sessions.value.offline) {
                const list = sessions.value.items;
                result.activeSessions = list.filter(s => s.active).length;
                result.pendingApprovals = list.reduce((sum, s) => sum + s.pendingCount, 0);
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
        const { agents, ...safeConfig } = this.config;
        safeConfig.cloudflaredToken = '';
        safeConfig.preserveAgentSettings = true;
        return {
            config: safeConfig,
            agentStartup: agentStartupSettings(agents),
            hasCloudflaredToken: Boolean(this.config.cloudflaredToken),
            phase: this.phase,
            error: this.error,
            origin: this.origin,
            port: this.port ?? null,
            hostMode: 'unified',
            hostPid: this.hostSupervisor.pid,
            hubPid: this.hostSupervisor.pid,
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

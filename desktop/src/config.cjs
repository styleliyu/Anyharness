const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');

const AGENTS = {
    claude: { label: 'Claude Code', command: 'claude', variable: 'HAPI_CLAUDE_PATH', docs: 'https://code.claude.com/docs/en/setup' },
    codex: { label: 'Codex', command: 'codex', variable: 'HAPI_CODEX_APP_SERVER_BIN', docs: 'https://developers.openai.com/codex/cli/' },
    dsh: { label: 'DeepSeek Harness', command: 'dsh', variable: 'HAPI_DSH_ACP_COMMAND', docs: 'https://github.com/deepseek-ai/DeepSeek-Harness' },
    cursor: { label: 'Cursor', command: 'agent', docs: 'https://cursor.com/docs/cli/overview' },
    copilot: { label: 'GitHub Copilot', command: 'copilot', variable: 'COPILOT_CLI_PATH', docs: 'https://docs.github.com/en/copilot/how-tos/copilot-cli' },
    kimi: { label: 'Kimi', command: 'kimi', docs: 'https://moonshotai.github.io/kimi-cli/' },
    grok: { label: 'Grok Build', command: 'grok', docs: 'https://docs.x.ai/' },
    opencode: { label: 'OpenCode', command: 'opencode', docs: 'https://opencode.ai/docs/' },
    pi: { label: 'Pi', command: 'pi', docs: 'https://github.com/badlogic/pi-mono' },
    agy: { label: 'Antigravity', command: 'agy', docs: 'https://antigravity.google/' },
};
function readJson(file, fallback) {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, file);
}
function validateConfig(input, options = {}) {
    const pruneMissing = options.pruneMissing === true;
    const pruned = options.pruned;
    if (!input || typeof input !== 'object' || !Array.isArray(input.projects)) throw new Error('项目配置无效');
    const resolveDirs = (list, errorMessage) => {
        const byKey = new Map();
        for (const p of list ?? []) {
            if (typeof p !== 'string' || !path.isAbsolute(p)) {
                if (pruneMissing) { pruned?.push(String(p)); continue; }
                throw new Error(errorMessage);
            }
            try {
                if (!fs.statSync(p).isDirectory()) throw new Error(errorMessage);
                let real = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p);
                if (process.platform === 'win32' && /^[a-z]:\\/.test(real)) real = real[0].toUpperCase() + real.slice(1);
                const key = process.platform === 'win32' ? real.toLowerCase() : real;
                if (!byKey.has(key)) byKey.set(key, real);
            } catch {
                if (pruneMissing) { pruned?.push(p); continue; }
                throw new Error(errorMessage);
            }
        }
        return Array.from(byKey.values());
    };
    const normalizePathList = list => {
        const byKey = new Map();
        for (const p of Array.isArray(list) ? list : []) {
            if (typeof p !== 'string' || !p.trim() || !path.isAbsolute(p.trim())) continue;
            let value = p.trim();
            try {
                if (fs.existsSync(value) && fs.statSync(value).isDirectory()) {
                    value = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(value) : fs.realpathSync(value);
                }
            } catch { /* keep normalized string so hidden entries survive temporarily unmounted paths */ }
            if (process.platform === 'win32') {
                value = value.replaceAll('/', '\\');
                if (/^[a-z]:\\/.test(value)) value = value[0].toUpperCase() + value.slice(1);
                if (!/^[A-Z]:\\$/.test(value)) value = value.replace(/\\+$/, '');
            } else if (value !== '/') {
                value = value.replace(/\/+$/, '');
            }
            const key = process.platform === 'win32' ? value.toLowerCase() : value;
            if (!byKey.has(key)) byKey.set(key, value);
        }
        return Array.from(byKey.values());
    };
    const projects = resolveDirs(input.projects, '请选择存在的项目目录');
    const agents = {};
    const workspaceRoots = resolveDirs(input.workspaceRoots ?? projects, '请选择存在的开放目录');
    const hiddenWorkspaces = normalizePathList(input.hiddenWorkspaces);
    const manualWorkspaces = resolveDirs(input.manualWorkspaces ?? [], '请选择存在的手动目录');
    for (const [id, value] of Object.entries(input.agents ?? {})) {
        if (!AGENTS[id] || !value || typeof value !== 'object') {
            if (pruneMissing) { pruned?.push(`agent:${id}`); continue; }
            throw new Error('Agent 配置无效');
        }
        let executable = String(value.executable ?? '').trim();
        if (executable) {
            let validExec = false;
            try { validExec = path.isAbsolute(executable) && fs.statSync(executable).isFile(); } catch { validExec = false; }
            if (!validExec) {
                if (pruneMissing) { pruned?.push(`${id}:${executable}`); executable = ''; }
                else throw new Error(`${AGENTS[id].label} 程序不存在`);
            }
        }
        const args = value.args ?? [];
        if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new Error('参数应为字符串数组');
        let entrypoint = value.entrypoint;
        if (entrypoint !== undefined) {
            let validEntry = false;
            try { validEntry = id === 'pi' && typeof entrypoint === 'string' && path.isAbsolute(entrypoint) && fs.statSync(entrypoint).isFile(); } catch { validEntry = false; }
            if (!validEntry) {
                if (pruneMissing) { pruned?.push(`${id}:${entrypoint}`); entrypoint = undefined; }
                else throw new Error('Pi CLI 入口必须是存在的绝对文件路径');
            }
        }
        if (executable || args.length || entrypoint) {
            agents[id] = { executable, args, ...(entrypoint ? { launchKind: 'node-entry', entrypoint } : {}) };
        }
    }
    const publicUrl = String(input.publicUrl ?? '').trim().replace(/\/$/, '');
    if (publicUrl) {
        const url = new URL(publicUrl);
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('请输入无路径的 HTTPS Hub 地址');
    }
    const rawIngressMode = typeof input.ingressMode === 'string' ? input.ingressMode.trim() : '';
    const allowedModes = new Set(['auto', 'cloudflared', 'custom']);
    let ingressMode = allowedModes.has(rawIngressMode)
        ? rawIngressMode
        : (publicUrl ? 'custom' : 'auto');
    if (rawIngressMode && !allowedModes.has(rawIngressMode)) {
        if (pruneMissing) { pruned?.push(`ingressMode:${rawIngressMode}`); ingressMode = publicUrl ? 'custom' : 'auto'; }
        else throw new Error('网络接入模式无效');
    }
    let cloudflaredBin = String(input.cloudflaredBin ?? '').trim();
    if (cloudflaredBin) {
        let validBin = false;
        try { validBin = path.isAbsolute(cloudflaredBin) && fs.statSync(cloudflaredBin).isFile(); } catch { validBin = false; }
        if (!validBin) {
            if (pruneMissing) { pruned?.push(`cloudflared:${cloudflaredBin}`); cloudflaredBin = ''; }
            else throw new Error('cloudflared 可执行文件不存在');
        }
    }
    const cloudflaredToken = String(input.cloudflaredToken ?? '').trim();
    if (cloudflaredToken && /[\r\n\0]/.test(cloudflaredToken)) throw new Error('Cloudflare Tunnel Token 格式无效');
    return {
        projects,
        workspaceRoots,
        hiddenWorkspaces,
        manualWorkspaces,
        projectMigrationComplete: input.projectMigrationComplete === true,
        agents,
        relay: input.relay !== false,
        relayForceTcp: input.relayForceTcp !== false,
        lanEnabled: input.lanEnabled !== false,
        allowOverlayVpn: input.allowOverlayVpn === true,
        ingressMode,
        cloudflaredBin,
        cloudflaredToken,
        publicUrl,
        startOnLogin: input.startOnLogin === true,
        preventSleep: input.preventSleep !== false,
        closeToTray: input.closeToTray !== false,
        desktopNotifications: input.desktopNotifications !== false,
        allowRemoteAgyBridgeRelaunch: input.allowRemoteAgyBridgeRelaunch !== false,
        trayHintShown: input.trayHintShown === true,
        theme: input.theme === 'dark' ? 'dark' : 'light'
    };
}
function loadConfig(home, pruned = null) {
    const file = path.join(home, 'desktop.json');
    const value = readJson(file, null);
    if (!value) return {
        projects: [],
        workspaceRoots: [],
        hiddenWorkspaces: [],
        manualWorkspaces: [],
        projectMigrationComplete: false,
        agents: {},
        relay: true,
        relayForceTcp: true,
        lanEnabled: true,
        allowOverlayVpn: false,
        ingressMode: 'auto',
        cloudflaredBin: '',
        cloudflaredToken: '',
        publicUrl: '',
        startOnLogin: false,
        preventSleep: true,
        closeToTray: true,
        desktopNotifications: true,
        allowRemoteAgyBridgeRelaunch: true,
        trayHintShown: false,
        theme: 'light'
    };
    const removed = Array.isArray(pruned) ? pruned : [];
    const config = validateConfig(value, { pruneMissing: true, pruned: removed });
    // Sync external hub/settings.json publicUrl so desktop never spawns redundant tunwg.exe
    // alongside an existing cloudflared fixed domain (#27, #52).
    if (!config.publicUrl) {
        const hubSettings = readJson(path.join(home, 'hub', 'settings.json'), null);
        const hubPublicUrl = String(hubSettings?.publicUrl || '').trim().replace(/\/$/, '');
        if (/^https:\/\//i.test(hubPublicUrl)) {
            config.publicUrl = hubPublicUrl;
            config.ingressMode = 'custom';
            config.relay = false;
        }
    }
    if (removed.length) {
        try { writeJson(file, config); } catch { /* non-fatal if home is read-only */ }
    }
    return config;
}
function ensureToken(home) {
    const file = path.join(home, 'hub', 'settings.json');
    const settings = readJson(file, {});
    if (!settings.cliApiToken) writeJson(file, { ...settings, cliApiToken: randomBytes(32).toString('hex') });
    return readJson(file, {}).cliApiToken;
}
function buildEnvironment(home, config, token, port, inherited = process.env) {
    const env = { ...inherited };
    // Desktop owns its backend identity; inherited terminal overrides must not
    // accidentally attach it to a test hub, another user's runner or a yolo policy.
    for (const key of Object.keys(env)) {
        if (/^(HAPI_|CLI_API_TOKEN$|DSH_HOME$|DSH_PERMISSION_MODE$|COPILOT_CLI_PATH$)/.test(key)) delete env[key];
    }
    const listenHost = config.lanEnabled !== false ? '0.0.0.0' : '127.0.0.1';
    const userDshHome = path.join(os.homedir(), '.dsh');
    const resolvedDshHome = fs.existsSync(userDshHome) ? userDshHome : path.join(home, 'dsh');
    Object.assign(env, { HAPI_HOME: path.join(home, 'hub'), HAPI_API_URL: `http://127.0.0.1:${port}`,
        HAPI_LISTEN_HOST: listenHost, HAPI_LISTEN_PORT: String(port), CLI_API_TOKEN: token,
        HAPI_ANDROID_PUSH: 'off',
        HAPI_WORKSPACE_ACCESS: 'scoped',
        DSH_HOME: resolvedDshHome, NO_PROXY: 'localhost,127.0.0.1,::1' });
    if (config.publicUrl && (config.ingressMode === 'custom' || !config.ingressMode)) env.HAPI_PUBLIC_URL = config.publicUrl;
    if (config.relayForceTcp !== false) env.HAPI_RELAY_FORCE_TCP = '1';
    const directories = [];
    for (const [id, agent] of Object.entries(config.agents)) {
        if (!agent.executable) continue;
        env[AGENTS[id].variable ?? `HAPI_${id.toUpperCase()}_PATH`] = agent.executable;
        directories.push(path.dirname(agent.executable));
        if (id === 'dsh') env.HAPI_DSH_ACP_ARGS_JSON = JSON.stringify(agent.args.length ? agent.args : ['--profile', 'acp']);
        if (id === 'pi') {
            env.HAPI_PI_LAUNCH_JSON = JSON.stringify(agent.entrypoint
                ? { kind: 'node-entry', executable: agent.executable, entrypoint: agent.entrypoint, args: agent.args }
                : { kind: 'executable', executable: agent.executable, args: agent.args });
            if (agent.entrypoint) {
                const packageRoot = path.resolve(path.dirname(agent.entrypoint), '../..');
                const manifest = readJson(path.join(packageRoot, 'package.json'), {});
                if (manifest.name === '@earendil-works/pi-coding-agent' && manifest.version === '1.4.0') {
                    env.HAPI_PI_NODE_PATH = agent.executable;
                    env.HAPI_PI_SDK_ENTRY = path.join(packageRoot, 'dist', 'index.js');
                }
            }
        }
    }
    env.PATH = [...directories, inherited.PATH ?? ''].join(path.delimiter);
    // Link the existing protected DSH credential store only when using an isolated DSH_HOME.
    const credentials = path.join(userDshHome, '.credentials.yaml');
    if (resolvedDshHome !== userDshHome && fs.existsSync(credentials) && !config.agents.dsh?.args?.length) {
        const patch = path.join(home, 'dsh-credentials.yml');
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(patch, `- id: credentials\n  config:\n    path: ${JSON.stringify(credentials.replaceAll('\\', '/'))}\n    watch: false\n`, { mode: 0o600 });
        env.HAPI_DSH_ACP_ARGS_JSON = JSON.stringify(['--profile', 'acp', '--patch', patch]);
    }
    return env;
}
module.exports = { AGENTS, readJson, writeJson, validateConfig, loadConfig, ensureToken, buildEnvironment };

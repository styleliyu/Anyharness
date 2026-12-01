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
function validateConfig(input) {
    if (!input || typeof input !== 'object' || !Array.isArray(input.projects)) throw new Error('项目配置无效');
    const projects = [...new Set(input.projects.map(p => {
        if (typeof p !== 'string' || !path.isAbsolute(p) || !fs.statSync(p).isDirectory()) throw new Error('请选择存在的项目目录');
        return fs.realpathSync(p);
    }))];
    const agents = {};
    const workspaceRoots = [...new Set((input.workspaceRoots ?? projects).map(p => {
        if (typeof p !== 'string' || !path.isAbsolute(p) || !fs.statSync(p).isDirectory()) throw new Error('请选择存在的开放目录');
        return fs.realpathSync(p);
    }))];
    for (const [id, value] of Object.entries(input.agents ?? {})) {
        if (!AGENTS[id] || !value || typeof value !== 'object') throw new Error('Agent 配置无效');
        const executable = String(value.executable ?? '').trim();
        if (executable && (!path.isAbsolute(executable) || !fs.statSync(executable).isFile())) throw new Error(`${AGENTS[id].label} 程序不存在`);
        const args = value.args ?? [];
        if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new Error('参数应为字符串数组');
        const entrypoint = value.entrypoint;
        if (entrypoint !== undefined && (id !== 'pi' || typeof entrypoint !== 'string' || !path.isAbsolute(entrypoint) || !fs.statSync(entrypoint).isFile())) throw new Error('Pi CLI 入口必须是存在的绝对文件路径');
        agents[id] = { executable, args, ...(entrypoint ? { launchKind: 'node-entry', entrypoint } : {}) };
    }
    const publicUrl = String(input.publicUrl ?? '').trim().replace(/\/$/, '');
    if (publicUrl) {
        const url = new URL(publicUrl);
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('请输入无路径的 HTTPS Hub 地址');
    }
    return { projects, workspaceRoots, projectMigrationComplete: input.projectMigrationComplete === true, agents, relay: input.relay !== false, relayForceTcp: input.relayForceTcp !== false, publicUrl, startOnLogin: input.startOnLogin === true };
}
function loadConfig(home) {
    const file = path.join(home, 'desktop.json');
    const value = readJson(file, null);
    return value ? validateConfig(value) : { projects: [], workspaceRoots: [], projectMigrationComplete: false, agents: {}, relay: true, relayForceTcp: true, publicUrl: '', startOnLogin: false };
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
    Object.assign(env, { HAPI_HOME: path.join(home, 'hub'), HAPI_API_URL: `http://127.0.0.1:${port}`,
        HAPI_LISTEN_HOST: '127.0.0.1', HAPI_LISTEN_PORT: String(port), CLI_API_TOKEN: token,
        HAPI_ANDROID_PUSH: 'off', HAPI_IOS_PUSH: 'off', TELEGRAM_NOTIFICATION: 'false', SERVERCHAN_NOTIFICATION: 'false',
        HAPI_WORKSPACE_ACCESS: 'scoped',
        DSH_HOME: path.join(home, 'dsh'), NO_PROXY: 'localhost,127.0.0.1,::1' });
    if (config.publicUrl) env.HAPI_PUBLIC_URL = config.publicUrl;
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
    // Link the existing protected DSH credential store; never copy its contents.
    const credentials = path.join(os.homedir(), '.dsh', '.credentials.yaml');
    if (fs.existsSync(credentials) && !config.agents.dsh?.args?.length) {
        const patch = path.join(home, 'dsh-credentials.yml');
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(patch, `- id: credentials\n  config:\n    path: ${JSON.stringify(credentials.replaceAll('\\', '/'))}\n    watch: false\n`, { mode: 0o600 });
        env.HAPI_DSH_ACP_ARGS_JSON = JSON.stringify(['--profile', 'acp', '--patch', patch]);
    }
    return env;
}
module.exports = { AGENTS, readJson, writeJson, validateConfig, loadConfig, ensureToken, buildEnvironment };

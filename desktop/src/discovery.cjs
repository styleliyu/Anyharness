const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { AGENTS } = require('./config.cjs');

const PRIMARY_AGENTS = new Set(['agy', 'codex', 'dsh']);

function isFile(file) { try { return fs.statSync(file).isFile(); } catch { return false; } }
function installedLocations(platform = process.platform) {
    if (platform !== 'win32') return [];
    try {
        // Read installation metadata only; never enumerate credentials or agent homes.
        const script = "$ErrorActionPreference='SilentlyContinue'; @(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -match 'DeepSeek|Harness|Cursor|Claude|Codex|OpenCode|Antigravity|Copilot|Kimi' -and $_.InstallLocation } | Select-Object DisplayName,InstallLocation) | ConvertTo-Json -Compress";
        const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] });
        const locations = JSON.parse(result || '[]');
        return Array.isArray(locations) ? locations : locations ? [locations] : [];
    } catch { return []; }
}
function discoverAgents(config, options = {}) {
    const platform = options.platform ?? process.platform;
    const isWindows = platform === 'win32';
    const exts = isWindows ? ['.exe', '.cmd', '.bat'] : [''];
    const env = options.env ?? process.env;
    const home = options.home ?? os.homedir();
    const locations = options.locations ?? installedLocations(platform);
    const checkFile = options.isFile ?? isFile;
    const roots = [...new Set([
        ...(env.PATH ?? '').split(isWindows ? ';' : path.delimiter),
        env.APPDATA && path.join(env.APPDATA, 'npm'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
        path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.cargo', 'bin'),
        path.join(home, 'scoop', 'shims'), env.NPM_CONFIG_PREFIX,
    ].filter(Boolean))];
    return Object.entries(AGENTS).map(([id, spec]) => {
        const candidates = [];
        const add = (file, source) => { if (file && checkFile(file) && !candidates.some(row => row.executable.toLowerCase() === file.toLowerCase())) candidates.push({ executable: file, source }); };
        const addInDirs = (dirs, source) => {
            for (const dir of dirs.filter(Boolean)) {
                for (const ext of exts) add(path.join(dir, spec.command + ext), source);
            }
        };
        const configured = config.agents[id]?.executable;
        // Windows npm installs also contain extensionless POSIX shims. Prefer a runnable sibling.
        if (configured) {
            if (isWindows && !path.extname(configured)) for (const ext of exts) add(configured + ext, '已保存配置');
            add(configured, '已保存配置');
        }
        addInDirs(roots, 'PATH / 常用程序目录');
        const names = { dsh: /DeepSeek|Harness/i, cursor: /Cursor/i, claude: /Claude/i, codex: /Codex/i, opencode: /OpenCode/i, agy: /Antigravity/i };
        for (const entry of locations) {
            if (!names[id]?.test(entry.DisplayName)) continue;
            for (const sub of ['', 'bin', 'cli/bin', 'resources/cli/bin', 'resources/runtime/cli/bin', 'resources/app/bin']) {
                for (const ext of exts) add(path.join(entry.InstallLocation, sub, spec.command + ext), 'Windows 安装记录');
            }
        }
        if (id === 'agy') {
            addInDirs([
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin'),
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'resources', 'app', 'bin'),
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Antigravity', 'bin'),
                env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Antigravity', 'bin'),
                env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Antigravity', 'resources', 'app', 'bin'),
                path.join(home, '.antigravity', 'bin'),
                path.join(home, '.gemini', 'antigravity', 'bin'),
            ], 'Antigravity 常见安装目录');
        }
        if (id === 'dsh') {
            add('D:\\DLH\\resources\\runtime\\cli\\bin\\dsh.cmd', '本机 DeepSeek Harness');
            addInDirs([
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'DeepSeek-Harness', 'resources', 'runtime', 'cli', 'bin'),
                env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
                path.join(home, '.dsh', 'bin'),
            ], 'DeepSeek Harness 常见安装目录');
        }
        if (id === 'codex') {
            addInDirs([
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI Codex', 'bin'),
                env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI Codex', 'resources', 'app', 'bin'),
                path.join(home, '.codex', 'bin'),
            ], 'Codex 常见安装目录');
        }
        if (id === 'cursor' && env.LOCALAPPDATA) add(path.join(env.LOCALAPPDATA, 'cursor-agent', 'agent.cmd'), 'Cursor CLI');
        const selected = candidates[0];
        return { id, ...spec, primary: PRIMARY_AGENTS.has(id), executable: selected?.executable ?? configured ?? '', found: Boolean(selected), source: selected?.source ?? '', candidates,
            authentication: '未检查登录；创建任务时由 Agent 验证', adapter: '内置适配器' };
    });
}
module.exports = { discoverAgents, PRIMARY_AGENTS };

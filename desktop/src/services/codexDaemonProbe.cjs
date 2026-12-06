const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

function normalizeWinPath(rawPath) {
    return String(rawPath || '')
        .trim()
        .replace(/^\\\\\?\\/, '')
        .replaceAll('/', '\\')
        .replace(/\\+$/, '')
        .toLowerCase();
}

function isSameOrWithin(target, root) {
    const a = normalizeWinPath(target);
    const b = normalizeWinPath(root);
    if (!a || !b) return false;
    return a === b || a.startsWith(`${b}\\`);
}

/**
 * RL-6: Strictly READ-ONLY check of registered workspace roots in `~/.codex/.codex-global-state.json`.
 */
function readCodexRegisteredWorkspaces(options = {}) {
    const codexHome = options.codexHome || process.env.CODEX_HOME?.trim() || path.join(options.homeDir || os.homedir(), '.codex');
    const stateFile = path.join(codexHome, '.codex-global-state.json');
    if (!fs.existsSync(stateFile)) {
        return { stateFileExists: false, roots: [] };
    }
    const roots = new Set();
    try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
            for (const [key, value] of Object.entries(parsed)) {
                if (
                    key === 'electron-saved-workspace-roots'
                    || key === 'active-workspace-roots'
                    || key.startsWith('electron-owner-value:electron-saved-workspace-roots:')
                    || key.startsWith('electron-owner-value:active-workspace-roots:')
                ) {
                    if (Array.isArray(value)) {
                        for (const item of value) {
                            if (typeof item === 'string' && item.trim()) roots.add(item.trim());
                        }
                    }
                } else if (key === 'local-projects' && value && typeof value === 'object') {
                    for (const proj of Object.values(value)) {
                        if (proj && typeof proj === 'object') {
                            for (const field of ['path', 'rootPath', 'cwd', 'workspaceRoot']) {
                                if (typeof proj[field] === 'string' && proj[field].trim()) {
                                    roots.add(proj[field].trim());
                                }
                            }
                        }
                    }
                }
            }
        }
    } catch { /* ignore unreadable state */ }
    return { stateFileExists: true, roots: Array.from(roots) };
}

function discoverWindowsCodexBinary(env = process.env) {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const windowsApps = path.join(programFiles, 'WindowsApps');
    try {
        const entries = fs.readdirSync(windowsApps)
            .filter(name => /^OpenAI\.Codex_/i.test(name))
            .sort()
            .reverse();
        for (const entry of entries) {
            const candidate = path.join(windowsApps, entry, 'app', 'resources', 'codex.exe');
            if (fs.existsSync(candidate)) return candidate;
        }
    } catch { /* ignore */ }
    const localAppData = env.LOCALAPPDATA;
    if (localAppData) {
        for (const rel of [
            ['Programs', 'OpenAI Codex', 'resources', 'codex.exe'],
            ['Programs', 'OpenAI', 'Codex', 'resources', 'codex.exe'],
            ['Programs', 'Codex', 'resources', 'codex.exe']
        ]) {
            const p = path.join(localAppData, ...rel);
            if (fs.existsSync(p)) return p;
        }
    }
    return 'codex';
}

function probeCodexDaemonStatus(options = {}) {
    const command = options.command || discoverWindowsCodexBinary();
    const openWorkspaces = Array.isArray(options.openWorkspaces) ? options.openWorkspaces : [];
    const wsInfo = readCodexRegisteredWorkspaces(options);
    const unregisteredWorkspaces = openWorkspaces.filter(
        ws => ws && !wsInfo.roots.some(root => isSameOrWithin(ws, root))
    );

    return new Promise(resolve => {
        const start = Date.now();
        execFile(command, ['app-server', 'daemon', 'version'], {
            encoding: 'utf8',
            timeout: 500,
            windowsHide: true
        }, (error, stdout) => {
            const latencyMs = Date.now() - start;
            let daemonRunning = false;
            let versionMatched = false;
            let cliVersion = null;
            let daemonVersion = null;

            if (!error && stdout) {
                const line = String(stdout).trim().split(/\r?\n/).find(Boolean);
                if (line && line.startsWith('{')) {
                    try {
                        const parsed = JSON.parse(line);
                        cliVersion = parsed.cli_version || parsed.cliVersion || parsed.local_version || null;
                        daemonVersion = parsed.daemon_version || parsed.daemonVersion || parsed.server_version || parsed.app_server_version || null;
                        daemonRunning = typeof parsed.running === 'boolean' ? parsed.running : Boolean(daemonVersion);
                        versionMatched = Boolean(daemonRunning && cliVersion && daemonVersion && cliVersion === daemonVersion);
                    } catch { /* ignore */ }
                }
            }

            resolve({
                command,
                daemonRunning,
                versionMatched,
                cliVersion,
                daemonVersion,
                latencyMs,
                stateFileExists: wsInfo.stateFileExists,
                registeredCount: wsInfo.roots.length,
                unregisteredWorkspaces,
                hint: unregisteredWorkspaces.length > 0
                    ? `有 ${unregisteredWorkspaces.length} 个开放目录尚未在 Codex Desktop 中登记；手机端仍可正常使用，如需在 Codex 桌面侧栏查看请在桌面端打开对应目录。`
                    : ''
            });
        });
    });
}

module.exports = {
    readCodexRegisteredWorkspaces,
    discoverWindowsCodexBinary,
    probeCodexDaemonStatus
};

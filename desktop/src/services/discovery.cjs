const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { AGENTS } = require('../config.cjs');

const execFileAsync = promisify(execFile);
const PRIMARY_AGENTS = new Set(['agy', 'codex', 'dsh']);
const CACHE_TTL_MS = 5 * 60 * 1000;

const UNINSTALL_SCRIPT = "$ErrorActionPreference='SilentlyContinue'; @(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -match 'DeepSeek|Harness|Cursor|Claude|Codex|OpenCode|Antigravity|Copilot|Kimi' -and ($_.InstallLocation -or $_.DisplayIcon -or $_.UninstallString) } | Select-Object DisplayName,DisplayVersion,InstallLocation,DisplayIcon,UninstallString) | ConvertTo-Json -Compress";

let locationsCache = { ts: 0, platform: '', data: null };
let locationsInFlight = null;
const whereCache = new Map();
const whereInFlight = new Map();

function clearDiscoveryCache() {
    locationsCache = { ts: 0, platform: '', data: null };
    locationsInFlight = null;
    whereCache.clear();
    whereInFlight.clear();
}

function isFile(file) { try { return fs.statSync(file).isFile(); } catch { return false; } }
function pathExists(target) { try { return fs.existsSync(target); } catch { return false; } }

function extractDirFromExecutableHint(rawValue) {
    if (typeof rawValue !== 'string') return '';
    let value = rawValue.trim();
    if (!value) return '';
    // Strip DisplayIcon index suffix (e.g. "C:\...\App.exe,0")
    value = value.replace(/,-?\d+\s*$/, '').trim();
    if (value.startsWith('"')) {
        const endQuote = value.indexOf('"', 1);
        value = endQuote > 1 ? value.slice(1, endQuote) : value.replace(/^"+|"+$/g, '');
    } else {
        const exeMatch = value.match(/^(.+?\.(?:exe|cmd|bat))(?:\s|$)/i);
        if (exeMatch) value = exeMatch[1];
    }
    if (!value) return '';
    try {
        return path.dirname(value);
    } catch {
        return '';
    }
}

function parseInstalledLocationsOutput(result) {
    const raw = JSON.parse(result || '[]');
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return list.map(entry => {
        const installDir = (entry.InstallLocation && String(entry.InstallLocation).trim())
            || extractDirFromExecutableHint(entry.DisplayIcon)
            || extractDirFromExecutableHint(entry.UninstallString);
        return {
            DisplayName: String(entry.DisplayName ?? ''),
            DisplayVersion: String(entry.DisplayVersion ?? ''),
            InstallLocation: installDir
        };
    }).filter(entry => entry.InstallLocation);
}

function installedLocations(platform = process.platform, force = false) {
    if (platform !== 'win32') return [];
    const now = Date.now();
    if (!force && locationsCache.data && locationsCache.platform === platform && now - locationsCache.ts < CACHE_TTL_MS) {
        return locationsCache.data;
    }
    try {
        // Read installation metadata only; never enumerate credentials or agent homes (RL-2).
        const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', UNINSTALL_SCRIPT], {
            windowsHide: true,
            encoding: 'utf8',
            timeout: 8000,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const parsed = parseInstalledLocationsOutput(result);
        locationsCache = { ts: Date.now(), platform, data: parsed };
        return parsed;
    } catch {
        return locationsCache.data && locationsCache.platform === platform ? locationsCache.data : [];
    }
}

async function installedLocationsAsync(platform = process.platform, force = false) {
    if (platform !== 'win32') return [];
    const now = Date.now();
    if (!force && locationsCache.data && locationsCache.platform === platform && now - locationsCache.ts < CACHE_TTL_MS) {
        return locationsCache.data;
    }
    if (!force && locationsInFlight) return locationsInFlight;
    const job = (async () => {
        try {
            const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', UNINSTALL_SCRIPT], {
                windowsHide: true,
                encoding: 'utf8',
                timeout: 8000
            });
            const parsed = parseInstalledLocationsOutput(stdout);
            locationsCache = { ts: Date.now(), platform, data: parsed };
            return parsed;
        } catch {
            return locationsCache.data && locationsCache.platform === platform ? locationsCache.data : [];
        } finally {
            if (locationsInFlight === job) locationsInFlight = null;
        }
    })();
    locationsInFlight = job;
    return job;
}

function resolveWhereWindows(command, platform = process.platform, force = false) {
    if (platform !== 'win32' || !command) return [];
    const key = `${platform}:${command.toLowerCase()}`;
    const cached = whereCache.get(key);
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.data;
    try {
        const output = execFileSync('where.exe', [command], {
            windowsHide: true,
            encoding: 'utf8',
            timeout: 3000,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        whereCache.set(key, { ts: Date.now(), data: lines });
        return lines;
    } catch {
        whereCache.set(key, { ts: Date.now(), data: [] });
        return [];
    }
}

async function resolveWhereWindowsAsync(command, platform = process.platform, force = false) {
    if (platform !== 'win32' || !command) return [];
    const key = `${platform}:${command.toLowerCase()}`;
    const cached = whereCache.get(key);
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.data;
    if (!force && whereInFlight.has(key)) return whereInFlight.get(key);
    const job = (async () => {
        try {
            const { stdout } = await execFileAsync('where.exe', [command], {
                windowsHide: true,
                encoding: 'utf8',
                timeout: 3000
            });
            const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            whereCache.set(key, { ts: Date.now(), data: lines });
            return lines;
        } catch {
            whereCache.set(key, { ts: Date.now(), data: [] });
            return [];
        } finally {
            if (whereInFlight.get(key) === job) whereInFlight.delete(key);
        }
    })();
    whereInFlight.set(key, job);
    return job;
}

function getAgentHomeDir(id, home, env) {
    switch (id) {
        case 'agy': return path.join(home, '.gemini', 'antigravity');
        case 'codex': return (env.CODEX_HOME && env.CODEX_HOME.trim()) || path.join(home, '.codex');
        case 'dsh': return path.join(home, '.dsh');
        case 'claude': return path.join(home, '.claude');
        case 'cursor': return path.join(home, '.cursor');
        case 'opencode': return path.join(home, '.local', 'share', 'opencode');
        case 'pi': return path.join(home, '.pi', 'agent');
        default: return '';
    }
}

function checkCredentialsReady(id, home, homeDir, exists) {
    // Strictly existence checks only — NEVER read or emit secret values (RL-2).
    switch (id) {
        case 'agy':
            return exists(path.join(homeDir, 'installation_id'))
                || exists(path.join(homeDir, 'conversation_summaries.db'))
                || exists(path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'))
                || exists(path.join(home, '.gemini', 'oauth_creds.json'));
        case 'codex':
            return exists(path.join(homeDir, 'auth.json'))
                || exists(path.join(homeDir, 'config.toml'));
        case 'dsh':
            return exists(path.join(homeDir, '.credentials.yaml'));
        case 'claude':
            return exists(path.join(homeDir, '.credentials.json'))
                || exists(path.join(home, '.claude.json'));
        default:
            return homeDir ? exists(homeDir) : false;
    }
}

function detectVersionFast(id, executable, matchingLocations, readFile = fs.readFileSync, exists = pathExists) {
    try {
        if (id === 'agy' && executable) {
            const versionFile = path.join(path.dirname(executable), 'agy.version.json');
            if (exists(versionFile)) {
                const parsed = JSON.parse(readFile(versionFile, 'utf8'));
                const ver = parsed?.version || parsed?.cliVersion || parsed?.tag;
                if (typeof ver === 'string' && ver.trim()) return ver.trim();
            }
        }
        if (id === 'codex' && executable) {
            const pkgPath = path.join(path.dirname(executable), 'node_modules', '@openai', 'codex', 'package.json');
            if (exists(pkgPath)) {
                const parsed = JSON.parse(readFile(pkgPath, 'utf8'));
                if (typeof parsed?.version === 'string' && parsed.version.trim()) return parsed.version.trim();
            }
        }
        for (const loc of matchingLocations) {
            if (loc.DisplayVersion && loc.DisplayVersion.trim()) return loc.DisplayVersion.trim();
        }
    } catch {
        // Non-fatal; version stays empty when metadata file is absent
    }
    return '';
}

function collectFastCandidates(id, spec, config, ctx) {
    const { isWindows, exts, env, home, locations, names, roots, checkFile } = ctx;
    const candidates = [];
    const add = (file, source) => {
        if (file && checkFile(file) && !candidates.some(row => row.executable.toLowerCase() === file.toLowerCase())) {
            candidates.push({ executable: file, source });
        }
    };
    const addInDirs = (dirs, source) => {
        for (const dir of dirs.filter(Boolean)) {
            for (const ext of exts) add(path.join(dir, spec.command + ext), source);
        }
    };
    const configured = config.agents?.[id]?.executable;
    // Windows npm installs also contain extensionless POSIX shims. Prefer a runnable sibling.
    if (configured) {
        if (isWindows && !path.extname(configured)) for (const ext of exts) add(configured + ext, '已保存配置');
        add(configured, '已保存配置');
    }
    addInDirs(roots, 'PATH / 常用程序目录');
    const matchingLocations = locations.filter(entry => names[id]?.test(entry.DisplayName));
    for (const entry of matchingLocations) {
        for (const sub of ['', 'bin', 'cli/bin', 'resources/cli/bin', 'resources/runtime/cli/bin', 'resources/app/bin', 'resources/bin']) {
            for (const ext of exts) add(path.join(entry.InstallLocation, sub, spec.command + ext), 'Windows 安装记录');
        }
    }
    if (id === 'agy') {
        addInDirs([
            path.join(home, '.gemini', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'resources', 'app', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'antigravity', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'antigravity', 'resources', 'app', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Antigravity', 'bin'),
            env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Antigravity', 'bin'),
            env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Antigravity', 'resources', 'app', 'bin'),
            path.join(home, '.antigravity', 'bin'),
            path.join(home, '.gemini', 'antigravity', 'bin'),
        ], 'Antigravity 常见安装目录');
    }
    if (id === 'dsh') {
        addInDirs([
            env.DSH_BIN,
            env.DSH_HOME && path.join(env.DSH_HOME, 'bin'),
            env.DSH_HOME && path.join(env.DSH_HOME, 'resources', 'runtime', 'cli', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'DeepSeek-Harness', 'resources', 'runtime', 'cli', 'bin'),
            env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
            env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
            env['PROGRAMFILES(X86)'] && path.join(env['PROGRAMFILES(X86)'], 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
            path.join(home, '.dsh', 'bin'),
            path.join(home, '.deepseek-harness', 'bin'),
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
    return { candidates, matchingLocations, configured, add };
}

function finalizeAgentEntry(id, spec, collected, ctx, options) {
    const { home, env, exists } = ctx;
    const { candidates, matchingLocations, configured } = collected;
    const selected = candidates[0];
    const executable = selected?.executable ?? configured ?? '';
    const homeDir = getAgentHomeDir(id, home, env);
    const credentialsReady = checkCredentialsReady(id, home, homeDir, exists);
    const version = selected ? detectVersionFast(id, selected.executable, matchingLocations, options.readFile, exists) : '';
    return {
        id,
        ...spec,
        primary: PRIMARY_AGENTS.has(id),
        executable,
        found: Boolean(selected),
        source: selected?.source ?? '',
        version,
        homeDir,
        credentialsReady,
        candidates,
        authentication: credentialsReady ? '已检测到本机凭据文件（未读取明文）' : '未检测到凭据文件，请先在对应 CLI 完成登录',
        adapter: '内置适配器'
    };
}

function createDiscoveryContext(options, locations) {
    const platform = options.platform ?? process.platform;
    const isWindows = platform === 'win32';
    const exts = isWindows ? ['.exe', '.cmd', '.bat'] : [''];
    const env = options.env ?? process.env;
    const home = options.home ?? os.homedir();
    const checkFile = options.isFile ?? isFile;
    const exists = options.exists ?? pathExists;
    const roots = [...new Set([
        ...(env.PATH ?? '').split(isWindows ? ';' : path.delimiter),
        env.APPDATA && path.join(env.APPDATA, 'npm'),
        env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
        path.join(home, '.local', 'bin'),
        path.join(home, '.bun', 'bin'),
        path.join(home, '.cargo', 'bin'),
        path.join(home, 'scoop', 'shims'),
        env.NPM_CONFIG_PREFIX,
    ].filter(Boolean))];
    const names = {
        dsh: /DeepSeek|Harness/i,
        cursor: /Cursor/i,
        claude: /Claude/i,
        codex: /Codex/i,
        opencode: /OpenCode/i,
        agy: /Antigravity/i
    };
    return { platform, isWindows, exts, env, home, locations, names, roots, checkFile, exists };
}

function discoverAgents(config, options = {}) {
    const platform = options.platform ?? process.platform;
    const force = Boolean(options.force);
    const locations = options.locations ?? installedLocations(platform, force);
    const ctx = createDiscoveryContext(options, locations);
    const whereLookup = options.where ?? (options.env ? () => [] : (cmd => resolveWhereWindows(cmd, platform, force)));

    return Object.entries(AGENTS).map(([id, spec]) => {
        const collected = collectFastCandidates(id, spec, config, ctx);
        // Only shell out to where.exe when fast filesystem probing did not already find an executable
        if (collected.candidates.length === 0) {
            for (const located of whereLookup(spec.command)) {
                if (ctx.isWindows && !path.extname(located)) for (const ext of ctx.exts) collected.add(located + ext, '系统 PATH 解析');
                collected.add(located, '系统 PATH 解析');
            }
        }
        return finalizeAgentEntry(id, spec, collected, ctx, options);
    });
}

async function discoverAgentsAsync(config, options = {}) {
    const platform = options.platform ?? process.platform;
    const force = Boolean(options.force);
    const locations = options.locations ?? await installedLocationsAsync(platform, force);
    const ctx = createDiscoveryContext(options, locations);
    const entries = Object.entries(AGENTS).map(([id, spec]) => ({
        id,
        spec,
        collected: collectFastCandidates(id, spec, config, ctx)
    }));

    const missing = entries.filter(entry => entry.collected.candidates.length === 0);
    if (missing.length > 0 && !options.env) {
        const whereFn = options.where
            ? (cmd => Promise.resolve(options.where(cmd)))
            : (cmd => resolveWhereWindowsAsync(cmd, platform, force));
        await Promise.all(missing.map(async entry => {
            const results = await whereFn(entry.spec.command);
            for (const located of results) {
                if (ctx.isWindows && !path.extname(located)) {
                    for (const ext of ctx.exts) entry.collected.add(located + ext, '系统 PATH 解析');
                }
                entry.collected.add(located, '系统 PATH 解析');
            }
        }));
    }

    return entries.map(entry => finalizeAgentEntry(entry.id, entry.spec, entry.collected, ctx, options));
}

module.exports = { discoverAgents, discoverAgentsAsync, clearDiscoveryCache, PRIMARY_AGENTS, extractDirFromExecutableHint };

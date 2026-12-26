const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { fileURLToPath } = require('node:url');

const markers = ['.git', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'CMakeLists.txt', 'build.gradle', 'build.gradle.kts', '*.sln'];
let workspaceFileCache = new Map();
const agyDbCache = new Map();

function normalizeWorkspacePath(rawPath, platform = process.platform) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
    let candidate = rawPath.trim();
    if (candidate.startsWith('file://')) {
        try {
            candidate = fileURLToPath(candidate);
        } catch {
            try {
                const decoded = decodeURIComponent(candidate.replace(/^file:\/\/\//i, ''));
                candidate = /^[a-zA-Z]:[\\/]/.test(decoded) ? decoded.replaceAll('/', '\\') : decoded;
            } catch {
                return null;
            }
        }
    }
    if (!path.isAbsolute(candidate)) return null;
    let resolved;
    try {
        if (!fs.statSync(candidate).isDirectory()) return null;
        resolved = typeof fs.realpathSync.native === 'function'
            ? fs.realpathSync.native(candidate)
            : fs.realpathSync(candidate);
    } catch {
        return null;
    }
    if (platform === 'win32') {
        resolved = resolved.replaceAll('/', '\\');
        if (/^[a-z]:\\/.test(resolved)) resolved = resolved[0].toUpperCase() + resolved.slice(1);
        if (!/^[A-Z]:\\$/.test(resolved)) resolved = resolved.replace(/\\+$/, '');
        return { path: resolved, key: resolved.toLowerCase() };
    }
    if (resolved !== '/') resolved = resolved.replace(/\/+$/, '');
    return { path: resolved, key: resolved };
}

function workspaceKeyFor(targetPath, platform = process.platform) {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return '';
    let value = targetPath.trim();
    if (platform === 'win32') {
        value = value.replaceAll('/', '\\');
        if (!/^[a-zA-Z]:\\$/.test(value)) value = value.replace(/\\+$/, '');
        return value.toLowerCase();
    }
    return value === '/' ? '/' : value.replace(/\/+$/, '');
}

function isExcludedWorkspacePath(normalizedPath, home = os.homedir(), platform = process.platform, options = {}) {
    const key = workspaceKeyFor(normalizedPath, platform);
    if (!key) return true;
    const homeKey = workspaceKeyFor(home, platform);
    if (key === homeKey) return true;
    const excludeTemp = options.excludeTemp !== false;
    if (platform === 'win32') {
        if (/^[a-z]:\\$/i.test(key)) return true;
        if (/^[a-z]:\\(windows|program files|program files \(x86\)|programdata|recovery|\$recycle\.bin)(\\|$)/i.test(key)) return true;
        if (excludeTemp && (key.includes('\\appdata\\local\\temp\\') || key.endsWith('\\appdata\\local\\temp'))) return true;
    }
    const allowAgentConfigDirs = options.allowAgentConfigDirs === true;
    const excludedPrefixes = [
        ...(allowAgentConfigDirs ? [] : [
            path.join(home, '.codex'),
            path.join(home, '.dsh'),
            path.join(home, '.gemini'),
            path.join(home, '.claude'),
            path.join(home, '.cursor'),
            path.join(home, '.pi')
        ]),
        ...(excludeTemp ? [os.tmpdir()] : [])
    ].map(item => workspaceKeyFor(item, platform)).filter(Boolean);
    for (const prefix of excludedPrefixes) {
        if (key === prefix || key.startsWith(prefix + (platform === 'win32' ? '\\' : '/'))) {
            return true;
        }
    }
    return false;
}

function scanProjects(parent) {
    if (typeof parent !== 'string' || !path.isAbsolute(parent) || !fs.statSync(parent).isDirectory()) throw new Error('请选择存在的父目录');
    const result = [];
    const inspect = directory => {
        const names = fs.readdirSync(directory);
        const detected = markers.filter(marker => marker === '*.sln' ? names.some(name => name.endsWith('.sln')) : names.includes(marker));
        if (detected.length) {
            const norm = normalizeWorkspacePath(directory);
            const resolved = norm ? norm.path : fs.realpathSync(directory);
            result.push({ path: resolved, name: path.basename(resolved), markers: detected });
        }
    };
    inspect(parent);
    // Only the chosen directory and immediate children. No links, recursive disk scan or implicit sharing.
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || ['node_modules', 'vendor', 'build', 'dist'].includes(entry.name)) continue;
        try { inspect(path.join(parent, entry.name)); } catch (error) { if (!['EACCES', 'EPERM'].includes(error.code)) throw error; }
    }
    return result;
}

function fingerprint({ dev, ino, mtimeMs, ctimeMs, size }) {
    return `${dev}:${ino}:${mtimeMs}:${ctimeMs}:${size}`;
}

function readWorkspaceFile(next, file, project, stat) {
    try {
        const stamp = fingerprint(stat ?? fs.statSync(file));
        let entry = next.get(file) ?? workspaceFileCache.get(file);
        if (entry?.stamp !== stamp) {
            const value = project(file);
            if (value === null || fingerprint(fs.statSync(file)) !== stamp) return null;
            entry = { stamp, value };
        }
        next.set(file, entry);
        return entry.value;
    } catch {
        return null;
    }
}

function collectRecentFiles(root, ext, limit = 120) {
    const collected = [];
    const walk = dir => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && full.toLowerCase().endsWith(ext)) {
                try {
                    const { dev, ino, mtimeMs, ctimeMs, size } = fs.statSync(full);
                    collected.push({ file: full, dev, ino, mtimeMs, ctimeMs, size });
                } catch { /* ignore */ }
            }
        }
    };
    walk(root);
    return collected.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

function readCodexCwdFromHeader(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.alloc(32 * 1024);
        const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
        const lines = buf.subarray(0, bytes).toString('utf8').split(/\r?\n/).slice(0, 60);
        for (const line of lines) {
            if (!line.trim()) continue;
            try {
                const record = JSON.parse(line);
                if (record?.type === 'session_meta' && typeof record?.payload?.cwd === 'string' && record.payload.cwd.trim()) {
                    return record.payload.cwd.trim();
                }
            } catch { /* ignore partial line */ }
        }
        return null;
    } finally {
        fs.closeSync(fd);
    }
}

function extractCodexWorkspaces(codexHome, next) {
    const sessionsRoot = path.join(codexHome, 'sessions');
    if (!fs.existsSync(sessionsRoot)) return [];
    const results = [];
    for (const item of collectRecentFiles(sessionsRoot, '.jsonl', 120)) {
        const cwd = readWorkspaceFile(next, item.file, readCodexCwdFromHeader, item);
        if (cwd) results.push({ path: cwd, source: 'codex', lastActiveAt: item.mtimeMs });
    }
    return results;
}

function readDshRows(file, kind) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const table = kind === 'shard' ? [data] : data?.tables?.[kind];
    if (!table || typeof table !== 'object') return [];
    const explicitWorkspace = kind === 'workspaces';
    const rows = new Map();
    for (const entry of Object.values(table)) {
        const raw = explicitWorkspace ? entry?.path : entry?.identity?.cwd || (kind === 'shard' && entry?.cwd);
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const cwd = raw.trim();
        const lastActiveAt = explicitWorkspace
            ? Date.parse(entry.updatedAt || entry.createdAt || '') || 0
            : Math.max(Number(entry?.rows?.sessionListMetadata?.val?.lastPromptAt) || 0, Number(entry?.identity?.createdAt) || 0);
        const existing = rows.get(cwd);
        if (!existing || lastActiveAt > existing.lastActiveAt) {
            rows.set(cwd, { path: cwd, source: 'dsh', lastActiveAt, explicitWorkspace });
        }
    }
    return Array.from(rows.values());
}

function extractDshWorkspaces(dshHomes, next) {
    const results = [];
    function append(file, kind) {
        const rows = readWorkspaceFile(next, file, path => readDshRows(path, kind));
        if (rows) for (const row of rows) results.push(row);
    }
    for (const dshHome of dshHomes) {
        append(path.join(dshHome, 'storages', 'workspace.json'), 'workspaces');
        append(path.join(dshHome, 'storages', 'session_projcache.json'), 'sessions');
        const shardsDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions');
        if (fs.existsSync(shardsDir)) {
            try {
                for (const item of fs.readdirSync(shardsDir, { withFileTypes: true })) {
                    if (!item.isFile() || !item.name.toLowerCase().endsWith('.json')) continue;
                    append(path.join(shardsDir, item.name), 'shard');
                }
            } catch { /* ignore */ }
        }
    }
    return results;
}

function openReadonlySqlite(dbPath) {
    // Support both Bun (`bun:sqlite`) and Electron/Node 22.5+ (`node:sqlite`).
    try {
        const { Database } = require('bun:sqlite');
        const db = new Database(dbPath, { readonly: true });
        return {
            all: sql => db.query(sql).all(),
            close: () => db.close()
        };
    } catch { /* fall through */ }
    try {
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(dbPath, { readOnly: true });
        return {
            all: sql => db.prepare(sql).all(),
            close: () => db.close()
        };
    } catch {
        return null;
    }
}

function extractAgyWorkspaces(agyHomes) {
    const results = [];
    for (const agyHome of agyHomes) {
        const dbPath = path.join(agyHome, 'conversation_summaries.db');
        if (!fs.existsSync(dbPath)) continue;
        let fingerprint = '';
        try {
            const st = fs.statSync(dbPath);
            const walSt = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`) : null;
            fingerprint = `${st.mtimeMs}:${st.size}:${walSt ? `${walSt.mtimeMs}:${walSt.size}` : '0'}`;
        } catch {
            continue;
        }
        const cached = agyDbCache.get(dbPath);
        if (cached && cached.fingerprint === fingerprint) {
            results.push(...cached.rows);
            continue;
        }
        const rowsOut = [];
        const db = openReadonlySqlite(dbPath);
        let querySucceeded = false;
        if (db) {
            try {
                const rows = db.all(
                    "SELECT workspace_uris, last_modified_time FROM conversation_summaries WHERE (parent_conversation_id IS NULL OR parent_conversation_id = '') AND (killed IS NULL OR killed = 0) AND step_count > 0 ORDER BY last_modified_time DESC LIMIT 200"
                );
                querySucceeded = true;
                for (const row of rows) {
                    if (typeof row?.workspace_uris !== 'string' || !row.workspace_uris.trim()) continue;
                    const ts = Date.parse(String(row.last_modified_time || '')) || 0;
                    try {
                        const uris = JSON.parse(row.workspace_uris);
                        if (Array.isArray(uris)) {
                            for (const uri of uris) {
                                if (typeof uri === 'string' && uri.trim()) {
                                    rowsOut.push({ path: uri.trim(), source: 'agy', lastActiveAt: ts });
                                }
                            }
                        }
                    } catch { /* ignore */ }
                }
            } catch { /* do not poison cache with [] on SQLITE_BUSY/read error */ }
            finally {
                try { db.close(); } catch { /* ignore */ }
            }
        }
        if (querySucceeded) {
            if (agyDbCache.has(dbPath)) agyDbCache.delete(dbPath);
            agyDbCache.set(dbPath, { fingerprint, rows: rowsOut });
            while (agyDbCache.size > 64) {
                const oldest = agyDbCache.keys().next().value;
                if (oldest === undefined) break;
                agyDbCache.delete(oldest);
            }
        }
        results.push(...rowsOut);
    }
    return results;
}

function discoverAgentWorkspaces(options = {}) {
    const platform = options.platform ?? process.platform;
    const home = options.home ?? os.homedir();
    const env = options.env ?? process.env;
    const codexHome = options.codexHome ?? ((env.CODEX_HOME && env.CODEX_HOME.trim()) || path.join(home, '.codex'));
    const agyHomes = options.agyHomes ?? [
        path.join(home, '.gemini', 'antigravity'),
        path.join(home, '.gemini', 'antigravity-cli')
    ];
    const dshHomes = options.dshHomes ?? [
        path.join(home, '.dsh'),
        ...(options.extraDshHome ? [options.extraDshHome] : [])
    ];

    // Retain only directory summaries for files still present in this scan.
    const next = new Map();
    const rawEntries = [
        ...extractAgyWorkspaces(agyHomes),
        ...extractCodexWorkspaces(codexHome, next),
        ...extractDshWorkspaces(dshHomes, next)
    ];
    workspaceFileCache = next;

    const merged = new Map();
    for (const entry of rawEntries) {
        const norm = normalizeWorkspacePath(entry.path, platform);
        if (!norm) continue;
        if (
            options.includeExcluded !== true
            && isExcludedWorkspacePath(norm.path, home, platform, {
                excludeTemp: options.excludeTemp,
                allowAgentConfigDirs: entry.explicitWorkspace === true
            })
        ) continue;
        const existing = merged.get(norm.key);
        if (existing) {
            if (!existing.sources.includes(entry.source)) existing.sources.push(entry.source);
            existing.lastActiveAt = Math.max(existing.lastActiveAt, entry.lastActiveAt || 0);
        } else {
            merged.set(norm.key, {
                path: norm.path,
                key: norm.key,
                name: path.basename(norm.path) || norm.path,
                sources: [entry.source],
                lastActiveAt: entry.lastActiveAt || 0
            });
        }
    }

    return Array.from(merged.values()).sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.name.localeCompare(b.name));
}

function clearWorkspaceDiscoveryCache() {
    workspaceFileCache.clear();
    agyDbCache.clear();
}

module.exports = {
    scanProjects,
    normalizeWorkspacePath,
    workspaceKeyFor,
    isExcludedWorkspacePath,
    discoverAgentWorkspaces,
    clearWorkspaceDiscoveryCache
};

const fs = require('node:fs');
const path = require('node:path');
const { discoverAgentWorkspaces, normalizeWorkspacePath, workspaceKeyFor } = require('./projects.cjs');
const { validateConfig } = require('../config.cjs');
const { sameRoots } = require('../runtime/host-supervisor.cjs');

const WORKSPACES_CACHE_TTL_MS = 30_000;

function isSubpath(root, target) {
    const a = process.platform === 'win32' ? root.toLowerCase() : root;
    const b = process.platform === 'win32' ? target.toLowerCase() : target;
    const relative = path.relative(a, b);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

class WorkspaceService {
    constructor({ home, getConfig, isRunning, hasAuth, api, getMachineId }) {
        this.home = home;
        this.getConfig = getConfig;
        this.isRunning = isRunning;
        this.hasAuth = hasAuth;
        this.api = api;
        this.getMachineId = getMachineId;
        this._cache = null;
    }

    invalidateCache() {
        this._cache = null;
    }

    /** Controlled isolated directory for unbound / scratch conversations (FR-3.2, RL-8). */
    getScratchDirectory() {
        return path.join(this.home, 'scratch');
    }

    ensureScratchDirectory() {
        const dir = this.getScratchDirectory();
        fs.mkdirSync(dir, { recursive: true });
        try {
            return fs.realpathSync(dir);
        } catch {
            return path.resolve(dir);
        }
    }

    isScratchPath(targetPath) {
        if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
        const scratch = this.getScratchDirectory();
        let canonicalScratch = scratch;
        try { canonicalScratch = fs.realpathSync(scratch); } catch { canonicalScratch = path.resolve(scratch); }
        let canonicalTarget = targetPath;
        try { canonicalTarget = fs.realpathSync(targetPath); } catch { canonicalTarget = path.resolve(targetPath); }
        return isSubpath(canonicalScratch, canonicalTarget);
    }

    /** Runner workspace roots: configured project roots + controlled scratch root (never broadens access, RL-8). */
    runnerWorkspaceRoots(config = this.getConfig()) {
        const byKey = new Map();
        for (const root of config?.workspaceRoots ?? []) {
            const key = workspaceKeyFor(root);
            if (key && !byKey.has(key)) byKey.set(key, root);
        }
        const scratch = this.ensureScratchDirectory();
        const scratchKey = workspaceKeyFor(scratch);
        if (scratchKey && !byKey.has(scratchKey)) {
            byKey.set(scratchKey, scratch);
        }
        return Array.from(byKey.values());
    }

    discoverWorkspaces(options = {}) {
        const force = Boolean(options?.force);
        const hasCustomOptions = Object.keys(options || {}).some(k => k !== 'force');
        if (!hasCustomOptions && !force && this._cache && Date.now() - this._cache.ts < WORKSPACES_CACHE_TTL_MS) {
            return this._cache.data;
        }
        const { force: _ignored, ...rest } = options || {};
        const data = discoverAgentWorkspaces({
            extraDshHome: path.join(this.home, 'dsh'),
            ...rest
        });
        if (!hasCustomOptions) {
            this._cache = { ts: Date.now(), data };
        }
        return data;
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
        const changed = !sameRoots(baseConfig.workspaceRoots ?? [], nextRoots);
        const config = validateConfig({
            ...baseConfig,
            workspaceRoots: nextRoots
        }, { pruneMissing: true });
        return { config, discovered, changed };
    }

    resolveAllowedDirectory(targetPath) {
        if (typeof targetPath !== 'string' || !targetPath.trim() || !path.isAbsolute(targetPath)) {
            throw new Error('目录路径无效');
        }
        let canonical;
        try {
            if (!fs.statSync(targetPath).isDirectory()) throw new Error('目标不是目录');
            canonical = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(targetPath) : fs.realpathSync(targetPath);
        } catch {
            throw new Error('目标目录不存在或无法访问');
        }
        const config = this.getConfig();
        const allowedRoots = [...(config.workspaceRoots ?? [])];
        try {
            if (fs.existsSync(this.getScratchDirectory())) {
                allowedRoots.push(this.getScratchDirectory());
            }
        } catch { /* ignore */ }
        const allowed = allowedRoots.some(root => {
            try {
                const canonicalRoot = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(root) : fs.realpathSync(root);
                return isSubpath(canonicalRoot, canonical);
            } catch {
                return false;
            }
        });
        if (!allowed) throw new Error('该目录不在已开放的工作区范围内，已拒绝打开（安全沙箱保护）');
        return canonical;
    }

    previewProjects(paths) {
        if (!Array.isArray(paths)) throw new Error('项目路径列表无效');
        const config = this.getConfig();
        return [...new Map(paths.filter(value => typeof value === 'string').map(input => {
            try {
                if (!path.isAbsolute(input) || !fs.statSync(input).isDirectory()) throw new Error();
                const directory = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(input) : fs.realpathSync(input);
                const shared = (config.workspaceRoots ?? []).some(root => {
                    try { return isSubpath(fs.realpathSync(root), directory); } catch { return false; }
                });
                return [directory, { path: directory, shared }];
            } catch {
                return [input, { path: input, shared: false, error: '请选择存在的绝对目录' }];
            }
        })).values()];
    }

    async fetchHubProjects(visibility = 'visible') {
        const machineId = this.getMachineId();
        if (!this.hasAuth() || !machineId) return { items: [], offline: true };
        const items = [];
        let cursor;
        do {
            const query = new URLSearchParams({ machineId });
            if (visibility && visibility !== 'visible') query.set('visibility', visibility);
            if (cursor) query.set('cursor', cursor);
            const page = await this.api(`/api/projects?${query}`);
            items.push(...page.items);
            cursor = page.nextCursor;
        } while (cursor);
        return { items, offline: false };
    }

    /**
     * Synchronizes Desktop hide/restore toggle to Hub `harness_projects` so mobile
     * DirectoriesTab immediately hides removed workspaces without leaving ghost cards (FR-3.1).
     */
    async syncProjectVisibility(targetPath, visible) {
        if (!this.isRunning() || !this.hasAuth() || !this.getMachineId()) {
            return { synced: false, reason: 'offline' };
        }
        const key = workspaceKeyFor(targetPath);
        if (!key) return { synced: false, reason: 'invalid_path' };
        const hubProjects = await this.fetchHubProjects('all');
        const matched = (hubProjects.items ?? []).find(proj => workspaceKeyFor(proj.path) === key);
        if (!visible) {
            if (!matched || matched.visibility === 'removed') {
                return { synced: true, action: 'noop' };
            }
            await this.api(
                `/api/projects/${encodeURIComponent(matched.projectId)}`,
                { expectedRevision: matched.revision, visibility: 'removed' },
                'PATCH'
            );
            return { synced: true, action: 'removed', projectId: matched.projectId };
        }
        if (matched) {
            if (matched.visibility !== 'visible') {
                await this.api(
                    `/api/projects/${encodeURIComponent(matched.projectId)}`,
                    { expectedRevision: matched.revision, visibility: 'visible' },
                    'PATCH'
                );
                return { synced: true, action: 'restored', projectId: matched.projectId };
            }
            return { synced: true, action: 'noop', projectId: matched.projectId };
        }
        const norm = normalizeWorkspacePath(targetPath);
        if (norm) {
            await this.importProjects([norm.path]);
            return { synced: true, action: 'imported' };
        }
        return { synced: false, reason: 'missing_path' };
    }

    async importProjects(paths, operationId = require('node:crypto').randomUUID()) {
        const machineId = this.getMachineId();
        if (!machineId || !this.hasAuth()) throw new Error('请先启动连接服务');
        if (!Array.isArray(paths) || !paths.length || paths.length > 100 || paths.some(value => typeof value !== 'string')) {
            throw new Error('项目路径列表无效');
        }
        return this.api('/api/projects/import', {
            operationId,
            machineId,
            entries: paths.map((value, index) => ({ clientEntryId: String(index), path: value }))
        });
    }

    async syncLocalSessions() {
        const machineId = this.getMachineId();
        if (!this.isRunning() || !this.hasAuth() || !machineId) {
            return { ok: false, synced: 0, created: 0, updated: 0 };
        }
        return this.api(`/api/machines/${encodeURIComponent(machineId)}/sync-local-sessions`, {});
    }

    async listWorkspaces(discoveryOptions = {}) {
        const config = this.getConfig();
        const discovered = this.discoverWorkspaces(discoveryOptions);
        const hubProjects = this.isRunning() && this.hasAuth() && this.getMachineId()
            ? await this.fetchHubProjects().catch(() => ({ items: [], offline: true }))
            : { items: [], offline: true };
        const projectByKey = new Map();
        for (const proj of hubProjects.items ?? []) {
            const key = workspaceKeyFor(proj.path);
            if (key) projectByKey.set(key, proj);
        }
        const hiddenKeys = new Set((config.hiddenWorkspaces ?? []).map(p => workspaceKeyFor(p)));
        const manualKeys = new Set((config.manualWorkspaces ?? []).map(p => workspaceKeyFor(p)));
        const openKeys = new Set((config.workspaceRoots ?? []).map(p => workspaceKeyFor(p)));

        const byKey = new Map();
        const scratchKey = workspaceKeyFor(this.getScratchDirectory());
        const upsert = (rawPath, patch = {}) => {
            const norm = normalizeWorkspacePath(rawPath);
            const key = norm ? norm.key : workspaceKeyFor(rawPath);
            const displayPath = norm ? norm.path : rawPath;
            if (!key || (scratchKey && key === scratchKey)) return;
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
        for (const p of config.workspaceRoots ?? []) upsert(p);
        for (const p of config.manualWorkspaces ?? []) upsert(p, { manual: true });
        for (const p of config.hiddenWorkspaces ?? []) upsert(p);
        for (const proj of hubProjects.items ?? []) upsert(proj.path, { project: proj });

        return Array.from(byKey.values()).sort((a, b) => {
            if (a.visible !== b.visible) return a.visible ? -1 : 1;
            if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
            return a.name.localeCompare(b.name);
        });
    }

    async activeSessions() {
        if (!this.isRunning() || !this.hasAuth()) return { items: [], offline: true };
        if (!this.sessionsInFlight) {
            this.sessionsInFlight = this.fetchSessions().finally(() => { this.sessionsInFlight = null; });
        }
        return this.sessionsInFlight;
    }

    async fetchSessions() {
        const payload = await this.api('/api/sessions');
        const scratchPaths = new Map();
        const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
        const items = sessions.map(session => {
            const meta = session.metadata ?? {};
            const basePath = meta.worktree?.basePath || meta.path || '';
            const actualPath = meta.path || basePath;
            const active = Boolean(session.active) && meta.lifecycleState !== 'archived';
            const pendingCount = active ? session.pendingRequestsCount ?? 0 : 0;
            if (!meta.workspaceKind && actualPath && !scratchPaths.has(actualPath)) {
                scratchPaths.set(actualPath, this.isScratchPath(actualPath));
            }
            const rawTitle = (meta.name || meta.summary?.text || (basePath ? path.basename(basePath) : '') || session.id.slice(0, 8)).trim();
            const workspaceKind = meta.workspaceKind || (!actualPath || scratchPaths.get(actualPath) ? 'scratch' : 'project');
            return {
                id: session.id,
                title: rawTitle,
                flavor: meta.flavor || 'unknown',
                path: actualPath,
                basePath,
                workspaceKind,
                active,
                thinking: Boolean(session.thinking),
                pendingCount,
                unresolvedCount: !active && meta.lifecycleState !== 'archived' ? session.pendingRequestsCount ?? 0 : 0,
                pinned: Boolean(session.pinned || session.globalPinned),
                todoProgress: session.todoProgress ?? null,
                backgroundTaskCount: session.backgroundTaskCount ?? 0,
                futureScheduledMessageCount: session.futureScheduledMessageCount ?? 0,
                nextScheduledAt: session.nextScheduledAt ?? null,
                updatedAt: session.updatedAt ?? 0,
                lifecycleState: meta.lifecycleState,
                pendingRequestKinds: session.pendingRequestKinds ?? [],
                origin: meta.sessionOrigin || 'remote',
                agentSessionId: meta.agentSessionId || null,
                bridgeChannel: meta.bridgeChannel || null,
                bridgeTarget: meta.bridgeTarget || null,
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
}

module.exports = { WorkspaceService, isSubpath };

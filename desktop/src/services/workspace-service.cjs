const fs = require('node:fs');
const path = require('node:path');
const { discoverAgentWorkspaces, normalizeWorkspacePath, workspaceKeyFor } = require('./projects.cjs');
const { validateConfig } = require('../config.cjs');
const { sameRoots } = require('../runtime/host-supervisor.cjs');
const { redactLogLine } = require('../runtime/process-runner.cjs');

const WORKSPACES_CACHE_TTL_MS = 30_000;
const MODEL_LABEL = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()+:/-]*$/u;
const OPTION_ID = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._+-]*$/u;
const CREDENTIAL_LIKE = /token|passw(?:or)?d|api[_ -]?key|secret|bearer|密码|令牌|密钥|私钥|[a-z0-9]{24,}/i;
const CREDENTIAL_PREFIX = /(?:\b|_)(?:[sp]k[-_]|gh[pousr]_|github_pat_|xox[a-z]-|hf_|ah[dp]\.|eyJ|AKIA[a-z0-9]{12}|basic |authorization[: ])/i;

function configLabel(value, pattern, maxLength, secrets) {
    if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) return null;
    const text = value.trim();
    if (!pattern.test(text) || CREDENTIAL_LIKE.test(text) || CREDENTIAL_PREFIX.test(text)) return null;
    if (/:\/|\/\/|\/\.\.?(?:\/|$)|\bwww\./i.test(text)) return null;
    return redactLogLine(text, secrets) === text ? text : null;
}

function modelLabel(raw, secrets) {
    if (typeof raw !== 'string' || raw.length > 512) return null;
    let model = raw;
    if (raw.trimStart().startsWith('[')) {
        // DeepSeek can report [provider, model]. Keep the provider out of the renderer.
        let tuple;
        try { tuple = JSON.parse(raw); } catch { return null; }
        if (!Array.isArray(tuple) || tuple.length !== 2 || !tuple.every(value => typeof value === 'string')) return null;
        model = tuple[1];
    }
    return configLabel(model, MODEL_LABEL, 128, secrets);
}

function isSubpath(root, target) {
    const a = process.platform === 'win32' ? root.toLowerCase() : root;
    const b = process.platform === 'win32' ? target.toLowerCase() : target;
    const relative = path.relative(a, b);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

class WorkspaceService {
    constructor({ home, getConfig, getSecrets = () => [], isRunning, hasAuth, api, getMachineId = () => null, getHubSource = () => [] }) {
        this.home = home;
        this.getConfig = getConfig;
        this.getSecrets = getSecrets;
        this.isRunning = isRunning;
        this.hasAuth = hasAuth;
        this.api = api;
        this.getMachineId = getMachineId;
        this.getHubSource = getHubSource;
        this._cache = null;
        this.sessionsInFlight = null;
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

    captureReadSource() {
        const machineId = this.getMachineId();
        // Keep process and credential references private. JWT renewal alone
        // leaves the same Hub and machine connected.
        const source = this.getHubSource();
        const current = () => {
            if (!this.isRunning() || !this.hasAuth() || this.getMachineId() !== machineId) return false;
            const now = this.getHubSource();
            return source.length === now.length && source.every((value, i) => value === now[i]);
        };
        return { machineId, current };
    }

    async fetchHubProjects(visibility = 'visible', read = this.captureReadSource()) {
        const { machineId, current } = read;
        if (!machineId || !current()) return { items: [], offline: true };
        const items = [];
        let cursor;
        do {
            const query = new URLSearchParams({ machineId });
            if (visibility && visibility !== 'visible') query.set('visibility', visibility);
            if (cursor) query.set('cursor', cursor);
            let page;
            try {
                page = await this.api(`/api/projects?${query}`);
            } catch (error) {
                if (!current()) return { items: [], offline: true };
                throw error;
            }
            if (!current()) return { items: [], offline: true };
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
        const read = this.captureReadSource();
        const hubProjects = await this.fetchHubProjects('all', read);
        if (hubProjects.offline || !read.current()) return { synced: false, reason: 'offline' };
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
        const discovered = this.discoverWorkspaces(discoveryOptions);
        const read = this.captureReadSource();
        const hubProjects = await this.fetchHubProjects('visible', read).catch(() => null);
        const projects = read.current() ? hubProjects?.items ?? [] : [];
        const config = this.getConfig();
        const projectByKey = new Map();
        for (const proj of projects) {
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
        for (const proj of projects) upsert(proj.path, { project: proj });

        return Array.from(byKey.values()).sort((a, b) => {
            if (a.visible !== b.visible) return a.visible ? -1 : 1;
            if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
            return a.name.localeCompare(b.name);
        });
    }

    async activeSessions() {
        if (!this.isRunning() || !this.hasAuth()) {
            this.sessionsInFlight = null;
            return { items: [], offline: true };
        }
        if (this.sessionsInFlight?.current()) return this.sessionsInFlight.promise;
        const read = this.captureReadSource();
        this.sessionsInFlight = read;
        read.promise = this.fetchSessions(() => this.sessionsInFlight === read && read.current()).finally(() => {
            if (this.sessionsInFlight === read) this.sessionsInFlight = null;
        });
        return read.promise;
    }

    async fetchSessions(current) {
        const before = this.getSecrets();
        let payload;
        try {
            payload = await this.api('/api/sessions');
        } catch (error) {
            if (!current()) return { items: [], offline: true };
            throw error;
        }
        if (!current()) return { items: [], offline: true };
        // A 401 retry can rotate the JWT while the summary is in flight.
        const secrets = [...new Set([...before, ...this.getSecrets()])];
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
                model: modelLabel(session.model, secrets),
                modelReasoningEffort: configLabel(session.modelReasoningEffort, OPTION_ID, 32, secrets),
                effort: configLabel(session.effort, OPTION_ID, 32, secrets),
                serviceTier: configLabel(session.serviceTier, OPTION_ID, 32, secrets),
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

import { connectionInfo } from './connectionInfo.js';
import { builtInAgentNames } from './logic.js';

export const api = window.workbench;

export const state = {
    page: 'connect',
    snapshot: null,
    readiness: null,
    diagnostics: null,
    agents: [],
    customAcpAgents: [],
    customAcpLoaded: false,
    dshBridgeStatus: null,
    codexDaemonStatus: null,
    agyBridgeStatus: null,
    workspaces: [],
    sessions: [],
    sessionStatus: 'loading',
    sessionSource: null,
    windowPhase: 'all',
    windowFocus: 'all',
    taskDetailId: null,
    taskTechnicalId: null,
    taskSettingFilters: [],
    workspaceView: 'directories',
    activityReview: null,
    collapsedMatches: new Set(),
    expandedWorkspaces: new Set(),
    devices: [],
    pairing: null,
    pairingRequest: 0,
    healthExpanded: null, // null = auto (collapsed when all ok, expanded on warn/error)
    compatExpanded: false,
    proxyGuideExpanded: false,
    logsExpanded: false,
    logEntries: [],
    logFilterSource: 'all',
    logFilterLevel: 'all',
    logFilterKeyword: '',
    logPaused: false,
    renamingDeviceId: null,
    openAgentMenu: null,
    editingAgentId: null,
    urlInputDirty: false,
    cloudflaredDirty: false,
    toastTimer: null,
    refreshingLight: false,
    lastFetched: {
        workspaces: 0,
        agents: 0,
        devices: 0
    }
};

export const $ = id => document.getElementById(id);
const htmlCache = new WeakMap();

let latestSessionRequest = 0;
let latestHostRequest = 0;
const sessionListeners = new Set();

export function watchSessions(listener) {
    sessionListeners.add(listener);
    return () => sessionListeners.delete(listener);
}

function clearTaskContext() {
    state.taskDetailId = null;
    state.taskTechnicalId = null;
    state.taskSettingFilters = [];
    state.collapsedMatches.clear();
    state.expandedSessionGroups?.clear();
    // A different page can be open for the entire stop/restart cycle.
    if (typeof document === 'undefined') return;
    const search = $('ws-search');
    if (search) search.value = '';
    for (const id of ['workspace-tree', 'ws-focus', 'ws-archive-list']) setHtmlIfChanged($(id), '');
}

export function sessionSourceKey() {
    const host = state.snapshot;
    return host && JSON.stringify([host.startedAt, host.hostPid ?? host.hubPid, host.port, host.phase, host.origin, host.home]);
}

export function syncSessionSource() {
    const source = sessionSourceKey();
    if (state.sessionSource !== source) {
        state.pairingRequest++;
        state.pairing = null;
        if (state.sessionSource !== null || state.sessions.length) clearTaskContext();
        state.sessionSource = source;
        state.sessions = [];
        state.sessionStatus = 'loading';
        for (const listener of sessionListeners) listener();
    }
    return source;
}

export function sameTask(previous, current) {
    return !!current && previous.id === current.id && normalizeKey(previous.path || previous.basePath) === normalizeKey(current.path || current.basePath)
        && normalizeKey(previous.basePath || previous.path) === normalizeKey(current.basePath || current.path)
        && String(previous.flavor || '').toLowerCase() === String(current.flavor || '').toLowerCase()
        && (!previous.agentSessionId || !current.agentSessionId || previous.agentSessionId === current.agentSessionId);
}

function installSessionList(result) {
    const status = result?.offline ? 'offline' : Array.isArray(result?.items) ? 'ready' : 'error';
    const items = status === 'ready' ? result.items : [];
    if (state.sessions.length) {
        const next = new Map(items.map(item => [item.id, item]));
        const retained = row => sameTask(row, next.get(row.id));
        const selected = new Set(state.taskSettingFilters.map(field => field.sourceId));
        if (state.taskDetailId) selected.add(state.taskDetailId);
        if (state.taskTechnicalId) selected.add(state.taskTechnicalId);
        const replaced = selected.size && state.sessions.some(row => selected.has(row.id) && next.has(row.id) && !retained(row));
        if (replaced || !state.sessions.some(retained)) clearTaskContext();
        else {
            if (state.taskDetailId && !next.has(state.taskDetailId)) state.taskDetailId = null;
            if (state.taskTechnicalId && !next.has(state.taskTechnicalId)) state.taskTechnicalId = null;
        }
    }
    state.sessionStatus = status;
    state.sessions = items;
    for (const listener of sessionListeners) listener();
}

export async function refreshHostSessions(readHost = api.state, readSessions = api['active-sessions']) {
    const sequence = ++latestHostRequest;
    // Invalidate older responses as soon as the host check starts, leaving the last complete list visible.
    ++latestSessionRequest;
    const snapshot = await readHost().catch(() => null);
    if (sequence !== latestHostRequest) return;
    if (!snapshot) {
        ++latestSessionRequest;
        state.snapshot = { phase: 'unavailable', error: true, appVersion: state.snapshot?.appVersion };
        syncSessionSource();
        state.showPairingQr = false;
        installSessionList(null);
        return;
    }
    const previousLinks = connectionInfo(state.snapshot);
    const nextLinks = connectionInfo(snapshot);
    if (previousLinks.lan !== nextLinks.lan || previousLinks.remote !== nextLinks.remote) {
        state.pairingRequest++;
        state.pairing = null;
    }
    state.snapshot = snapshot;
    await refreshSessions(readSessions());
}

// The directory scan and diagnostics can finish after a newer list refresh.
export async function refreshSessions(request = api['active-sessions']()) {
    const sequence = ++latestSessionRequest;
    const source = syncSessionSource();
    const result = await request.catch(() => null);
    if (sequence !== latestSessionRequest || source !== syncSessionSource()) return;
    installSessionList(result);
}

export function setHtmlIfChanged(el, html) {
    if (!el) return;
    if (htmlCache.get(el) === html) return;
    htmlCache.set(el, html);
    el.innerHTML = html;
}

export function setTextIfChanged(el, text) {
    if (!el) return;
    const str = String(text ?? '');
    if (el.textContent !== str) el.textContent = str;
}

export function escapeHtml(text) {
    return String(text ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function showToast(message, isError = false) {
    const el = $('toast-banner');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('error', Boolean(isError));
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

export function formatRelativeTime(timestamp) {
    if (!timestamp) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
}

export function normalizeKey(p) {
    return String(p ?? '').trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

const AGY_BRIDGE_PREFS_KEY = 'anyharness.desktop.agyBridgePrefs.v1';

export function getAgyBridgePrefs() {
    let port = 9333;
    let disableBackgroundThrottle = true;
    try {
        const raw = localStorage.getItem(AGY_BRIDGE_PREFS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            const p = Number.parseInt(String(parsed?.port ?? 9333), 10);
            if (Number.isInteger(p) && p >= 1024 && p <= 65535 && p !== 9222) port = p;
            if (typeof parsed?.disableBackgroundThrottle === 'boolean') {
                disableBackgroundThrottle = parsed.disableBackgroundThrottle;
            }
        }
    } catch { /* ignore storage errors */ }
    return { port, disableBackgroundThrottle };
}

export function saveAgyBridgePrefs(next = {}) {
    const current = getAgyBridgePrefs();
    const merged = {
        port: Number.isInteger(next.port) ? next.port : current.port,
        disableBackgroundThrottle: typeof next.disableBackgroundThrottle === 'boolean'
            ? next.disableBackgroundThrottle
            : current.disableBackgroundThrottle
    };
    try {
        localStorage.setItem(AGY_BRIDGE_PREFS_KEY, JSON.stringify(merged));
    } catch { /* ignore storage errors */ }
    return merged;
}

export function isWithinDir(targetPath, rootPath) {
    const target = normalizeKey(targetPath);
    const root = normalizeKey(rootPath);
    if (!target || !root) return false;
    return target === root || target.startsWith(`${root}\\`);
}

export function agentLabel(flavor) {
    const known = builtInAgentNames(flavor);
    if (known) return known[0];
    if (typeof flavor !== 'string' || !flavor || flavor === 'unknown') return '未指定助手';
    const key = flavor.toLowerCase();
    const custom = state.customAcpAgents?.find(a => a.id?.toLowerCase() === key);
    return custom?.displayName || custom?.shortLabel || '其他助手';
}

export function originLabel(origin) {
    if (origin === 'local-gui') return '本地桌面';
    if (origin === 'local-cli') return '本地 CLI';
    return '手机发起';
}

export function applyThemeDom(theme) {
    const mode = theme === 'dark' ? 'dark' : 'light';
    if (document.documentElement.getAttribute('data-theme') !== mode) {
        document.documentElement.setAttribute('data-theme', mode);
    }
    setTextIfChanged($('sidebar-theme-label'), mode === 'dark' ? '炭墨暖黑' : '宣纸暖白');
    for (const btn of document.querySelectorAll('[data-theme-choice]')) {
        btn.classList.toggle('active', btn.dataset.themeChoice === mode);
    }
}

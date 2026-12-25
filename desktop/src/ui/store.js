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
    windowPhase: 'all',
    workspaceView: 'directories',
    collapsedMatches: new Set(),
    expandedWorkspaces: new Set(),
    devices: [],
    pairing: null,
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

export function agentShortLabel(flavor) {
    const key = String(flavor || '').toLowerCase();
    switch (key) {
        case 'agy': return 'AGY';
        case 'codex': return 'Codex';
        case 'dsh': return 'DSH';
        case 'claude': return 'Claude';
        case 'cursor': return 'Cursor';
        case 'opencode': return 'OpenCode';
        default: {
            const custom = (state.customAcpAgents ?? []).find(a => a.id === key);
            if (custom) return custom.shortLabel || custom.displayName || key.toUpperCase();
            return String(flavor || 'Agent').toUpperCase();
        }
    }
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

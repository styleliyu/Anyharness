import { api, state, $, showToast, applyThemeDom, getAgyBridgePrefs, refreshHostSessions, refreshSessions } from './store.js';
import { renderConnectPage, updateQrCountdownText, bindConnectEvents, refreshDeviceList, deviceListReady } from './pages/connect.js';
import { connectionInfo } from './connectionInfo.js';
import { pairingMode } from './logic.js';
import { renderWorkspacesPage, bindWorkspacesEvents, leaveWorkspaceReview, openWorkspaceTask } from './pages/workspaces.js';
import { bindQuickFind } from './pages/quickFind.js';
import {
    renderAgentsPage,
    syncAgentMenuState,
    openAgentModal,
    resetAgentAuto,
    bindAgentsEvents
} from './pages/agents.js';
import { renderSettingsPage, bindSettingsEvents, renderLogOutput } from './pages/settings.js';

function renderChrome() {
    const snap = state.snapshot;
    if (!snap) return;
    if (snap.phase !== 'unavailable') applyThemeDom(snap.config?.theme || 'light');
    if (snap.appVersion) {
        const verEl = $('app-version');
        if (verEl) verEl.textContent = `v${snap.appVersion}`;
    }

    const running = snap.phase === 'running';
    const starting = snap.phase === 'starting' || snap.reloadingRunner;
    const dotClass = running ? 'ok' : starting ? 'warn' : 'error';
    $('title-dot').className = `status-dot ${dotClass}`;
    $('title-status-text').textContent = snap.reloadingRunner
        ? '正在更新环境…'
        : running
            ? '服务在线'
            : starting
                ? '正在启动服务…'
                : snap.error ? '服务异常' : '服务已停止';

    $('sidebar-port').textContent = starting ? '正在准备服务' : running ? '本机服务已启动'
        : snap.error ? '服务暂不可用' : '本机服务已停止';
    const toggleBtn = $('service-toggle-btn');
    toggleBtn.textContent = running ? '停止服务' : starting ? '处理中…' : '启动服务';
    toggleBtn.disabled = starting || snap.phase === 'unavailable';

    const visibleWsCount = state.workspaces.filter(w => w.visible).length;
    $('nav-ws-count').textContent = String(visibleWsCount || snap.config?.workspaceRoots?.length || 0);

    const diagItems = state.diagnostics?.items ?? [];
    const diagDot = $('nav-diag-dot');
    if (diagItems.length) {
        const hasError = diagItems.some(item => item.level === 'error');
        const hasWarn = diagItems.some(item => item.level === 'warn');
        diagDot.className = `nav-dot-indicator ${hasError ? 'error' : hasWarn ? 'warn' : 'ok'}`;
    } else {
        diagDot.className = 'nav-dot-indicator';
    }
}

function renderActivePage() {
    renderChrome();
    if (state.page === 'connect') renderConnectPage(refreshPairing);
    else if (state.page === 'workspaces') renderWorkspacesPage();
    else if (state.page === 'agents') renderAgentsPage();
    else if (state.page === 'settings') renderSettingsPage();
}

function switchPage(pageName) {
    if (state.page === pageName) return;
    for (const details of document.querySelectorAll('details[data-technical][open]')) details.open = false;
    if (state.page === 'settings') {
        for (const [key, toggle, panel] of [
            ['logsExpanded', 'logs-toggle', 'logs-body'],
            ['proxyGuideExpanded', 'proxy-guide-toggle', 'proxy-guide-body']
        ]) {
            state[key] = false;
            $(toggle).setAttribute('aria-expanded', 'false');
            $(panel).classList.add('hidden');
        }
    }
    if (state.page === 'workspaces') leaveWorkspaceReview();
    state.page = pageName;
    document.querySelector('.canvas').scrollTop = 0;
    if (state.openAgentMenu) {
        state.openAgentMenu = null;
        syncAgentMenuState();
    }
    for (const btn of document.querySelectorAll('.nav-item[data-page]')) {
        btn.classList.toggle('active', btn.dataset.page === pageName);
        if (btn.dataset.page === pageName) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    }
    for (const sec of document.querySelectorAll('.page')) {
        sec.classList.toggle('active', sec.id === `page-${pageName}`);
    }
    renderActivePage();
    const now = Date.now();
    if (pageName === 'connect') {
        if (!deviceListReady() || now - state.lastFetched.devices > 15_000) void refreshDevices();
        else void refreshPairing(false);
    } else if (pageName === 'workspaces') {
        if (now - state.lastFetched.workspaces > 20_000) void refreshWorkspacesAndSessions();
    } else if (pageName === 'agents') {
        if (now - state.lastFetched.agents > 30_000) void refreshAgentsAndDiagnostics();
    } else if (pageName === 'settings') {
        if (now - state.lastFetched.workspaces > 20_000) void refreshWorkspacesAndSessions();
    }
}

async function refreshDevices() {
    await refreshDeviceList();
    if (state.page !== 'connect') return;
    renderConnectPage(refreshPairing);
    void refreshPairing(false);
}

async function refreshPairing(force = false) {
    if (!force && !deviceListReady()) return;
    if (!force && pairingMode(state.devices, state.showPairingQr) === 'paired') {
        state.pairingRequest++;
        state.pairing = null;
        if (state.page === 'connect') renderConnectPage(refreshPairing);
        return;
    }
    const links = connectionInfo(state.snapshot);
    if (!links.remote && !links.lan) {
        state.pairingRequest++;
        state.pairing = null;
        if (state.page === 'connect') renderConnectPage(refreshPairing);
        return;
    }
    if (!force && state.pairing?.expiresAt && state.pairing.expiresAt - Date.now() > 15_000) return;
    const request = ++state.pairingRequest;
    try {
        const code = await api.pairing();
        if (request !== state.pairingRequest) return;
        state.pairing = code;
    } catch {
        if (request !== state.pairingRequest) return;
        state.pairing = null;
        showToast('配对码生成失败，请检查连接后重试。', true);
    }
    if (state.page === 'connect') renderConnectPage(refreshPairing);
}

async function refreshWorkspacesAndSessions(options = {}) {
    const [ws] = await Promise.allSettled([api.workspaces(options), refreshSessions()]);
    if (ws.status === 'fulfilled') {
        state.workspaces = ws.value ?? [];
        state.lastFetched.workspaces = Date.now();
    }
    renderActivePage();
}

async function refreshAgentsAndDiagnostics(options = {}) {
    const [ag, diag] = await Promise.allSettled([api.agents(options), api.diagnostics(options)]);
    if (ag.status === 'fulfilled') state.agents = ag.value ?? [];
    if (diag.status === 'fulfilled') state.diagnostics = diag.value;
    state.lastFetched.agents = Date.now();
    renderActivePage();
}

async function refreshLight() {
    if (state.refreshingLight) return;
    state.refreshingLight = true;
    try {
        const needDevices = state.page === 'connect';
        const [, ready] = await Promise.allSettled([
            refreshHostSessions().then(() => needDevices && refreshDeviceList()),
            api.readiness()
        ]);
        if (ready.status === 'fulfilled') state.readiness = ready.value;
        renderActivePage();
        if (state.page === 'connect') void refreshPairing(false);
    } finally {
        state.refreshingLight = false;
    }
}

async function refreshAll(options = {}) {
    const [, ready, ws] = await Promise.allSettled([
        refreshHostSessions().then(() => refreshDeviceList()),
        api.readiness(options),
        api.workspaces(options)
    ]);
    if (ready.status === 'fulfilled') state.readiness = ready.value;
    if (ws.status === 'fulfilled') {
        state.workspaces = ws.value ?? [];
        state.lastFetched.workspaces = Date.now();
    }
    renderActivePage();
    if (state.page === 'connect') void refreshPairing(false);
    void refreshAgentsAndDiagnostics(options);
}

function bindGlobalEvents() {
    for (const button of document.querySelectorAll('[data-setting]')) {
        button.addEventListener('click', () => {
            const card = $('setting-' + button.dataset.setting);
            card.focus({ preventScroll: true });
            card.scrollIntoView({ block: 'start' });
        });
    }
    for (const btn of document.querySelectorAll('.nav-item[data-page]')) {
        btn.addEventListener('click', () => switchPage(btn.dataset.page));
    }

    const switchThemeInstant = async next => {
        const mode = next === 'dark' ? 'dark' : 'light';
        const prev = state.snapshot?.config?.theme === 'dark' ? 'dark' : 'light';
        if (state.snapshot?.config) state.snapshot.config.theme = mode;
        applyThemeDom(mode);
        try {
            await api['set-theme'](mode);
        } catch {
            if (state.snapshot?.config) state.snapshot.config.theme = prev;
            applyThemeDom(prev);
            showToast('切换主题失败', true);
        }
    };

    $('sidebar-theme-btn').addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        void switchThemeInstant(current === 'dark' ? 'light' : 'dark');
    });

    for (const btn of document.querySelectorAll('[data-theme-choice]')) {
        btn.addEventListener('click', () => void switchThemeInstant(btn.dataset.themeChoice));
    }

    $('host-action').addEventListener('click', () => {
        if (state.snapshot?.phase === 'running') switchPage('workspaces');
        else $('service-toggle-btn').click();
    });
    $('service-toggle-btn').addEventListener('click', async () => {
        const running = state.snapshot?.phase === 'running';
        try {
            if (running) await api.stop();
            else await api.start();
            await refreshAll();
        } catch {
            showToast('服务操作未完成，请刷新状态，或在设置中查看诊断信息。', true);
        }
    });

    bindConnectEvents({ switchPage, refreshAll, refreshPairing });
    bindWorkspacesEvents({ switchPage, refreshWorkspacesAndSessions });
    bindAgentsEvents({ refreshAll, refreshAgentsAndDiagnostics });
    bindSettingsEvents({
        refreshAll,
        refreshLight,
        renderConnectPage: () => renderConnectPage(refreshPairing)
    });

    document.addEventListener('click', async event => {
        const target = event.target.closest('button');
        if (target?.dataset.sessionId) {
            try {
                await api['copy-text'](target.dataset.sessionId);
                showToast('已复制会话 ID');
            } catch {
                showToast('复制失败', true);
            }
            return;
        }
        if (!target) {
            if (state.openAgentMenu) {
                state.openAgentMenu = null;
                syncAgentMenuState();
            }
            return;
        }
        if (target.dataset.openFolder) {
            try {
                await api['open-folder'](target.dataset.openFolder);
            } catch {
                showToast('无法打开文件夹，请确认目录仍可访问。', true);
            }
            return;
        }
        if (target.dataset.launchAgyBridge) {
            const dir = target.dataset.launchAgyBridge;
            const prefs = getAgyBridgePrefs();
            target.disabled = true;
            try {
                const res = await api['launch-antigravity-bridge']({
                    directory: dir,
                    port: prefs.port,
                    disableBackgroundThrottle: prefs.disableBackgroundThrottle
                });
                const st = await api['agy-bridge-status']?.(prefs.port).catch(() => null);
                if (st) state.agyBridgeStatus = st;
                showToast(res?.ok ? '已启动 Antigravity 直连' : '直连启动失败，请在 Agent 环境中检查连接设置。', !res?.ok);
                renderActivePage();
            } catch {
                showToast('直连失败，请在 Agent 环境中检查连接设置。', true);
            } finally {
                target.disabled = false;
            }
            return;
        }
        if (target.dataset.openTool && target.dataset.toolDir) {
            const tool = target.dataset.openTool;
            try {
                await api['open-in-tool'](target.dataset.toolDir, tool);
                showToast(`已通过 ${tool === 'vscode' ? 'VS Code' : tool === 'antigravity' ? 'Antigravity' : '终端'} 打开目录`);
            } catch {
                showToast('无法打开所选工具，请确认已安装。', true);
            }
            return;
        }
        if (target.dataset.copyPath) {
            try {
                await api['copy-text'](target.dataset.copyPath);
                showToast('已复制完整目录路径');
            } catch {
                showToast('复制路径失败', true);
            }
            return;
        }
        if (target.dataset.toggleGroup) {
            const set = state.expandedSessionGroups || (state.expandedSessionGroups = new Set());
            if (set.has(target.dataset.toggleGroup)) set.delete(target.dataset.toggleGroup);
            else set.add(target.dataset.toggleGroup);
            renderWorkspacesPage();
            return;
        }
        if (target.dataset.wsToggle) {
            const visible = target.dataset.nextVisible === 'true';
            try {
                await api['set-workspace-visibility'](target.dataset.wsToggle, visible);
                showToast(visible ? '手机现在可以访问该目录' : '已对手机隐藏该目录');
                await refreshWorkspacesAndSessions({ force: true });
            } catch {
                showToast('未能确认访问范围，请重新扫描目录。', true);
            }
            return;
        }
        if (target.dataset.agentMenuBtn) {
            const id = target.dataset.agentMenuBtn;
            state.openAgentMenu = state.openAgentMenu === id ? null : id;
            syncAgentMenuState();
            return;
        }
        if (target.dataset.agentConfig) {
            openAgentModal(target.dataset.agentConfig);
            return;
        }
        if (target.dataset.agentReset) {
            await resetAgentAuto(target.dataset.agentReset, refreshAll);
            return;
        }
        if (target.dataset.agentDocs) {
            state.openAgentMenu = null;
            syncAgentMenuState();
            await api.docs(target.dataset.agentDocs);
            return;
        }
        if (state.openAgentMenu && !target.closest('.agent-menu-wrap')) {
            state.openAgentMenu = null;
            syncAgentMenuState();
        }
    });
}

const closeQuickFind = bindQuickFind({ switchPage, openWorkspaceTask });
bindGlobalEvents();
if (typeof api.onLogBatch === 'function') {
    api.onLogBatch(batch => {
        if (!Array.isArray(batch) || !batch.length) return;
        state.logEntries.push(...batch);
        if (state.logEntries.length > 1000) {
            state.logEntries.splice(0, state.logEntries.length - 1000);
        }
        if (state.page === 'settings' && state.logsExpanded && !state.logPaused) {
            renderLogOutput();
        }
    });
}
if (typeof api.onNavigatePage === 'function') {
    api.onNavigatePage(page => {
        if (page) {
            closeQuickFind();
            switchPage(page);
        }
    });
}
void refreshAll();
setInterval(() => {
    if (state.page === 'connect' && document.visibilityState === 'visible') updateQrCountdownText(refreshPairing);
}, 1000);
setInterval(() => {
    if (document.visibilityState === 'visible') void refreshLight();
}, 12000);

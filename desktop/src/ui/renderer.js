import { api, state, $, showToast, applyThemeDom, getAgyBridgePrefs } from './store.js';
import { renderConnectPage, updateQrCountdownText, bindConnectEvents } from './pages/connect.js';
import { pairingMode } from './logic.js';
import { renderWorkspacesPage, bindWorkspacesEvents } from './pages/workspaces.js';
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
    applyThemeDom(snap.config?.theme || 'light');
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
                ? '正在启动底座…'
                : snap.error ? '服务异常' : '服务已停止';

    $('sidebar-port').textContent = snap.port ? `127.0.0.1:${snap.port}` : '127.0.0.1:—';
    const toggleBtn = $('service-toggle-btn');
    toggleBtn.textContent = running ? '停止服务' : starting ? '处理中…' : '启动服务';
    toggleBtn.disabled = starting;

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
        void refreshPairing(false);
        if (now - state.lastFetched.devices > 15_000) void refreshDevices();
    } else if (pageName === 'workspaces') {
        if (now - state.lastFetched.workspaces > 20_000) void refreshWorkspacesAndSessions();
    } else if (pageName === 'agents') {
        if (now - state.lastFetched.agents > 30_000) void refreshAgentsAndDiagnostics();
    } else if (pageName === 'settings') {
        if (now - state.lastFetched.workspaces > 20_000) void refreshWorkspacesAndSessions();
    }
}

async function refreshDevices() {
    try {
        const res = await api['access-devices']();
        state.devices = res?.items ?? [];
        state.lastFetched.devices = Date.now();
        if (state.page === 'connect') renderConnectPage(refreshPairing);
    } catch { /* ignore */ }
}

async function refreshPairing(force = false) {
    if (!force && pairingMode(state.devices, state.showPairingQr) === 'paired') {
        state.pairing = null;
        if (state.page === 'connect') renderConnectPage(refreshPairing);
        return;
    }
    const hasEndpoint = Boolean(state.snapshot?.publicUrl || state.snapshot?.lanUrl);
    if (!state.snapshot || state.snapshot.phase !== 'running' || !hasEndpoint) {
        state.pairing = null;
        if (state.page === 'connect') renderConnectPage(refreshPairing);
        return;
    }
    if (!force && state.pairing?.expiresAt && state.pairing.expiresAt - Date.now() > 15_000) return;
    try {
        state.pairing = await api.pairing();
    } catch (err) {
        state.pairing = null;
        showToast(`生成配对码失败：${err?.message || '请稍后重试'}`);
    }
    if (state.page === 'connect') renderConnectPage(refreshPairing);
}

function updateSessions(result) {
    state.sessionStatus = result.status === 'rejected' ? 'error' : result.value?.offline ? 'offline' : 'ready';
    state.sessions = state.sessionStatus === 'ready' ? result.value.items : [];
}

async function refreshWorkspacesAndSessions(options = {}) {
    const [ws, sess] = await Promise.allSettled([api.workspaces(options), api['active-sessions']()]);
    if (ws.status === 'fulfilled') {
        state.workspaces = ws.value ?? [];
        state.lastFetched.workspaces = Date.now();
    }
    updateSessions(sess);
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
        const tasks = [api.state(), api.readiness(), api['active-sessions']()];
        const needDevices = state.page === 'connect';
        if (needDevices) tasks.push(api['access-devices']());
        const results = await Promise.allSettled(tasks);
        if (results[0].status === 'fulfilled') state.snapshot = results[0].value;
        if (results[1].status === 'fulfilled') state.readiness = results[1].value;
        updateSessions(results[2]);
        if (needDevices && results[3]?.status === 'fulfilled') {
            state.devices = results[3].value?.items ?? [];
            state.lastFetched.devices = Date.now();
        }
        renderActivePage();
        if (state.page === 'connect') void refreshPairing(false);
    } finally {
        state.refreshingLight = false;
    }
}

async function refreshAll(options = {}) {
    const [snap, ready, ws, sess, devs] = await Promise.allSettled([
        api.state(),
        api.readiness(options),
        api.workspaces(options),
        api['active-sessions'](),
        api['access-devices']()
    ]);
    if (snap.status === 'fulfilled') state.snapshot = snap.value;
    if (ready.status === 'fulfilled') state.readiness = ready.value;
    if (ws.status === 'fulfilled') {
        state.workspaces = ws.value ?? [];
        state.lastFetched.workspaces = Date.now();
    }
    updateSessions(sess);
    if (devs.status === 'fulfilled') {
        state.devices = devs.value?.items ?? [];
        state.lastFetched.devices = Date.now();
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
        } catch (error) {
            if (state.snapshot?.config) state.snapshot.config.theme = prev;
            applyThemeDom(prev);
            showToast(error.message || '切换主题失败', true);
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
        } catch (error) {
            showToast(error.message || '操作服务失败', true);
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
            } catch (error) {
                showToast(error.message || '复制失败', true);
            }
            return;
        }
        if (!target) {
            const wsHeaderToggle = event.target.closest('[data-toggle-ws]');
            if (wsHeaderToggle?.dataset.toggleWs) {
                const set = state.expandedWorkspaces || (state.expandedWorkspaces = new Set());
                if (set.has(wsHeaderToggle.dataset.toggleWs)) set.delete(wsHeaderToggle.dataset.toggleWs);
                else set.add(wsHeaderToggle.dataset.toggleWs);
                renderWorkspacesPage();
                return;
            }
            if (state.openAgentMenu) {
                state.openAgentMenu = null;
                syncAgentMenuState();
            }
            return;
        }
        if (target.dataset.renameId) {
            state.renamingDeviceId = target.dataset.renameId;
            renderConnectPage(refreshPairing);
            return;
        }
        if (target.dataset.renameCancel) {
            state.renamingDeviceId = null;
            renderConnectPage(refreshPairing);
            return;
        }
        if (target.dataset.renameSave) {
            const devId = target.dataset.renameSave;
            const input = document.querySelector(`[data-rename-input="${devId}"]`);
            const nextName = input?.value?.trim();
            if (!nextName) {
                showToast('设备名称不能为空', true);
                return;
            }
            try {
                await api['rename-device'](devId, nextName);
                state.renamingDeviceId = null;
                showToast('已更新设备名称');
                await refreshDevices();
            } catch (error) {
                showToast(error.message || '重命名失败', true);
            }
            return;
        }
        if (target.dataset.revokeId) {
            try {
                const res = await api['revoke-device'](target.dataset.revokeId);
                if (res?.cancelled) return;
                showToast('已撤销该手机设备授权');
                await refreshDevices();
            } catch (error) {
                showToast(error.message || '撤销失败', true);
            }
            return;
        }
        if (target.dataset.openFolder) {
            try {
                await api['open-folder'](target.dataset.openFolder);
            } catch (error) {
                showToast(error.message || '无法打开文件夹', true);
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
                showToast(res?.message || '已通过直连模式启动 Antigravity', !res?.ok);
                renderActivePage();
            } catch (error) {
                showToast(error.message || '直连启动 Antigravity 失败', true);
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
            } catch (error) {
                showToast(error.message || `无法启动 ${tool}`, true);
            }
            return;
        }
        if (target.dataset.copyPath) {
            try {
                await api['copy-text'](target.dataset.copyPath);
                showToast('已复制完整目录路径');
            } catch (error) {
                showToast(error.message || '复制路径失败', true);
            }
            return;
        }
        if (target.dataset.toggleWs) {
            const set = state.expandedWorkspaces || (state.expandedWorkspaces = new Set());
            if (set.has(target.dataset.toggleWs)) set.delete(target.dataset.toggleWs);
            else set.add(target.dataset.toggleWs);
            renderWorkspacesPage();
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
                showToast(visible ? '已恢复该目录对手机开放（Runner 已热更新）' : '已对手机隐藏该目录（Hub 保持在线）');
                await refreshWorkspacesAndSessions({ force: true });
            } catch (error) {
                showToast(error.message || '切换目录状态失败', true);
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
        if (page) switchPage(page);
    });
}
void refreshAll();
setInterval(() => {
    if (state.page === 'connect' && document.visibilityState === 'visible') updateQrCountdownText(refreshPairing);
}, 1000);
setInterval(() => {
    if (document.visibilityState === 'visible') void refreshLight();
}, 12000);

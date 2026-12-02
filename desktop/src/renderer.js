const api = window.workbench;

const state = {
    page: 'connect',
    snapshot: null,
    readiness: null,
    diagnostics: null,
    agents: [],
    workspaces: [],
    sessions: [],
    devices: [],
    pairing: null,
    healthExpanded: null, // null = auto (collapsed when 5/5 ok, expanded when warn/error)
    compatExpanded: false,
    proxyGuideExpanded: false,
    logsExpanded: false,
    openAgentMenu: null,
    editingAgentId: null,
    urlInputDirty: false,
    toastTimer: null
};

const $ = id => document.getElementById(id);

function escapeHtml(text) {
    return String(text ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

function showToast(message, isError = false) {
    const el = $('toast-banner');
    el.textContent = message;
    el.classList.toggle('error', Boolean(isError));
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

function formatRelativeTime(timestamp) {
    if (!timestamp) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
}

function normalizeKey(p) {
    return String(p ?? '').trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

function isWithinDir(targetPath, rootPath) {
    const target = normalizeKey(targetPath);
    const root = normalizeKey(rootPath);
    if (!target || !root) return false;
    return target === root || target.startsWith(`${root}\\`);
}

function agentShortLabel(flavor) {
    switch (String(flavor || '').toLowerCase()) {
        case 'agy': return 'AGY';
        case 'codex': return 'Codex';
        case 'dsh': return 'DSH';
        case 'claude': return 'Claude';
        case 'cursor': return 'Cursor';
        case 'opencode': return 'OpenCode';
        default: return String(flavor || 'Agent').toUpperCase();
    }
}

function originLabel(origin) {
    if (origin === 'local-gui') return '本地桌面';
    if (origin === 'local-cli') return '本地 CLI';
    return '手机发起';
}

function applyThemeDom(theme) {
    const mode = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', mode);
    $('sidebar-theme-label').textContent = mode === 'dark' ? '炭墨暖黑' : '宣纸暖白';
    for (const btn of document.querySelectorAll('[data-theme-choice]')) {
        btn.classList.toggle('active', btn.dataset.themeChoice === mode);
    }
}

function switchPage(pageName) {
    state.page = pageName;
    state.openAgentMenu = null;
    for (const btn of document.querySelectorAll('.nav-item[data-page]')) {
        btn.classList.toggle('active', btn.dataset.page === pageName);
    }
    for (const sec of document.querySelectorAll('.page')) {
        sec.classList.toggle('active', sec.id === `page-${pageName}`);
    }
    if (pageName === 'connect') void refreshPairingIfNeeded();
    if (pageName === 'workspaces') void refreshWorkspacesAndSessions();
    if (pageName === 'agents') void refreshAgentsAndDiagnostics();
}

function renderChrome() {
    const snap = state.snapshot;
    if (!snap) return;
    applyThemeDom(snap.config?.theme || 'light');

    const running = snap.phase === 'running';
    const starting = snap.phase === 'starting' || snap.reloadingRunner;
    const dotClass = running ? 'ok' : starting ? 'warn' : 'error';
    $('title-dot').className = `status-dot ${dotClass}`;
    $('title-status-text').textContent = snap.reloadingRunner
        ? '热更新 Runner 中…'
        : running
            ? `服务在线 · :${snap.port ?? '—'}`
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

function renderConnectPage() {
    const snap = state.snapshot;
    const ready = state.readiness;
    if (!snap) return;

    const hubOk = Boolean(ready?.hub);
    $('metric-hub-dot').className = `status-dot ${hubOk ? 'ok' : snap.phase === 'starting' ? 'warn' : 'error'}`;
    $('metric-hub-val').textContent = hubOk ? '在线常驻' : snap.phase === 'starting' ? '启动中' : '已停止';
    $('metric-hub-sub').textContent = hubOk
        ? `127.0.0.1:${snap.port}${snap.hubPid ? ` · PID ${snap.hubPid}` : ''}`
        : (snap.error || '点击左下角「启动服务」上线');

    const openDirCount = snap.config?.workspaceRoots?.length ?? 0;
    const sessionCount = state.sessions.length;
    const runnerOk = Boolean(ready?.runner);
    $('metric-runner-dot').className = `status-dot ${runnerOk ? 'ok' : snap.reloadingRunner ? 'warn' : 'error'}`;
    $('metric-runner-val').textContent = `${openDirCount} 目录 · ${sessionCount} 窗口`;
    $('metric-runner-sub').textContent = snap.reloadingRunner
        ? '正在热更新开放目录（Hub 不断连）…'
        : runnerOk ? '已聚合本机 CLI/GUI 与手机窗口' : '等待 Runner 执行器就绪';

    const probe = snap.endpointProbe;
    const hasPublic = Boolean(snap.publicUrl);
    const remoteOk = probe ? probe.ok : (hasPublic && !snap.config?.publicUrl);
    $('metric-remote-dot').className = `status-dot ${remoteOk ? 'ok' : hasPublic ? 'warn' : 'error'}`;
    $('metric-remote-val').textContent = probe?.ok
        ? `可达 (${probe.latencyMs}ms)`
        : hasPublic
            ? (snap.config?.publicUrl ? '已配置域名' : '内置中继在线')
            : '待配置';
    $('metric-remote-sub').textContent = probe?.ok
        ? snap.publicUrl
        : hasPublic
            ? snap.publicUrl
            : '可在设置中配置固定 HTTPS 域名';

    // Pairing panel
    const qrImg = $('qr-img');
    const qrPlaceholder = $('qr-placeholder');
    $('pairing-url-text').textContent = snap.publicUrl || '服务运行且远端入口就绪后显示';
    $('copy-url-btn').disabled = !snap.publicUrl;
    $('qr-refresh-btn').disabled = snap.phase !== 'running' || !snap.publicUrl;

    if (state.pairing?.qrDataUrl) {
        qrImg.src = state.pairing.qrDataUrl;
        qrImg.classList.remove('hidden');
        qrPlaceholder.classList.add('hidden');
    } else {
        qrImg.classList.add('hidden');
        qrPlaceholder.classList.remove('hidden');
        qrPlaceholder.textContent = snap.phase === 'running'
            ? (snap.publicUrl ? '正在生成一次性配对码…' : '正在等待远端入口就绪…')
            : '启动服务后自动生成配对二维码';
    }
    updateQrCountdownText();

    // Authorized devices
    const activeDevices = (state.devices ?? []).filter(d => !d.revoked_at);
    $('revoke-all-btn').classList.toggle('hidden', activeDevices.length <= 1);
    const listEl = $('device-list');
    if (!activeDevices.length) {
        listEl.innerHTML = '<div class="empty-block">暂无已配对手机，扫码即可完成授权。</div>';
    } else {
        listEl.innerHTML = activeDevices.map(dev => {
            const label = dev.label || `手机 ${String(dev.id).slice(0, 7)}`;
            const seen = dev.last_used_at ? formatRelativeTime(new Date(dev.last_used_at).getTime()) : '已授权';
            return `
                <div class="device-row">
                    <div>
                        <div class="device-name">
                            <span class="status-dot ok"></span>
                            <span>${escapeHtml(label)}</span>
                            <span class="pill pill-sage">已授权</span>
                        </div>
                        <div class="device-meta">${escapeHtml(String(dev.id).slice(0, 18))}… · ${escapeHtml(seen)}</div>
                    </div>
                    <button type="button" class="btn btn-ghost-danger btn-xs" data-revoke-id="${escapeHtml(dev.id)}">撤销访问</button>
                </div>
            `;
        }).join('');
    }
}

function updateQrCountdownText() {
    const badge = $('qr-countdown');
    if (!state.pairing?.expiresAt) {
        badge.textContent = state.snapshot?.phase === 'running' ? '等待入口' : '未运行';
        badge.className = 'pill pill-muted';
        return;
    }
    const left = Math.max(0, Math.ceil((state.pairing.expiresAt - Date.now()) / 1000));
    if (left <= 0) {
        badge.textContent = '自动刷新中…';
        badge.className = 'pill pill-warn';
        void refreshPairing(true);
        return;
    }
    badge.textContent = `${left}s 后自动刷新`;
    badge.className = left <= 15 ? 'pill pill-warn' : 'pill pill-sage';
}

function renderWorkspacesPage() {
    const visible = state.workspaces.filter(w => w.visible);
    const hidden = state.workspaces.filter(w => w.hidden || !w.visible);
    const container = $('workspace-tree');

    if (!visible.length) {
        container.innerHTML = '<div class="empty-block">暂未发现对手机开放的工作目录；可点击右上角「重新扫描目录与会话」或「手动补充目录」。</div>';
    } else {
        const flavorOrder = ['agy', 'codex', 'dsh'];
        container.innerHTML = visible.map(ws => {
            const matchedSessions = state.sessions.filter(s =>
                isWithinDir(s.basePath || s.path, ws.path)
            );
            const grouped = new Map();
            for (const sess of matchedSessions) {
                const key = String(sess.flavor || 'unknown').toLowerCase();
                if (!grouped.has(key)) grouped.set(key, []);
                grouped.get(key).push(sess);
            }
            const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => {
                const ia = flavorOrder.indexOf(a);
                const ib = flavorOrder.indexOf(b);
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            });

            const sourcePills = (ws.sources ?? []).map(src =>
                `<span class="pill pill-muted">${escapeHtml(agentShortLabel(src))}</span>`
            ).join('') + (ws.manual ? '<span class="pill pill-terra">手动补充</span>' : '');
            const branchPill = ws.gitBranch
                ? `<span class="pill pill-sage">${escapeHtml(ws.gitBranch)}</span>`
                : '';

            const sessionsHtml = sortedGroups.length
                ? `<div class="ws-sessions-wrap">${sortedGroups.map(([flavor, rows]) => `
                    <div class="agent-group-box">
                        <div class="agent-group-head">
                            <span>${escapeHtml(agentShortLabel(flavor))}</span>
                            <span>${rows.length} 个窗口</span>
                        </div>
                        ${rows.slice(0, 6).map(sess => {
                            const dotCls = sess.pendingCount > 0 ? 'error' : (sess.active || sess.thinking) ? 'ok' : '';
                            return `
                                <div class="session-item">
                                    <span class="status-dot ${dotCls}" style="margin-top:5px"></span>
                                    <div class="session-item-main">
                                        <div class="session-item-title">${escapeHtml(sess.title)}</div>
                                        <div class="session-item-meta">
                                            <span class="origin-tag">${escapeHtml(originLabel(sess.origin))}</span>
                                            <span>${escapeHtml(sess.pendingCount > 0 ? `待审批 ${sess.pendingCount}` : sess.thinking ? '执行中' : sess.active ? '活跃' : '未归档')}</span>
                                            <span>${escapeHtml(formatRelativeTime(sess.updatedAt))}</span>
                                        </div>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `).join('')}</div>`
                : '<div class="ws-empty-sessions">该目录下暂无未归档窗口；在手机或本机打开 Agent 后会自动归组至此。</div>';

            return `
                <article class="ws-card">
                    <div class="ws-head">
                        <div>
                            <div class="ws-title-line">
                                <span class="ws-name">${escapeHtml(ws.name)}</span>
                                ${branchPill}
                                ${sourcePills}
                            </div>
                            <div class="ws-path">${escapeHtml(ws.path)}</div>
                        </div>
                        <div class="ws-controls">
                            <label class="switch-label">
                                <span>对手机开放</span>
                                <button type="button" class="switch" role="switch" aria-checked="true" data-ws-toggle="${escapeHtml(ws.path)}" data-next-visible="false"><span class="switch-thumb"></span></button>
                            </label>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-folder="${escapeHtml(ws.path)}">打开文件夹 ↗</button>
                        </div>
                    </div>
                    ${sessionsHtml}
                </article>
            `;
        }).join('');
    }

    const hiddenBanner = $('hidden-ws-banner');
    if (hidden.length) {
        $('hidden-ws-summary').textContent = `另有 ${hidden.length} 个工作目录当前已对手机隐藏。`;
        hiddenBanner.classList.remove('hidden');
    } else {
        hiddenBanner.classList.add('hidden');
    }
}

function renderAgentsPage() {
    const diagItems = state.diagnostics?.items ?? [];
    const okCount = diagItems.filter(i => i.ok).length;
    const allOk = diagItems.length > 0 && okCount === diagItems.length;
    const hasError = diagItems.some(i => i.level === 'error');
    const expanded = state.healthExpanded === null ? !allOk : state.healthExpanded;

    $('health-overall-dot').className = `status-dot ${allOk ? 'ok' : hasError ? 'error' : 'warn'}`;
    $('health-overall-text').textContent = diagItems.length
        ? (allOk ? `五维环境自检 · ${okCount}/${diagItems.length} 项全部正常` : `五维环境自检 · ${okCount}/${diagItems.length} 项正常，点击排查异常`)
        : '五维环境自检 · 检测中…';
    $('health-toggle-label').textContent = expanded ? '收起详情' : '展开详情';
    $('health-strip-toggle').setAttribute('aria-expanded', String(expanded));
    $('health-strip-body').classList.toggle('hidden', !expanded);
    $('health-strip-body').innerHTML = diagItems.map(item => `
        <div class="diag-row">
            <span class="status-dot ${escapeHtml(item.level)}" style="margin-top:5px"></span>
            <div>
                <div class="diag-label">${escapeHtml(item.label)}</div>
                <div class="diag-msg">${escapeHtml(item.message)}</div>
                ${item.hint ? `<div class="diag-hint">${escapeHtml(item.hint)}</div>` : ''}
            </div>
        </div>
    `).join('');

    const primaryOrder = ['agy', 'codex', 'dsh'];
    const primaryAgents = state.agents
        .filter(a => a.primary)
        .sort((a, b) => primaryOrder.indexOf(a.id) - primaryOrder.indexOf(b.id));
    const compatAgents = state.agents.filter(a => !a.primary);

    $('agent-primary-grid').innerHTML = primaryAgents.map(agent => {
        const wsCount = state.workspaces.filter(w => w.visible && (w.sources ?? []).includes(agent.id)).length;
        const sessCount = state.sessions.filter(s => String(s.flavor).toLowerCase() === agent.id).length;
        const menuOpen = state.openAgentMenu === agent.id;
        return `
            <article class="agent-card">
                <div class="agent-card-top">
                    <div class="agent-badge-row">
                        <span class="agent-monogram ${escapeHtml(agent.id)}">${escapeHtml(agentShortLabel(agent.id))}</span>
                        <div>
                            <div class="agent-name">${escapeHtml(agent.label)}</div>
                            <div class="agent-sub">${agent.version ? `v${escapeHtml(agent.version)}` : (agent.found ? '已自动探测' : '未在本机发现')}</div>
                        </div>
                    </div>
                    <div class="agent-menu-wrap">
                        <button type="button" class="icon-btn" data-agent-menu-btn="${escapeHtml(agent.id)}" aria-label="更多操作">
                            <svg class="ico" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
                        </button>
                        <div class="popover-menu ${menuOpen ? '' : 'hidden'}">
                            <button type="button" class="popover-item" data-agent-config="${escapeHtml(agent.id)}">手动指定程序路径 / 参数…</button>
                            <button type="button" class="popover-item" data-agent-reset="${escapeHtml(agent.id)}">恢复自动探测</button>
                            <button type="button" class="popover-item" data-agent-docs="${escapeHtml(agent.id)}">查看官方文档 ↗</button>
                        </div>
                    </div>
                </div>
                <div class="btn-row">
                    <span class="pill ${agent.found ? 'pill-sage' : 'pill-terra'}">${agent.found ? '已就绪' : '未发现'}</span>
                    <span class="pill ${agent.credentialsReady ? 'pill-sage' : 'pill-muted'}">${agent.credentialsReady ? '本机凭据就绪' : '未检测到凭据'}</span>
                </div>
                <div class="agent-meta-list">
                    <div>探测来源：${escapeHtml(agent.source || '未定位到可执行文件')}</div>
                    <div>已关联：${wsCount} 个目录 · ${sessCount} 个活跃/本地窗口</div>
                </div>
                <div class="agent-path-line" title="${escapeHtml(agent.executable || '')}">${escapeHtml(agent.executable || '点击右上角 ⋯ 手动选择程序')}</div>
            </article>
        `;
    }).join('');

    $('compat-toggle').setAttribute('aria-expanded', String(state.compatExpanded));
    $('agent-compat-grid').classList.toggle('hidden', !state.compatExpanded);
    $('agent-compat-grid').innerHTML = compatAgents.map(agent => `
        <div class="compat-item">
            <div>
                <div class="pref-title">${escapeHtml(agent.label)}</div>
                <div class="tiny-note">${agent.found ? escapeHtml(agent.source || '已发现') : '未安装'}</div>
            </div>
            <button type="button" class="btn btn-secondary btn-xs" data-agent-config="${escapeHtml(agent.id)}">配置</button>
        </div>
    `).join('');
}

function renderSettingsPage() {
    const snap = state.snapshot;
    if (!snap) return;
    const cfg = snap.config ?? {};

    if (!state.urlInputDirty) {
        $('public-url-input').value = cfg.publicUrl || '';
    }

    const probe = snap.endpointProbe;
    const pill = $('settings-probe-pill');
    const feedback = $('probe-feedback');
    if (probe) {
        pill.textContent = probe.ok ? `可达 · ${probe.latencyMs}ms` : '未连通';
        pill.className = `pill ${probe.ok ? 'pill-sage' : 'pill-terra'}`;
        feedback.className = `probe-feedback ${probe.ok ? 'ok' : 'error'}`;
        feedback.innerHTML = `<div><strong>${escapeHtml(probe.message)}</strong></div><div class="tiny-note" style="margin-top:3px">${escapeHtml(probe.hint || '')}</div>`;
    } else {
        pill.textContent = cfg.publicUrl ? '待检测' : '内置中继模式';
        pill.className = 'pill pill-muted';
        feedback.classList.add('hidden');
    }

    const port = snap.port || 62546;
    $('proxy-snippet').textContent = [
        `# Cloudflare Tunnel / Nginx / Caddy 转发目标：`,
        `http://127.0.0.1:${port}`,
        ``,
        `# 需透传路径：/health、/api/*、/cli/*（Socket.IO）与 SSE 长连接（禁用 proxy_buffering）`
    ].join('\n');

    $('sw-relay').setAttribute('aria-checked', String(cfg.relay !== false));
    $('sw-tcp').setAttribute('aria-checked', String(cfg.relayForceTcp !== false));
    $('sw-autostart').setAttribute('aria-checked', String(Boolean(cfg.startOnLogin)));

    const hiddenList = $('settings-hidden-list');
    const hiddenDirs = state.workspaces.filter(w => w.hidden || !w.visible);
    if (!hiddenDirs.length) {
        hiddenList.innerHTML = '<div class="empty-inline">当前所有自动发现目录均已对手机开放。</div>';
    } else {
        hiddenList.innerHTML = hiddenDirs.map(item => `
            <div class="hidden-row">
                <div>
                    <div class="pref-title">${escapeHtml(item.name)}</div>
                    <div class="ws-path">${escapeHtml(item.path)}</div>
                </div>
                <button type="button" class="btn btn-secondary btn-xs" data-ws-toggle="${escapeHtml(item.path)}" data-next-visible="true">恢复开放</button>
            </div>
        `).join('');
    }

    $('log-output').textContent = (snap.logs && snap.logs.length) ? snap.logs.join('\n') : '暂无日志输出';
}

function renderAll() {
    renderChrome();
    renderConnectPage();
    renderWorkspacesPage();
    renderAgentsPage();
    renderSettingsPage();
}

async function refreshPairing(force = false) {
    if (!state.snapshot || state.snapshot.phase !== 'running' || !state.snapshot.publicUrl) {
        state.pairing = null;
        renderConnectPage();
        return;
    }
    if (!force && state.pairing?.expiresAt && state.pairing.expiresAt - Date.now() > 15_000) return;
    try {
        state.pairing = await api.pairing();
    } catch {
        state.pairing = null;
    }
    renderConnectPage();
}

async function refreshPairingIfNeeded() {
    await refreshPairing(false);
}

async function refreshWorkspacesAndSessions() {
    const [ws, sess] = await Promise.allSettled([api.workspaces(), api['active-sessions']()]);
    if (ws.status === 'fulfilled') state.workspaces = ws.value ?? [];
    if (sess.status === 'fulfilled') state.sessions = sess.value?.items ?? [];
    renderAll();
}

async function refreshAgentsAndDiagnostics() {
    const [ag, diag] = await Promise.allSettled([api.agents(), api.diagnostics()]);
    if (ag.status === 'fulfilled') state.agents = ag.value ?? [];
    if (diag.status === 'fulfilled') state.diagnostics = diag.value;
    renderAll();
}

async function refreshAll() {
    const [snap, ready, ws, sess, ag, diag, devs] = await Promise.allSettled([
        api.state(),
        api.readiness(),
        api.workspaces(),
        api['active-sessions'](),
        api.agents(),
        api.diagnostics(),
        api['access-devices']()
    ]);
    if (snap.status === 'fulfilled') state.snapshot = snap.value;
    if (ready.status === 'fulfilled') state.readiness = ready.value;
    if (ws.status === 'fulfilled') state.workspaces = ws.value ?? [];
    if (sess.status === 'fulfilled') state.sessions = sess.value?.items ?? [];
    if (ag.status === 'fulfilled') state.agents = ag.value ?? [];
    if (diag.status === 'fulfilled') state.diagnostics = diag.value;
    if (devs.status === 'fulfilled') state.devices = devs.value?.items ?? [];
    renderAll();
    if (state.page === 'connect') await refreshPairingIfNeeded();
}

function openAgentModal(agentId) {
    const agent = state.agents.find(a => a.id === agentId);
    if (!agent) return;
    state.editingAgentId = agentId;
    state.openAgentMenu = null;
    const saved = state.snapshot?.config?.agents?.[agentId] ?? {};
    $('agent-modal-title').textContent = `${agent.label} 高级配置`;
    $('agent-exec-input').value = saved.executable || '';

    const isDsh = agentId === 'dsh';
    $('agent-dsh-flags-group').classList.toggle('hidden', !isDsh);
    if (isDsh) {
        const args = Array.isArray(saved.args) ? saved.args : [];
        const pIdx = args.indexOf('--profile');
        const patchIdx = args.indexOf('--patch');
        $('dsh-profile-input').value = pIdx >= 0 && args[pIdx + 1] ? args[pIdx + 1] : 'acp';
        $('dsh-patch-input').value = patchIdx >= 0 && args[patchIdx + 1] ? args[patchIdx + 1] : '';
    }
    $('agent-modal').classList.remove('hidden');
    renderAgentsPage();
}

function closeAgentModal() {
    state.editingAgentId = null;
    $('agent-modal').classList.add('hidden');
}

async function saveAgentModal() {
    const agentId = state.editingAgentId;
    if (!agentId || !state.snapshot?.config) return;
    const execPath = $('agent-exec-input').value.trim();
    const nextAgents = { ...(state.snapshot.config.agents ?? {}) };
    let args = [];
    if (agentId === 'dsh') {
        const profile = $('dsh-profile-input').value.trim();
        const patch = $('dsh-patch-input').value.trim();
        if (profile && (profile !== 'acp' || patch)) {
            args.push('--profile', profile);
        }
        if (patch) {
            if (!args.length) args.push('--profile', 'acp');
            args.push('--patch', patch);
        }
    }
    if (!execPath && !args.length) {
        delete nextAgents[agentId];
    } else {
        nextAgents[agentId] = { executable: execPath, args };
    }
    try {
        await api.apply({ ...state.snapshot.config, agents: nextAgents });
        closeAgentModal();
        showToast('CLI 配置已保存并平滑热更新 Runner（Hub 不断连）。');
        await refreshAll();
    } catch (error) {
        showToast(error.message || '保存 CLI 配置失败', true);
    }
}

async function resetAgentAuto(agentId) {
    if (!state.snapshot?.config) return;
    const nextAgents = { ...(state.snapshot.config.agents ?? {}) };
    delete nextAgents[agentId];
    try {
        await api.apply({ ...state.snapshot.config, agents: nextAgents });
        state.openAgentMenu = null;
        closeAgentModal();
        showToast('已恢复该 CLI 的自动探测配置。');
        await refreshAll();
    } catch (error) {
        showToast(error.message || '恢复失败', true);
    }
}

function bindEvents() {
    for (const btn of document.querySelectorAll('.nav-item[data-page]')) {
        btn.addEventListener('click', () => switchPage(btn.dataset.page));
    }

    $('goto-remote-settings').addEventListener('click', () => switchPage('settings'));
    $('goto-hidden-settings').addEventListener('click', () => switchPage('settings'));

    $('sidebar-theme-btn').addEventListener('click', async () => {
        const current = state.snapshot?.config?.theme === 'dark' ? 'dark' : 'light';
        const next = current === 'dark' ? 'light' : 'dark';
        applyThemeDom(next);
        try {
            await api['set-theme'](next);
            await refreshAll();
        } catch (error) {
            showToast(error.message || '切换主题失败', true);
        }
    });

    for (const btn of document.querySelectorAll('[data-theme-choice]')) {
        btn.addEventListener('click', async () => {
            const next = btn.dataset.themeChoice;
            applyThemeDom(next);
            try {
                await api['set-theme'](next);
                await refreshAll();
            } catch (error) {
                showToast(error.message || '切换主题失败', true);
            }
        });
    }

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

    $('connect-refresh-btn').addEventListener('click', async () => {
        await refreshAll();
        showToast('状态已刷新');
    });

    $('qr-refresh-btn').addEventListener('click', () => refreshPairing(true));

    $('copy-url-btn').addEventListener('click', async () => {
        if (!state.snapshot?.publicUrl) return;
        try {
            await api['copy-text'](state.snapshot.publicUrl);
            showToast('已复制远端入口地址');
        } catch (error) {
            showToast(error.message || '复制失败', true);
        }
    });

    $('revoke-all-btn').addEventListener('click', async () => {
        try {
            await api['revoke-devices']();
            showToast('已撤销全部手机授权');
            await refreshAll();
        } catch (error) {
            showToast(error.message || '撤销失败', true);
        }
    });

    $('ws-rescan-btn').addEventListener('click', async () => {
        try {
            await api['reconcile-workspaces']();
            showToast('已完成本机多 Agent 目录去重与本地会话同步');
            await refreshAll();
        } catch (error) {
            showToast(error.message || '扫描目录失败', true);
        }
    });

    $('ws-add-manual-btn').addEventListener('click', async () => {
        try {
            const res = await api['add-manual-workspace']();
            if (!res) return;
            showToast(`已补充开放目录：${res.path}`);
            await refreshAll();
        } catch (error) {
            showToast(error.message || '添加目录失败', true);
        }
    });

    $('agents-redetect-btn').addEventListener('click', async () => {
        await refreshAgentsAndDiagnostics();
        showToast('已重新探测本机 Agent CLI 环境');
    });

    $('health-strip-toggle').addEventListener('click', () => {
        const currentExpanded = $('health-strip-toggle').getAttribute('aria-expanded') === 'true';
        state.healthExpanded = !currentExpanded;
        renderAgentsPage();
    });

    $('compat-toggle').addEventListener('click', () => {
        state.compatExpanded = !state.compatExpanded;
        renderAgentsPage();
    });

    $('proxy-guide-toggle').addEventListener('click', () => {
        state.proxyGuideExpanded = !state.proxyGuideExpanded;
        $('proxy-guide-toggle').setAttribute('aria-expanded', String(state.proxyGuideExpanded));
        $('proxy-guide-body').classList.toggle('hidden', !state.proxyGuideExpanded);
    });

    $('logs-toggle').addEventListener('click', () => {
        state.logsExpanded = !state.logsExpanded;
        $('logs-toggle').setAttribute('aria-expanded', String(state.logsExpanded));
        $('logs-body').classList.toggle('hidden', !state.logsExpanded);
    });

    $('public-url-input').addEventListener('input', () => { state.urlInputDirty = true; });

    $('save-remote-btn').addEventListener('click', async () => {
        if (!state.snapshot?.config) return;
        const publicUrl = $('public-url-input').value.trim();
        try {
            await api.apply({ ...state.snapshot.config, publicUrl });
            state.urlInputDirty = false;
            showToast('远端入口配置已保存并生效');
            await refreshAll();
            if (publicUrl) {
                await api['probe-endpoint'](publicUrl);
                await refreshAll();
            }
        } catch (error) {
            showToast(error.message || '保存远端地址失败', true);
        }
    });

    $('probe-remote-btn').addEventListener('click', async () => {
        const target = $('public-url-input').value.trim() || state.snapshot?.publicUrl || '';
        try {
            const result = await api['probe-endpoint'](target);
            if (state.snapshot) state.snapshot.endpointProbe = result;
            renderSettingsPage();
            renderConnectPage();
            showToast(result.ok ? '远端固定入口检测可达' : (result.message || '远端入口暂不可达'), !result.ok);
        } catch (error) {
            showToast(error.message || '连通性检测失败', true);
        }
    });

    const bindPrefSwitch = (id, key) => {
        $(id).addEventListener('click', async () => {
            if (!state.snapshot?.config) return;
            const nextVal = $(id).getAttribute('aria-checked') !== 'true';
            try {
                await api.apply({ ...state.snapshot.config, [key]: nextVal });
                showToast('设置已更新');
                await refreshAll();
            } catch (error) {
                showToast(error.message || '更新设置失败', true);
            }
        });
    };
    bindPrefSwitch('sw-relay', 'relay');
    bindPrefSwitch('sw-tcp', 'relayForceTcp');
    bindPrefSwitch('sw-autostart', 'startOnLogin');

    $('open-data-btn').addEventListener('click', () => api['open-data']());
    $('rotate-creds-btn').addEventListener('click', async () => {
        try {
            await api.rotate();
            await refreshAll();
        } catch (error) {
            showToast(error.message || '请先停止服务再更换凭据', true);
        }
    });

    $('agent-modal-close').addEventListener('click', closeAgentModal);
    $('agent-modal-cancel').addEventListener('click', closeAgentModal);
    $('agent-modal-save').addEventListener('click', saveAgentModal);
    $('agent-reset-auto-btn').addEventListener('click', () => {
        if (state.editingAgentId) void resetAgentAuto(state.editingAgentId);
    });
    $('agent-pick-exec-btn').addEventListener('click', async () => {
        const chosen = await api['choose-program']();
        if (chosen) $('agent-exec-input').value = chosen;
    });

    document.addEventListener('click', async event => {
        const target = event.target.closest('button');
        if (!target) {
            if (state.openAgentMenu) {
                state.openAgentMenu = null;
                renderAgentsPage();
            }
            return;
        }
        if (target.dataset.revokeId) {
            try {
                await api['revoke-device'](target.dataset.revokeId);
                showToast('已撤销该手机设备授权');
                await refreshAll();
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
        if (target.dataset.wsToggle) {
            const visible = target.dataset.nextVisible === 'true';
            try {
                await api['set-workspace-visibility'](target.dataset.wsToggle, visible);
                showToast(visible ? '已恢复该目录对手机开放（Runner 已热更新）' : '已对手机隐藏该目录（Hub 保持在线）');
                await refreshAll();
            } catch (error) {
                showToast(error.message || '切换目录状态失败', true);
            }
            return;
        }
        if (target.dataset.agentMenuBtn) {
            const id = target.dataset.agentMenuBtn;
            state.openAgentMenu = state.openAgentMenu === id ? null : id;
            renderAgentsPage();
            return;
        }
        if (target.dataset.agentConfig) {
            openAgentModal(target.dataset.agentConfig);
            return;
        }
        if (target.dataset.agentReset) {
            await resetAgentAuto(target.dataset.agentReset);
            return;
        }
        if (target.dataset.agentDocs) {
            state.openAgentMenu = null;
            renderAgentsPage();
            await api.docs(target.dataset.agentDocs);
            return;
        }
        if (state.openAgentMenu && !target.closest('.agent-menu-wrap')) {
            state.openAgentMenu = null;
            renderAgentsPage();
        }
    });
}

bindEvents();
void refreshAll();
setInterval(updateQrCountdownText, 1000);
setInterval(() => {
    if (document.visibilityState === 'visible') void refreshAll();
}, 8000);

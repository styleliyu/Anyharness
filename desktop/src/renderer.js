/* global workbench */
const api = window.workbench;

const PAGE_META = {
    connect: { title: '连接与配对', eyebrow: 'CONNECT & PAIRING' },
    workspaces: { title: '工作区目录', eyebrow: 'WORKSPACES' },
    agents: { title: 'Agent 环境与诊断', eyebrow: 'AGENTS & DIAGNOSTICS' }
};

const PHASE_LABELS = {
    stopped: '未启动',
    starting: '正在启动…',
    running: '运行中',
    stopping: '正在停止…',
    error: '需要处理'
};

const FLAVOR_LABELS = {
    agy: 'AGY',
    codex: 'Codex',
    dsh: 'DSH',
    claude: 'Claude',
    cursor: 'Cursor',
    opencode: 'OpenCode',
    copilot: 'Copilot',
    kimi: 'Kimi',
    grok: 'Grok',
    pi: 'Pi'
};

let state = null;
let readiness = {};
let agents = [];
let diagnosticsData = null;
let projectData = { items: [], offline: true };
let activeSessionsData = { items: [], offline: true };
let accessDevices = [];
let pairingInfo = null;
let pendingProjects = [];
let importResult = null;
let importAttempt = null;
let page = 'connect';
let busy = false;
let noticeState = { text: '', kind: '' };

const draft = {
    dirty: false,
    publicUrl: '',
    relay: true,
    relayForceTcp: true,
    startOnLogin: false,
    pastePaths: '',
    dshArgs: '',
    dshArgsDirty: false
};

const content = document.querySelector('#content');
const titleNode = document.querySelector('#title');
const eyebrowNode = document.querySelector('#eyebrow');
const statusNode = document.querySelector('#status');
const toggleBtn = document.querySelector('#toggle-service');
const noticeNode = document.querySelector('#notice');
const sidebarPortNode = document.querySelector('#sidebar-port');

function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function row(...nodes) {
    const node = el('div', null, 'row');
    node.append(...nodes);
    return node;
}

function btn(text, action, className = '') {
    const node = el('button', text, className);
    node.disabled = busy;
    node.addEventListener('click', () => run(action));
    return node;
}

function card(title, description) {
    const node = el('section', null, 'card');
    if (title) node.append(el('h2', title));
    if (description) node.append(el('p', description, 'muted'));
    return node;
}

function setNotice(text, kind = '') {
    noticeState = { text: text || '', kind };
    noticeNode.textContent = noticeState.text;
    noticeNode.className = kind || '';
}

function normalizeHttpsOrigin(raw) {
    const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    if (/^[a-z0-9.-]+(?::\d+)?$/i.test(trimmed)) return `https://${trimmed}`;
    return trimmed;
}

function syncDraftFromState(force = false) {
    if (!state) return;
    if (force || !draft.dirty) {
        draft.publicUrl = state.config.publicUrl || '';
        draft.relay = state.config.relay !== false;
        draft.relayForceTcp = state.config.relayForceTcp !== false;
        draft.startOnLogin = state.config.startOnLogin === true;
        draft.dirty = false;
    }
    if (force || !draft.dshArgsDirty) {
        draft.dshArgs = JSON.stringify(state.config.agents?.dsh?.args || []);
        draft.dshArgsDirty = false;
    }
}

function formatTime(ms) {
    if (!ms) return '';
    const diff = Math.max(0, Date.now() - ms);
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m 前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h 前`;
    return new Date(ms).toLocaleDateString();
}

function sessionStatusMeta(session) {
    if (session.pendingCount > 0) return { label: `待审批 (${session.pendingCount})`, cls: 'pending' };
    if (session.active && session.thinking) return { label: '执行中', cls: 'running' };
    if (session.active) return { label: '在线等待', cls: 'ready' };
    return { label: '已结束', cls: 'stopped' };
}

function flavorClass(flavor) {
    const key = String(flavor || '').toLowerCase();
    if (['agy', 'codex', 'dsh'].includes(key)) return key;
    return '';
}

function flavorLabel(flavor) {
    const key = String(flavor || '').toLowerCase();
    return FLAVOR_LABELS[key] || (key ? key.toUpperCase() : 'AGENT');
}

function updateHeader() {
    if (!state) return;
    const meta = PAGE_META[page] || PAGE_META.connect;
    titleNode.textContent = meta.title;
    eyebrowNode.textContent = meta.eyebrow;

    let badgeClass = 'badge';
    let badgeText = PHASE_LABELS[state.phase] || state.phase;
    if (state.reloadingRunner) {
        badgeClass = 'badge warn';
        badgeText = '热重载 Runner 中（Hub 在线）';
    } else if (state.phase === 'running') {
        badgeClass = 'badge good';
        badgeText = state.port ? `运行中 · :${state.port}` : '运行中';
    } else if (state.phase === 'error') {
        badgeClass = 'badge error';
    } else if (state.phase === 'starting' || state.phase === 'stopping') {
        badgeClass = 'badge warn';
    }
    statusNode.className = badgeClass;
    statusNode.textContent = badgeText;

    toggleBtn.disabled = busy || ['starting', 'stopping'].includes(state.phase);
    if (state.phase === 'running') {
        toggleBtn.textContent = '停止服务';
        toggleBtn.className = 'ghost';
    } else {
        toggleBtn.textContent = '启动服务';
        toggleBtn.className = 'primary';
    }

    sidebarPortNode.textContent = state.port ? `本机端口：127.0.0.1:${state.port}` : '本机端口：启动后固定';
    document.querySelectorAll('#nav button').forEach(node => {
        node.classList.toggle('selected', node.dataset.page === page);
    });
}

async function run(action, options = {}) {
    if (busy) return;
    busy = true;
    updateHeader();
    if (!options.keepNotice) setNotice('');
    try {
        await action();
    } catch (error) {
        setNotice(error?.message || String(error), 'error');
    }
    try {
        await refreshData({ full: true });
    } catch (error) {
        if (!noticeState.text) setNotice(error?.message || String(error), 'error');
    } finally {
        busy = false;
        renderPage();
    }
}

async function refreshData({ full = false } = {}) {
    state = await api.state();
    syncDraftFromState(false);

    if (page === 'connect') {
        const tasks = [
            api.readiness().then(r => { readiness = r; }),
            api['active-sessions']().then(s => { activeSessionsData = s; }),
            api['access-devices']().then(d => { accessDevices = d.items || []; })
        ];
        if (state.phase !== 'running' || !state.publicUrl) {
            pairingInfo = null;
        } else if (!pairingInfo || pairingInfo.hubUrl !== state.publicUrl || Date.now() >= pairingInfo.expiresAt) {
            tasks.push(api.pairing().then(info => { pairingInfo = info; }).catch(() => { pairingInfo = null; }));
        }
        await Promise.allSettled(tasks);
    } else if (page === 'workspaces') {
        projectData = await api.projects().catch(() => ({ items: [], offline: true }));
    } else if (page === 'agents') {
        const [diag, discovered] = await Promise.allSettled([api.diagnostics(), api.agents()]);
        if (diag.status === 'fulfilled') diagnosticsData = diag.value;
        if (discovered.status === 'fulfilled') agents = discovered.value;
        else if (full && diagnosticsData?.agents) agents = diagnosticsData.agents;
    }

    if (state.error && !noticeState.text) {
        setNotice(state.error, 'error');
    }
}

function buildStatusTiles(container) {
    container.replaceChildren();
    const hubOk = Boolean(readiness.hub || state.hubAlive);
    const runnerOk = Boolean(readiness.runner);
    const probe = state.endpointProbe;

    const hubTile = el('div', null, 'status-tile');
    hubTile.append(
        el('div', null, 'status-tile-top')
    );
    hubTile.firstChild.append(el('span', '① 本机 Hub 服务', 'status-title'), el('span', null, `dot ${hubOk ? 'ok' : state.phase === 'starting' ? 'warn' : 'error'}`));
    hubTile.append(
        el('div', hubOk ? '在线常驻' : PHASE_LABELS[state.phase] || '未运行', 'status-value'),
        el('div', state.origin ? `${state.origin}${state.hubPid ? ` · PID ${state.hubPid}` : ''}` : '启动后监听本地环回固定端口', 'status-sub')
    );

    const runnerTile = el('div', null, 'status-tile');
    runnerTile.append(el('div', null, 'status-tile-top'));
    runnerTile.firstChild.append(
        el('span', '② Runner 执行器', 'status-title'),
        el('span', null, `dot ${state.reloadingRunner ? 'warn' : runnerOk ? 'ok' : 'error'}`)
    );
    runnerTile.append(
        el('div', state.reloadingRunner ? '热重载中…' : runnerOk ? '已就绪' : '未连接', 'status-value'),
        el('div', `开放 ${state.config.workspaceRoots.length} 个目录 · 活跃窗口 ${readiness.activeSessions ?? 0}${readiness.pendingApprovals ? ` · 待批 ${readiness.pendingApprovals}` : ''}`, 'status-sub')
    );

    let remoteDot = 'warn';
    let remoteTitle = '待配置或待检测';
    let remoteSub = state.publicUrl || state.config.publicUrl || '留空将使用内置 HTTPS 中继';
    if (state.phase !== 'running') {
        remoteDot = '';
        remoteTitle = '等待服务启动';
    } else if (probe && probe.url === state.publicUrl) {
        remoteDot = probe.ok ? 'ok' : 'error';
        remoteTitle = probe.ok ? `远端可达 (${probe.latencyMs}ms)` : '远端暂不可达';
        remoteSub = probe.message;
    } else if (state.linkState === 'ready') {
        remoteDot = 'ok';
        remoteTitle = '中继入口已就绪';
    } else if (state.linkState === 'waiting') {
        remoteDot = 'info';
        remoteTitle = '正在建立中继…';
    } else if (state.linkState === 'unavailable') {
        remoteDot = 'error';
        remoteTitle = '中继建立超时';
    }

    const remoteTile = el('div', null, 'status-tile');
    remoteTile.append(el('div', null, 'status-tile-top'));
    remoteTile.firstChild.append(el('span', '③ 远端固定入口', 'status-title'), el('span', null, `dot ${remoteDot}`));
    remoteTile.append(
        el('div', remoteTitle, 'status-value'),
        el('div', remoteSub, 'status-sub')
    );

    container.append(hubTile, runnerTile, remoteTile);
}

function buildProbeBanner(container) {
    container.replaceChildren();
    const probe = state.endpointProbe;
    if (!probe) return;
    const cls = probe.ok ? 'ok' : probe.state === 'not_configured' ? 'warn' : 'error';
    const banner = el('div', null, `probe-banner ${cls}`);
    banner.append(
        el('div', probe.message, probe.ok ? 'ok-text' : probe.state === 'not_configured' ? 'warn-text' : 'error-text'),
        el('div', probe.hint, 'small')
    );
    container.append(banner);
}

function buildPairingSection(container) {
    const key = JSON.stringify([state.phase, state.publicUrl, pairingInfo?.qrDataUrl || '']);
    if (container.dataset.renderKey === key) return;
    container.dataset.renderKey = key;
    container.replaceChildren();
    const pairWrap = el('div', null, 'pair-box');
    if (pairingInfo?.qrDataUrl) {
        const img = el('img', null, 'qr');
        img.src = pairingInfo.qrDataUrl;
        img.alt = 'AnyHarness 手机扫码配对二维码';
        pairWrap.append(img);
    } else {
        const msg = state.phase !== 'running'
            ? '启动服务后自动生成一次性扫码二维码'
            : state.publicUrl
                ? '正在生成一次性配对码…'
                : '配置固定 HTTPS 域名或等待内置中继就绪后生成二维码';
        pairWrap.append(el('div', msg, 'qr-placeholder'));
    }

    const info = el('div', null, 'stack');
    info.style.flex = '1';
    info.style.minWidth = '220px';
    info.append(
        el('h3', 'Android 扫码配对（配对一次，永久自动重连）'),
        el('p', state.publicUrl ? `当前配对入口：${state.publicUrl}` : '当前尚未确定外部 HTTPS 地址', 'path'),
        el('p', '一次性配对码 2 分钟内有效；使用固定域名后，手机切换 Wi-Fi 与蜂窝或重启 App 均自动重连，无需重扫。', 'muted'),
        row(
            btn('刷新配对码', async () => { pairingInfo = null; }, 'compact'),
            state.publicUrl ? btn('复制入口地址', async () => {
                await api['copy-text'](state.publicUrl);
                setNotice(`已复制 ${state.publicUrl}`, 'success');
            }, 'ghost compact') : el('span')
        )
    );
    pairWrap.append(info);
    container.append(pairWrap);
}

function buildDevicesSection(container) {
    const key = JSON.stringify(accessDevices);
    if (container.dataset.renderKey === key) return;
    container.dataset.renderKey = key;
    container.replaceChildren();
    const active = accessDevices.filter(d => !d.revoked_at);
    if (!accessDevices.length) {
        container.append(el('p', '暂无已授权手机设备。扫码后将显示在这里，支持单台独立撤销。', 'empty'));
        return;
    }
    const list = el('div', null, 'stack');
    for (const device of accessDevices) {
        const item = el('div', null, 'list-item');
        const left = el('div', null, 'list-main');
        const head = el('div', null, 'list-title');
        head.append(
            el('span', device.name || 'Android 设备'),
            el('span', device.revoked_at ? '已撤销' : '已授权', `pill ${device.revoked_at ? 'stopped' : 'ready'}`)
        );
        left.append(head, el('p', `${device.id} · ${new Date(device.created_at).toLocaleString()}`, 'path'));
        item.append(left);
        if (!device.revoked_at) {
            item.append(btn('撤销访问', () => api['revoke-device'](device.id), 'danger compact'));
        }
        list.append(item);
    }
    container.append(list);
    if (active.length > 1) {
        const actions = row(btn('撤销全部已授权设备', () => api['revoke-devices'](), 'danger compact'));
        actions.style.marginTop = '10px';
        container.append(actions);
    }
}

function buildActiveSessionsSection(container) {
    const key = JSON.stringify([state.phase, activeSessionsData.items.slice(0, 12)]);
    if (container.dataset.renderKey === key) return;
    container.dataset.renderKey = key;
    container.replaceChildren();
    if (state.phase !== 'running') {
        container.append(el('p', '启动服务后可查看本机活跃对话窗口并一键在资源管理器打开对应文件夹。', 'empty'));
        return;
    }
    if (!activeSessionsData.items.length) {
        container.append(el('p', '当前暂无对话窗口。可在手机端选择工作目录直接发起 AGY / Codex / DSH 新窗口。', 'empty'));
        return;
    }
    const list = el('div', null, 'stack');
    for (const session of activeSessionsData.items.slice(0, 12)) {
        const st = sessionStatusMeta(session);
        const item = el('div', null, 'list-item');
        const left = el('div', null, 'list-main');
        const head = el('div', null, 'list-title');
        head.append(
            el('span', flavorLabel(session.flavor), `pill ${flavorClass(session.flavor)}`),
            el('span', st.label, `pill ${st.cls}`),
            el('span', session.title),
            el('span', formatTime(session.updatedAt), 'small')
        );
        left.append(head, el('p', session.path || '未记录目录', 'path'));

        const openBtn = btn('打开文件夹', async () => {
            await api['open-folder'](session.path);
            setNotice(`已在资源管理器打开：${session.path}`, 'success');
        }, 'compact');
        if (!session.inWorkspace) {
            openBtn.disabled = true;
            openBtn.title = '该窗口目录不在当前已开放工作区范围内';
        }
        item.append(left, openBtn);
        list.append(item);
    }
    container.append(list);
}

function renderConnectPage() {
    const tiles = el('div', null, 'status-grid');
    tiles.id = 'live-status-tiles';
    buildStatusTiles(tiles);
    content.append(tiles);

    if (!state.installed) {
        const warn = card('未检测到后端二进制 (hapi.exe)');
        warn.append(el('p', '请先构建 cli/dist-exe/bun-windows-x64/hapi.exe 后再启动本机底座。', 'error-text'));
        content.append(warn);
    }

    // Card 1: Fixed HTTPS domain & tunnel settings
    const conn = card('固定 HTTPS 域名与远端入口', '推荐使用自有固定域名转发到本机固定端口，手机切网/重启永久免重扫；留空则使用内置 HTTPS 中继兜底。');
    const urlLabel = el('label', '固定 HTTPS 域名（推荐子域名，如 https://hub.still-fantasy.com）', 'field');
    const urlInput = el('input');
    urlInput.type = 'text';
    urlInput.placeholder = 'https://hub.still-fantasy.com';
    urlInput.value = draft.publicUrl;
    urlInput.addEventListener('input', () => {
        draft.publicUrl = urlInput.value;
        draft.dirty = true;
    });

    const relayCheck = el('input');
    relayCheck.type = 'checkbox';
    relayCheck.checked = draft.relay;
    relayCheck.addEventListener('change', () => { draft.relay = relayCheck.checked; draft.dirty = true; });
    const relayLabel = el('label', null, 'check');
    relayLabel.append(relayCheck, document.createTextNode(' 未填写固定域名时，自动启用内置 HTTPS 中继兜底'));

    const tcpCheck = el('input');
    tcpCheck.type = 'checkbox';
    tcpCheck.checked = draft.relayForceTcp;
    tcpCheck.addEventListener('change', () => { draft.relayForceTcp = tcpCheck.checked; draft.dirty = true; });
    const tcpLabel = el('label', null, 'check');
    tcpLabel.append(tcpCheck, document.createTextNode(' 中继优先走 TCP（适合 UDP 受限网络）'));

    const loginCheck = el('input');
    loginCheck.type = 'checkbox';
    loginCheck.checked = draft.startOnLogin;
    loginCheck.disabled = !state.packaged;
    loginCheck.addEventListener('change', () => { draft.startOnLogin = loginCheck.checked; draft.dirty = true; });
    const loginLabel = el('label', null, 'check');
    loginLabel.append(loginCheck, document.createTextNode(state.packaged ? ' 登录 Windows 时自动启动底座' : ' 登录 Windows 时自动启动底座（打包版生效）'));

    const actions = row(
        btn('保存并应用', async () => {
            const normalized = normalizeHttpsOrigin(draft.publicUrl);
            draft.publicUrl = normalized;
            const res = await api.apply({
                ...state.config,
                publicUrl: normalized,
                relay: draft.relay,
                relayForceTcp: draft.relayForceTcp,
                startOnLogin: draft.startOnLogin
            });
            draft.dirty = false;
            pairingInfo = null;
            if (normalized) {
                const probe = await api['probe-endpoint'](normalized);
                setNotice(
                    probe.ok
                        ? `固定域名 ${normalized} 已生效且探测可达（${probe.latencyMs}ms）`
                        : `配置已保存（${res.reloaded === 'full' ? '服务已平滑重启' : '已生效'}），但远端探测提示：${probe.message}`,
                    probe.ok ? 'success' : ''
                );
            } else {
                setNotice('连接设置已应用', 'success');
            }
        }, 'primary'),
        btn('检测远端可达性', async () => {
            const target = normalizeHttpsOrigin(draft.publicUrl) || state.publicUrl;
            const probe = await api['probe-endpoint'](target);
            setNotice(probe.ok ? `${probe.url} 可达（${probe.latencyMs}ms）` : `${probe.message} — ${probe.hint}`, probe.ok ? 'success' : 'error');
        }),
        btn('填入 hub.still-fantasy.com', async () => {
            draft.publicUrl = 'https://hub.still-fantasy.com';
            draft.dirty = true;
            urlInput.value = draft.publicUrl;
        }, 'ghost compact')
    );

    const probeBox = el('div');
    probeBox.id = 'live-probe-banner';
    buildProbeBanner(probeBox);

    const hostDisplay = (() => {
        try { return new URL(normalizeHttpsOrigin(draft.publicUrl) || 'https://hub.still-fantasy.com').hostname; }
        catch { return 'hub.still-fantasy.com'; }
    })();
    const portDisplay = state.port || '<本机固定端口>';
    const guide = el('details');
    guide.append(el('summary', `查看本机端口（127.0.0.1:${portDisplay}）反向代理 / 隧道转发配置参考`));
    const cfCmd = `cloudflared tunnel --url http://127.0.0.1:${portDisplay} --hostname ${hostDisplay}`;
    const nginxCfg = `server {\n    listen 443 ssl http2;\n    server_name ${hostDisplay};\n    location / {\n        proxy_pass http://127.0.0.1:${portDisplay};\n        proxy_http_version 1.1;\n        proxy_set_header Host $host;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection "upgrade";\n        proxy_buffering off;\n        proxy_read_timeout 3600s;\n    }\n}`;
    guide.append(
        el('p', `本机 Hub 固定监听 http://127.0.0.1:${portDisplay}（首次启动后持久保存在 connection.json，后续重启不变）。反向代理务必关闭缓冲（proxy_buffering off）以保证 SSE 实时流毫秒送达。`, 'small'),
        el('div', `Cloudflare Tunnel 映射目标：http://127.0.0.1:${portDisplay}\nNginx / frp 转发要点：`, 'small'),
        el('pre', nginxCfg, 'code-snippet'),
        row(
            btn('复制 Nginx 片段', async () => { await api['copy-text'](nginxCfg); setNotice('已复制 Nginx 反向代理片段', 'success'); }, 'ghost compact'),
            btn('复制 Cloudflare 示例', async () => { await api['copy-text'](cfCmd); setNotice('已复制 Cloudflare Tunnel 示例', 'success'); }, 'ghost compact')
        )
    );

    conn.append(urlLabel, urlInput, relayLabel, tcpLabel, loginLabel, actions, probeBox, guide);
    content.append(conn);

    // Card 2: Pairing QR + Authorized Devices
    const pairCard = card('手机配对与已授权设备');
    const split = el('div', null, 'split-2');
    const qrContainer = el('div');
    qrContainer.id = 'live-pairing';
    buildPairingSection(qrContainer);
    const devicesContainer = el('div');
    devicesContainer.id = 'live-devices';
    buildDevicesSection(devicesContainer);
    split.append(qrContainer, devicesContainer);
    pairCard.append(split);
    content.append(pairCard);

    // Card 3: Active Tasks with 1-click Open Folder
    const sessionsCard = card('本机活跃对话窗口', '展示当前电脑上由各原生 Agent 托管的会话；点击「打开文件夹」可在 Windows 资源管理器中安全直达对应工作目录。');
    const sessionsBox = el('div');
    sessionsBox.id = 'live-sessions';
    buildActiveSessionsSection(sessionsBox);
    sessionsCard.append(sessionsBox);
    content.append(sessionsCard);
}

async function previewProjects(paths, selected = true) {
    pendingProjects = (await api['preview-projects']([...new Set(paths)])).map(item => ({
        ...item,
        selected: selected && !item.error
    }));
    importResult = null;
}

async function importSelectedProjects() {
    if (!importAttempt) {
        const items = pendingProjects.filter(item => item.selected);
        if (!items.length) throw new Error('请选择要导入的工作目录');
        if (items.length > 100) throw new Error('一次最多导入 100 个目录，请分批确认');
        importAttempt = {
            paths: items.map(item => item.path),
            added: [...new Set(items.filter(item => !item.shared).map(item => item.path))],
            operationId: crypto.randomUUID()
        };
    }
    const { paths, added, operationId } = importAttempt;
    const roots = [...new Set([...state.config.workspaceRoots, ...added])];
    if (roots.length !== state.config.workspaceRoots.length) {
        await api.apply({ ...state.config, workspaceRoots: roots });
    }
    if ((await api.state()).phase !== 'running') await api.start();
    const result = await api['import-projects'](paths, operationId);
    if (!Array.isArray(result.items)) throw new Error('导入结果待确认，请重试核对');
    importResult = { ...result, paths, added };
    pendingProjects = [];
    importAttempt = null;
    setNotice('目录导入与工作区热更新完成，Hub 未断连。', 'success');
}

function renderWorkspacesPage() {
    const rootsCard = card(
        '开放工作区范围（热更新不断连）',
        '手机端的所有目录浏览、文件查看（≤10 MiB）与 Agent 启动均严格限制在以下目录及子目录内。增删目录仅平滑重载 Runner，Hub 保持在线不断开已连接手机。'
    );
    rootsCard.append(row(btn('添加开放目录', async () => {
        const selected = await api['choose-directory']();
        if (!selected) return;
        const res = await api.apply({ ...state.config, workspaceRoots: [...state.config.workspaceRoots, selected] });
        setNotice(
            res.reloaded === 'runner'
                ? `已添加开放目录并热重载 Runner（Hub 保持在线，PID ${res.hubPid}，手机未断连）`
                : '已保存开放目录',
            'success'
        );
    }, 'primary')));

    if (!state.config.workspaceRoots.length) {
        rootsCard.append(el('p', '尚未开放任何工作区目录。添加后，手机即可在对应目录下发起 AGY / Codex / DSH 对话窗口。', 'empty'));
    } else {
        const list = el('div', null, 'stack');
        list.style.marginTop = '12px';
        for (const root of state.config.workspaceRoots) {
            const item = el('div', null, 'list-item');
            const left = el('div', null, 'list-main');
            left.append(el('p', root, 'path'));
            item.append(
                left,
                row(
                    btn('打开文件夹', async () => { await api['open-folder'](root); }, 'ghost compact'),
                    btn('取消开放', async () => {
                        const res = await api.apply({
                            ...state.config,
                            workspaceRoots: state.config.workspaceRoots.filter(value => value !== root)
                        });
                        setNotice(
                            res.reloaded === 'runner'
                                ? `已移除开放目录并热重载 Runner（Hub PID ${res.hubPid} 保持在线）`
                                : '已移除开放目录',
                            'success'
                        );
                    }, 'danger compact')
                )
            );
            list.append(item);
        }
        rootsCard.append(list);
    }
    content.append(rootsCard);

    const projCard = card('已关联项目清单', '电脑与手机共享同一份项目列表；移除只隐藏入口，不删除本地代码或历史会话。');
    if (state.phase !== 'running' && !importAttempt) {
        projCard.append(el('p', '启动服务后可浏览并管理已关联项目。', 'empty'));
    } else {
        if (!importAttempt) {
            projCard.append(row(
                btn('多选目录导入', async () => previewProjects(await api['choose-projects']())),
                btn('从父目录自动扫描', async () => previewProjects((await api['scan-projects']()).map(v => v.path), false))
            ));
            const paste = el('details');
            paste.append(el('summary', '粘贴多行本地路径快速导入'));
            const area = el('textarea');
            area.placeholder = '每行一个本地绝对路径，例如 D:\\AIdeas\\AnyHarness';
            area.value = draft.pastePaths;
            area.addEventListener('input', () => { draft.pastePaths = area.value; });
            paste.append(area, btn('预览路径', () => previewProjects(draft.pastePaths.split(/\r?\n/).map(v => v.trim()).filter(Boolean)), 'compact'));
            projCard.append(paste);
        }

        if (pendingProjects.length) {
            const preview = el('div', null, 'probe-banner warn');
            preview.append(el('h3', '确认导入项目（范围外目录将同步热开放，Hub 不断连）'));
            for (const candidate of pendingProjects) {
                const check = el('input');
                check.type = 'checkbox';
                check.checked = candidate.selected;
                check.disabled = Boolean(candidate.error || importAttempt);
                check.addEventListener('change', () => { candidate.selected = check.checked; });
                const lbl = el('label', null, 'check');
                lbl.append(check, document.createTextNode(`${candidate.path} · ${candidate.error ?? (candidate.shared ? '已在开放范围' : '将同步开放此目录')}`));
                preview.append(lbl);
            }
            preview.append(row(
                btn(importAttempt ? '继续核对原导入' : '确认开放并导入', importSelectedProjects, 'primary compact'),
                !importAttempt ? btn('取消预览', () => { pendingProjects = []; }, 'ghost compact') : el('span')
            ));
            projCard.append(preview);
        }

        if (importResult) {
            const summary = el('div', null, 'probe-banner ok');
            for (const item of importResult.items) {
                const statusText = item.error ?? ({ created: '已导入', existing: '项目已存在', restored: '已恢复入口' }[item.status] || item.status);
                summary.append(el('div', `${item.project?.path ?? importResult.paths[Number(item.clientEntryId)]}：${statusText}`, item.status === 'failed' ? 'error-text' : 'small'));
            }
            projCard.append(summary);
        }

        const list = el('div', null, 'stack');
        list.style.marginTop = '12px';
        for (const project of projectData.items) {
            const item = el('div', null, 'list-item');
            const left = el('div', null, 'list-main');
            left.append(el('div', project.displayName, 'list-title'), el('p', project.path, 'path'));
            item.append(
                left,
                row(
                    btn('打开文件夹', async () => { await api['open-folder'](project.path); }, 'ghost compact'),
                    btn('重新关联', async () => {
                        const selected = await api['choose-directory']();
                        if (!selected) return;
                        const [target] = await api['preview-projects']([selected]);
                        if (!target.shared) throw new Error(target.error || '请先在上方添加开放目录');
                        if (window.confirm(`旧目录：${project.path}\n新目录：${target.path}\n运行中会话继续保留原启动目录。确认重新关联？`)) {
                            await api['relink-project'](project, target.path, crypto.randomUUID());
                            setNotice('已重新关联项目目录', 'success');
                        }
                    }, 'compact'),
                    btn('移除', () => api['patch-project'](project, { visibility: 'removed' }), 'danger compact')
                )
            );
            list.append(item);
        }
        if (!projectData.items.length) {
            projCard.append(el('p', '暂无已关联项目。也可直接添加上方开放目录后，由手机按目录直接开窗工作。', 'empty'));
        } else {
            projCard.append(list);
        }
    }
    content.append(projCard);
}

function buildAgentCard(agent, dshInfo) {
    const box = el('div', null, 'agent-card');
    const top = el('div', null, 'row spread');
    const left = el('div', null, 'list-main');
    const titleRow = el('div', null, 'list-title');
    titleRow.append(
        el('span', flavorLabel(agent.id), `pill ${flavorClass(agent.id)}`),
        el('span', agent.label),
        el('span', agent.found ? '已就绪' : '未发现', `pill ${agent.found ? 'ready' : 'stopped'}`),
        agent.source ? el('span', agent.source, 'small') : el('span')
    );
    left.append(titleRow, el('p', agent.executable || '未自动发现程序路径，可点击右侧「选择程序」手动绑定', 'path'));

    const actions = row(
        btn('选择程序', async () => {
            const selected = await api['choose-program']();
            if (!selected) return;
            const res = await api.apply({
                ...state.config,
                agents: {
                    ...state.config.agents,
                    [agent.id]: { executable: selected, args: state.config.agents[agent.id]?.args || [] }
                }
            });
            agents = await api.agents();
            setNotice(
                res.reloaded === 'runner'
                    ? `已绑定 ${agent.label} 并热重载 Runner（Hub 保持在线）`
                    : `已保存 ${agent.label} 可执行路径`,
                'success'
            );
        }, agent.found ? 'compact' : 'primary compact'),
        state.config.agents?.[agent.id]?.executable ? btn('清除手动绑定', async () => {
            const nextAgents = { ...state.config.agents };
            delete nextAgents[agent.id];
            await api.apply({ ...state.config, agents: nextAgents });
            agents = await api.agents();
            setNotice(`已恢复 ${agent.label} 自动发现`, 'success');
        }, 'ghost compact') : el('span'),
        btn('官方安装 / 登录', () => api.docs(agent.id), 'ghost compact')
    );
    top.append(left, actions);
    box.append(top);

    if (agent.id === 'agy') {
        box.append(el('p', '说明：支持自动发现或手动绑定 agy.exe / agy.cmd。当前无头 AGY 会话仅支持执行模式切换，不包含交互式审批弹窗。', 'small'));
    }

    if (agent.id === 'dsh') {
        const credText = dshInfo?.credentialsFound
            ? '已检测到 ~/.dsh/.credentials.yaml（仅链接引用，不复制或读取密钥内容）'
            : '未检测到 ~/.dsh/.credentials.yaml，首次使用请在本机终端登录一次 dsh';
        box.append(el('p', credText, dshInfo?.credentialsFound ? 'ok-text' : 'warn-text'));
        if (dshInfo?.aclHint) box.append(el('p', dshInfo.aclHint, 'small'));

        const details = el('details');
        details.append(el('summary', '高级：DSH ACP 启动参数（通常保持默认即可）'));
        const area = el('textarea');
        area.value = draft.dshArgs;
        area.addEventListener('input', () => {
            draft.dshArgs = area.value;
            draft.dshArgsDirty = true;
        });
        details.append(
            area,
            btn('保存并热重载参数', async () => {
                const parsed = JSON.parse(draft.dshArgs || '[]');
                await api.apply({
                    ...state.config,
                    agents: {
                        ...state.config.agents,
                        dsh: { executable: agent.executable, args: parsed }
                    }
                });
                draft.dshArgsDirty = false;
                setNotice('DSH ACP 参数已更新并热重载 Runner', 'success');
            }, 'compact')
        );
        box.append(details);
    }

    return box;
}

function renderAgentsPage() {
    // Card 1: 5-category layered diagnostics (NFR-5.1)
    const diagCard = card('五维环境分层自检', '清晰定位本机 Hub、Runner、远端固定域名、Windows 目录权限与 CLI 安装状态，避免模糊报错。');
    const headRow = row(
        btn('重新检测全部', async () => {
            if (state.publicUrl || draft.publicUrl) {
                await api['probe-endpoint'](normalizeHttpsOrigin(draft.publicUrl) || state.publicUrl);
            }
            diagnosticsData = await api.diagnostics();
            agents = diagnosticsData.agents || await api.agents();
            setNotice('环境与远端自检已完成', 'success');
        }, 'primary compact')
    );
    diagCard.append(headRow);

    const diagGrid = el('div', null, 'diag-grid');
    diagGrid.id = 'live-diagnostics';
    diagGrid.style.marginTop = '12px';
    const items = diagnosticsData?.items || [];
    for (const item of items) {
        const r = el('div', null, 'diag-row');
        const lbl = el('div', null, 'diag-label');
        lbl.append(el('span', null, `dot ${item.level}`), el('span', item.label));
        const body = el('div');
        body.append(el('div', item.message, item.level === 'ok' ? 'ok-text' : item.level === 'warn' ? 'warn-text' : 'error-text'), el('div', item.hint, 'small'));
        r.append(lbl, body);
        diagGrid.append(r);
    }
    diagCard.append(diagGrid);
    content.append(diagCard);

    // Card 2: Primary native CLIs (AGY / Codex / DSH)
    const primaryCard = card('主力原生 CLI（AGY / Codex / DSH）', '直接调用本机原生 CLI，保留各自官方 Prompt Cache 与本机认证凭据；修改程序路径时 Hub 保持在线不断连。');
    const primaryList = el('div', null, 'agent-grid');
    const primaryOrder = ['agy', 'codex', 'dsh'];
    const sortedPrimary = primaryOrder.map(id => agents.find(a => a.id === id)).filter(Boolean);
    for (const agent of sortedPrimary) {
        primaryList.append(buildAgentCard(agent, diagnosticsData?.dsh));
    }
    primaryCard.append(primaryList);

    const secondary = agents.filter(a => !primaryOrder.includes(a.id) && a.id !== 'pi');
    if (secondary.length) {
        const more = el('details');
        more.append(el('summary', `更多兼容原生 CLI（已发现 ${secondary.filter(a => a.found).length} / ${secondary.length}）`));
        const secList = el('div', null, 'agent-grid');
        secList.style.marginTop = '10px';
        for (const agent of secondary) {
            secList.append(buildAgentCard(agent, null));
        }
        more.append(secList);
        primaryCard.append(more);
    }
    content.append(primaryCard);

    // Card 3: Redacted logs & host maintenance
    const logsCard = card('脱敏运行日志与本机维护', '所有 Token、JWT、配对码与 API Key 均已前置脱敏（RL-2），绝不明文写入日志。');
    const logPre = el('pre', state.logs.join('\n') || '暂无运行日志', 'logs');
    logPre.id = 'live-logs';
    const tools = row(
        btn('刷新日志', async () => {}, 'compact'),
        btn('打开本机数据目录', () => api['open-data'](), 'ghost compact'),
        btn('更换旧共享凭据（需先停服务）', () => api.rotate(), 'danger compact')
    );
    tools.style.marginTop = '10px';
    logsCard.append(logPre, el('p', `数据目录：${state.home}`, 'path'), tools);
    content.append(logsCard);
}

function renderPage() {
    if (!state) return;
    updateHeader();
    content.replaceChildren();
    if (page === 'connect') renderConnectPage();
    else if (page === 'workspaces') renderWorkspacesPage();
    else renderAgentsPage();
}

function patchLiveRegions() {
    if (!state) return;
    updateHeader();
    if (page === 'connect') {
        const tiles = document.querySelector('#live-status-tiles');
        if (tiles) buildStatusTiles(tiles);
        const probeBox = document.querySelector('#live-probe-banner');
        if (probeBox) buildProbeBanner(probeBox);
        const pairingBox = document.querySelector('#live-pairing');
        if (pairingBox) buildPairingSection(pairingBox);
        const devicesBox = document.querySelector('#live-devices');
        if (devicesBox) buildDevicesSection(devicesBox);
        const sessionsBox = document.querySelector('#live-sessions');
        if (sessionsBox) buildActiveSessionsSection(sessionsBox);
    } else if (page === 'agents') {
        const logPre = document.querySelector('#live-logs');
        if (logPre) logPre.textContent = state.logs.join('\n') || '暂无运行日志';
    }
}

document.querySelector('#nav').addEventListener('click', event => {
    const target = event.target.closest('[data-page]');
    if (!target || target.dataset.page === page) return;
    void run(async () => {
        page = target.dataset.page;
    });
});

toggleBtn.addEventListener('click', () => {
    void run(() => (state?.phase === 'running' ? api.stop() : api.start()));
});

async function init() {
    await refreshData({ full: true });
    agents = await api.agents();
    syncDraftFromState(true);
    renderPage();
}

init().catch(error => setNotice(error?.message || String(error), 'error'));

setInterval(async () => {
    if (busy) return;
    try {
        await refreshData({ full: false });
        // Partial DOM patching only: never tear down inputs or interrupt typing.
        patchLiveRegions();
    } catch {
        // Keep background refresh quiet to avoid interrupting active work.
    }
}, 3000);

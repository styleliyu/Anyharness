import {
    api,
    state,
    $,
    setHtmlIfChanged,
    setTextIfChanged,
    escapeHtml,
    showToast,
    formatRelativeTime
} from '../store.js';
import {
    getActiveDevices,
    pairingMode,
    sanitizeDeviceModel
} from '../logic.js';
import { channelCheckFeedback, connectionInfo, connectionReadings } from '../connectionInfo.js';

function channelDisplayName(channel) {
    switch (channel) {
        case 'lan': return '局域网直连';
        case 'relay': return '远程连接';
        case 'cloudflared': return '远程连接';
        case 'custom': return '自定义域名';
        default: return '网络';
    }
}

export function updateQrCountdownText(refreshPairing) {
    const badge = $('qr-countdown');
    if (!badge) return;
    const { lan, remote } = connectionInfo(state.snapshot);
    if (!lan && !remote) {
        badge.textContent = state.snapshot?.phase === 'running' ? '等待网络' : '暂不可用';
        badge.className = 'pill pill-muted';
        return;
    }
    if (pairingMode(state.devices, state.showPairingQr) === 'paired') {
        const verified = deviceListReady();
        badge.textContent = verified ? '已配对' : '等待设备列表';
        badge.className = verified ? 'pill pill-sage' : 'pill pill-muted';
        return;
    }
    if (!state.pairing?.expiresAt) {
        badge.textContent = state.snapshot?.phase === 'running' ? '等待入口' : '未运行';
        badge.className = 'pill pill-muted';
        return;
    }
    const left = Math.max(0, Math.ceil((state.pairing.expiresAt - Date.now()) / 1000));
    if (left <= 0) {
        if (!deviceListReady()) {
            badge.textContent = '等待设备列表';
            badge.className = 'pill pill-muted';
            return;
        }
        badge.textContent = '自动刷新中…';
        badge.className = 'pill pill-warn';
        if (refreshPairing) void refreshPairing(true);
        return;
    }
    badge.textContent = `${left} 秒后刷新`;
    badge.className = left <= 15 ? 'pill pill-warn' : 'pill pill-sage';
}

let displayedLinks;

function renderAddresses(info) {
    const details = $('pairing-addresses');
    if (displayedLinks && (displayedLinks.source !== state.sessionSource
        || displayedLinks.lan !== info.lan || displayedLinks.remote !== info.remote)) details.open = false;
    displayedLinks = { ...info, source: state.sessionSource };
    const { lan, remote } = info;
    details.hidden = !lan && !remote;
    $('pairing-url-text').textContent = details.open
        ? [lan && `局域网  ${lan}`, remote && `远程  ${remote}`].filter(Boolean).join('\n') : '';
    $('copy-url-btn').disabled = !details.open || (!remote && !lan);
    $('copy-url-btn').textContent = remote ? '复制远程地址' : '复制局域网地址';
    $('copy-lan-btn').classList.toggle('hidden', !lan || !remote);
    $('copy-lan-btn').disabled = !details.open || !lan || !remote;
}

export function closeDisclosureOnEscape(event, page, trigger, close) {
    const { target } = event;
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || state.page !== page ||
        !target?.isConnected || target !== document.activeElement || target.isContentEditable ||
        target.matches('input, select, textarea') || target.closest('[hidden], .hidden, [inert], [aria-hidden="true"]') ||
        document.querySelector('dialog[open], .modal-backdrop:not(.hidden)')) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    trigger.focus();
}

function closeAddresses(event) {
    const panel = event.currentTarget;
    if (!panel.open || event.key !== 'Escape') return;
    closeDisclosureOnEscape(event, 'connect', panel.querySelector('summary'), () => {
        panel.open = false;
        renderAddresses(connectionInfo(state.snapshot));
    });
}

export function renderConnectPage(refreshPairing) {
    const snap = state.snapshot;
    const ready = state.readiness;
    if (!snap) return;

    const running = snap.phase === 'running';
    const unavailable = snap.phase === 'unavailable';
    const starting = snap.phase === 'starting' || snap.reloadingRunner;
    const hubOk = running && Boolean(ready?.hub);
    const runnerOk = running && Boolean(ready?.runner);
    const hostReady = hubOk && runnerOk;
    $('metric-hub-dot').className = `status-dot ${hostReady ? 'ok' : hubOk || snap.phase === 'starting' ? 'warn' : 'error'}`;
    $('metric-hub-val').textContent = unavailable ? '状态未知' : hostReady
        ? '服务在线'
        : hubOk
            ? '服务就绪中'
            : snap.phase === 'starting'
                ? '启动中'
                : '已停止';
    $('metric-hub-sub').textContent = unavailable ? '等待重新读取电脑状态' : hostReady
        ? '已准备好接收手机请求'
        : hubOk
            ? '正在连接工作目录和工具…'
            : snap.error ? '未能启动，请重试或查看设置中的诊断信息' : '尚未连接手机';

    const visibleWsCount = state.workspaces.filter(w => w.visible).length;
    const openDirCount = visibleWsCount || snap.config?.workspaceRoots?.length || 0;
    const synced = state.sessionStatus === 'ready';
    $('metric-runner-dot').className = `status-dot ${runnerOk && synced ? 'ok' : snap.reloadingRunner ? 'warn' : 'error'}`;
    $('metric-runner-val').textContent = synced ? `${openDirCount} 目录 · ${state.sessions.length} 窗口` : `${openDirCount} 个开放目录`;
    $('metric-runner-sub').textContent = snap.reloadingRunner
        ? '正在更新可访问的目录…'
        : state.sessionStatus === 'error' ? '窗口同步失败，稍后自动重试'
        : runnerOk && synced ? '已同步本机与手机窗口' : '等待后台服务就绪';

    const links = connectionInfo(snap);
    const { net } = connectionReadings(snap, links);
    const hasPublic = Boolean(links.remote);
    const hasLan = Boolean(links.lan);
    const bestMs = net?.bestLatencyMs;
    const grade = net?.grade || 'offline';
    const gradeLabel = net?.gradeLabel || '离线';
    const anyReady = hasPublic || hasLan;

    const dotLevel = grade === 'excellent' || grade === 'good'
        ? 'ok'
        : grade === 'degraded' || anyReady
            ? 'warn'
            : 'error';
    $('metric-remote-dot').className = `status-dot ${dotLevel}`;
    $('metric-remote-val').textContent = anyReady && typeof bestMs === 'number'
        ? `${channelDisplayName(net.activeChannel)} · ${gradeLabel}`
        : hasLan && hasPublic
            ? '双通道就绪'
            : hasLan
                ? '局域网直连就绪'
                : hasPublic
                    ? '远程连接就绪'
                    : '等待通道';

    $('metric-remote-sub').textContent = links.summary;

    const devicesReady = deviceListReady();
    const activeDevices = devicesReady ? getActiveDevices(state.devices) : [];
    const mode = pairingMode(state.devices, state.showPairingQr);
    const isPairedCollapsed = mode === 'paired';

    const onlineCount = activeDevices.filter(device => device.online).length;
    const pending = state.sessions.filter(session => session.pendingCount > 0).length;
    $('host-title').textContent = unavailable ? '暂时无法读取服务状态'
        : starting ? '正在准备工作台'
        : !running ? '启动服务，连接手机'
        : !hostReady ? '正在连接本机工作区'
        : onlineCount ? `${onlineCount} 台手机在线`
        : activeDevices.length ? '等待手机连接' : '工作台已就绪';
    $('host-detail').textContent = unavailable ? '请刷新状态，确认服务已启动后再连接手机。'
        : !running ? '服务运行后，手机就能访问你开放的目录。'
        : pending ? `${pending} 个窗口等待处理，请在手机上查看。`
        : !devicesReady ? '等待核对设备列表，可刷新状态后重试。'
        : activeDevices.length ? '在工作目录中管理手机可访问的项目。' : '打开手机端 AnyHarness，扫码配对这台电脑。';
    $('host-action').disabled = unavailable || Boolean(starting);
    $('host-action').textContent = running ? '查看工作目录' : '启动服务';
    $('pair-title').textContent = isPairedCollapsed ? '连接更多手机' : '连接 Android 手机';
    $('pair-desc').textContent = isPairedCollapsed ? '新增设备时再生成一次性二维码。' : '用手机端 AnyHarness 扫描下方二维码。';
    $('qr-frame').classList.toggle('hidden', isPairedCollapsed);
    $('qr-note').classList.toggle('hidden', isPairedCollapsed || !anyReady || !state.pairing);
    const qrImg = $('qr-img');
    const qrPlaceholder = $('qr-placeholder');
    renderAddresses(links);
    $('qr-refresh-btn').disabled = snap.phase !== 'running' || !anyReady;
    $('qr-refresh-btn').textContent = isPairedCollapsed ? '添加新手机' : '刷新二维码';

    if (isPairedCollapsed) {
        qrImg.classList.add('hidden');
        qrImg.removeAttribute('src');
        delete qrImg.dataset.lastSrc;
    } else if (anyReady && state.pairing?.qrDataUrl) {
        if (qrImg.dataset.lastSrc !== state.pairing.qrDataUrl) {
            qrImg.src = state.pairing.qrDataUrl;
            qrImg.dataset.lastSrc = state.pairing.qrDataUrl;
        }
        qrImg.classList.remove('hidden');
        qrPlaceholder.classList.add('hidden');
    } else {
        qrImg.classList.add('hidden');
        qrPlaceholder.classList.remove('hidden');
        qrImg.removeAttribute('src');
        delete qrImg.dataset.lastSrc;
        setTextIfChanged(qrPlaceholder, unavailable ? '服务状态恢复后再尝试配对' : snap.phase === 'running'
            ? (!anyReady ? '正在等待网络连接…' : devicesReady ? '正在生成一次性配对码…' : '等待核对设备列表…')
            : '启动服务后自动生成配对二维码');
    }
    updateQrCountdownText(refreshPairing);

    renderDeviceList();
}

let nextDeviceKey = 0;
let devices;

function currentDevices() {
    const source = state.snapshot?.phase === 'running' ? state.sessionSource : null;
    if (!devices || devices.source !== source) {
        devices = { source, status: source ? 'loading' : 'offline', rows: [], request: 0, editor: null, busy: false };
        state.devices = [];
        state.lastFetched.devices = 0;
    }
    return devices;
}

export function deviceListReady() {
    return currentDevices().status === 'ready';
}

function validDeviceList(items) {
    if (!Array.isArray(items)) return false;
    const ids = new Set();
    for (const item of items) {
        if (typeof item?.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id) || ids.has(item.id)
            || typeof item.namespace !== 'string' || item.namespace !== items[0].namespace
            || !Number.isSafeInteger(item.created_at) || !Number.isSafeInteger(item.version) || item.version < 0
            || !(item.revoked_at === null || (Number.isSafeInteger(item.revoked_at) && item.revoked_at > 0))) return false;
        ids.add(item.id);
    }
    return true;
}

function sameDevice(a, b) {
    return a && b && a.id === b.id && a.namespace === b.namespace && a.created_at === b.created_at;
}

function deviceLabel(raw, id) {
    const text = sanitizeDeviceModel(raw);
    if (text.length > 80 || text.toLowerCase().includes(id.slice(0, 8).toLowerCase())
        || text === '已配对手机 ' + id.slice(0, 6)) return '';
    if (/[\r\n\t]|(?:https?|wss?):\/\/|(?:\d{1,3}\.){3}\d{1,3}|(?:[\da-f]{0,4}:){2,}/i.test(text)) return '';
    if (/(?:token|password|api[_-]?key)\s*[:=]|\bbearer\s|^Error\b/i.test(text)) return '';
    return text;
}

export async function refreshDeviceList(read = api?.['access-devices']) {
    const list = currentDevices();
    if (!list.source) return false;
    const request = ++list.request;
    let result;
    try { result = await read(); } catch { /* keep paired phones collapsed until the list can be verified */ }
    if (list !== currentDevices() || request !== list.request) return false;
    if (!validDeviceList(result?.items)) {
        list.status = 'error';
        list.editor = null;
        list.rows = [];
        state.lastFetched.devices = 0;
        return false;
    }
    const previous = new Map(list.rows.map(row => [row.device.id, row]));
    list.rows = getActiveDevices(result.items).map(device => {
        const old = previous.get(device.id);
        // A rename does not advance the authorization version. A new name needs a fresh review too.
        const same = sameDevice(old?.device, device) && old.device.version === device.version
            && old.device.name === device.name && old.device.device_model === device.device_model;
        const model = deviceLabel(device.device_model, device.id);
        const name = deviceLabel(device.name, device.id) || model || '已配对手机';
        return { key: same ? old.key : String(++nextDeviceKey), device, name, model };
    });
    if (!list.rows.some(row => row.key === list.editor?.key)) list.editor = null;
    list.status = 'ready';
    state.devices = result.items;
    state.lastFetched.devices = Date.now();
    return true;
}

function renderDeviceCode(details) {
    const row = details.open && currentDevices().rows.find(item => item.key === details.dataset.deviceReview);
    const code = details.querySelector('[data-device-code]');
    setTextIfChanged(code, row ? row.device.id.slice(0, 16) + '…' : '');
}

function deviceRowHtml({ key, device, name, model }, list) {
    const editing = list.editor?.key === key;
    const locked = list.busy || list.editor;
    const seen = device.last_used_at ? '最近活跃 ' + formatRelativeTime(device.last_used_at) : '';
    const meta = [model !== name && model, seen].filter(Boolean).join(' · ');
    const paired = new Date(device.created_at).toLocaleString('zh-CN', { hour12: false });
    const label = escapeHtml(name);
    const button = (action, title, style, disabled) => `<button type="button" id="device-${action}-${key}"
        class="btn btn-xs ${style}" data-device-action="${action}" aria-label="${title} · ${label}" ${disabled ? 'disabled' : ''}>${title}</button>`;
    return `
        <article class="device-row" data-device-key="${key}" aria-labelledby="device-name-${key}">
            <div class="device-summary">
                <div class="device-name">
                    <span class="status-dot ${device.online ? 'ok' : 'muted'}"></span>
                    <span id="device-name-${key}">${label}</span>
                    <span class="pill ${device.online ? 'pill-sage' : 'pill-muted'}">${device.online ? '在线' : '离线'}</span>
                </div>
                ${meta ? `<div class="device-meta">${escapeHtml(meta)}</div>` : ''}
            </div>
            <div class="device-actions">
                ${editing
                    ? `<input type="text" class="text-input device-rename-input" id="device-input-${key}" data-device-name
                            aria-label="重命名 · ${label}" autocomplete="off" maxlength="64" ${list.busy ? 'readonly' : ''}>
                       ${button('save', '保存', 'btn-primary', list.busy)}${button('cancel', '取消', 'btn-secondary', list.busy)}`
                    : button('rename', '重命名', 'btn-secondary', locked)}
            </div>
            <details class="technical-panel device-review" data-technical data-device-review="${key}">
                <summary id="device-review-${key}" aria-label="核对与撤销 · ${label}">核对与撤销</summary>
                <div>在手机「设置 → 连接详情与诊断」中核对设备标识。</div>
                <dl class="technical-info">
                    <dt>设备标识</dt><dd data-device-code></dd>
                    <dt>配对时间</dt><dd>${escapeHtml(paired)}</dd>
                </dl>
                <p>仅断开这台手机，再次访问需要重新扫码。</p>
                ${button('revoke', '撤销这台手机', 'btn-ghost-danger', locked)}
            </details>
        </article>
    `;
}

export function renderDeviceList() {
    const list = currentDevices();
    const panel = $('device-list');
    const all = $('revoke-all-btn');
    all.classList.toggle('hidden', !list.rows.length);
    all.disabled = Boolean(list.busy || list.editor || !list.rows.length);
    all.textContent = `撤销全部 ${list.rows.length} 台`;
    panel.setAttribute('aria-busy', String(list.busy));
    if (!list.rows.length) {
        const empty = {
            loading: '正在核对设备列表…',
            error: '无法核对设备列表，请刷新状态后再试。',
            offline: '服务恢复后可查看已授权设备。',
            ready: '暂无已配对手机，扫码即可完成授权。'
        };
        setHtmlIfChanged(panel, `<div class="empty-block" role="status">${empty[list.status]}</div>`);
        return;
    }

    const active = document.activeElement;
    const focusId = panel.contains(active) && active.id;
    const selection = active?.hasAttribute?.('data-device-name') ? [active.selectionStart, active.selectionEnd] : null;
    const expanded = new Set(Array.from(panel.querySelectorAll('[data-device-review][open]'), node => node.dataset.deviceReview));
    setHtmlIfChanged(panel, '<div class="tiny-note">全部撤销会断开所有已配对手机，包括确认期间新配对的手机，并使未使用的配对码失效。</div>'
        + list.rows.map(row => deviceRowHtml(row, list)).join(''));
    for (const details of panel.querySelectorAll('[data-device-review]')) {
        if (expanded.has(details.dataset.deviceReview)) details.open = true;
        renderDeviceCode(details);
    }
    if (list.editor) {
        const input = $(`device-input-${list.editor.key}`);
        if (input.value !== list.editor.draft) input.value = list.editor.draft;
    }
    if (focusId && !active.isConnected) {
        const next = $(focusId);
        next?.focus({ preventScroll: true });
        if (selection) next?.setSelectionRange(...selection);
    }
}

function confirmedDeviceReply(action, before, name, response) {
    if (action === 'all') {
        if (!validDeviceList(response?.items) || response.items.some(item => item.revoked_at === null)) return false;
        const revoked = new Map(response.items.map(item => [item.id, item]));
        return before.every(({ device }) => {
            const next = revoked.get(device.id);
            return sameDevice(next, device) && next.version > device.version;
        });
    }
    const next = response?.device;
    const original = before[0].device;
    if (!sameDevice(next, original) || !validDeviceList([next])) return false;
    return action === 'save'
        ? next.name === name && next.revoked_at === null && next.version === original.version
        : next.revoked_at !== null && next.version > original.version;
}

export function bindDeviceEvents({ commands = api, redraw = renderDeviceList, refreshPairing } = {}) {
    const panel = $('device-list');
    const rowFor = node => {
        const container = node.closest('[data-device-key]');
        if (!container || !panel.contains(container)) return null;
        return currentDevices().rows.find(row => row.key === container.dataset.deviceKey);
    };
    async function change(action, row) {
        const list = currentDevices();
        if (state.page !== 'connect' || list.busy || !deviceListReady()) return;
        const all = action === 'all';
        if (all ? !list.rows.length : !row) return;
        const editing = Boolean(row && list.editor?.key === row.key);
        if (action === 'rename' && !list.editor) {
            list.editor = { key: row.key, draft: row.name };
            renderDeviceList();
            const input = $(`device-input-${row.key}`);
            input.focus();
            input.select();
            return;
        }
        if (action === 'cancel' && editing) {
            list.editor = null;
            renderDeviceList();
            $(`device-rename-${row.key}`)?.focus();
            return;
        }
        if (action === 'save' ? !editing : list.editor || (!all && action !== 'revoke')) return;
        const name = editing ? $(`device-input-${row.key}`).value.trim() : '';
        if (editing && (!deviceLabel(name, row.device.id) || name.length > 64)) {
            showToast('请输入 1 到 64 个字符的设备名称，请勿使用地址或凭据。', true);
            $(`device-input-${row.key}`).focus();
            return;
        }
        const before = all ? list.rows : [row];
        list.busy = true;
        renderDeviceList();
        try {
            // Check the reviewed identity against the host, not the row's position or display name.
            const fresh = await refreshDeviceList(commands['access-devices']);
            if (state.page !== 'connect' || list !== currentDevices()) return;
            const current = new Set(list.rows.map(item => item.key));
            if (!fresh || (all && before.length !== current.size) || before.some(item => !current.has(item.key))) {
                showToast('设备列表已变化或暂时无法读取，请重新核对。', true);
                return;
            }
            const result = all ? await commands['revoke-devices']()
                : editing ? await commands['rename-device'](row.device.id, name)
                    : await commands['revoke-device'](row.device.id);
            if (list !== currentDevices() || result?.cancelled) return;
            if (!confirmedDeviceReply(action, before, name, result)) throw new Error('Unconfirmed device operation');
            if (all) {
                state.showPairingQr = false;
                state.pairingRequest++;
                state.pairing = null;
            }
            list.editor = null;
            const refreshed = await refreshDeviceList(commands['access-devices']);
            if (list !== currentDevices() || state.page !== 'connect') return;
            showToast(editing ? '已更新设备名称' : all ? '已撤销全部手机授权' : '已撤销这台手机的授权');
            if (refreshed && !editing) void refreshPairing?.(false);
        } catch {
            if (list !== currentDevices()) return;
            await refreshDeviceList(commands['access-devices']);
            if (list === currentDevices() && state.page === 'connect') {
                showToast('操作结果未确认，请刷新设备列表后核对。', true);
            }
        } finally {
            list.busy = false;
            if (list === currentDevices() && state.page === 'connect') redraw();
        }
    }

    panel.addEventListener('toggle', event => {
        if (event.target.matches('[data-device-review]')) renderDeviceCode(event.target);
    }, true);
    panel.addEventListener('input', event => {
        const row = rowFor(event.target);
        const editor = currentDevices().editor;
        if (row && editor?.key === row.key && event.target.matches('[data-device-name]')) editor.draft = event.target.value;
    });
    panel.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229 || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        const row = rowFor(event.target);
        if (!row) return;
        if (event.target.matches('[data-device-name]')) {
            event.preventDefault();
            if (!event.repeat) return change(event.key === 'Enter' ? 'save' : 'cancel', row);
        } else if (event.key === 'Escape') {
            const detail = event.target.closest('[data-device-review][open]');
            if (detail) {
                event.preventDefault();
                detail.open = false;
                detail.querySelector('summary').focus();
            }
        }
    });
    panel.addEventListener('click', event => {
        const button = event.target.closest('[data-device-action]');
        if (!button || button.disabled) return;
        const action = button.dataset.deviceAction;
        if (action === 'revoke' && !button.closest('[data-device-review][open]')) return;
        return change(action, rowFor(button));
    });
    $('revoke-all-btn').addEventListener('click', () => change('all'));
}

export function bindConnectEvents({ switchPage, refreshAll, refreshPairing }) {
    bindDeviceEvents({ redraw: () => renderConnectPage(refreshPairing), refreshPairing });
    $('goto-remote-settings').addEventListener('click', () => switchPage('settings'));
    $('connect-refresh-btn').addEventListener('click', async () => {
        const button = $('connect-refresh-btn');
        button.disabled = true;
        try {
            const result = await api['probe-channels']().catch(() => null);
            await refreshAll();
            const { message, error } = channelCheckFeedback(state.snapshot, result);
            showToast(message, error);
        } catch {
            showToast('状态刷新失败，请稍后重试。', true);
        } finally {
            button.disabled = false;
        }
    });
    $('qr-refresh-btn').addEventListener('click', () => {
        state.showPairingQr = true;
        void refreshPairing(true);
    });
    bindAddressEvents();
}

export function bindAddressEvents() {
    const panel = $('pairing-addresses');
    panel.querySelector('summary').setAttribute('aria-keyshortcuts', 'Escape');
    panel.addEventListener('keydown', closeAddresses);
    panel.addEventListener('toggle', () => renderAddresses(connectionInfo(state.snapshot)));
    async function copyAddress(local) {
        const links = connectionInfo(state.snapshot);
        const target = local ? links.lan : links.remote || links.lan;
        if (!target || !$('pairing-addresses').open || displayedLinks?.source !== state.sessionSource
            || displayedLinks?.lan !== links.lan || displayedLinks?.remote !== links.remote) {
            renderAddresses(links);
            return;
        }
        try {
            await api['copy-text'](target);
            showToast(target === links.lan ? '已复制局域网地址' : '已复制远程地址');
        } catch {
            showToast('地址未能复制，请选中地址手动复制。', true);
        }
    }
    $('copy-url-btn').addEventListener('click', () => copyAddress(false));
    $('copy-lan-btn').addEventListener('click', () => copyAddress(true));
}

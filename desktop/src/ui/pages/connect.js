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
    deviceDisplayName,
    sanitizeDeviceModel
} from '../logic.js';

function channelDisplayName(channel) {
    switch (channel) {
        case 'lan': return '局域网直连';
        case 'relay': return '内置中继';
        case 'cloudflared': return 'cloudflared 隧道';
        case 'custom': return '自定义域名';
        default: return '未连接';
    }
}

export function updateQrCountdownText(refreshPairing) {
    const badge = $('qr-countdown');
    if (!badge) return;
    if (pairingMode(state.devices, state.showPairingQr) === 'paired') {
        badge.textContent = '已配对';
        badge.className = 'pill pill-sage';
        return;
    }
    if (!state.pairing?.expiresAt) {
        badge.textContent = state.snapshot?.phase === 'running' ? '等待入口' : '未运行';
        badge.className = 'pill pill-muted';
        return;
    }
    const left = Math.max(0, Math.ceil((state.pairing.expiresAt - Date.now()) / 1000));
    if (left <= 0) {
        badge.textContent = '自动刷新中…';
        badge.className = 'pill pill-warn';
        if (refreshPairing) void refreshPairing(true);
        return;
    }
    badge.textContent = `${left}s 后自动刷新`;
    badge.className = left <= 15 ? 'pill pill-warn' : 'pill pill-sage';
}

export function renderConnectPage(refreshPairing) {
    const snap = state.snapshot;
    const ready = state.readiness;
    if (!snap) return;

    const hubOk = Boolean(ready?.hub);
    const runnerOk = Boolean(ready?.runner);
    const hostReady = hubOk && runnerOk;
    $('metric-hub-dot').className = `status-dot ${hostReady ? 'ok' : hubOk || snap.phase === 'starting' ? 'warn' : 'error'}`;
    $('metric-hub-val').textContent = hostReady
        ? '单进程宿主在线'
        : hubOk
            ? '服务就绪中'
            : snap.phase === 'starting'
                ? '启动中'
                : '已停止';
    $('metric-hub-sub').textContent = hostReady
        ? `PID ${snap.hostPid ?? snap.hubPid ?? '—'} · 原生存储优先模式`
        : hubOk
            ? '正在注册本机工作区与 Agent 能力…'
            : (snap.error || '点击左下角「启动服务」上线');

    const visibleWsCount = state.workspaces.filter(w => w.visible).length;
    const openDirCount = visibleWsCount || snap.config?.workspaceRoots?.length || 0;
    const sessionCount = state.sessions.length;
    $('metric-runner-dot').className = `status-dot ${runnerOk ? 'ok' : snap.reloadingRunner ? 'warn' : 'error'}`;
    $('metric-runner-val').textContent = `${openDirCount} 目录 · ${sessionCount} 窗口`;
    $('metric-runner-sub').textContent = snap.reloadingRunner
        ? '正在热更新开放目录（零重启、手机端不断连）…'
        : runnerOk ? '已聚合本机 CLI/GUI 与手机窗口' : '等待后台服务就绪';

    const net = snap.networkHealth;
    const hasPublic = Boolean(snap.publicUrl);
    const hasLan = Boolean(snap.lanUrl);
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
    $('metric-remote-val').textContent = typeof bestMs === 'number'
        ? `${channelDisplayName(net.activeChannel)} · ${bestMs}ms (${gradeLabel})`
        : hasLan && hasPublic
            ? '双通道就绪'
            : hasLan
                ? '局域网直连就绪'
                : hasPublic
                    ? `${channelDisplayName(net?.activeChannel)}在线`
                    : '等待通道';

    const channelBits = [];
    if (hasLan) channelBits.push(`LAN ${snap.lanUrl.replace(/^http:\/\//, '')}`);
    if (hasPublic) channelBits.push(snap.publicUrl.replace(/^https:\/\//, ''));
    $('metric-remote-sub').textContent = channelBits.length
        ? channelBits.join(' · ')
        : '可在设置中切换公网通道或局域网直连';

    const activeDevices = getActiveDevices(state.devices);
    const mode = pairingMode(state.devices, state.showPairingQr);
    const isPairedCollapsed = mode === 'paired';

    const qrImg = $('qr-img');
    const qrPlaceholder = $('qr-placeholder');
    const displayEndpoint = hasPublic && hasLan
        ? `局域网：${snap.lanUrl}\n公网：${snap.publicUrl}`
        : (snap.lanUrl || snap.publicUrl || '服务运行且网络入口就绪后显示');
    $('pairing-url-text').textContent = displayEndpoint;
    $('copy-url-btn').disabled = !anyReady;
    $('qr-refresh-btn').disabled = snap.phase !== 'running' || !anyReady;
    $('qr-refresh-btn').textContent = isPairedCollapsed ? '添加新手机' : '刷新二维码';

    if (isPairedCollapsed) {
        qrImg.classList.add('hidden');
        qrPlaceholder.classList.remove('hidden');
        setTextIfChanged(qrPlaceholder, `已配对 ${activeDevices.length} 台手机（二维码已自动停用）\n点击下方「添加新手机」可展开新配对码`);
    } else if (state.pairing?.qrDataUrl) {
        if (qrImg.dataset.lastSrc !== state.pairing.qrDataUrl) {
            qrImg.src = state.pairing.qrDataUrl;
            qrImg.dataset.lastSrc = state.pairing.qrDataUrl;
        }
        qrImg.classList.remove('hidden');
        qrPlaceholder.classList.add('hidden');
    } else {
        qrImg.classList.add('hidden');
        qrPlaceholder.classList.remove('hidden');
        setTextIfChanged(qrPlaceholder, snap.phase === 'running'
            ? (anyReady ? '正在生成双地址一次性配对码…' : '正在等待网络入口就绪…')
            : '启动服务后自动生成配对二维码');
    }
    updateQrCountdownText(refreshPairing);

    $('revoke-all-btn').classList.toggle('hidden', activeDevices.length < 1);
    const listEl = $('device-list');
    const devicesHtml = !activeDevices.length
        ? '<div class="empty-block">暂无已配对手机，扫码即可完成授权。</div>'
        : activeDevices.map(dev => {
            const label = deviceDisplayName(dev);
            const cleanModel = sanitizeDeviceModel(dev.device_model);
            const model = cleanModel && cleanModel !== label ? `${cleanModel} · ` : '';
            const online = Boolean(dev.online);
            const ts = dev.last_used_at || dev.created_at;
            const seen = ts ? `最近活跃 ${formatRelativeTime(Number(ts))}` : '已授权';
            const isRenaming = state.renamingDeviceId === dev.id;
            return `
                <div class="device-row">
                    <div>
                        <div class="device-name">
                            <span class="status-dot ${online ? 'ok' : 'muted'}"></span>
                            ${isRenaming
                                ? `<input type="text" class="text-input device-rename-input" data-rename-input="${escapeHtml(dev.id)}" value="${escapeHtml(label)}" maxlength="64">`
                                : `<span>${escapeHtml(label)}</span>`
                            }
                            <span class="pill ${online ? 'pill-sage' : 'pill-muted'}">${online ? '在线' : '离线'}</span>
                        </div>
                        <div class="device-meta">${escapeHtml(model)}${escapeHtml(seen)}</div>
                    </div>
                    <div class="device-actions">
                        ${isRenaming
                            ? `<button type="button" class="btn btn-primary btn-xs" data-rename-save="${escapeHtml(dev.id)}">保存</button>
                               <button type="button" class="btn btn-secondary btn-xs" data-rename-cancel="1">取消</button>`
                            : `<button type="button" class="btn btn-secondary btn-xs" data-rename-id="${escapeHtml(dev.id)}">重命名</button>
                               <button type="button" class="btn btn-ghost-danger btn-xs" data-revoke-id="${escapeHtml(dev.id)}">撤销访问</button>`
                        }
                    </div>
                </div>
            `;
        }).join('');
    setHtmlIfChanged(listEl, devicesHtml);
}

export function bindConnectEvents({ switchPage, refreshAll, refreshPairing }) {
    $('goto-remote-settings').addEventListener('click', () => switchPage('settings'));
    $('connect-refresh-btn').addEventListener('click', async () => {
        try { await api['probe-channels'](); } catch { /* ignore */ }
        await refreshAll();
        showToast('状态与双通道延迟已刷新');
    });
    $('qr-refresh-btn').addEventListener('click', () => {
        state.showPairingQr = true;
        void refreshPairing(true);
    });
    $('copy-url-btn').addEventListener('click', async () => {
        const target = state.snapshot?.publicUrl || state.snapshot?.lanUrl;
        if (!target) return;
        try {
            await api['copy-text'](target);
            showToast('已复制入口地址');
        } catch (error) {
            showToast(error.message || '复制失败', true);
        }
    });
    $('revoke-all-btn').addEventListener('click', async () => {
        if (!window.confirm('确认撤销全部已配对手机的访问权限？撤销后所有手机需要重新扫码配对。')) {
            return;
        }
        try {
            const res = await api['revoke-devices']();
            if (res?.cancelled) return;
            state.showPairingQr = false;
            showToast('已撤销全部手机授权');
            await refreshAll();
        } catch (error) {
            showToast(error.message || '撤销失败', true);
        }
    });
}

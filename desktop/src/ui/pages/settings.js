import {
    api,
    state,
    $,
    setHtmlIfChanged,
    setTextIfChanged,
    escapeHtml,
    showToast
} from '../store.js';
import { channelCheckFeedback, connectionInfo, connectionReadings, probeSummary } from '../connectionInfo.js';
import { closeDisclosureOnEscape } from './connect.js';

function syncIngressModeUi(mode) {
    const active = mode === 'cloudflared' || mode === 'custom' ? mode : 'auto';
    for (const btn of document.querySelectorAll('[data-ingress-mode]')) {
        btn.classList.toggle('active', btn.dataset.ingressMode === active);
        btn.setAttribute('aria-pressed', String(btn.dataset.ingressMode === active));
    }
    $('ingress-cloudflared-box')?.classList.toggle('hidden', active !== 'cloudflared');
    $('ingress-custom-box')?.classList.toggle('hidden', active !== 'custom');
}

function clearNetworkEdit() {
    delete $('advanced-network').dataset.editing;
    state.urlInputDirty = false;
    state.cloudflaredDirty = false;
    $('cloudflared-token-input').value = '';
    state.proxyGuideExpanded = false;
    $('proxy-guide-toggle').setAttribute('aria-expanded', 'false');
    $('proxy-guide-body').classList.add('hidden');
}

function renderNetworkEditor() {
    const snap = state.snapshot;
    if (!snap) return;
    const cfg = snap.config ?? {};
    const mode = cfg.ingressMode || (cfg.publicUrl ? 'custom' : 'auto');
    const panel = $('advanced-network');
    const title = mode === 'custom' ? '自定义域名' : mode === 'cloudflared' ? 'Cloudflare 隧道' : '自动连接';
    const draft = panel.dataset.editing;
    const changed = state.urlInputDirty || state.cloudflaredDirty;
    setTextIfChanged($('settings-ingress-title'), !snap.config ? '更多连接设置 · 等待服务状态'
        : '更多连接设置 · ' + title + (changed ? ' · 有未保存的更改' : ''));
    $('discard-ingress-btn').classList.toggle('hidden', !changed && (!draft || draft === mode));
    syncIngressModeUi(draft || mode);
}

function hiddenDirectory(item, index) {
    const path = escapeHtml(item.path);
    const leaf = String(item.name || item.path || '').split(/[\\/]/).filter(Boolean).at(-1);
    const name = escapeHtml(leaf || '工作目录');
    return `
        <div class="hidden-row">
            <details class="technical-panel" data-technical>
                <summary aria-keyshortcuts="Escape">${name} · 核对位置</summary>
                <div class="ws-path" id="hidden-path-${index}">${path}</div>
                <button type="button" class="btn btn-secondary btn-xs" data-ws-toggle="${path}"
                    data-next-visible="true" aria-describedby="hidden-path-${index}">恢复手机访问</button>
            </details>
        </div>
    `;
}

let displayedHome;
let diagnosticSource;
let logRequest = 0;

function setLogsExpanded(open) {
    logRequest++;
    state.logsExpanded = open;
    $('logs-toggle').setAttribute('aria-expanded', String(open));
    $('logs-body').classList.toggle('hidden', !open);
    if (!open) renderLogOutput();
}

function resetDiagnostics() {
    setLogsExpanded(false);
    $('desktop-technical').open = false;
    state.logEntries = [];
    state.logFilterKeyword = '';
    $('log-filter-keyword').value = '';
}

function settingsEscape(event) {
    if (event.key !== 'Escape') return;
    if (state.logsExpanded && event.target.closest('#logs-toggle, #logs-body')) {
        return closeDisclosureOnEscape(event, 'settings', $('logs-toggle'), () => setLogsExpanded(false));
    }
    const panel = event.target.closest('#desktop-technical[open], #ota-qr-wrap[open], #settings-hidden-list details[open]');
    if (!panel) return;
    closeDisclosureOnEscape(event, 'settings', panel.querySelector('summary'), () => {
        panel.open = false;
        if (panel === $('ota-qr-wrap')) renderOtaCard();
    });
}

export function renderSettingsPage() {
    const snap = state.snapshot;
    if (!snap) return;
    const cfg = snap.config ?? {};
    const mode = cfg.ingressMode || (cfg.publicUrl ? 'custom' : 'auto');

    const homeChanged = snap.home && displayedHome && displayedHome !== snap.home;
    if (homeChanged || (diagnosticSource !== undefined && diagnosticSource !== state.sessionSource)) resetDiagnostics();
    diagnosticSource = state.sessionSource;
    if (homeChanged) {
        $('advanced-network').open = false;
        clearNetworkEdit();
    }
    if (snap.home) displayedHome = snap.home;
    renderNetworkEditor();
    for (const control of document.querySelectorAll('#page-settings [role="switch"], #advanced-network :is(button, input)')) {
        control.disabled = !snap.config;
    }

    if (!state.urlInputDirty) {
        $('public-url-input').value = cfg.publicUrl || '';
    }
    if (!state.cloudflaredDirty) {
        $('cloudflared-bin-input').value = cfg.cloudflaredBin || '';
        const tokenInput = $('cloudflared-token-input');
        tokenInput.value = '';
        tokenInput.placeholder = snap.hasCloudflaredToken
            ? '已保存令牌，留空保持不变'
            : '未保存令牌时可留空使用临时隧道';
        const cfUrlInput = $('cloudflared-public-url-input');
        if (cfUrlInput) cfUrlInput.value = cfg.publicUrl || '';
    }

    $('sw-lan').setAttribute('aria-checked', String(cfg.lanEnabled !== false));
    $('sw-overlay-vpn')?.setAttribute('aria-checked', String(cfg.allowOverlayVpn === true));
    const lanInfo = snap.ingress?.lan;
    const lanSub = !snap.config ? '暂时无法读取连接方式，请刷新状态后重试。' : lanInfo?.ready
        ? '同一网络下的手机可以直接连接这台电脑'
        : cfg.lanEnabled !== false
            ? '启动服务后自动连接可用的局域网'
            : '已关闭局域网直连，手机需要使用远程连接';
    setTextIfChanged($('settings-lan-sub'), lanSub);
    const running = snap.phase === 'running';
    setTextIfChanged($('local-service-address'), snap.phase === 'unavailable' ? '状态未知'
        : running && snap.port ? `127.0.0.1:${snap.port}` : '未启动');
    setTextIfChanged($('local-service-pid'), running ? String(snap.hostPid ?? snap.hubPid ?? '—') : '—');
    setTextIfChanged($('local-service-lan'), connectionInfo(snap).lan || '未连接');

    const { net, probe, lanProbe } = connectionReadings(snap);
    const pill = $('settings-probe-pill');
    const feedback = $('probe-feedback');
    const tunnelFailed = Boolean(running && snap.ingress?.tunnel?.error && mode === 'cloudflared');
    if (!running) {
        pill.textContent = snap.phase === 'unavailable' ? '状态未知' : snap.phase === 'starting' ? '启动中' : '未连接';
        pill.className = 'pill pill-muted';
    } else if (tunnelFailed) {
        pill.textContent = lanProbe?.ok ? '仅局域网' : '远程未连通';
        pill.className = lanProbe?.ok ? 'pill pill-warn' : 'pill pill-terra';
    } else if (net?.bestLatencyMs != null) {
        pill.textContent = `${net.gradeLabel} · ${net.bestLatencyMs}ms`;
        pill.className = `pill ${net.grade === 'degraded' ? 'pill-warn' : 'pill-sage'}`;
    } else if (probe) {
        pill.textContent = probe.ok ? `可达 · ${probe.latencyMs}ms` : '未连通';
        pill.className = `pill ${probe.ok ? 'pill-sage' : 'pill-terra'}`;
    } else {
        pill.textContent = '等待检测';
        pill.className = 'pill pill-muted';
    }

    const lines = probeSummary(probe, lanProbe, tunnelFailed);
    if (lines.length) {
        const ok = !tunnelFailed && (!lanProbe || lanProbe.ok) && (!probe || probe.ok);
        feedback.className = `probe-feedback ${ok ? 'ok' : 'error'}`;
        feedback.textContent = lines.join(' · ');
    } else {
        feedback.textContent = '';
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
    $('sw-prevent-sleep')?.setAttribute('aria-checked', String(cfg.preventSleep !== false));
    $('sw-desktop-notifications')?.setAttribute('aria-checked', String(cfg.desktopNotifications !== false));
    $('sw-close-to-tray')?.setAttribute('aria-checked', String(cfg.closeToTray !== false));
    const powerInfo = snap.powerGuard;
    const powerSub = powerInfo?.blocking
        ? `当前防休眠已激活（${powerInfo.activeSessions} 个活跃窗口运行中）`
        : cfg.preventSleep !== false
            ? '存在运行中的会话时阻止 Windows 休眠，全部空闲后自动释放'
            : '已关闭防休眠，Windows 将按系统电源策略自行休眠';
    setTextIfChanged($('settings-power-sub'), powerSub);

    const hiddenList = $('settings-hidden-list');
    const hiddenDirs = state.workspaces.filter(w => w.hidden || !w.visible);
    const hiddenHtml = !hiddenDirs.length
        ? '<div class="empty-inline">当前没有已隐藏的工作目录。</div>'
        : hiddenDirs.map(hiddenDirectory).join('');
    setHtmlIfChanged(hiddenList, hiddenHtml);

    if (Array.isArray(snap.structuredLogs) && state.logEntries.length === 0 && snap.structuredLogs.length > 0) {
        state.logEntries = snap.structuredLogs.slice(-1000);
    }
    renderLogOutput();
    if (state.page === 'settings' && !currentOtaCheck()) void refreshOta(true);
    else renderOtaCard();
}

function updateBase() {
    const { lan, remote } = connectionInfo(state.snapshot);
    return lan || remote;
}

function currentOtaCheck() {
    const check = state.otaCheck;
    return check && check.source === state.sessionSource && check.base === updateBase() ? check : null;
}

function currentDownload() {
    const check = currentOtaCheck();
    if (!check?.base || !check.info?.available) return '';
    const expected = check.base + '/anyharness/update';
    try {
        return new URL(check.info.updateUrl).href === expected ? expected : '';
    } catch {
        return '';
    }
}

async function refreshOta(silent = false) {
    const check = { source: state.sessionSource, base: updateBase(), pending: true, info: null };
    state.otaCheck = check;
    renderOtaCard();
    try {
        check.info = await api['ota-info']();
    } catch {
        if (!silent && currentOtaCheck() === check) showToast('无法读取手机安装包，请刷新后重试。', true);
    } finally {
        check.pending = false;
        if (state.otaCheck === check) renderOtaCard();
    }
}

export function renderOtaCard() {
    const check = currentOtaCheck();
    const info = check?.info;
    const qrWrap = $('ota-qr-wrap');
    const qrImg = $('ota-qr-img');
    const titleEl = $('ota-version-title');
    const subEl = $('ota-version-sub');
    const copyBtn = $('ota-copy-url-btn');
    if (!titleEl || !subEl) return;
    const copyable = Boolean(currentDownload());
    const hasCode = copyable && info.qrDataUrl?.startsWith('data:image/png;base64,');
    if (!hasCode) qrWrap.open = false;
    qrWrap.classList.toggle('hidden', !hasCode);
    if (qrWrap.open && hasCode) {
        if (qrImg.src !== info.qrDataUrl) qrImg.src = info.qrDataUrl;
    } else {
        qrImg.removeAttribute('src');
    }
    copyBtn.disabled = !copyable;
    copyBtn.classList.toggle('hidden', !copyable);
    $('ota-refresh-btn').disabled = Boolean(check?.pending);
    if (!info) {
        setTextIfChanged(titleEl, 'Android 安装包');
        setTextIfChanged(subEl, check?.pending ? '正在查找本机安装包…' : '点击「刷新检测」查找本机安装包。');
        return;
    }
    if (!info.available) {
        setTextIfChanged(titleEl, '暂未发现 Android 安装包');
        setTextIfChanged(subEl, '请确认已安装完整电脑端，再刷新检测。');
        return;
    }
    const mb = (Number(info.size || 0) / (1024 * 1024)).toFixed(1);
    setTextIfChanged(titleEl, `Android v${info.versionName} · ${mb} MB`);
    const action = hasCode ? '扫码或复制链接安装。' : '复制链接，在手机上打开。';
    setTextIfChanged(subEl, copyable
        ? (connectionInfo(state.snapshot).lan ? '手机需连接同一网络。' : '可使用远程连接。') + action
        : state.snapshot?.phase === 'running' ? '下载入口尚未就绪，请检查网络后刷新检测。' : '请先启动连接服务。');
}

export function renderLogOutput() {
    const out = $('log-output');
    if (!out) return;
    if (!state.logsExpanded || state.page !== 'settings') {
        setTextIfChanged(out, '');
        return;
    }
    const src = state.logFilterSource || 'all';
    const lvl = state.logFilterLevel || 'all';
    const kw = String(state.logFilterKeyword || '').trim().toLowerCase();
    const filtered = state.logEntries.filter(entry => {
        if (src !== 'all' && entry.source !== src) return false;
        if (lvl === 'warn' && entry.level !== 'warn' && entry.level !== 'error') return false;
        if (lvl === 'error' && entry.level !== 'error') return false;
        if (kw && !String(entry.text || '').toLowerCase().includes(kw) && !String(entry.source || '').toLowerCase().includes(kw)) return false;
        return true;
    });
    const text = filtered.length
        ? filtered.slice(-300).map(e => {
            const t = new Date(e.ts || Date.now()).toTimeString().slice(0, 8);
            return `${t} [${e.source}:${e.level}] ${e.text}`;
        }).join('\n')
        : '暂无符合条件的脱敏日志输出';
    setTextIfChanged(out, text);
    if (!state.logPaused) out.scrollTop = out.scrollHeight;
}

export function bindSettingsEvents({ refreshAll, refreshLight, renderConnectPage }) {
    $('page-settings').addEventListener('keydown', settingsEscape);
    for (const id of ['desktop-technical', 'ota-qr-wrap']) {
        $(id).querySelector('summary').setAttribute('aria-keyshortcuts', 'Escape');
    }
    $('logs-toggle').setAttribute('aria-controls', 'logs-body');
    $('logs-toggle').setAttribute('aria-keyshortcuts', 'Escape');
    $('discard-ingress-btn').addEventListener('click', () => {
        clearNetworkEdit();
        renderSettingsPage();
        $('settings-ingress-title').focus();
    });
    for (const btn of document.querySelectorAll('[data-ingress-mode]')) {
        btn.addEventListener('click', async () => {
            if (!state.snapshot?.config) return;
            const nextMode = btn.dataset.ingressMode;
            $('advanced-network').dataset.editing = nextMode;
            renderNetworkEditor();
            if (nextMode === 'auto') {
                try {
                    await api.apply({ ...state.snapshot.config, ingressMode: 'auto', publicUrl: '' });
                    clearNetworkEdit();
                    showToast('已切换至自动连接');
                    await refreshAll();
                } catch {
                    delete $('advanced-network').dataset.editing;
                    renderNetworkEditor();
                    showToast('切换失败，请检查网络后重试。', true);
                }
            }
        });
    }

    const editTunnel = () => {
        state.cloudflaredDirty = true;
        $('advanced-network').dataset.editing = 'cloudflared';
        renderNetworkEditor();
    };
    $('cloudflared-bin-input').addEventListener('input', editTunnel);
    $('cloudflared-token-input').addEventListener('input', editTunnel);
    $('cloudflared-public-url-input')?.addEventListener('input', editTunnel);

    $('pick-cloudflared-btn').addEventListener('click', async () => {
        try {
            const chosen = await api['choose-program']();
            if (chosen) {
                $('cloudflared-bin-input').value = chosen;
                editTunnel();
            }
        } catch {
            showToast('未能选择程序，请重试或手动填写位置。', true);
        }
    });

    $('save-cloudflared-btn').addEventListener('click', async () => {
        if (!state.snapshot?.config) return;
        const cloudflaredBin = $('cloudflared-bin-input').value.trim();
        const cloudflaredToken = $('cloudflared-token-input').value.trim();
        const publicUrl = $('cloudflared-public-url-input')?.value.trim() || '';
        try {
            const hasEffectiveToken = Boolean(cloudflaredToken || state.snapshot?.hasCloudflaredToken);
            await api.apply({
                ...state.snapshot.config,
                ingressMode: 'cloudflared',
                cloudflaredBin,
                cloudflaredToken,
                publicUrl: hasEffectiveToken ? publicUrl : ''
            });
            clearNetworkEdit();
            showToast('已保存并启用 Cloudflare 隧道');
            await refreshAll();
        } catch {
            showToast('隧道未启动，请检查程序位置和连接配置。', true);
        }
    });

    $('probe-channels-btn').addEventListener('click', async () => {
        try {
            const result = await api['probe-channels']();
            await refreshAll();
            const { message, error } = channelCheckFeedback(state.snapshot, result);
            showToast(message, error);
        } catch {
            showToast('网络检查失败，请稍后重试。', true);
        }
    });

    $('proxy-guide-toggle').addEventListener('click', () => {
        state.proxyGuideExpanded = !state.proxyGuideExpanded;
        $('proxy-guide-toggle').setAttribute('aria-expanded', String(state.proxyGuideExpanded));
        $('proxy-guide-body').classList.toggle('hidden', !state.proxyGuideExpanded);
    });

    $('logs-toggle').addEventListener('click', async () => {
        setLogsExpanded(!state.logsExpanded);
        if (!state.logsExpanded) return;
        const request = logRequest;
        const source = state.sessionSource;
        setTextIfChanged($('log-output'), '正在读取日志…');
        const entries = await api['logs-query']({ limit: 1000 }).catch(() => null);
        if (request !== logRequest || source !== state.sessionSource || !state.logsExpanded || state.page !== 'settings') return;
        if (Array.isArray(entries)) state.logEntries = entries;
        else showToast('无法刷新日志，稍后请重新展开。', true);
        renderLogOutput();
    });

    $('log-filter-source')?.addEventListener('change', e => {
        state.logFilterSource = e.target.value;
        renderLogOutput();
    });
    $('log-filter-level')?.addEventListener('change', e => {
        state.logFilterLevel = e.target.value;
        renderLogOutput();
    });
    $('log-filter-keyword')?.addEventListener('input', e => {
        state.logFilterKeyword = e.target.value;
        renderLogOutput();
    });
    $('log-pause-btn')?.addEventListener('click', () => {
        state.logPaused = !state.logPaused;
        setTextIfChanged($('log-pause-btn'), state.logPaused ? '恢复滚屏' : '暂停滚屏');
        if (!state.logPaused) renderLogOutput();
    });
    $('export-diag-btn')?.addEventListener('click', async () => {
        try {
            await api['export-diagnostics']();
            showToast('已复制脱敏诊断包到剪贴板');
        } catch {
            showToast('未能复制诊断信息，请稍后重试。', true);
        }
    });

    $('public-url-input').addEventListener('input', () => {
        state.urlInputDirty = true;
        $('advanced-network').dataset.editing = 'custom';
        renderNetworkEditor();
    });

    $('save-remote-btn').addEventListener('click', async () => {
        if (!state.snapshot?.config) return;
        const publicUrl = $('public-url-input').value.trim();
        const ingressMode = publicUrl ? 'custom' : 'auto';
        try {
            await api.apply({ ...state.snapshot.config, ingressMode, publicUrl });
            clearNetworkEdit();
        } catch {
            showToast('无法确认远程地址。请使用不含路径或参数的 HTTPS 地址。', true);
            return;
        }
        await refreshAll();
        if (!publicUrl) return showToast('已切回自动连接');
        const probe = await api['probe-endpoint'](publicUrl).catch(() => null);
        await refreshAll();
        showToast(probe?.ok ? '域名已保存，远程连接正常' : '域名已保存，尚未连通。请检查网络和域名配置。', !probe?.ok);
    });

    $('probe-remote-btn').addEventListener('click', async () => {
        const target = $('public-url-input').value.trim();
        if (!target) return showToast('请先填写要检测的 HTTPS 域名。', true);
        const source = state.sessionSource;
        try {
            const result = await api['probe-endpoint'](target);
            if (source !== state.sessionSource || target !== $('public-url-input').value.trim()) return;
            if (target.replace(/\/$/, '') === connectionInfo(state.snapshot).remote) {
                state.snapshot.endpointProbe = result;
                renderSettingsPage();
                renderConnectPage();
            }
            showToast(result.ok ? '远程连接正常' : '连接失败，请检查远程地址和网络。', !result.ok);
        } catch {
            showToast('连通性检测失败', true);
        }
    });

    const bindPrefSwitch = (id, key) => {
        $(id).addEventListener('click', async () => {
            if (!state.snapshot?.config) return;
            const prevVal = $(id).getAttribute('aria-checked') === 'true';
            const nextVal = !prevVal;
            $(id).setAttribute('aria-checked', String(nextVal));
            try {
                await api.apply({ ...state.snapshot.config, [key]: nextVal });
                state.snapshot.config[key] = nextVal;
                showToast('设置已更新');
                void refreshLight();
            } catch {
                $(id).setAttribute('aria-checked', String(prevVal));
                showToast('更新设置失败', true);
            }
        });
    };
    bindPrefSwitch('sw-lan', 'lanEnabled');
    bindPrefSwitch('sw-overlay-vpn', 'allowOverlayVpn');
    bindPrefSwitch('sw-relay', 'relay');
    bindPrefSwitch('sw-tcp', 'relayForceTcp');
    bindPrefSwitch('sw-autostart', 'startOnLogin');
    bindPrefSwitch('sw-prevent-sleep', 'preventSleep');
    bindPrefSwitch('sw-desktop-notifications', 'desktopNotifications');
    bindPrefSwitch('sw-close-to-tray', 'closeToTray');

    $('ota-qr-wrap').addEventListener('toggle', renderOtaCard);
    $('ota-refresh-btn')?.addEventListener('click', () => refreshOta());
    $('ota-copy-url-btn')?.addEventListener('click', async () => {
        const url = currentDownload();
        if (!url) {
            renderOtaCard();
            showToast('下载入口已变化，请重新检测后再复制。', true);
            return;
        }
        try {
            await api['copy-text'](url);
            showToast('已复制手机安装包下载链接');
        } catch {
            showToast('复制失败', true);
        }
    });

    $('open-data-btn').addEventListener('click', async () => {
        try {
            await api['open-data']();
        } catch {
            showToast('未能打开数据目录，请确认目录仍可访问。', true);
        }
    });
    $('purge-legacy-btn')?.addEventListener('click', async () => {
        const btn = $('purge-legacy-btn');
        if (btn) btn.disabled = true;
        try {
            const res = await api['purge-legacy-messages']();
            const freedKb = ((res?.freedBytes || 0) / 1024).toFixed(1);
            const deleted = res?.deletedMessages ?? 0;
            setTextIfChanged(
                $('storage-legacy-summary'),
                deleted > 0
                    ? `已清理 ${deleted} 条旧版缓存，释放 ${freedKb} KB。待发消息和计划发送已保留。`
                    : '没有需要清理的旧版缓存。'
            );
            showToast(deleted > 0 ? `已清理 ${deleted} 条旧版缓存` : '当前无旧版冗余缓存可清理');
        } catch {
            showToast('清理未确认，请重新检查旧版缓存。', true);
        } finally {
            if (btn) btn.disabled = false;
        }
    });
    $('rotate-creds-btn').addEventListener('click', async () => {
        try {
            await api.rotate();
            await refreshAll();
        } catch {
            showToast('更换失败，请先停止服务再重试。', true);
        }
    });
}

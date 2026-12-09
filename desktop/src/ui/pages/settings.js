import {
    api,
    state,
    $,
    setHtmlIfChanged,
    setTextIfChanged,
    escapeHtml,
    showToast
} from '../store.js';

function syncIngressModeUi(mode) {
    const active = mode === 'cloudflared' || mode === 'custom' ? mode : 'auto';
    for (const btn of document.querySelectorAll('[data-ingress-mode]')) {
        btn.classList.toggle('active', btn.dataset.ingressMode === active);
    }
    $('ingress-cloudflared-box')?.classList.toggle('hidden', active !== 'cloudflared');
    $('ingress-custom-box')?.classList.toggle('hidden', active !== 'custom');
}

export function renderSettingsPage() {
    const snap = state.snapshot;
    if (!snap) return;
    const cfg = snap.config ?? {};
    const mode = cfg.ingressMode || (cfg.publicUrl ? 'custom' : 'auto');

    syncIngressModeUi(mode);

    if (!state.urlInputDirty) {
        $('public-url-input').value = cfg.publicUrl || '';
    }
    if (!state.cloudflaredDirty) {
        $('cloudflared-bin-input').value = cfg.cloudflaredBin || '';
        const tokenInput = $('cloudflared-token-input');
        tokenInput.value = '';
        tokenInput.placeholder = snap.hasCloudflaredToken
            ? '已保存 Tunnel Token（留空保持不变）'
            : '可选：粘贴 Cloudflare Zero Trust Tunnel Token';
        const cfUrlInput = $('cloudflared-public-url-input');
        if (cfUrlInput) cfUrlInput.value = cfg.publicUrl || '';
    }

    $('sw-lan').setAttribute('aria-checked', String(cfg.lanEnabled !== false));
    $('sw-overlay-vpn')?.setAttribute('aria-checked', String(cfg.allowOverlayVpn === true));
    const lanInfo = snap.ingress?.lan;
    const lanSub = lanInfo?.ready
        ? `当前局域网入口：${lanInfo.url}（${lanInfo.interfaceName || '物理网卡'}）`
        : cfg.lanEnabled !== false
            ? '启动服务后自动识别本机私有局域网 IPv4（跳过虚拟网卡）'
            : '已关闭局域网监听，仅通过公网通道访问';
    setTextIfChanged($('settings-lan-sub'), lanSub);

    const net = snap.networkHealth;
    const probe = snap.endpointProbe;
    const lanProbe = snap.lanProbe;
    const pill = $('settings-probe-pill');
    const feedback = $('probe-feedback');
    if (net?.bestLatencyMs != null) {
        pill.textContent = `${net.gradeLabel} · ${net.bestLatencyMs}ms`;
        pill.className = `pill ${net.grade === 'degraded' ? 'pill-warn' : 'pill-sage'}`;
    } else if (probe) {
        pill.textContent = probe.ok ? `可达 · ${probe.latencyMs}ms` : '未连通';
        pill.className = `pill ${probe.ok ? 'pill-sage' : 'pill-terra'}`;
    } else {
        pill.textContent = mode === 'cloudflared' ? 'cloudflared 模式' : mode === 'custom' ? '待检测' : '双通道自动';
        pill.className = 'pill pill-muted';
    }

    const lines = [];
    if (lanProbe) lines.push(`局域网：${lanProbe.message}`);
    if (probe) lines.push(`公网：${probe.message}`);
    if (snap.ingress?.tunnel?.error && mode === 'cloudflared') lines.push(`cloudflared：${snap.ingress.tunnel.error}`);
    if (lines.length) {
        const ok = Boolean(lanProbe?.ok || probe?.ok);
        feedback.className = `probe-feedback ${ok ? 'ok' : 'error'}`;
        feedback.innerHTML = lines.map(l => `<div><strong>${escapeHtml(l)}</strong></div>`).join('')
            + (probe?.hint ? `<div class="tiny-note" style="margin-top:3px">${escapeHtml(probe.hint)}</div>` : '');
    } else {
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
        ? '<div class="empty-inline">当前所有自动发现目录均已对手机开放。</div>'
        : hiddenDirs.map(item => `
            <div class="hidden-row">
                <div>
                    <div class="pref-title">${escapeHtml(item.name)}</div>
                    <div class="ws-path">${escapeHtml(item.path)}</div>
                </div>
                <button type="button" class="btn btn-secondary btn-xs" data-ws-toggle="${escapeHtml(item.path)}" data-next-visible="true">恢复开放</button>
            </div>
        `).join('');
    setHtmlIfChanged(hiddenList, hiddenHtml);

    if (Array.isArray(snap.structuredLogs) && state.logEntries.length === 0 && snap.structuredLogs.length > 0) {
        state.logEntries = snap.structuredLogs.slice(-1000);
    }
    renderLogOutput();
    renderOtaCard();
}

export function renderOtaCard() {
    const info = state.otaInfo;
    const qrWrap = $('ota-qr-wrap');
    const qrImg = $('ota-qr-img');
    const titleEl = $('ota-version-title');
    const subEl = $('ota-version-sub');
    const copyBtn = $('ota-copy-url-btn');
    if (!titleEl || !subEl) return;
    if (!info) {
        setTextIfChanged(titleEl, 'Android 配套安装包（OTA）');
        setTextIfChanged(subEl, '点击「刷新检测」读取本机已构建的 Android 安装包与局域网更新二维码');
        qrWrap?.classList.add('hidden');
        copyBtn?.classList.add('hidden');
        return;
    }
    if (!info.available) {
        setTextIfChanged(titleEl, 'Android 配套安装包（暂未配置）');
        setTextIfChanged(subEl, info.reason || '尚未发现可分发的 Android APK。');
        qrWrap?.classList.add('hidden');
        copyBtn?.classList.add('hidden');
        return;
    }
    const mb = (Number(info.size || 0) / (1024 * 1024)).toFixed(1);
    setTextIfChanged(titleEl, `Android 配套包 v${info.versionName} (${info.versionCode}) · ${mb} MB`);
    setTextIfChanged(subEl, info.updateUrl ? `手机扫码或浏览器访问：${info.updateUrl}` : '启动连接服务后即可生成局域网扫码安装入口');
    if (info.qrDataUrl && qrImg && qrWrap) {
        qrImg.src = info.qrDataUrl;
        qrWrap.classList.remove('hidden');
    } else {
        qrWrap?.classList.add('hidden');
    }
    if (info.updateUrl && copyBtn) copyBtn.classList.remove('hidden');
    else copyBtn?.classList.add('hidden');
}

export function renderLogOutput() {
    const out = $('log-output');
    if (!out) return;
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
    for (const btn of document.querySelectorAll('[data-ingress-mode]')) {
        btn.addEventListener('click', async () => {
            const nextMode = btn.dataset.ingressMode;
            syncIngressModeUi(nextMode);
            if (!state.snapshot?.config) return;
            if (nextMode === 'auto') {
                try {
                    await api.apply({ ...state.snapshot.config, ingressMode: 'auto', publicUrl: '' });
                    state.urlInputDirty = false;
                    showToast('已切换至默认自动双通道（局域网直连 + 内置中继）');
                    await refreshAll();
                } catch (error) {
                    showToast(error.message || '切换接入模式失败', true);
                }
            }
        });
    }

    $('cloudflared-bin-input').addEventListener('input', () => { state.cloudflaredDirty = true; });
    $('cloudflared-token-input').addEventListener('input', () => { state.cloudflaredDirty = true; });
    $('cloudflared-public-url-input')?.addEventListener('input', () => { state.cloudflaredDirty = true; });

    $('pick-cloudflared-btn').addEventListener('click', async () => {
        const chosen = await api['choose-program']();
        if (chosen) {
            $('cloudflared-bin-input').value = chosen;
            state.cloudflaredDirty = true;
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
            state.cloudflaredDirty = false;
            showToast('已保存并启用 cloudflared 托管隧道');
            await refreshAll();
        } catch (error) {
            showToast(error.message || '启用 cloudflared 失败', true);
        }
    });

    $('probe-channels-btn').addEventListener('click', async () => {
        try {
            await api['probe-channels']();
            await refreshAll();
            showToast('已完成双通道延迟探测');
        } catch (error) {
            showToast(error.message || '探测失败', true);
        }
    });

    $('proxy-guide-toggle').addEventListener('click', () => {
        state.proxyGuideExpanded = !state.proxyGuideExpanded;
        $('proxy-guide-toggle').setAttribute('aria-expanded', String(state.proxyGuideExpanded));
        $('proxy-guide-body').classList.toggle('hidden', !state.proxyGuideExpanded);
    });

    $('logs-toggle').addEventListener('click', async () => {
        state.logsExpanded = !state.logsExpanded;
        $('logs-toggle').setAttribute('aria-expanded', String(state.logsExpanded));
        $('logs-body').classList.toggle('hidden', !state.logsExpanded);
        if (state.logsExpanded) {
            try {
                state.logEntries = await api['logs-query']({ limit: 1000 }) || [];
            } catch { /* keep existing */ }
            renderLogOutput();
        }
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
        } catch (error) {
            showToast(error.message || '导出诊断包失败', true);
        }
    });

    $('public-url-input').addEventListener('input', () => { state.urlInputDirty = true; });

    $('save-remote-btn').addEventListener('click', async () => {
        if (!state.snapshot?.config) return;
        const publicUrl = $('public-url-input').value.trim();
        const ingressMode = publicUrl ? 'custom' : 'auto';
        try {
            await api.apply({ ...state.snapshot.config, ingressMode, publicUrl });
            state.urlInputDirty = false;
            showToast(publicUrl ? '固定 HTTPS 域名已保存并生效' : '已切回自动内置中继');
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
            showToast(result.ok ? `远端入口可达 (${result.latencyMs}ms)` : (result.message || '远端入口暂不可达'), !result.ok);
        } catch (error) {
            showToast(error.message || '连通性检测失败', true);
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
            } catch (error) {
                $(id).setAttribute('aria-checked', String(prevVal));
                showToast(error.message || '更新设置失败', true);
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

    const refreshOta = async () => {
        try {
            state.otaInfo = await api['ota-info']();
            renderOtaCard();
        } catch (error) {
            showToast(error.message || '检测 Android OTA 信息失败', true);
        }
    };
    $('ota-refresh-btn')?.addEventListener('click', () => { void refreshOta(); });
    $('ota-copy-url-btn')?.addEventListener('click', async () => {
        const url = state.otaInfo?.updateUrl;
        if (!url) return;
        try {
            await api['copy-text'](url);
            showToast('已复制 Android OTA 下载页面链接');
        } catch (error) {
            showToast(error.message || '复制失败', true);
        }
    });
    void refreshOta();

    $('open-data-btn').addEventListener('click', () => api['open-data']());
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
                    ? `已清理 ${deleted} 条旧版冗余历史缓存（释放 ${freedKb} KB），待发与定时任务已保留。`
                    : '当前已无旧版冗余历史缓存，磁盘处于最精简状态。'
            );
            showToast(deleted > 0 ? `已清理 ${deleted} 条旧版缓存` : '当前无旧版冗余缓存可清理');
        } catch (error) {
            showToast(error.message || '清理旧版历史缓存失败', true);
        } finally {
            if (btn) btn.disabled = false;
        }
    });
    $('rotate-creds-btn').addEventListener('click', async () => {
        try {
            await api.rotate();
            await refreshAll();
        } catch (error) {
            showToast(error.message || '请先停止服务再更换凭据', true);
        }
    });
}

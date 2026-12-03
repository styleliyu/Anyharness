const fs = require('node:fs');
const QRCode = require('qrcode');
const { ipcMain, dialog, shell, clipboard } = require('electron');
const { AGENTS } = require('../config.cjs');

function openExternalHttps(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new Error('仅允许打开 HTTPS 官方页面');
    return shell.openExternal(url);
}

function registerIpcHandlers({
    app,
    getMainWindow,
    managerUrl,
    controller,
    trayManager,
    backend,
    home,
    applyWindowChrome
}) {
    const trusted = event => {
        const win = getMainWindow();
        if (!win || event.sender !== win.webContents || event.senderFrame?.url !== managerUrl) {
            throw new Error('此操作只允许从本机工作台发起');
        }
    };
    const handle = (name, action) => {
        ipcMain.handle(name, async (event, ...args) => {
            trusted(event);
            return action(...args);
        });
    };

    handle('state', async () => {
        trayManager.refresh();
        return { ...controller.snapshot(), installed: fs.existsSync(backend), packaged: app.isPackaged };
    });
    handle('agents', options => controller.discoverAsync(options || {}));
    handle('readiness', options => controller.readiness(options || {}));
    handle('diagnostics', options => controller.diagnostics(options || {}));
    handle('probe-endpoint', url => controller.probePublicEndpoint(url));
    handle('probe-channels', () => controller.probeAllChannels());
    handle('active-sessions', async () => {
        const res = await controller.activeSessions();
        trayManager.updateCounts({ sessions: (res.items ?? []).length });
        return res;
    });
    handle('workspaces', async options => {
        if (options?.force) trayManager.clearGitBranchCache();
        const list = await controller.listWorkspaces(options || {});
        const enriched = list.map(item => ({
            ...item,
            gitBranch: item.exists ? trayManager.readGitBranchFast(item.path) : ''
        }));
        trayManager.updateCounts({ workspaces: enriched.filter(w => w.visible).length });
        return enriched;
    });
    handle('reconcile-workspaces', async () => {
        trayManager.clearGitBranchCache();
        const res = await controller.reconcileDiscoveredWorkspaces();
        trayManager.refresh();
        return res;
    });
    handle('set-workspace-visibility', async (targetPath, visible) => {
        const res = await controller.setWorkspaceVisibility(targetPath, Boolean(visible));
        trayManager.refresh();
        return res;
    });
    handle('add-manual-workspace', async targetPath => {
        const chosen = targetPath || (await dialog.showOpenDialog(getMainWindow(), { properties: ['openDirectory'] })).filePaths[0];
        if (!chosen) return null;
        const res = await controller.addManualWorkspace(chosen);
        trayManager.refresh();
        return res;
    });
    handle('sync-local-sessions', () => controller.syncLocalSessions());
    handle('set-theme', async themeName => {
        const nextTheme = themeName === 'dark' ? 'dark' : 'light';
        applyWindowChrome(getMainWindow(), nextTheme);
        return controller.setTheme(nextTheme);
    });
    handle('open-folder', async directory => {
        const allowed = controller.resolveAllowedDirectory(directory);
        const errorMessage = await shell.openPath(allowed);
        if (errorMessage) throw new Error(`打开目录失败：${errorMessage}`);
        return { opened: allowed };
    });
    handle('copy-text', text => {
        if (typeof text !== 'string' || !text.trim()) throw new Error('复制内容为空');
        clipboard.writeText(text);
        return { copied: true };
    });
    handle('apply', async input => {
        const result = await controller.apply(input);
        applyWindowChrome(getMainWindow(), controller.config.theme);
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: controller.config.startOnLogin, path: process.execPath });
        trayManager.refresh();
        return result;
    });
    handle('save', input => {
        const config = controller.save(input);
        applyWindowChrome(getMainWindow(), config.theme);
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.startOnLogin, path: process.execPath });
        trayManager.refresh();
        return config;
    });
    handle('choose-program', async () => (await dialog.showOpenDialog(getMainWindow(), {
        properties: ['openFile'],
        filters: [{ name: 'Agent 可执行程序', extensions: ['exe', 'cmd', 'bat', 'ps1'] }]
    })).filePaths[0] ?? null);

    handle('start', async () => {
        const res = await controller.start();
        trayManager.refresh();
        return res;
    });
    handle('stop', async () => {
        const choice = await dialog.showMessageBox(getMainWindow(), {
            type: 'question',
            buttons: ['取消', '停止连接服务'],
            defaultId: 0,
            cancelId: 0,
            message: '手机将暂时离线',
            detail: '电脑上正在运行的 Agent 进程与历史会话会保留，不会终止或归档任务。'
        });
        if (choice.response === 1) {
            await controller.stop();
            trayManager.refresh();
        }
    });
    handle('pairing', async () => {
        const lanUrl = controller.ingress.getLanUrl();
        const primaryUrl = controller.publicUrl || lanUrl;
        if (controller.phase !== 'running' || !primaryUrl) return null;
        const grant = await controller.api('/api/pairing-grants', {});
        const payload = controller.ingress.buildPairingPayload({
            publicUrl: controller.publicUrl,
            lanUrl,
            accessToken: grant.accessToken
        });
        if (!payload) return null;
        return {
            qrDataUrl: await QRCode.toDataURL(payload.uri, {
                width: 240,
                margin: 2,
                color: { dark: '#1F2E28', light: '#FBF8F3' },
                errorCorrectionLevel: 'M'
            }),
            hubUrl: payload.hubUrl,
            lanUrl: payload.lanUrl,
            expiresAt: Date.now() + 110_000
        };
    });
    handle('access-devices', () => controller.phase === 'running' ? controller.api('/api/access-devices') : { items: [] });
    handle('revoke-device', id => {
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('设备身份无效');
        return controller.api(`/api/access-devices/${encodeURIComponent(id)}/revoke`, {});
    });
    handle('revoke-devices', () => controller.api('/api/access-devices/revoke-all', {}));
    handle('rotate', async () => {
        const choice = await dialog.showMessageBox(getMainWindow(), {
            type: 'warning',
            buttons: ['取消', '更换旧共享凭据'],
            defaultId: 0,
            cancelId: 0,
            message: '更换旧共享访问凭据？',
            detail: '使用旧共享凭据的客户端需重新扫码。独立设备凭据可直接在设备列表单独撤销。请先停止服务。'
        });
        if (choice.response === 1) await controller.rotatePairing();
    });
    handle('open-data', () => shell.openPath(home));
    handle('docs', id => {
        if (!AGENTS[id]) throw new Error('未知 Agent');
        return openExternalHttps(AGENTS[id].docs);
    });
}

module.exports = { registerIpcHandlers };

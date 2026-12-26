const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const QRCode = require('qrcode');
const { ipcMain, dialog, shell, clipboard } = require('electron');
const { AGENTS } = require('../config.cjs');
const {
    loadCustomAcpAgents,
    upsertCustomAcpAgent,
    removeCustomAcpAgent
} = require('../services/customAcpConfig.cjs');
const {
    inspectDshBridgeStatus,
    installDshBridge,
    uninstallDshBridge,
    restoreDshBridgeBackup
} = require('../services/dshBridgeInstaller.cjs');
const { probeCodexDaemonStatus } = require('../services/codexDaemonProbe.cjs');
const { customAcpSummaries } = require('../services/agentStartup.cjs');
const { handoffSaver } = require('../services/handoff-file.cjs');
const {
    inspectAntigravityBridgeStatus,
    launchAntigravityWithBridge,
    relaunchAntigravityWithBridge
} = require('../services/antigravityBridge.cjs');

const ALLOWED_DEV_TOOLS = new Set(['vscode', 'antigravity', 'terminal']);

function spawnDetached(command, args, cwd, options = {}) {
    const windowsHide = options.windowsHide !== undefined ? Boolean(options.windowsHide) : true;
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        try {
            const child = spawn(command, args, {
                cwd,
                detached: true,
                stdio: 'ignore',
                windowsHide
            });
            child.once('error', (error) => finish(reject, error));
            child.once('spawn', () => {
                try { child.unref(); } catch { /* ignore */ }
                finish(resolve, undefined);
            });
        } catch (error) {
            finish(reject, error);
        }
    });
}

async function openDirectoryInTool(directory, tool, controller, spawnFn = spawnDetached) {
    if (!ALLOWED_DEV_TOOLS.has(tool)) {
        throw new Error('不支持的外部工具类型');
    }
    const localAppData = process.env.LOCALAPPDATA || '';
    const candidates = [];
    const showWindow = tool === 'terminal';
    if (tool === 'vscode') {
        if (localAppData) {
            const guiExe = path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe');
            if (fs.existsSync(guiExe)) candidates.push([guiExe, [directory]]);
        }
        candidates.push(['code', [directory]]);
    } else if (tool === 'antigravity') {
        const configuredAgy = controller?.config?.agents?.agy?.executable;
        if (localAppData) {
            const agyGui = path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe');
            if (fs.existsSync(agyGui)) candidates.push([agyGui, [directory]]);
        }
        if (configuredAgy && fs.existsSync(configuredAgy) && !/\.cmd$/i.test(configuredAgy)) {
            candidates.push([configuredAgy, [directory]]);
        }
        candidates.push(['antigravity', [directory]]);
    } else if (tool === 'terminal') {
        if (process.platform === 'win32') {
            candidates.push(['wt.exe', ['-d', directory]]);
            candidates.push(['pwsh.exe', ['-NoExit', '-WorkingDirectory', directory]]);
            candidates.push(['powershell.exe', ['-NoExit', '-Command', `Set-Location -LiteralPath '${directory.replace(/'/g, "''")}'`]]);
            candidates.push(['cmd.exe', ['/k', 'cd', '/d', directory]]);
        } else {
            candidates.push(['x-terminal-emulator', []]);
        }
    }

    let lastError = null;
    for (const [cmd, args] of candidates) {
        try {
            await spawnFn(cmd, args, directory, { windowsHide: !showWindow });
            return { opened: directory, tool, command: cmd };
        } catch (error) {
            lastError = error;
        }
    }
    throw new Error(`未能启动 ${tool}：${lastError?.message || '未找到可执行程序'}`);
}

async function readOtaUpdateInfo(controller) {
    const updateDir = controller?.environment?.ANYHARNESS_UPDATE_DIR
        || (controller?.resources ? path.join(controller.resources, 'updates') : '')
        || path.resolve(__dirname, '..', '..', '..', 'android', 'app', 'build', 'outputs', 'apk', 'debug');
    const manifestPath = updateDir ? path.join(updateDir, 'manifest.json') : '';
    const apkPath = updateDir ? path.join(updateDir, 'android.apk') : '';
    let manifest = null;
    if (manifestPath && fs.existsSync(manifestPath) && fs.existsSync(apkPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            const stat = fs.statSync(apkPath);
            if (parsed && parsed.versionName && stat.size === parsed.size) {
                manifest = parsed;
            }
        } catch { /* ignore malformed manifest */ }
    }
    const baseUrl = controller?.ingress?.getLanUrl?.() || controller?.publicUrl || '';
    const updateUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}/anyharness/update` : '';
    if (!manifest) {
        return {
            available: false,
            updateDir,
            updateUrl,
            reason: '尚未检测到配套 Android 安装包（manifest.json + android.apk）。'
        };
    }
    const qrDataUrl = updateUrl
        ? await QRCode.toDataURL(updateUrl, {
            width: 200,
            margin: 2,
            color: { dark: '#1F2E28', light: '#FBF8F3' },
            errorCorrectionLevel: 'M'
        })
        : '';
    return {
        available: true,
        updateDir,
        updateUrl,
        qrDataUrl,
        versionName: manifest.versionName,
        versionCode: manifest.versionCode,
        size: manifest.size,
        buildType: manifest.buildType || 'release'
    };
}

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
        return {
            ...controller.snapshot(),
            appVersion: typeof app.getVersion === 'function' ? app.getVersion() : '',
            installed: fs.existsSync(backend),
            packaged: app.isPackaged
        };
    });
    handle('agents', options => controller.discoverAsync(options || {}));
    handle('readiness', options => controller.readiness(options || {}));
    handle('diagnostics', options => controller.diagnostics(options || {}));
    handle('probe-endpoint', url => controller.probePublicEndpoint(url));
    handle('probe-channels', () => controller.probeAllChannels());
    handle('activity-review', range => controller.activityReview(range));
    handle('save-handoff', handoffSaver({ getMainWindow, managerUrl, dialog, controller }));
    handle('active-sessions', async () => {
        const res = await controller.activeSessions();
        const activeCount = (res.items ?? []).filter(s => s.active).length;
        controller.updatePowerGuard(activeCount);
        trayManager.observeSessions(res.items ?? []);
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
    handle('open-in-tool', async (directory, tool) => {
        const allowed = controller.resolveAllowedDirectory(directory);
        return openDirectoryInTool(allowed, String(tool || '').trim().toLowerCase(), controller);
    });
    handle('ota-info', () => readOtaUpdateInfo(controller));
    handle('restart-runner', async () => {
        await controller.reloadRunner(controller.config);
        trayManager.refresh();
        return { restarted: true };
    });
    handle('copy-text', text => {
        if (typeof text !== 'string' || !text.trim()) throw new Error('复制内容为空');
        clipboard.writeText(text);
        return { copied: true };
    });
    handle('apply', async input => {
        const result = await controller.apply(input);
        applyWindowChrome(getMainWindow(), controller.config.theme);
        if (app.isPackaged) {
            app.setLoginItemSettings({
                openAtLogin: controller.config.startOnLogin,
                path: process.execPath,
                args: ['--hidden']
            });
        }
        trayManager.refresh();
        return result;
    });
    handle('save', input => {
        const config = controller.save(input);
        applyWindowChrome(getMainWindow(), config.theme);
        if (app.isPackaged) {
            app.setLoginItemSettings({
                openAtLogin: config.startOnLogin,
                path: process.execPath,
                args: ['--hidden']
            });
        }
        trayManager.refresh();
        return controller.snapshot().config;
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
    handle('rename-device', (id, name) => controller.renameDevice(id, name));
    handle('revoke-device', async id => {
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('设备身份无效');
        const choice = await dialog.showMessageBox(getMainWindow(), {
            type: 'warning',
            buttons: ['取消', '撤销该设备'],
            defaultId: 0,
            cancelId: 0,
            message: '确认撤销该手机设备的访问授权？',
            detail: '撤销后该手机将立即断开连接，需重新扫描二维码配对。'
        });
        if (choice.response !== 1) return { cancelled: true };
        return controller.api(`/api/access-devices/${encodeURIComponent(id)}/revoke`, {});
    });
    handle('revoke-devices', async () => {
        const choice = await dialog.showMessageBox(getMainWindow(), {
            type: 'warning',
            buttons: ['取消', '撤销全部设备'],
            defaultId: 0,
            cancelId: 0,
            message: '确认撤销全部已配对手机？',
            detail: '所有已配对手机都将立即断开，需重新扫码配对。'
        });
        if (choice.response !== 1) return { cancelled: true };
        return controller.api('/api/access-devices/revoke-all', {});
    });
    handle('logs-query', filter => controller.logRing.query(filter || {}));
    handle('export-diagnostics', async () => {
        const version = typeof app.getVersion === 'function' ? app.getVersion() : '';
        const bundle = await controller.buildDiagnosticBundle(version);
        clipboard.writeText(bundle);
        return { copied: true, length: bundle.length };
    });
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
    handle('get-agent-defaults', async () => {
        if (controller.phase !== 'running') return { offline: true, defaults: {} };
        return controller.api('/api/agent-defaults');
    });
    handle('save-agent-defaults', async payload => {
        if (controller.phase !== 'running') throw new Error('后台服务未运行，请先启动连接服务');
        return controller.api('/api/agent-defaults', payload || {}, 'PUT');
    });
    handle('get-capabilities-catalog', async (refresh = false) => {
        if (controller.phase !== 'running') return { offline: true, agents: {} };
        return controller.api(`/api/capabilities/catalog${refresh ? '?refresh=true' : ''}`);
    });
    handle('get-storage-status', async () => {
        if (controller.phase !== 'running') return { offline: true };
        return controller.api('/api/storage/sqlite');
    });
    handle('purge-legacy-messages', async () => {
        if (controller.phase !== 'running') throw new Error('后台服务未运行，请先启动连接服务');
        return controller.api('/api/storage/purge-legacy-messages', {});
    });
    handle('get-custom-acp-agents', async () => ({
        agents: customAcpSummaries(loadCustomAcpAgents())
    }));
    handle('save-custom-acp-agent', async payload => ({
        agents: customAcpSummaries(upsertCustomAcpAgent(payload))
    }));
    handle('delete-custom-acp-agent', async id => ({
        agents: customAcpSummaries(removeCustomAcpAgent(id))
    }));
    handle('dsh-bridge-status', async () => inspectDshBridgeStatus());
    handle('dsh-bridge-install', async () => installDshBridge({
        hostOrigin: controller.origin || (controller.port ? `http://127.0.0.1:${controller.port}` : 'http://127.0.0.1:3006')
    }));
    handle('dsh-bridge-uninstall', async () => uninstallDshBridge());
    handle('dsh-bridge-restore', async () => restoreDshBridgeBackup());
    handle('codex-daemon-status', async () => probeCodexDaemonStatus({
        openWorkspaces: controller.config?.workspaceRoots ?? []
    }));
    handle('agy-bridge-status', async (port) => inspectAntigravityBridgeStatus({ port }));
    handle('launch-antigravity-bridge', async (payload = {}) => {
        const rawDir = typeof payload?.directory === 'string' && payload.directory.trim()
            ? controller.resolveAllowedDirectory(payload.directory)
            : '';
        const result = await launchAntigravityWithBridge({
            directory: rawDir,
            port: payload?.port,
            disableBackgroundThrottle: payload?.disableBackgroundThrottle !== false,
            controller,
            spawnFn: spawnDetached
        });
        if (result.status === 'single_instance_locked') {
            await dialog.showMessageBox(getMainWindow(), {
                type: 'warning',
                buttons: ['我知道了'],
                defaultId: 0,
                message: '请先彻底退出正在运行的 Antigravity（含托盘图标）',
                detail: result.message
            });
        }
        return result;
    });
    handle('relaunch-antigravity-bridge', async (payload = {}) => {
        const rawDir = typeof payload?.directory === 'string' && payload.directory.trim()
            ? controller.resolveAllowedDirectory(payload.directory)
            : '';
        return await relaunchAntigravityWithBridge({
            directory: rawDir,
            port: payload?.port,
            confirmed: payload?.confirmed === true,
            forceHungTray: payload?.forceHungTray === true,
            allowInterruptActive: payload?.allowInterruptActive === true,
            disableBackgroundThrottle: payload?.disableBackgroundThrottle !== false,
            allowRemote: true,
            controller,
            spawnFn: spawnDetached
        });
    });
    handle('hot-swap-backend', async (payload = {}) => controller.hotSwapBackend(payload));
}

module.exports = { registerIpcHandlers, spawnDetached };

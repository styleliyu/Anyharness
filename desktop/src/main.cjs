const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Tray, Menu, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const QRCode = require('qrcode');
const { Controller } = require('./controller.cjs');

app.setName('AnyHarness');
if (process.env.ANYHARNESS_DESKTOP_HOME) app.setPath('userData', path.join(process.env.ANYHARNESS_DESKTOP_HOME, 'browser'));
app.setAppUserModelId('app.anyharness.desktop');
if (!app.requestSingleInstanceLock()) app.quit();
let main, tray, controller, quitting = false;
const managerUrl = 'anyharness://workbench/index.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'anyharness', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const THEME_CHROME = {
    light: { bg: '#F5EFE6', overlayColor: '#EDE5D8', symbolColor: '#1F2E28' },
    dark: { bg: '#191816', overlayColor: '#141311', symbolColor: '#F2ECE1' }
};

function applyWindowChrome(win, themeName) {
    if (!win || win.isDestroyed()) return;
    const palette = THEME_CHROME[themeName === 'dark' ? 'dark' : 'light'];
    try { win.setBackgroundColor(palette.bg); } catch { /* ignore */ }
    if (process.platform === 'win32' && typeof win.setTitleBarOverlay === 'function') {
        try {
            win.setTitleBarOverlay({
                color: palette.overlayColor,
                symbolColor: palette.symbolColor,
                height: 42
            });
        } catch { /* ignore on unsupported platforms */ }
    }
}

function readGitBranchFast(directory) {
    try {
        let headPath = path.join(directory, '.git', 'HEAD');
        const gitPath = path.join(directory, '.git');
        if (!fs.existsSync(gitPath)) return '';
        const st = fs.statSync(gitPath);
        if (st.isFile()) {
            const pointer = fs.readFileSync(gitPath, 'utf8').trim();
            const match = pointer.match(/^gitdir:\s*(.+)$/i);
            if (!match) return '';
            const resolved = path.isAbsolute(match[1]) ? match[1] : path.resolve(directory, match[1]);
            headPath = path.join(resolved, 'HEAD');
        }
        if (!fs.existsSync(headPath)) return '';
        const head = fs.readFileSync(headPath, 'utf8').trim();
        const refMatch = head.match(/^ref:\s+refs\/heads\/(.+)$/);
        if (refMatch) return refMatch[1].trim();
        return head.slice(0, 7);
    } catch {
        return '';
    }
}

function trusted(event) {
    if (!main || event.sender !== main.webContents || event.senderFrame?.url !== managerUrl) {
        throw new Error('此操作只允许从本机工作台发起');
    }
}
function handle(name, action) {
    ipcMain.handle(name, async (event, ...args) => { trusted(event); return action(...args); });
}
function external(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new Error('仅允许打开 HTTPS 官方页面');
    return shell.openExternal(url);
}
function reveal() {
    if (!main) return;
    main.show();
    main.focus();
}

let cachedTrayCounts = { workspaces: 0, sessions: 0 };
function refreshTrayMenu() {
    if (!tray || !controller) return;
    const running = controller.phase === 'running';
    const portText = controller.port ? `:${controller.port}` : '';
    const statusLabel = running
        ? `● 运行中 (${portText}) · ${controller.config.workspaceRoots.length} 目录 / ${cachedTrayCounts.sessions} 窗口`
        : controller.phase === 'starting'
            ? '◐ 正在启动连接服务…'
            : '○ 连接服务已停止';
    tray.setToolTip(`AnyHarness · ${statusLabel}`);
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: statusLabel, enabled: false },
        { type: 'separator' },
        { label: '打开 AnyHarness 主界面', click: reveal },
        running
            ? { label: '停止连接服务', click: () => { void controller.stop().finally(refreshTrayMenu); } }
            : { label: '启动连接服务', click: () => { void controller.start().catch(() => {}).finally(refreshTrayMenu); } },
        { type: 'separator' },
        { label: '退出底座（Agent 进程保持独立运行）', click: () => app.quit() }
    ]));
}

app.on('second-instance', () => { if (main) reveal(); });

app.whenReady().then(async () => {
    const assets = {
        '/index.html': ['index.html', 'text/html; charset=utf-8'],
        '/renderer.js': ['renderer.js', 'text/javascript; charset=utf-8'],
        '/style.css': ['style.css', 'text/css; charset=utf-8']
    };
    protocol.handle('anyharness', request => {
        const url = new URL(request.url);
        const asset = url.hostname === 'workbench' && request.method === 'GET' ? assets[url.pathname] : null;
        if (!asset) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(path.join(__dirname, asset[0])), {
            headers: { 'Content-Type': asset[1], 'Cache-Control': 'no-store' }
        });
    });

    const home = process.env.ANYHARNESS_DESKTOP_HOME || path.join(app.getPath('userData'), 'workbench');
    const backend = app.isPackaged
        ? path.join(process.resourcesPath, 'backend', 'hapi.exe')
        : path.join(__dirname, '..', '..', 'cli', 'dist-exe', 'bun-windows-x64', 'hapi.exe');
    controller = new Controller(home, backend, app.isPackaged ? process.resourcesPath : undefined);
    const initialTheme = controller.config.theme === 'dark' ? 'dark' : 'light';
    const initialChrome = THEME_CHROME[initialTheme];

    main = new BrowserWindow({
        width: 1180,
        height: 800,
        minWidth: 920,
        minHeight: 640,
        title: 'AnyHarness',
        show: !process.argv.includes('--hidden-test'),
        backgroundColor: initialChrome.bg,
        titleBarStyle: 'hidden',
        titleBarOverlay: process.platform === 'win32'
            ? { color: initialChrome.overlayColor, symbolColor: initialChrome.symbolColor, height: 42 }
            : false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    main.setMenuBarVisibility(false);
    main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    main.webContents.on('will-navigate', (event, url) => { if (url !== managerUrl) event.preventDefault(); });
    main.on('close', event => { if (!quitting) { event.preventDefault(); main.hide(); } });

    handle('state', async () => {
        refreshTrayMenu();
        return { ...controller.snapshot(), installed: fs.existsSync(backend), packaged: app.isPackaged };
    });
    handle('agents', () => controller.discover());
    handle('readiness', () => controller.readiness());
    handle('diagnostics', () => controller.diagnostics());
    handle('probe-endpoint', url => controller.probePublicEndpoint(url));
    handle('active-sessions', async () => {
        const res = await controller.activeSessions();
        cachedTrayCounts.sessions = (res.items ?? []).length;
        refreshTrayMenu();
        return res;
    });
    handle('workspaces', async () => {
        const list = await controller.listWorkspaces();
        const enriched = list.map(item => ({
            ...item,
            gitBranch: item.exists ? readGitBranchFast(item.path) : ''
        }));
        cachedTrayCounts.workspaces = enriched.filter(w => w.visible).length;
        refreshTrayMenu();
        return enriched;
    });
    handle('reconcile-workspaces', async () => {
        const res = await controller.reconcileDiscoveredWorkspaces();
        refreshTrayMenu();
        return res;
    });
    handle('set-workspace-visibility', async (targetPath, visible) => {
        const res = await controller.setWorkspaceVisibility(targetPath, Boolean(visible));
        refreshTrayMenu();
        return res;
    });
    handle('add-manual-workspace', async targetPath => {
        const chosen = targetPath || (await dialog.showOpenDialog(main, { properties: ['openDirectory'] })).filePaths[0];
        if (!chosen) return null;
        const res = await controller.addManualWorkspace(chosen);
        refreshTrayMenu();
        return res;
    });
    handle('sync-local-sessions', () => controller.syncLocalSessions());
    handle('set-theme', async themeName => {
        const nextTheme = themeName === 'dark' ? 'dark' : 'light';
        applyWindowChrome(main, nextTheme);
        const nextConfig = { ...controller.config, theme: nextTheme };
        await controller.apply(nextConfig);
        return { theme: nextTheme };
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
        applyWindowChrome(main, controller.config.theme);
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: controller.config.startOnLogin, path: process.execPath });
        refreshTrayMenu();
        return result;
    });
    handle('save', input => {
        const config = controller.save(input);
        applyWindowChrome(main, config.theme);
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.startOnLogin, path: process.execPath });
        refreshTrayMenu();
        return config;
    });
    handle('projects', () => controller.projects());
    handle('preview-projects', paths => controller.previewProjects(paths));
    handle('import-projects', (paths, operationId) => controller.importProjects(paths, operationId));
    handle('patch-project', (project, changes) => controller.patchProject(project, changes));
    handle('relink-project', (project, directory, operationId) => controller.relinkProject(project, directory, operationId));
    handle('choose-projects', async () => (await dialog.showOpenDialog(main, { properties: ['openDirectory', 'multiSelections'] })).filePaths);
    handle('scan-projects', async () => {
        const parent = (await dialog.showOpenDialog(main, { title: '选择项目所在的父目录', properties: ['openDirectory'] })).filePaths[0];
        return parent ? require('./projects.cjs').scanProjects(parent) : [];
    });
    handle('choose-directory', async () => (await dialog.showOpenDialog(main, { properties: ['openDirectory'] })).filePaths[0] ?? null);
    handle('choose-program', async () => (await dialog.showOpenDialog(main, {
        properties: ['openFile'],
        filters: [{ name: 'Agent 可执行程序', extensions: ['exe', 'cmd', 'bat', 'ps1'] }]
    })).filePaths[0] ?? null);

    handle('start', async () => {
        const res = await controller.start();
        refreshTrayMenu();
        return res;
    });
    handle('stop', async () => {
        const choice = await dialog.showMessageBox(main, {
            type: 'question',
            buttons: ['取消', '停止连接服务'],
            defaultId: 0,
            cancelId: 0,
            message: '手机将暂时离线',
            detail: '电脑上正在运行的 Agent 进程与历史会话会保留，不会终止或归档任务。'
        });
        if (choice.response === 1) {
            await controller.stop();
            refreshTrayMenu();
        }
    });
    handle('pairing', async () => {
        if (controller.phase !== 'running' || !controller.publicUrl) return null;
        const grant = await controller.api('/api/pairing-grants', {});
        const params = new URLSearchParams({ hub: controller.publicUrl, code: grant.accessToken });
        return {
            qrDataUrl: await QRCode.toDataURL(`hapicompanion://bind?${params}`, {
                width: 240,
                margin: 2,
                color: { dark: '#1F2E28', light: '#FBF8F3' },
                errorCorrectionLevel: 'M'
            }),
            hubUrl: controller.publicUrl,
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
        const choice = await dialog.showMessageBox(main, {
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
        const { AGENTS } = require('./config.cjs');
        if (!AGENTS[id]) throw new Error('未知 Agent');
        return external(AGENTS[id].docs);
    });

    tray = new Tray(await app.getFileIcon(process.execPath));
    refreshTrayMenu();
    tray.on('double-click', reveal);

    await main.loadURL(managerUrl);
    if (!process.argv.includes('--hidden-test') && fs.existsSync(backend)) {
        controller.start()
            .catch(error => { controller.error = error.message; })
            .finally(refreshTrayMenu);
    }
}).catch(error => {
    if (process.argv.includes('--hidden-test')) console.error(error.message);
    else dialog.showErrorBox('AnyHarness 无法启动', error.message);
    app.exit(1);
});

app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    Promise.resolve(controller?.stopProcesses()).finally(() => { app.quit(); });
});
app.on('window-all-closed', () => { /* tray and owned services stay alive */ });

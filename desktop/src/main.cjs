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

    main = new BrowserWindow({
        width: 1120,
        height: 780,
        minWidth: 880,
        minHeight: 620,
        title: 'AnyHarness 底座',
        show: !process.argv.includes('--hidden-test'),
        backgroundColor: '#0d1015',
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

    handle('state', async () => ({ ...controller.snapshot(), installed: fs.existsSync(backend), packaged: app.isPackaged }));
    handle('agents', () => controller.discover());
    handle('readiness', () => controller.readiness());
    handle('diagnostics', () => controller.diagnostics());
    handle('probe-endpoint', url => controller.probePublicEndpoint(url));
    handle('active-sessions', () => controller.activeSessions());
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
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: controller.config.startOnLogin, path: process.execPath });
        return result;
    });
    handle('save', input => {
        const config = controller.save(input);
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.startOnLogin, path: process.execPath });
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

    handle('start', () => controller.start());
    handle('stop', async () => {
        const choice = await dialog.showMessageBox(main, {
            type: 'question',
            buttons: ['取消', '停止连接服务'],
            defaultId: 0,
            cancelId: 0,
            message: '手机将暂时离线',
            detail: '电脑上正在运行的 Agent 进程与历史会话会保留，不会终止或归档任务。'
        });
        if (choice.response === 1) await controller.stop();
    });
    handle('pairing', async () => {
        if (controller.phase !== 'running' || !controller.publicUrl) return null;
        const grant = await controller.api('/api/pairing-grants', {});
        const params = new URLSearchParams({ hub: controller.publicUrl, code: grant.accessToken });
        return {
            qrDataUrl: await QRCode.toDataURL(`hapicompanion://bind?${params}`, { width: 240, margin: 2, errorCorrectionLevel: 'M' }),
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
    tray.setToolTip('AnyHarness · 本机底座与手机连接');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: '打开 AnyHarness 底座', click: reveal },
        { type: 'separator' },
        { label: '退出底座（手机离线，任务保留）', click: () => app.quit() }
    ]));
    tray.on('double-click', reveal);

    await main.loadURL(managerUrl);
    if (!process.argv.includes('--hidden-test') && fs.existsSync(backend)) {
        controller.start().catch(error => { controller.error = error.message; });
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

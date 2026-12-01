const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const QRCode = require('qrcode');
const { Controller } = require('./controller.cjs');

app.setName('AnyHarness');
if (process.env.ANYHARNESS_DESKTOP_HOME) app.setPath('userData', path.join(process.env.ANYHARNESS_DESKTOP_HOME, 'browser'));
app.setAppUserModelId('app.anyharness.desktop');
if (!app.requestSingleInstanceLock()) app.quit();
let main, tray, controller, quitting = false, taskWindows = new Set();
const managerUrl = 'anyharness://workbench/index.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'anyharness', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
function trusted(event) {
    if (!main || event.sender !== main.webContents || event.senderFrame?.url !== managerUrl) throw new Error('此操作只允许从本机工作台发起');
}
function handle(name, action) {
    ipcMain.handle(name, async (event, ...args) => { trusted(event); return action(...args); });
}
function external(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new Error('仅允许打开 HTTPS 官方页面');
    return shell.openExternal(url);
}
function reveal() { main.show(); main.focus(); }
app.on('second-instance', () => { if (main) reveal(); });
app.whenReady().then(async () => {
    const assets = { '/index.html': ['index.html', 'text/html; charset=utf-8'], '/renderer.js': ['renderer.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
    protocol.handle('anyharness', request => {
        const url = new URL(request.url);
        const asset = url.hostname === 'workbench' && request.method === 'GET' ? assets[url.pathname] : null;
        if (!asset) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(path.join(__dirname, asset[0])), { headers: { 'Content-Type': asset[1], 'Cache-Control': 'no-store' } });
    });
    const home = process.env.ANYHARNESS_DESKTOP_HOME || path.join(app.getPath('userData'), 'workbench');
    const backend = app.isPackaged ? path.join(process.resourcesPath, 'backend', 'hapi.exe')
        : path.join(__dirname, '..', '..', 'cli', 'dist-exe', 'bun-windows-x64', 'hapi.exe');
    controller = new Controller(home, backend, app.isPackaged ? process.resourcesPath : undefined);
    const modelImporter = new (require('./model-import.cjs').ModelImport)(controller);
    main = new BrowserWindow({ width: 1180, height: 820, minWidth: 880, minHeight: 650, title: 'AnyHarness 工作台',
        show: !process.argv.includes('--hidden-test'), backgroundColor: '#10151f',
        webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    main.setMenuBarVisibility(false);
    main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    main.webContents.on('will-navigate', (event, url) => { if (url !== managerUrl) event.preventDefault(); });
    main.on('close', event => { if (!quitting) { event.preventDefault(); main.hide(); } });
    handle('state', async () => ({ ...controller.snapshot(), installed: fs.existsSync(backend), packaged: app.isPackaged }));
    handle('agents', () => controller.discover());
    handle('apply', input => controller.apply(input));
    handle('library', () => controller.library());
    handle('projects', () => controller.projects());
    handle('readiness', () => controller.readiness());
    handle('preview-projects', paths => controller.previewProjects(paths));
    handle('prepared-pi', () => controller.preparedPi());
    handle('model-import-preview', async () => {
        const selected = await dialog.showOpenDialog(main, { properties: ['openFile'], filters: [{ name: 'Pi models.json', extensions: ['json', 'jsonc'] }] });
        return selected.canceled ? null : modelImporter.preview(selected.filePaths[0]);
    });
    handle('model-import-apply', (id, selected, credentials, environment) => modelImporter.apply(id, selected, credentials === true, environment === true));
    handle('model-import-discard', id => modelImporter.discard(id));
    handle('role-import-preview', async () => {
        const selected = await dialog.showOpenDialog(main, { properties: ['openFile'], filters: [{ name: 'Declarative Agent roles', extensions: ['json'] }] });
        return selected.canceled ? null : modelImporter.previewRoles(selected.filePaths[0]);
    });
    handle('role-import-apply', (id, selected) => modelImporter.applyRoles(id, selected));
    handle('model-services', () => controller.modelServices());
    handle('model-action', (action, input) => controller.modelAction(action, input));
    handle('choose-pi-entry', async () => (await dialog.showOpenDialog(main, { properties: ['openFile'], filters: [{ name: 'Pi CLI JavaScript', extensions: ['js', 'mjs'] }] })).filePaths[0] ?? null);
    handle('open-auth-url', url => external(url));
    handle('import-projects', (paths, operationId) => controller.importProjects(paths, operationId));
    handle('patch-project', (project, changes) => controller.patchProject(project, changes));
    handle('relink-project', (project, directory, operationId) => controller.relinkProject(project, directory, operationId));
    handle('choose-projects', async () => (await dialog.showOpenDialog(main, { properties: ['openDirectory', 'multiSelections'] })).filePaths);
    handle('scan-projects', async () => {
        const parent = (await dialog.showOpenDialog(main, { title: '选择项目所在的父目录', properties: ['openDirectory'] })).filePaths[0];
        return parent ? require('./projects.cjs').scanProjects(parent) : [];
    });
    handle('choose-directory', async () => (await dialog.showOpenDialog(main, { properties: ['openDirectory'] })).filePaths[0] ?? null);
    handle('choose-program', async () => (await dialog.showOpenDialog(main, { properties: ['openFile'], filters: [{ name: 'Agent 程序', extensions: ['exe', 'cmd', 'bat'] }] })).filePaths[0] ?? null);
    handle('save', input => {
        const config = controller.save(input);
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.startOnLogin, path: process.execPath });
        return config;
    });
    handle('start', () => controller.start());
    handle('stop', async () => {
        const choice = await dialog.showMessageBox(main, { type: 'question', buttons: ['取消', '停止连接服务'], defaultId: 0, cancelId: 0,
            message: '手机将暂时离线', detail: '现有 Agent 进程与历史会保留。本操作不归档任务，也不发送停止任务指令。' });
        if (choice.response === 1) await controller.stop();
    });
    handle('pairing', async () => {
        if (controller.phase !== 'running' || !controller.publicUrl) return null;
        const grant = await controller.api('/api/pairing-grants', {});
        const params = new URLSearchParams({ hub: controller.publicUrl, code: grant.accessToken });
        return QRCode.toDataURL(`hapicompanion://bind?${params}`, { width: 264, margin: 2, errorCorrectionLevel: 'M' });
    });
    handle('access-devices', () => controller.phase === 'running' ? controller.api('/api/access-devices') : { items: [] });
    handle('revoke-device', id => {
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('设备身份无效');
        return controller.api(`/api/access-devices/${encodeURIComponent(id)}/revoke`, {});
    });
    handle('revoke-devices', () => controller.api('/api/access-devices/revoke-all', {}));
    handle('update-url', () => {
        if (!controller.publicUrl || controller.phase !== 'running') throw new Error('请先启动 HTTPS 连接服务');
        return external(controller.publicUrl + '/anyharness/update');
    });
    handle('rotate', async () => {
        const choice = await dialog.showMessageBox(main, { type: 'warning', buttons: ['取消', '更换旧共享凭据'], defaultId: 0, cancelId: 0,
            message: '更换旧共享访问凭据？', detail: '使用旧共享凭据的客户端需重新扫码。独立设备凭据请在设备列表撤销。请先停止连接服务。' });
        if (choice.response === 1) await controller.rotatePairing();
    });
    handle('open-data', () => shell.openPath(home));
    handle('docs', id => {
        const { AGENTS } = require('./config.cjs');
        if (!AGENTS[id]) throw new Error('未知 Agent');
        return external(AGENTS[id].docs);
    });
    handle('tasks', (selection = {}) => {
        if (controller.phase !== 'running') throw new Error('请先启动连接服务');
        if (!selection || typeof selection !== 'object') throw new Error('任务选择无效');
        const route = selection.newTask ? '/sessions/new' : typeof selection.sessionId === 'string' ? `/sessions/${encodeURIComponent(selection.sessionId)}` : '/sessions';
        const params = new URLSearchParams({ hub: controller.origin, token: controller.token });
        if (selection.newTask) {
            if (typeof selection.directory === 'string' && controller.config.projects.includes(selection.directory)) params.set('directory', selection.directory);
            if (typeof selection.machineId === 'string') params.set('machineId', selection.machineId);
        }
        const view = new BrowserWindow({ width: 1180, height: 820, title: 'AnyHarness 项目与任务',
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
        taskWindows.add(view); view.on('closed', () => taskWindows.delete(view));
        view.setMenuBarVisibility(false);
        view.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) void external(url); return { action: 'deny' }; });
        view.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== controller.origin) event.preventDefault(); });
        void view.loadURL(`${controller.origin}${route}?${params}`);
    });
    tray = new Tray(await app.getFileIcon(process.execPath)); tray.setToolTip('AnyHarness · 项目与手机连接');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: '打开工作台', click: reveal }, { type: 'separator' },
        { label: '退出工作台（手机离线，任务保留）', click: () => app.quit() }]));
    tray.on('double-click', reveal);
    await main.loadURL(managerUrl);
    if (!process.argv.includes('--hidden-test') && fs.existsSync(backend)) {
        controller.start().catch(error => { controller.error = error.message; });
    }
}).catch(error => { if (process.argv.includes('--hidden-test')) console.error(error.message); else dialog.showErrorBox('AnyHarness 无法启动', error.message); app.exit(1); });
app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault(); quitting = true;
    Promise.resolve(controller?.stopProcesses()).finally(() => { for (const window of taskWindows) window.destroy(); app.quit(); });
});
app.on('window-all-closed', () => { /* tray and owned services stay alive */ });

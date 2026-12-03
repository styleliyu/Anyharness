const { app, BrowserWindow, dialog, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { Controller } = require('../controller.cjs');
const { TrayManager } = require('./tray.cjs');
const { registerIpcHandlers } = require('./ipc.cjs');

app.setName('AnyHarness');
if (process.env.ANYHARNESS_DESKTOP_HOME) app.setPath('userData', path.join(process.env.ANYHARNESS_DESKTOP_HOME, 'browser'));
app.setAppUserModelId('app.anyharness.desktop');
if (!app.requestSingleInstanceLock()) app.quit();

let main, trayManager, controller, quitting = false;
const managerUrl = 'anyharness://workbench/index.html';
const uiRoot = path.resolve(__dirname, '..', 'ui');

protocol.registerSchemesAsPrivileged([
    { scheme: 'anyharness', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
]);

const THEME_CHROME = {
    light: { bg: '#F5EFE6', overlayColor: '#EDE5D8', symbolColor: '#1F2E28' },
    dark: { bg: '#191816', overlayColor: '#141311', symbolColor: '#F2ECE1' }
};

const MIME_BY_EXT = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml'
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

function reveal() {
    if (!main) return;
    main.show();
    main.focus();
}

function resolveUiAsset(pathname) {
    const cleanRel = String(pathname || '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\0')) return null;
    const resolved = path.resolve(uiRoot, cleanRel);
    const relative = path.relative(uiRoot, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
    return { file: resolved, mime };
}

app.on('second-instance', () => { if (main) reveal(); });

app.whenReady().then(async () => {
    protocol.handle('anyharness', request => {
        const url = new URL(request.url);
        if (url.hostname !== 'workbench' || request.method !== 'GET') {
            return new Response('Not found', { status: 404 });
        }
        const asset = resolveUiAsset(url.pathname);
        if (!asset) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(asset.file), {
            headers: { 'Content-Type': asset.mime, 'Cache-Control': 'no-store' }
        });
    });

    const home = process.env.ANYHARNESS_DESKTOP_HOME || path.join(app.getPath('userData'), 'workbench');
    const backend = app.isPackaged
        ? path.join(process.resourcesPath, 'backend', 'hapi.exe')
        : path.join(__dirname, '..', '..', '..', 'cli', 'dist-exe', 'bun-windows-x64', 'hapi.exe');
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

    trayManager = new TrayManager({ app, controller, reveal });
    registerIpcHandlers({
        app,
        getMainWindow: () => main,
        managerUrl,
        controller,
        trayManager,
        backend,
        home,
        applyWindowChrome
    });

    await trayManager.init();
    await main.loadURL(managerUrl);
    if (!process.argv.includes('--hidden-test') && fs.existsSync(backend)) {
        controller.start()
            .catch(error => { controller.error = error.message; })
            .finally(() => trayManager.refresh());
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

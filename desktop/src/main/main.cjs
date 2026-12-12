const { app, BrowserWindow, dialog, protocol, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { Controller } = require('../controller.cjs');
const { TrayManager } = require('./tray.cjs');
const { registerIpcHandlers } = require('./ipc.cjs');

app.setName('AnyHarness');
if (process.env.ANYHARNESS_DESKTOP_HOME) app.setPath('userData', path.join(process.env.ANYHARNESS_DESKTOP_HOME, 'browser'));
app.setAppUserModelId('app.anyharness.desktop');
if (!app.requestSingleInstanceLock()) app.quit();

let main = null, trayManager, controller, quitting = false;
let stopLogForwarder = null;
let workbenchHome = '';

process.on('uncaughtException', error => {
    controller?.log({ source: 'desktop', level: 'error', text: `主进程未捕获异常：${error?.stack || error?.message || error}` });
});
process.on('unhandledRejection', reason => {
    const text = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
    controller?.log({ source: 'desktop', level: 'error', text: `主进程未处理 Promise 异常：${text}` });
});
const managerUrl = 'anyharness://workbench/index.html';
const uiRoot = path.resolve(__dirname, '..', 'ui');

protocol.registerSchemesAsPrivileged([
    { scheme: 'anyharness', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
]);

const THEME_CHROME = {
    light: { bg: '#F8F8F5', overlayColor: '#202C29', symbolColor: '#FAF9F4' },
    dark: { bg: '#171B1A', overlayColor: '#202C29', symbolColor: '#FAF9F4' }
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

function createMainWindow(show = true) {
    const themeName = controller?.config?.theme === 'dark' ? 'dark' : 'light';
    const chrome = THEME_CHROME[themeName];
    const win = new BrowserWindow({
        width: 1180,
        height: 800,
        minWidth: 920,
        minHeight: 640,
        title: 'AnyHarness',
        show,
        backgroundColor: chrome.bg,
        titleBarStyle: 'hidden',
        titleBarOverlay: process.platform === 'win32'
            ? { color: chrome.overlayColor, symbolColor: chrome.symbolColor, height: 42 }
            : false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => { if (url !== managerUrl) event.preventDefault(); });
    win.on('close', event => {
        if (quitting) return;
        if (controller.config.closeToTray === false) {
            app.quit();
            return;
        }
        // Destroy the BrowserWindow when tucked into tray so Renderer/GPU memory is released (#29).
        event.preventDefault();
        if (!controller.config.trayHintShown) {
            controller.config = { ...controller.config, trayHintShown: true };
            try {
                const { writeJson } = require('../config.cjs');
                writeJson(path.join(workbenchHome, 'desktop.json'), controller.config);
            } catch { /* ignore */ }
            try {
                trayManager?.tray?.displayBalloon?.({
                    title: 'AnyHarness 已缩至系统托盘',
                    content: '连接服务与托管 Agent 将继续在后台运行，双击托盘图标可重新打开主界面。'
                });
            } catch { /* non-Windows or unsupported */ }
        }
        try { win.hide(); } catch { /* ignore */ }
        if (main === win) main = null;
        try { win.destroy(); } catch { /* ignore */ }
    });
    win.on('closed', () => {
        if (main === win) main = null;
    });
    void win.loadURL(managerUrl);
    return win;
}

function reveal() {
    if (!main || main.isDestroyed()) {
        main = createMainWindow(true);
    }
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

app.on('second-instance', () => { if (controller) reveal(); });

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
    workbenchHome = home;
    const backend = app.isPackaged
        ? path.join(process.resourcesPath, 'backend', 'hapi.exe')
        : path.join(__dirname, '..', '..', '..', 'cli', 'dist-exe', 'bun-windows-x64', 'hapi.exe');
    controller = new Controller(home, backend, app.isPackaged ? process.resourcesPath : undefined);
    controller.attachElectronPower({ powerSaveBlocker, powerMonitor });
    const startHidden = process.argv.includes('--hidden-test') || process.argv.includes('--hidden');

    main = createMainWindow(!startHidden);

    stopLogForwarder = controller.logRing.subscribeBatch(batch => {
        if (main && !main.isDestroyed() && main.webContents) {
            try { main.webContents.send('log-batch', batch); } catch { /* ignore */ }
        }
    });

    const showPairing = () => {
        reveal();
        const sendNav = () => {
            if (main && !main.isDestroyed() && main.webContents) {
                try { main.webContents.send('navigate-page', 'connect'); } catch { /* ignore */ }
            }
        };
        if (main && !main.isDestroyed() && main.webContents.isLoading()) {
            main.webContents.once('did-finish-load', sendNav);
        } else {
            sendNav();
        }
    };

    trayManager = new TrayManager({ app, controller, reveal, showPairing });
    registerIpcHandlers({
        app,
        getMainWindow: () => (main && !main.isDestroyed() ? main : null),
        managerUrl,
        controller,
        trayManager,
        backend,
        home,
        applyWindowChrome
    });

    await trayManager.init();
    if (process.argv.includes('--hidden-test')) {
        setTimeout(() => app.exit(0), 800);
        return;
    }
    if (fs.existsSync(backend)) {
        controller.start()
            .catch(error => {
                controller.error = error.message;
                trayManager?.sendToast('hub:start-error', 'AnyHarness 启动异常', error?.message || '连接服务启动失败，请检查日志');
            })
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
    stopLogForwarder?.();
    controller?.powerGuard?.stop();
    controller?.logRing?.stop();
    Promise.resolve(controller?.stopProcesses()).finally(() => { app.quit(); });
});
app.on('window-all-closed', () => { /* tray and owned services stay alive */ });

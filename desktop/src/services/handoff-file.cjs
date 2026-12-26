const fs = require('node:fs/promises');
const path = require('node:path');
const { currentReview } = require('./activity-review.cjs');
const { redactLogLine } = require('../runtime/process-runner.cjs');

function isTextDestination(file, platform = process.platform) {
    if (typeof file !== 'string' || /[\0-\x1f]/.test(file)) return false;
    const paths = platform === 'win32' ? path.win32 : path.posix;
    if (!paths.isAbsolute(file) || paths.extname(file).toLowerCase() !== '.txt') return false;
    if (platform !== 'win32') return true;
    return /^[A-Za-z]:[\\/][^:]+$/.test(file)
        && !/^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\s*\.)/i.test(paths.basename(file));
}

function validPreview(text, controller) {
    if (typeof text !== 'string' || text.length > 32_768 || /[\0-\x09\x0b-\x1f\x7f]/.test(text)) return false;
    if (!text.startsWith('AnyHarness 执行回顾\n') || !text.includes('\n\n窗口 1 · ')) return false;
    return redactLogLine(text, [controller.token, controller.managerToken, controller.jwt,
        controller.config?.cloudflaredToken]) === text;
}

function handoffSaver({ getMainWindow, managerUrl, dialog, controller }) {
    let pending = false;
    return async function save(text) {
        const win = getMainWindow();
        const report = currentReview(controller);
        const frame = win?.webContents.mainFrame;
        const current = () => report && report === currentReview(controller) &&
            win && win === getMainWindow() && !win.isDestroyed() && !win.webContents.isDestroyed() &&
            win.webContents.mainFrame === frame && frame?.url === managerUrl;
        if (pending || !current() || !validPreview(text, controller)) return { saved: false };
        pending = true;
        try {
            const now = new Date();
            const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
                .map(n => String(n).padStart(2, '0')).join('-');
            const result = await dialog.showSaveDialog(win, {
                title: '保存交接摘要',
                buttonLabel: '保存',
                defaultPath: 'AnyHarness-交接摘要-' + date + '.txt',
                filters: [{ name: '纯文本', extensions: ['txt'] }],
                properties: ['dontAddToRecent']
            });
            if (result.canceled) return { cancelled: true };
            if (!current() || !validPreview(text, controller) || !isTextDestination(result.filePath)) {
                return { saved: false };
            }
            // Only the native picker supplies the destination. Never replace an existing file.
            await fs.writeFile(result.filePath, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
            return { saved: true };
        } catch (error) {
            return error?.code === 'EEXIST' ? { exists: true } : { saved: false };
        } finally {
            pending = false;
        }
    };
}

module.exports = { handoffSaver, isTextDestination };

const { describe, expect, test } = require('bun:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadActivityReview, cancelActivityReview } = require('./activity-review.cjs');
const { handoffSaver, isTextDestination } = require('./handoff-file.cjs');
const { response } = require('../../../shared/fixtures/activity/turns-and-waits.json');

const text = 'AnyHarness 执行回顾\n12 月 26 日\n1 个窗口\n按窗口累计\n\n窗口 1 · 示例 · 执行 12 分';
const managerUrl = 'anyharness://workbench/index.html';

function fixture() {
    const controller = {
        phase: 'running', origin: 'http://127.0.0.1:9988', startedAt: 1, hostProcess: {},
        token: 'test-cli-secret', jwt: 'test-hub-secret', managerToken: 'test-manager-secret',
        config: { cloudflaredToken: 'test-private-tunnel' }, api: async () => response
    };
    const win = {
        isDestroyed: () => false,
        webContents: { mainFrame: { url: managerUrl }, isDestroyed: () => false }
    };
    const dialog = { showSaveDialog: async () => ({ canceled: true }) };
    const save = handoffSaver({ getMainWindow: () => win, managerUrl, controller, dialog });
    return { save, controller, win, dialog, load: () => loadActivityReview(controller, '7d', response.until) };
}

async function withFile(run) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handoff-save-'));
    const filePath = path.join(root, '交接 [本机].txt');
    try {
        await run(filePath);
    } finally {
        await fs.rm(filePath, { force: true });
        await fs.rmdir(root);
    }
}

describe('save an activity handoff', () => {
    test('writes UTF-8 to the chosen new text file and never replaces a previous export', () => withFile(async filePath => {
        const { dialog, load, save, win } = fixture();
        await load();
        let seen;
        dialog.showSaveDialog = async (owner, options) => {
            seen = { owner, options };
            return { filePath };
        };
        expect(await save(text)).toEqual({ saved: true });
        expect(seen.owner).toBe(win);
        expect(seen.options.defaultPath).toMatch(/^AnyHarness-交接摘要-\d{4}-\d{2}-\d{2}\.txt$/);
        expect(seen.options.properties).toContain('dontAddToRecent');
        expect(await save(text + '钟')).toEqual({ exists: true });
        expect(await fs.readFile(filePath, 'utf8')).toBe(text);
    }));

    test('never prompts for stale, empty, oversized or sensitive text', async () => {
        const { dialog, controller, load, save } = fixture();
        let calls = 0;
        dialog.showSaveDialog = async () => { calls++; return { canceled: true }; };
        expect(await save(text)).toEqual({ saved: false });
        await load();
        for (const value of [null, '', {}, 'other data', text + '\0', text + 'x'.repeat(32768),
            text + controller.token, text + controller.jwt, text + controller.config.cloudflaredToken]) {
            expect(await save(value)).toEqual({ saved: false });
        }
        cancelActivityReview(controller);
        expect(await save(text)).toEqual({ saved: false });
        expect(calls).toBe(0);
    });

    test('allows only one dialog and handles cancellation and a failed picker without disclosing the path', async () => {
        const { dialog, load, save } = fixture();
        await load();
        let finish;
        dialog.showSaveDialog = () => new Promise(done => { finish = done; });
        const first = save(text);
        expect(await save(text)).toEqual({ saved: false });
        finish({ canceled: true });
        expect(await first).toEqual({ cancelled: true });
        dialog.showSaveDialog = async () => { throw new Error('D:/private/error'); };
        expect(await save(text)).toEqual({ saved: false });
    });

    test('stops a pending save if the review, host, account, window or frame changes', () => withFile(async filePath => {
        for (const change of [
            ctx => ctx.load(),
            ctx => { ctx.controller.hostProcess = {}; },
            ctx => { ctx.controller.phase = 'stopped'; },
            ctx => { ctx.controller.managerToken = 'replaced'; },
            ctx => { ctx.win.isDestroyed = () => true; },
            ctx => { ctx.win.webContents.mainFrame = { url: managerUrl }; }
        ]) {
            const ctx = fixture();
            await ctx.load();
            ctx.dialog.showSaveDialog = async () => { await change(ctx); return { filePath }; };
            expect(await ctx.save(text)).toEqual({ saved: false });
        }
        await expect(fs.stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    }));

    test('requires a local absolute text path and rejects device names and alternate streams', () => {
        expect(isTextDestination('D:\\用户资料\\工作记录.TXT', 'win32')).toBe(true);
        for (const file of ['a.txt', 'C:new.txt', 'C:\\NUL.txt', 'D:\\test.cmd', 'D:\\a.exe:b.txt',
            '\\\\server\\share\\abc.txt', undefined, 'C:\\file.txt\0.txt']) {
            expect(isTextDestination(file, 'win32')).toBe(false);
        }
    });
});

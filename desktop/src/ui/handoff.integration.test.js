import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { loadActivityReview } from '../services/activity-review.cjs';
import fixture from '../../../shared/fixtures/activity/turns-and-waits.json';

// Keep the actual preload allowlist and IPC handlers, replacing only Electron's transport and picker.
function workbench(destination) {
    const managerUrl = 'anyharness://workbench/index.html';
    const frame = { url: managerUrl };
    const win = { isDestroyed: () => false, webContents: { mainFrame: frame, isDestroyed: () => false } };
    const event = { sender: win.webContents, senderFrame: frame };
    const channels = new Map();
    const calls = [];
    const picks = [];
    const exposed = {};
    const electron = {
        ipcMain: { handle: (name, fn) => channels.set(name, fn) },
        ipcRenderer: { invoke: async (name, ...args) => {
            calls.push([name, ...args]);
            return structuredClone(await channels.get(name)(event, ...args));
        } },
        contextBridge: { exposeInMainWorld: (name, bridge) => { exposed[name] = bridge; } },
        dialog: { showSaveDialog: async (parent, options) => {
            picks.push({ parent, options });
            return { canceled: false, filePath: destination };
        } }
    };
    function load(file) {
        const filename = join(import.meta.dir, '../main', file);
        const local = createRequire(filename);
        const module = { exports: {} };
        runInNewContext(readFileSync(filename, 'utf8'), {
            module, require: name => name === 'electron' ? electron : local(name)
        }, { filename });
        return module.exports;
    }
    const { response } = fixture;
    const controller = {
        phase: 'running', origin: 'http://127.0.0.1:12345', startedAt: 42, jwt: 'test-manager-jwt',
        api: async path => {
            expect(path).toBe(`/api/activity?since=${response.since}&until=${response.until}`);
            return structuredClone(response);
        },
        activityReview: range => loadActivityReview(controller, range, response.until)
    };
    load('ipc.cjs').registerIpcHandlers({ managerUrl, getMainWindow: () => win, controller });
    load('preload.cjs');
    return { api: exposed.workbench, calls, picks, win };
}

async function handoffControls() {
    const controls = new Map();
    const html = readFileSync(join(import.meta.dir, 'index.html'), 'utf8');
    await new HTMLRewriter().on('[id]', { element(node) {
        const id = node.getAttribute('id');
        if (!id.startsWith('handoff-')) return;
        controls.set(id, {
            id, events: {}, disabled: node.hasAttribute('disabled'), checked: node.hasAttribute('checked'),
            readOnly: node.hasAttribute('readonly'), classList: { add() {}, remove() {} }, focus() {},
            addEventListener(name, fn) { this.events[name] = fn; },
            setAttribute(name, value) { this[name] = value; }
        });
    } }).transform(new Response(html)).text();
    return id => controls.get(id);
}

test('the native picker saves exactly the reviewed UTF-8 handoff and never receives changed preview text', async () => {
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const home = mkdtempSync(join(tmpdir(), 'anyharness-handoff-'));
    try {
        const destination = join(home, '交接摘要.txt');
        const { api, calls, picks, win } = workbench(destination);
        const report = await api['activity-review']('7d');
        expect(report.sessions[0]).toMatchObject({ id: 'session-1', title: '核对改动', path: 'D:/demo' });
        const get = await handoffControls();
        const shell = { inert: false };
        globalThis.window ??= {};
        globalThis.document = { getElementById: get, querySelector: selector => selector === '.shell' ? shell : null };
        const { bindHandoff } = await import('./pages/handoff.js');
        const modal = bindHandoff(() => ({ report, search: '', sort: 'recent' }), api);
        modal.open();
        const field = get('handoff-text');
        const save = get('handoff-save');
        const preview = field.value;
        expect(field.readOnly).toBe(true);
        expect(save.disabled).toBe(false);
        expect(get('handoff-titles').checked).toBe(false);
        expect(preview).toContain('2 个窗口 · 执行 6 秒 · 等待 4 秒 · 3 轮');
        expect(preview).not.toMatch(/核对改动|demo|D:|session-|thread-|studio|工作电脑|codex/i);

        field.value += '\n不应保存';
        await save.events.click();
        expect(field.value).toBe(preview);
        expect(calls).toEqual([['activity-review', '7d']]);
        expect(picks).toHaveLength(0);
        expect(readdirSync(home)).toEqual([]);

        await save.events.click();
        expect(calls).toEqual([['activity-review', '7d'], ['save-handoff', preview]]);
        expect(picks).toHaveLength(1);
        expect(picks[0].parent).toBe(win);
        expect(readFileSync(destination)).toEqual(Buffer.from(preview, 'utf8'));
        expect(field.value).toBe('');
        expect(shell.inert).toBe(false);
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        rmSync(home, { recursive: true, force: true });
    }
});

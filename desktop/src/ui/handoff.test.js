import { expect, test } from 'bun:test';

globalThis.window ??= {};
const { Handoff, bindHandoff } = await import('./pages/handoff.js');
const { state } = await import('./store.js');

const since = 1800000000000;
const day = 86_400_000;

function row(index) {
    return {
        id: 'private-id-' + index, title: '测试任务 ' + index,
        path: 'D:/SecretFolder/PrivateProject', machineName: 'office-computer',
        flavor: 'codex', lastActivityAt: since + index, activeMs: 1000, waitMs: index * 1000, turnCount: 1,
        message: 'private-message', command: 'private-command', logs: ['private-log'], turns: [],
        model: 'not-shared-model-v7', modelReasoningEffort: 'xhigh', effort: 'extra-effort', serviceTier: 'fast'
    };
}

function fixture(sessions) {
    const totals = { activeMs: 0, waitMs: 0, turnCount: 0 };
    for (const item of sessions) {
        totals.activeMs += item.activeMs;
        totals.waitMs += item.waitMs;
        totals.turnCount += item.turnCount;
    }
    return {
        report: { since, until: since + day, sessions, totals },
        sort: 'recent', waiting: false, search: '', page: 0, turnPage: 0, detailId: null
    };
}

function setup(scope) {
    const writes = [];
    const saves = [];
    const handoff = new Handoff(() => scope, async text => {
        writes.push(text);
        return { copied: true };
    }, async (...args) => {
        saves.push(args);
        return { saved: true };
    });
    handoff.open();
    return { handoff, writes, saves, change: next => { scope = next; } };
}

test('handoff selects every matching page in the same order and copies only the confirmed preview', async () => {
    const rows = Array.from({ length: 23 }, (_, index) => row(index));
    rows[22].path = 'D:/Other';
    const scope = { ...fixture(rows), page: 1, search: 'SecretFolder', sort: 'wait', waiting: true };
    const { handoff, writes } = setup(scope);
    const anonymous = handoff.preview.text;
    expect(anonymous).toContain('2027');
    expect(anonymous).toContain(' 至 ');
    expect(anonymous).toContain('21 个窗口 · 执行 21 秒 · 等待 3 分 51 秒 · 21 轮');
    expect(anonymous).toContain('窗口 1 · 执行 1 秒 · 等待 21 秒');
    expect(anonymous).toContain('窗口 21 · 执行 1 秒 · 等待 1 秒');
    expect(anonymous).not.toContain('测试任务');
    handoff.setTitles(true);
    const named = handoff.preview.text;
    expect(named).toContain('窗口 1 · 测试任务 21');
    expect(named).toContain('窗口 21 · 测试任务 1');
    expect(named).not.toContain('测试任务 22');
    for (const text of [anonymous, named]) {
        expect(text).not.toMatch(/secretfolder|private|office-computer|codex|D:\//i);
        expect(text).not.toMatch(/not-shared-model|xhigh|extra-effort|fast|极高|快速/i);
    }
    expect(await handoff.confirm(anonymous)).toBe(false);
    expect(await handoff.confirm('手动改写的摘要')).toBe(false);
    expect(writes).toHaveLength(0);
    expect(await handoff.confirm(named)).toBe(true);
    expect(writes).toEqual([named]);
    handoff.open();
    expect(handoff.preview.text).toBe(anonymous);
});

test('directory scope follows every page without including any filter value in the handoff', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ ...row(i), machineIndex: 1 }));
    rows[1].path = 'd:\\secretfolder\\PRIVATEPROJECT\\';
    rows[22].machineIndex = 2;
    rows[23].path += '/child';
    rows[24].machineIndex = null;
    const scope = {
        ...fixture(rows), directoryId: rows[1].id, page: 1, search: 'SecretFolder', sort: 'wait', waiting: true
    };
    const { handoff, writes } = setup(scope);
    const { note, text } = handoff.preview;
    expect(note).toContain('仅统计所选目录');
    expect(text).toContain('21 个窗口 · 执行 21 秒 · 等待 3 分 51 秒 · 21 轮');
    expect(text).not.toContain('测试任务');
    expect(await handoff.confirm(text)).toBe(true);
    expect(writes).toEqual([text]);
    handoff.open();
    handoff.setTitles(true);
    expect(handoff.preview.text).toContain('窗口 1 · 测试任务 21');
    expect(handoff.preview.text).toContain('窗口 21 · 测试任务 1');
    expect(handoff.preview.text).not.toMatch(/测试任务 2[234]/);
    for (const value of [note, text, handoff.preview.text]) {
        expect(value).not.toMatch(/secretfolder|private|office-computer|machineIndex|D:\//i);
    }
    expect(setup({ ...scope, directoryId: 'gone' }).handoff.preview).toBeNull();
});

test('changing directories invalidates an otherwise identical anonymous preview', async () => {
    const rows = [
        { ...row(1), machineIndex: 1 },
        { ...row(1), machineIndex: 2, id: 'other' }
    ];
    const scope = { ...fixture(rows), directoryId: rows[0].id };
    const { handoff, writes, change } = setup(scope);
    const { text } = handoff.preview;
    change({ ...scope, directoryId: rows[1].id });
    expect(handoff.isCurrent()).toBe(false);
    expect(await handoff.confirm(text)).toBe(false);
    expect(writes).toHaveLength(0);
    handoff.open();
    expect(handoff.preview.text).toBe(text);
});

test('title opt-in preserves short-word collisions and dates but skips anonymous and embedded identity labels', () => {
    const scope = fixture([
        { ...row(0), id: 'build', machineName: 'a', title: 'Build UI (2) 2026/12/26' },
        { ...row(1), title: '窗口 9', generatedTitle: true },
        { ...row(2), title: '整理 private-id-2' },
        { ...row(3), title: '检查 office-computer' }
    ]);
    const { handoff } = setup(scope);
    expect(handoff.preview.text).not.toContain('Build UI');
    handoff.setTitles(true);
    expect(handoff.preview.text).toContain('Build UI (2) 2026/12/26');
    expect(handoff.preview.text).not.toMatch(/窗口 9|private-id|office-computer/);
});

test('title opt-in still suppresses directory, machine, identifier, command and credential-like labels', () => {
    const hidden = ['PrivateProject', 'D:/SecretFolder', 'office-computer', 'private-id-3',
        '窗口 private-', 'git status', 'Bearer abcdef', 'example\nnext', 'rm -rf folder'];
    const scope = fixture(hidden.map((title, index) => ({ ...row(index), title })));
    const { handoff, writes } = setup(scope);
    const anonymous = handoff.preview.text;
    handoff.setTitles(true);
    expect(handoff.preview.text).toBe(anonymous);
    expect(handoff.preview.note).toContain('已隐藏 9 个');
    expect(writes).toHaveLength(0);
});

test('save passes a single exact preview string across all pages and never copies or supplies a path', async () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({ ...row(index), machineIndex: 1 }));
    rows[1].title = 'D:/not-for-sharing';
    rows[2].title = 'token abc';
    rows[24].machineIndex = 2;
    const scope = { ...fixture(rows), page: 1, directoryId: rows[1].id, search: 'PrivateProject', sort: 'wait' };
    const { handoff, writes, saves } = setup(scope);
    const anonymous = handoff.preview.text;
    expect(anonymous).toContain('24 个窗口');
    expect(anonymous).not.toContain('测试任务');
    expect(await handoff.save(anonymous)).toBe('saved');
    handoff.setTitles(true);
    const named = handoff.preview.text;
    expect(named).toContain('测试任务 23');
    expect(named).not.toContain('测试任务 24');
    expect(named).not.toMatch(/not-for-sharing|secretfolder|private|token|office-computer|codex|D:\/|model-v7|xhigh|extra-effort|fast/i);
    expect(await handoff.save(anonymous)).toBe('failed');
    expect(await handoff.save(named + '\n')).toBe('failed');
    expect(await handoff.save(named)).toBe('saved');
    expect(saves).toEqual([[anonymous], [named]]);
    expect(writes).toEqual([]);
});

test('empty or overlong reports cannot be partially copied or saved', async () => {
    const empty = setup(fixture([]));
    expect(empty.handoff.preview).toBeNull();
    expect(await empty.handoff.confirm('')).toBe(false);
    expect(await empty.handoff.save('')).toBe('failed');
    const { handoff, writes, saves } = setup(fixture(Array.from({ length: 2000 }, (_, index) => row(index))));
    expect(handoff.preview.note).toContain('缩小筛选范围');
    expect(handoff.preview.text).toBe('');
    expect(await handoff.confirm('')).toBe(false);
    expect(await handoff.save('')).toBe('failed');
    expect(writes).toHaveLength(0);
    expect(saves).toHaveLength(0);
});

test('opting out of long titles restores a complete preview and never silently truncates rows', async () => {
    const rows = Array.from({ length: 300 }, (_, index) => ({ ...row(index), title: '界面验收'.repeat(28) }));
    const { handoff, writes } = setup(fixture(rows));
    const original = handoff.preview.text;
    expect(original).toContain('窗口 300 ·');
    handoff.setTitles(true);
    expect(handoff.preview.text).toBe('');
    expect(await handoff.confirm(original)).toBe(false);
    handoff.setTitles(false);
    expect(handoff.preview.text).toBe(original);
    expect(await handoff.confirm(original)).toBe(true);
    expect(writes).toEqual([original]);
});

test('in-place changes to a view or its totals cannot authorize a stale preview', async () => {
    const scope = fixture([row(2)]);
    const { handoff, writes, saves } = setup(scope);
    const text = handoff.preview.text;
    scope.waiting = true;
    expect(handoff.isCurrent()).toBe(false);
    expect(await handoff.confirm(text)).toBe(false);
    handoff.open();
    scope.report.sessions[0].activeMs += 1000;
    expect(await handoff.confirm(text)).toBe(false);
    expect(await handoff.save(text)).toBe('failed');
    expect(writes).toHaveLength(0);
    expect(saves).toHaveLength(0);
});

test('leaving the host, changing filters or pages and refreshing invalidate the preview', async () => {
    const scope = fixture([row(1)]);
    for (const change of [
        { page: 1 }, { turnPage: 1 }, { detailId: 'new' }, { search: '任务' },
        { sort: 'wait' }, { waiting: true }, { directoryId: 'private-id-1' }, { report: { ...scope.report } }, null
    ]) {
        const { handoff, writes, saves, change: update } = setup(scope);
        const text = handoff.preview.text;
        update(change ? { ...scope, ...change } : null);
        expect(handoff.isCurrent()).toBe(false);
        expect(await handoff.confirm(text)).toBe(false);
        expect(await handoff.save(text)).toBe('failed');
        expect(writes).toHaveLength(0);
        expect(saves).toHaveLength(0);
    }
});

test('a pending copy accepts one confirmation and can be retried after a failed clipboard write', async () => {
    const scope = fixture([row(1)]);
    const ready = Promise.withResolvers();
    let calls = 0;
    let saves = 0;
    const handoff = new Handoff(() => scope, () => ++calls === 1 ? ready.promise : { copied: true }, () => {
        saves++;
        return { saved: true };
    });
    handoff.open();
    const { text } = handoff.preview;
    const pending = handoff.confirm(text);
    expect(await handoff.confirm(text)).toBe(false);
    expect(await handoff.save(text)).toBe('failed');
    expect(calls).toBe(1);
    expect(saves).toBe(0);
    ready.reject(new Error('private error'));
    expect(await pending).toBe(false);
    expect(handoff.preview.text).toBe(text);
    expect(await handoff.confirm(text)).toBe(true);
    expect(calls).toBe(2);
});

async function withDialog(save, run) {
    const previous = globalThis.document;
    const toastTimer = state.toastTimer;
    state.toastTimer = null;
    const nodes = new Map();
    const copied = [];
    function node(id) {
        if (!nodes.has(id)) nodes.set(id, {
            id, events: {}, value: '', textContent: '',
            classList: { add() {}, remove() {}, toggle() {} },
            setAttribute(key, value) { this[key] = value; },
            addEventListener(key, listener) { this.events[key] = listener; },
            focus() { document.activeElement = this; }
        });
        return nodes.get(id);
    }
    globalThis.document = { querySelector: node, getElementById: node };
    const scope = { ...fixture([row(2)]), source: 'host-one' };
    try {
        const dialog = bindHandoff(() => scope, {
            'copy-text': text => { copied.push(text); return { copied: true }; },
            'save-handoff': save
        });
        dialog.open();
        await run({
            dialog, scope, copied, save: node('handoff-save'), copy: node('handoff-copy'),
            field: node('handoff-text'), titles: node('handoff-titles'), note: node('handoff-note'),
            toast: node('toast-banner'), trigger: node('review-handoff'), shell: node('.shell')
        });
    } finally {
        clearTimeout(state.toastTimer);
        state.toastTimer = toastTimer;
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
}

test('save, cancel, existing file and retry stay on the same preview and never trigger a clipboard write', async () => {
    const pending = Promise.withResolvers();
    const payloads = [];
    const write = (...args) => {
        payloads.push(args);
        if (payloads.length === 1) return pending.promise;
        if (payloads.length === 2) return { exists: true, path: 'D:/private' };
        if (payloads.length === 3) throw new Error('D:/private EACCES');
        return { saved: true, path: 'D:/private' };
    };
    await withDialog(write, async ({ dialog, copied, save, copy, field, titles, note, toast, trigger, shell }) => {
        const anonymous = field.value;
        expect(anonymous).not.toContain('测试任务');
        titles.checked = true;
        titles.events.change();
        const text = field.value;
        expect(text).toContain('测试任务 2');
        field.scrollTop = 38;
        save.focus();
        const first = save.events.click();
        expect(save['aria-busy']).toBe('true');
        expect(save.disabled && copy.disabled && titles.disabled).toBe(true);
        expect(document.activeElement).toBe(field);
        await save.events.click();
        await copy.events.click();
        titles.checked = false;
        titles.events.change();
        expect(titles.checked).toBe(true);
        expect(payloads).toEqual([[text]]);
        pending.resolve({ cancelled: true });
        await first;
        expect(field.scrollTop).toBe(38);
        expect(note.textContent).toContain('已取消保存');
        expect(save['aria-busy']).toBe('false');
        expect(document.activeElement).toBe(save);
        expect(save.disabled || copy.disabled || titles.disabled).toBe(false);
        await save.events.click();
        expect(note.textContent).toContain('另选文件名');
        expect(note.textContent).not.toContain('private');
        await save.events.click();
        expect(note.textContent).toContain('无法保存');
        expect(note.textContent).not.toMatch(/private|EACCES/);
        expect(field.value).toBe(text);
        expect(toast.textContent).toBe('');
        await save.events.click();
        expect(payloads).toEqual([[text], [text], [text], [text]]);
        expect(copied).toEqual([]);
        expect(toast.textContent).toBe('已保存交接摘要');
        expect(field.value).toBe('');
        expect(shell.inert).toBe(false);
        expect(save.disabled && copy.disabled).toBe(true);
        expect(document.activeElement).toBe(trigger);
        dialog.open();
        expect(titles.checked).toBe(false);
        expect(field.value).toBe(anonymous);
        await copy.events.click();
        expect(copied).toEqual([anonymous]);
        expect(toast.textContent).toBe('已复制交接摘要');
        expect(payloads).toHaveLength(4);
    });
});

test('a changed report or host withdraws saving, and a late success cannot close a newer preview', async () => {
    const pending = Promise.withResolvers();
    const requests = [];
    await withDialog(text => { requests.push(text); return pending.promise; }, async ({ dialog, scope, save, field, toast, shell }) => {
        const text = field.value;
        field.value += 'private';
        await save.events.click();
        expect(requests).toEqual([]);
        expect(field.value).toBe(text);
        const old = save.events.click();
        scope.source = 'host-two';
        dialog.invalidate();
        expect(field.value).toBe('');
        expect(save.disabled).toBe(true);
        await save.events.click();
        dialog.open();
        pending.resolve({ saved: true });
        await old;
        expect(shell.inert).toBe(true);
        expect(field.value).toBe(text);
        expect(save.disabled).toBe(false);
        expect(toast.textContent).toBe('');
        scope.report = { ...scope.report };
        await save.events.click();
        expect(field.value).toBe('');
        expect(save.disabled).toBe(true);
        expect(requests).toEqual([text]);
    });
});

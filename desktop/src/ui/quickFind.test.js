import { expect, test } from 'bun:test';

globalThis.window ??= {};
const { bindQuickFind, quickResults } = await import('./pages/quickFind.js');
const { sameTask, state, refreshSessions, watchSessions } = await import('./store.js');

test('the launcher offers local pages without requiring an active service', () => {
    expect(quickResults([], '  交接  ').choices.map(row => row.view)).toEqual(['review']);
    expect(quickResults([], '项目 目录').choices.map(row => row.view)).toEqual(['directories']);
    expect(quickResults([], '配对').choices[0]?.page).toBe('connect');
    expect(quickResults([], 'THEME-NOT-A-DESTINATION').choices).toHaveLength(0);
    expect(quickResults([], '   ').choices).toHaveLength(6);
});

test('the unfiltered list shows five windows and keeps every page reachable', () => {
    const rows = Array.from({ length: 46 }, (_, index) => ({
        id: 'local-' + index, title: '回顾排版 ' + index, active: true, updatedAt: index
    }));
    const overview = quickResults(rows, '');
    expect(overview.choices.filter(row => row.session)).toHaveLength(5);
    expect(overview.choices.filter(row => row.page)).toHaveLength(6);
    expect(overview.caption).toContain('46 个窗口，显示前 5 个');
    const search = quickResults(rows, '回顾');
    expect(search.choices.filter(row => row.session)).toHaveLength(30);
    expect(search.choices.at(-1)?.view).toBe('review');
    expect(search.caption).not.toContain('local-');
});

test('window and page scopes report both counts but keep only the selected kind and treat punctuation literally', () => {
    const rows = Array.from({ length: 46 }, (_, i) => ({ id: String(i), title: '> 回顾 ' + i, active: true }));
    const windows = quickResults(rows, '', 'windows');
    expect(windows.choices).toHaveLength(30);
    expect(windows.windowCount).toBe(46);
    expect(windows.pageCount).toBe(6);
    expect(windows.truncated).toBe(true);
    expect(windows.caption).toBe('46 个窗口，显示前 30 个');
    const pages = quickResults(rows, '回顾', 'pages');
    expect(pages.choices.map(row => row.view)).toEqual(['review']);
    expect(pages.windowCount).toBe(46);
    expect(pages.truncated).toBe(false);
    expect(pages.caption).toBe('1 个页面');
    expect(quickResults(rows, '> 回顾').choices.every(row => !!row.session)).toBe(true);
    expect(quickResults(rows, '> 回顾').windowCount).toBe(46);
    expect(quickResults([], '', 'windows').caption).toContain('暂无已加载的窗口');
});

test('same-name windows have distinct stable labels even when updated order changes', () => {
    const a = { id: 'a', title: '检查文档', active: true, updatedAt: 1 };
    const b = { ...a, id: 'b', updatedAt: 2 };
    const before = quickResults([a, b], '文档').choices;
    expect(before.map(row => row.duplicate)).toEqual(['同名 2/2', '同名 1/2']);
    const after = quickResults([{ ...a, updatedAt: 3 }, b], '文档').choices;
    expect(after.map(row => row.duplicate)).toEqual(['同名 1/2', '同名 2/2']);
    expect(a).not.toHaveProperty('duplicate');
});

test('a refreshed task keeps its selection only for the same identity', () => {
    const original = { id: 'a', flavor: 'codex', path: 'D:/Demo', agentSessionId: 'one' };
    expect(sameTask(original, { ...original, title: '新标题' })).toBe(true);
    for (const change of [{ id: 'b' }, { flavor: 'dsh' }, { path: 'D:/Other' }, { agentSessionId: 'two' }]) {
        expect(sameTask(original, { ...original, ...change })).toBe(false);
    }
    expect(sameTask(original, null)).toBe(false);
});

test('observers follow complete list updates and unsubscribe when a dialog closes', async () => {
    const previous = { ...state };
    const snapshots = [];
    const stop = watchSessions(() => snapshots.push([state.sessionStatus, state.sessions.length]));
    try {
        await refreshSessions(Promise.resolve({ items: [{ id: 'a', active: true }] }));
        expect(snapshots.at(-1)).toEqual(['ready', 1]);
        await refreshSessions(Promise.resolve({ offline: true }));
        expect(snapshots.at(-1)).toEqual(['offline', 0]);
        stop();
        await refreshSessions(Promise.resolve({ items: [] }));
        expect(snapshots.at(-1)).toEqual(['offline', 0]);
    } finally {
        stop();
        Object.assign(state, previous);
    }
});

async function withLauncher(run) {
    const previous = { ...state };
    const previousDocument = globalThis.document;
    function node(id) {
        const handlers = {};
        const attributes = new Map();
        return {
            id, value: '', isConnected: true,
            addEventListener(type, listener) { handlers[type] = listener; },
            fire(type, options = {}) {
                const event = { target: this, preventDefault() { this.defaultPrevented = true; }, ...options };
                handlers[type](event);
                return !!event.defaultPrevented;
            },
            focus() { document.activeElement = this; },
            setAttribute(name, value) { attributes.set(name, value); },
            getAttribute(name) { return attributes.get(name); },
            removeAttribute(name) { attributes.delete(name); }
        };
    }
    const elements = new Map(['quick-find', 'quick-dialog', 'quick-query', 'quick-count', 'quick-close', 'quick-options',
        'quick-scope-all', 'quick-scope-windows', 'quick-scope-pages']
        .map(id => [id, node(id)]));
    const dialog = elements.get('quick-dialog');
    const input = elements.get('quick-query');
    const list = elements.get('quick-options');
    const anchor = node('ws-search');
    const actions = [];
    const doc = {
        ...node('document'), activeElement: anchor, body: node('body'),
        getElementById: id => elements.get(id),
        querySelector: selector => selector.includes('dialog[open]') && doc.otherDialog
    };
    dialog.showModal = () => { dialog.open = true; dialog.previous = doc.activeElement; };
    dialog.close = () => {
        dialog.open = false;
        doc.activeElement = dialog.previous.isConnected ? dialog.previous : doc.body;
    };
    list.clientHeight = 90;
    list.replaceChildren = () => { list.children = []; list.markup = ''; };
    Object.defineProperty(list, 'innerHTML', {
        set(html) {
            list.markup = html;
            list.children = Array.from(html.matchAll(/id="(quick-option-\d+)"/g), ([, id], index) => ({
                ...node(id), offsetHeight: [40, 30, 60, 35, 40, 45][index % 6],
                scrollIntoView(options) { list.lastScroll = { id, options }; }
            }));
        }
    });
    const key = (key, options) => doc.fire('keydown', { target: doc.activeElement, key, ...options });
    const type = text => { input.value = text; input.fire('input'); };
    const selected = index => {
        const id = 'quick-option-' + index;
        expect(doc.activeElement).toBe(input);
        expect(input.getAttribute('aria-activedescendant')).toBe(id);
        expect(list.children.filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.id)).toEqual([id]);
        expect(list.lastScroll).toEqual({ id, options: { block: 'nearest' } });
    };
    globalThis.document = doc;
    Object.assign(state, { snapshot: null, sessionSource: null, sessionStatus: 'ready', sessions: [] });
    const close = bindQuickFind({
        switchPage: page => actions.push(page),
        openWorkspaceTask: task => actions.push(task.id)
    });
    try {
        await run({ doc, dialog, anchor, input, list, actions, key, type, selected });
    } finally {
        close();
        Object.assign(state, previous);
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
}

test('handoff searches navigate to review and leave the preview and transfer to the user', () =>
    withLauncher(({ doc, dialog, list, actions, key, type }) => {
        const tab = {
            click() { actions.push('review'); },
            focus() { doc.activeElement = tab; }
        };
        const query = doc.querySelector;
        doc.querySelector = selector => selector === '#ws-view [data-view="review"]' ? tab : query(selector);
        key('k', { ctrlKey: true });
        for (const term of ['交接摘要', '交接预览', '导出', '导出交接摘要', '复制摘要', 'HANDOFF', '保存为文本']) {
            type(term);
            expect(list.children).toHaveLength(1);
            expect(list.markup).toContain('执行回顾');
        }
        expect(actions).toEqual([]);
        expect(key('Enter')).toBe(true);
        expect(dialog.open).toBe(false);
        expect(actions).toEqual(['workspaces', 'review']);
        expect(doc.activeElement).toBe(tab);
    }));

test('quick find navigates by visible height and boundaries without opening a row or stealing editing shortcuts', () =>
    withLauncher(({ doc, dialog, anchor, input, list, actions, key, type, selected }) => {
        state.sessions = Array.from({ length: 34 }, (_, i) => ({ id: String(i), title: '整理 ' + i, active: true }));
        expect(input.getAttribute('aria-expanded')).toBe('false');
        doc.otherDialog = true;
        expect(key('k', { ctrlKey: true })).toBe(false);
        doc.otherDialog = false;
        expect(key('k', { ctrlKey: true, isComposing: true })).toBe(false);
        expect(key('k', { ctrlKey: true })).toBe(true);
        expect(input.getAttribute('aria-expanded')).toBe('true');
        selected(0);
        type('整理');
        expect(list.children).toHaveLength(30);
        for (const [name, index] of [
            ['PageDown', 2], ['PageDown', 4], ['PageUp', 3], ['PageUp', 1],
            ['End', 29], ['PageDown', 29], ['Home', 0], ['PageUp', 0], ['ArrowUp', 29], ['ArrowDown', 0]
        ]) {
            expect(key(name)).toBe(true);
            selected(index);
        }
        list.clientHeight = 15;
        expect(key('PageDown')).toBe(true);
        selected(1);
        for (const options of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { target: dialog }]) {
            expect(key('End', options)).toBe(false);
        }
        selected(1);
        expect(key('Escape')).toBe(true);
        expect(doc.activeElement).toBe(anchor);
        expect(input.getAttribute('aria-expanded')).toBe('false');
        expect(input.getAttribute('aria-activedescendant')).toBeUndefined();
        expect(list.children).toHaveLength(0);
        expect(actions).toEqual([]);
    }));

test('scope buttons and shortcuts preserve query and focus, reset on close, and never navigate on their own', () =>
    withLauncher(async ({ doc, input, list, actions, key, type, selected }) => {
        const all = doc.getElementById('quick-scope-all');
        const windows = doc.getElementById('quick-scope-windows');
        const pages = doc.getElementById('quick-scope-pages');
        const count = doc.getElementById('quick-count');
        const ctrl = { ctrlKey: true };
        state.sessions = Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: '配对 ' + i, active: true }));
        expect(key('3', ctrl)).toBe(false);
        key('k', ctrl);
        expect(all.getAttribute('aria-pressed')).toBe('true');
        expect(list.children).toHaveLength(11);
        expect(count.getAttribute('data-compact')).toBe('false');
        expect(key('2', ctrl)).toBe(true);
        expect(list.children).toHaveLength(8);
        expect(windows.getAttribute('aria-pressed')).toBe('true');
        expect(count.getAttribute('data-compact')).toBe('true');
        type('配对');
        pages.focus();
        pages.fire('click');
        expect(input.value).toBe('配对');
        expect(pages.textContent).toBe('页面 1');
        expect(windows.textContent).toBe('窗口 8');
        expect(list.children).toHaveLength(1);
        selected(0);
        await refreshSessions(Promise.resolve({ items: state.sessions.slice(1) }));
        expect(pages.getAttribute('aria-pressed')).toBe('true');
        expect(windows.textContent).toBe('窗口 7');
        expect(list.children).toHaveLength(1);
        selected(0);
        type('配对 7');
        expect(list.children).toHaveLength(0);
        expect(count.getAttribute('data-compact')).toBe('false');
        key('Enter');
        key('1', ctrl);
        expect(input.value).toBe('配对 7');
        expect(list.children).toHaveLength(1);
        key('3', ctrl);
        key('Escape');
        expect(windows.textContent).toBe('窗口');
        key('k', ctrl);
        expect(all.getAttribute('aria-pressed')).toBe('true');
        expect(pages.getAttribute('aria-pressed')).toBe('false');
        expect(input.value).toBe('');
        expect(list.children).toHaveLength(11);
        expect(actions).toEqual([]);
    }));

test('IME candidates survive unflagged keys, native cancel and background refresh until a separate Enter', () =>
    withLauncher(async ({ dialog, input, list, actions, key, type, selected }) => {
        state.sessions = [{ id: 'a', title: '草稿', active: true }, { id: 'b', title: '提交', active: true }];
        key('k', { ctrlKey: true });
        type('草稿');
        const initial = list.children[0];
        input.fire('compositionstart');
        type('提交');
        expect(key('3', { ctrlKey: true })).toBe(false);
        await refreshSessions(Promise.resolve({ items: [...state.sessions].reverse() }));
        for (const name of ['PageDown', 'Enter', 'Escape']) expect(key(name)).toBe(false);
        expect(dialog.fire('cancel')).toBe(true);
        expect(list.children[0]).toBe(initial);
        input.fire('compositionend');
        expect(list.children[0]).not.toBe(initial);
        selected(0);
        key('Enter');
        key('Escape');
        dialog.fire('cancel');
        await new Promise(resolve => setTimeout(resolve, 0));
        key('Enter', { keyCode: 229 });
        key('Enter', { repeat: true });
        expect(actions).toEqual([]);
        expect(dialog.open).toBe(true);
        key('Enter');
        expect(actions).toEqual(['workspaces', 'b']);
        expect(dialog.open).toBe(false);
    }));

test('launcher searches a loaded custom tool by display name and drops it when the registration disappears', () =>
    withLauncher(async ({ list, actions, key, type }) => {
        state.customAcpAgents = [{ id: 'work-private', displayName: '代码校对', shortLabel: '内部名称' }];
        state.customAcpLoaded = false;
        const items = [{ id: 'task-sample', title: '检查差异', flavor: 'work-private', active: true }];
        state.sessions = items;
        key('k', { ctrlKey: true });
        expect(list.markup).toContain('其他助手');
        expect(list.markup).not.toMatch(/代码校对|work-private|内部名称/);
        type('代码校对');
        expect(list.children).toHaveLength(0);
        state.customAcpLoaded = true;
        await refreshSessions(Promise.resolve({ items }));
        expect(list.markup).toContain('代码校对');
        expect(list.markup).not.toMatch(/work-private|内部名称/);
        key('ArrowDown');
        state.customAcpAgents = [];
        await refreshSessions(Promise.resolve({ items }));
        expect(list.children).toHaveLength(0);
        key('Enter');
        expect(actions).toEqual([]);
    }));

test('refresh clears stale selection and the next page command restores the result count for assistive technology', () =>
    withLauncher(async ({ doc, input, key, type, selected, actions }) => {
        const count = doc.getElementById('quick-count');
        state.sessions = [{ id: 'a', title: '草稿甲', active: true }, { id: 'b', title: '草稿乙', active: true }];
        key('k', { ctrlKey: true });
        type('草稿甲');
        await refreshSessions(Promise.resolve({ items: [state.sessions[1], { id: 'c', title: '草稿甲', active: true }] }));
        expect(input.getAttribute('aria-activedescendant')).toBeUndefined();
        expect(count.textContent).toBe('列表已更新，请重新选择。');
        key('Enter');
        expect(actions).toEqual([]);
        key('PageDown');
        selected(0);
        expect(count.textContent).toBe('1 个窗口');
    }));

test('a dismissed search ignores late input and restores the opener when its focus anchor disappeared', () =>
    withLauncher(({ doc, anchor, input, list, actions, key }) => {
        key('k', { ctrlKey: true });
        anchor.isConnected = false;
        input.fire('compositionstart');
        doc.getElementById('quick-close').fire('click');
        input.fire('compositionend');
        input.fire('input');
        expect(doc.activeElement).toBe(doc.getElementById('quick-find'));
        expect(list.children).toHaveLength(0);
        expect(actions).toEqual([]);
    }));

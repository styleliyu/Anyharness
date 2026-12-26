import { afterEach, expect, test } from 'bun:test';

globalThis.window ??= {};
const { state, refreshHostSessions, refreshSessions } = await import('./store.js');
const { Handoff } = await import('./pages/handoff.js');
const { activityDuration, reviewDirectoryKey, selectActivity } = await import('./pages/activityReport.js');
const {
    bindReviewEvents, clearReview, renderReview, requestReview, reviewHtml, reviewTarget, setReviewDirectory, setReviewPage
} = await import('./pages/activity.js');

const start = 1800000000000;
const first = {
    id: 'window<1>', title: '审阅 "<改动>"', path: 'D:/work/alpha', directoryName: 'alpha', flavor: 'agy', machineName: '办公室',
    activeMs: 90_000, waitMs: 30_000, turnCount: 1, lastActivityAt: start + 120_000, open: true,
    turns: [{ start, end: start + 120_000, activeMs: 90_000, waitMs: 30_000, open: true }]
};
const second = {
    id: 'other', title: '其他任务', path: 'C:/beta', directoryName: 'beta', flavor: 'dsh', machineName: null,
    activeMs: 1000, waitMs: 0, turnCount: 1, lastActivityAt: start + 1000, open: false,
    turns: [{ start, end: start + 1000, activeMs: 1000, waitMs: 0, open: false }]
};
const report = {
    offline: false, since: start, until: start + 120_000, generatedAt: start + 120_000,
    totals: { activeMs: 91_000, waitMs: 30_000, turnCount: 2 }, sessions: [first, second]
};
const view = { status: 'ready', result: report, page: 0, turnPage: 0 };
const live = { id: first.id, path: 'd:\\work\\ALPHA\\', active: true };
const original = { activityReview: state.activityReview, snapshot: state.snapshot };
afterEach(() => Object.assign(state, original));

test('review durations distinguish no waiting from sub-second waits and allow totals over 24 hours', () => {
    expect([0, 400, 1200, 60000, 90000, 90_180_000].map(activityDuration)).toEqual([
        '0 秒', '不足 1 秒', '1 秒', '1 分', '1 分 30 秒', '25 小时 3 分'
    ]);
});

test('only the latest explicit request can install a report and search never reloads it', async () => {
    const ranges = [];
    const slow = Promise.withResolvers();
    const read = range => {
        ranges.push(range);
        return range === '24h' ? slow.promise : Promise.resolve(report);
    };
    const firstRead = requestReview('24h', read);
    expect(state.activityReview.status).toBe('loading');
    expect(await requestReview('7d', read)).toBe(true);
    slow.resolve({ offline: true });
    expect(await firstRead).toBe(false);
    expect(state.activityReview.range).toBe('7d');
    expect(state.activityReview.result).toBe(report);
    for (const query of ['审阅', '  ALPHA ', '办公室', 'AntiGravity', 'agy', 'd:\\work\\alpha']) {
        const html = reviewHtml(state.activityReview, query, [live]);
        expect(html).toContain('data-review-task="window&lt;1&gt;"');
        expect(html).toContain('1 分 30 秒');
        expect(html).not.toContain('其他任务');
    }
    expect(reviewHtml(state.activityReview, 'DeepSeek', [])).toContain('其他任务');
    expect(ranges).toEqual(['24h', '7d']);
});

test('late results are discarded when leaving the view or changing the host', async () => {
    state.snapshot = { startedAt: 1, hostPid: 42, port: 8890, phase: 'running' };
    const left = requestReview('24h', async () => report);
    state.activityReview = null;
    expect(await left).toBe(false);
    expect(state.activityReview).toBeNull();
    const changed = requestReview('24h', async () => report);
    state.snapshot = { ...state.snapshot, startedAt: 2 };
    await changed;
    expect(state.activityReview.status).toBe('changed');
    expect(state.activityReview.result).toBeUndefined();
});

test('review results use the same host identity as the task list, including the fallback Hub process', async () => {
    const host = { phase: 'running', hubPid: 2, home: 'D:/one', origin: 'http://127.0.0.1:8000' };
    for (const change of [{ hubPid: 3 }, { home: 'D:/two' }, { origin: 'http://127.0.0.1:8001' }]) {
        state.snapshot = host;
        const pending = requestReview('24h', async () => report);
        state.snapshot = { ...host, ...change };
        await pending;
        expect(state.activityReview.status).toBe('changed');
        expect(state.activityReview.result).toBeUndefined();
    }
});

test('offline, failure and empty states do not leak preceding results or IPC error text', async () => {
    await requestReview('7d', async () => report);
    await requestReview('24h', async () => ({ offline: true }));
    expect(reviewHtml(state.activityReview, '', [])).toContain('服务已停止');
    expect(state.activityReview.result).toBeUndefined();
    await requestReview('7d', async () => { throw new Error('private host'); });
    const error = reviewHtml(state.activityReview, '', []);
    expect(error).toContain('无法读取执行记录');
    expect(error).not.toContain('private host');
    expect(reviewHtml({ ...view, result: { ...report, sessions: [] } }, '', [])).toContain('这段时间没有执行记录');
    expect(reviewHtml(view, '无匹配', [])).toContain('没有匹配的窗口');
});

test('expanded turns are read-only, escape titles and locate only matching live task identities', () => {
    const html = reviewHtml({ ...view, detailId: first.id }, '', [live]);
    expect(html).toContain('1 分 31 秒');
    expect(html).toContain('2 轮');
    expect(html).toContain('id="review-turns"');
    expect(html).toContain('当时未结束');
    expect(html).not.toContain('运行中');
    expect(html).toContain('&lt;改动&gt;');
    expect(html).not.toContain('<改动>');
    expect(html).toContain('仅可回顾');
    expect(html).not.toContain('data-session-id');
    expect(html).not.toContain('data-review-task="other"');
    expect(reviewTarget(first, live)).toBe(true);
    expect(reviewTarget(first, { ...live, id: 'another' })).toBe(false);
    expect(reviewTarget(first, { ...live, path: 'D:/work/different' })).toBe(false);
    expect(reviewTarget(first, { ...live, lifecycleState: 'archived' })).toBe(false);
    expect(reviewTarget(first, { ...live, active: false })).toBe(false);
    expect(reviewTarget(first, { ...live, active: false, hasConversationContent: true })).toBe(true);
    expect(reviewTarget(first, null)).toBe(false);
});

test('only expanded turns show short allowlisted wait labels and the handoff never includes them', () => {
    const turns = [
        { ...first.turns[0], waitKinds: ['input', 'permission', 'input', '<private>'], tool: 'private-tool' },
        { ...first.turns[0], waitKinds: ['input'] },
        { ...first.turns[0], waitKinds: ['other'] },
        { ...second.turns[0], waitKinds: ['permission'] }
    ];
    const row = { ...first, title: '核对改动', turns, turnCount: turns.length };
    const result = { ...report, sessions: [row], totals: { activeMs: row.activeMs, waitMs: row.waitMs, turnCount: 4 } };
    const current = { ...view, result };
    expect(reviewHtml(current, '', [])).not.toMatch(/review-wait-kind|审批|回答|其他|private/);
    const expanded = reviewHtml({ ...current, detailId: row.id }, '', []);
    expect(expanded).not.toContain('private');
    const lines = expanded.split('<tbody>')[1].split('</tbody>')[0].match(/<tr>[\s\S]*?<\/tr>/g);
    expect(lines.map(line => Array.from(line.matchAll(/class="review-wait-kind">([^<]+)</g), match => match[1])))
        .toEqual([['审批', '回答', '其他'], ['回答'], ['其他'], []]);
    const handoff = new Handoff(() => ({ report: result, search: '' }), () => {});
    handoff.open();
    expect(handoff.preview.text).toContain('等待 30 秒');
    expect(handoff.preview.text).not.toMatch(/审批|回答|其他|private|permission|input/);
    handoff.setTitles(true);
    expect(handoff.preview.text).toContain('核对改动');
    expect(handoff.preview.text).not.toMatch(/审批|回答|其他|private|permission|input/);
});

test('window and turn pagination is bounded while totals and search span the whole report', () => {
    const turns = Array.from({ length: 21 }, () => second.turns[0]);
    const sessions = Array.from({ length: 21 }, (_, index) => ({
        ...second, id: String(index), title: '窗口 ' + index, turns, turnCount: 21, activeMs: 21000
    }));
    const result = { ...report, sessions, totals: { turnCount: 441, activeMs: 441000, waitMs: 0 } };
    const page = reviewHtml({ ...view, result, detailId: '0' }, '', []);
    expect(page.match(/data-review-row=/g)).toHaveLength(20);
    expect(page.match(/<tr>/g)).toHaveLength(21);
    expect(page).toContain('441 轮');
    expect(page).not.toContain('data-review-row="20"');
    const last = reviewHtml({ ...view, result, page: 1, turnPage: 1, detailId: '20' }, '', []);
    expect(last.match(/data-review-row=/g)).toHaveLength(1);
    expect(last.match(/<tr>/g)).toHaveLength(2);
    const filtered = reviewHtml({ ...view, result }, '窗口 20', []);
    expect(filtered).toContain('data-review-row="20"');
    expect(filtered).toContain('21 轮');
    expect(filtered).not.toContain('441 轮');
});

test('direct page selection stays inside the focused result and the current window, even on a long report', () => {
    const turns = Array(49_900).fill(second.turns[0]);
    const sessions = Array.from({ length: 80 }, (_, i) => ({
        ...second, id: String(i), machineIndex: (i % 2) + 1, waitMs: i * 1000, lastActivityAt: start + i
    }));
    Object.assign(sessions[1], { turns, turnCount: turns.length });
    const current = { ...view, result: { ...report, sessions }, directoryId: '1' };
    const controls = { sort: 'wait', waiting: true, search: 'beta' };
    expect(setReviewPage(current, 'window', 2, controls)).toBe(false);
    expect(setReviewPage(current, 'window', 1, controls)).toBe(true);
    const html = () => reviewHtml(current, controls.search, [], controls);
    expect(html()).toContain('第 2 页，共 2 页');
    expect(html()).toContain('data-review-jump="window"');
    expect(html()).toContain('id="review-windows" tabindex="-1"');
    expect(rowIds(html()).at(-1)).toBe('1');
    current.detailId = '1';
    expect(setReviewPage(current, 'turn', 2494, controls)).toBe(true);
    expect(html()).toContain('data-review-jump="turn"');
    expect(html()).toContain('id="review-turn-table" tabindex="-1"');
    expect(html()).toContain('第 2495 页，共 2495 页');
    expect(html().match(/<tr>/g)).toHaveLength(21);
    for (const invalid of [2495, -1, NaN, 1.5, Infinity, '1']) {
        expect(setReviewPage(current, 'turn', invalid, controls)).toBe(false);
    }
    expect(current.turnPage).toBe(2494);
    expect(setReviewPage(current, 'turn', 3, { ...controls, search: 'absent' })).toBe(false);
    expect(setReviewPage(current, 'window', 0, controls)).toBe(true);
    expect(current).toMatchObject({ page: 0, turnPage: 0, detailId: null });
    current.detailId = '1';
    expect(setReviewPage(current, 'turn', 0, controls)).toBe(false);
});

function rowIds(html) {
    return Array.from(html.matchAll(/data-review-row="([^"]+)"/g), match => match[1]);
}

test('local ordering uses recency for ties, keeps exact ties stable and never reorders a report', async () => {
    const sessions = Object.freeze([
        { ...second, id: 'new', activeMs: 2000, waitMs: 0, lastActivityAt: start + 60000 },
        { ...second, id: 'z', activeMs: 10000, waitMs: 5000, lastActivityAt: start + 50000 },
        { ...second, id: 'a', activeMs: 10000, waitMs: 5000, lastActivityAt: start + 50000 },
        { ...second, id: 'long', activeMs: 12000, waitMs: 1000, lastActivityAt: start + 40000 },
        { ...second, id: 'older', activeMs: 10000, waitMs: 6000, lastActivityAt: start + 30000 }
    ]);
    const snapshot = { ...report, sessions, totals: { activeMs: 44000, waitMs: 17000, turnCount: 5 } };
    let requests = 0;
    await requestReview('24h', async () => {
        requests++;
        return snapshot;
    });
    const list = sort => reviewHtml(state.activityReview, '', [], { sort });
    expect(rowIds(list('active'))).toEqual(['long', 'z', 'a', 'older', 'new']);
    expect(rowIds(list('wait'))).toEqual(['older', 'z', 'a', 'long', 'new']);
    expect(rowIds(list('recent'))).toEqual(['new', 'z', 'a', 'long', 'older']);
    expect(list('wait')).toContain('44 秒');
    expect(list('active')).toContain('17 秒');
    expect(requests).toBe(1);
    expect(state.activityReview.result).toBe(snapshot);
});

test('waiting combines with search and retains all turns of each matched window, including sub-second waits', () => {
    const short = { ...second, id: 'brief', waitMs: 400, activeMs: 1600, turnCount: 2,
        turns: [{ ...second.turns[0], activeMs: 600, waitMs: 400 }, second.turns[0]] };
    const result = { ...report, sessions: [first, second, short] };
    const filtered = reviewHtml({ ...view, result, detailId: short.id }, 'beta', [live], { waiting: true, sort: 'wait' });
    expect(rowIds(filtered)).toEqual(['brief']);
    expect(filtered).toContain('不足 1 秒');
    expect(filtered).toContain('2 轮');
    expect(filtered.match(/<tr>/g)).toHaveLength(3);
    expect(filtered).not.toContain('data-review-task');
    const empty = reviewHtml(view, 'beta', [], { waiting: true });
    expect(empty).toContain('调整搜索词或取消「仅有等待」');
    expect(empty).not.toContain('review-summary');
    const noWaits = reviewHtml({ ...view, result: { ...report, sessions: [second] } }, '', [], { waiting: true });
    expect(noWaits).toContain('未记录到等待');
    expect(rowIds(reviewHtml(view, 'beta', [], { waiting: false }))).toEqual(['other']);
});

test('waiting and duration ordering apply before pagination and retain the selected task identity', () => {
    const sessions = Array.from({ length: 42 }, (_, index) => ({
        ...second, id: String(index), activeMs: 1000, waitMs: index % 2 === 0 ? 0 : index * 1000
    }));
    const options = { sort: 'wait', waiting: true };
    const reportView = { ...view, result: { ...report, sessions } };
    const available = [{ ...sessions[1], active: true }];
    const page = reviewHtml(reportView, '', available, options);
    expect(rowIds(page)).toHaveLength(20);
    expect(rowIds(page)[0]).toBe('41');
    expect(page).toContain('21 轮');
    expect(page).toContain('7 分 21 秒');
    expect(page).not.toContain('data-review-task="1"');
    const last = reviewHtml({ ...reportView, page: 1 }, '', available, options);
    expect(rowIds(last)).toEqual(['1']);
    expect(last).toContain('data-review-task="1"');
    expect(last).toContain('21 轮');
});

test('directory focus matches the exact machine and directory before search, waiting, ordering and totals', async () => {
    const origin = { ...first, id: 'origin', title: '核对改动', machineIndex: 1 };
    const same = { ...origin, id: 'same', title: '核对结果', path: 'd:\\WORK\\ALPHA\\', waitMs: 45_000 };
    const sessions = [
        origin, same, { ...origin, id: 'idle', waitMs: 0 },
        { ...origin, id: 'nested', path: 'D:/work/alpha/subproject' },
        { ...origin, id: 'sibling', path: 'D:/work/alpha-backup' },
        { ...origin, id: 'elsewhere', machineIndex: 2 },
        { ...origin, id: 'unverified', machineIndex: null },
        { ...origin, id: 'scratch', path: null }
    ];
    let reads = 0;
    const read = async () => { reads++; return { ...report, sessions }; };
    await requestReview('24h', read);
    const current = state.activityReview;
    const html = reviewHtml(current, '', []);
    expect(html).toContain('data-review-directory="origin"');
    expect(html).not.toContain('data-review-directory="unverified"');
    expect(html).not.toContain('data-review-directory="scratch"');
    const options = { search: '核对', sort: 'wait', waiting: true };
    expect(setReviewDirectory(current, 'unverified', options)).toBe(false);
    expect(setReviewDirectory(current, 'origin', options)).toBe(true);
    const selected = reviewHtml(current, options.search, [], options);
    expect(rowIds(selected)).toEqual(['same', 'origin']);
    expect(selected).toContain('3 分');
    expect(selected).toContain('1 分 15 秒');
    expect(selected).toContain('2 轮');
    expect(selected).toContain('办公室 · alpha');
    expect(selected).not.toContain('D:/work');
    expect(selected).toContain('id="review-directory-clear" aria-keyshortcuts="Escape"');
    expect(selected).not.toContain('data-review-directory=');
    expect(rowIds(reviewHtml(current, '结果', [], options))).toEqual(['same']);
    const empty = reviewHtml(current, '未知任务', [], options);
    expect(empty).toContain('此目录没有匹配的窗口');
    expect(empty).toContain('id="review-directory-clear"');
    expect(empty).not.toContain('review-handoff');
    expect(reads).toBe(1);
    await requestReview('24h', read);
    expect(state.activityReview.directoryId).toBeNull();
    expect(setReviewDirectory(state.activityReview, 'origin', options)).toBe(true);
    await requestReview('7d', read);
    expect(state.activityReview.directoryId).toBeNull();
    expect(reads).toBe(3);
});

test('a focused window on a later page restores that page when cleared and never expands stale scopes', () => {
    const sessions = Array.from({ length: 42 }, (_, i) => ({
        ...second, id: String(i), machineIndex: (i % 2) + 1, lastActivityAt: start - i
    }));
    const result = { ...report, sessions, totals: { activeMs: 42_000, waitMs: 0, turnCount: 42 } };
    const current = { ...view, result, page: 2, detailId: '41', turnPage: 1 };
    const controls = { search: 'beta', sort: 'recent', waiting: false };
    expect(setReviewDirectory(current, '41', controls)).toBe(true);
    expect(current).toMatchObject({ directoryId: '41', page: 0, detailId: null, turnPage: 0 });
    const page = reviewHtml(current, controls.search, [], controls);
    expect(rowIds(page)).toHaveLength(20);
    expect(rowIds(page)[0]).toBe('1');
    expect(page).toContain('21 轮');
    expect(rowIds(reviewHtml({ ...current, page: 1 }, 'beta', []))).toEqual(['41']);
    expect(setReviewDirectory(current, null, controls)).toBe(true);
    expect(current.page).toBe(2);
    expect(rowIds(reviewHtml(current, controls.search, [], controls))).toEqual(['40', '41']);
    const stale = reviewHtml({ ...current, directoryId: 'gone' }, '', []);
    expect(stale).toContain('目录已不可用');
    expect(rowIds(stale)).toEqual([]);
});

test('directory identity preserves POSIX case, rejects unknown machines and escapes displayed scope values', () => {
    const key = path => reviewDirectoryKey({ path, machineIndex: 1 });
    expect(key('/Repo')).not.toBe(key('/repo'));
    expect(key('/repo/')).toBe(key('/repo'));
    expect(key('/')).toBeTruthy();
    expect(key('D:/')).toBe(key('d:\\'));
    expect(key('relative')).toBeNull();
    expect(reviewDirectoryKey({ path: first.path, machineIndex: 0 })).toBeNull();
    expect(reviewDirectoryKey({ path: first.path, machineIndex: '1' })).toBeNull();
    expect(reviewTarget({ ...first, path: '/Repo' }, { ...live, path: '/repo' })).toBe(false);
    const row = { ...first, machineIndex: 1, path: 'D:/<demo>', directoryName: '<demo>', machineName: '"<machine>"' };
    const result = { ...report, sessions: [row] };
    expect(selectActivity(result, '', { directoryId: row.id }).rows).toEqual([row]);
    const scoped = reviewHtml({ ...view, result, directoryId: row.id }, '', []);
    expect(scoped).toContain('&lt;machine&gt;');
    expect(scoped).toContain('&lt;demo&gt;');
    expect(scoped).not.toContain('<machine>');
    expect(scoped).not.toContain('<demo>');
});

async function withReview(run) {
    const previousDocument = globalThis.document;
    const previousCss = globalThis.CSS;
    const before = { ...state };
    const elements = new Map();
    const actions = new Map();
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            id, value: '', checked: false, isConnected: true, querySelectorAll: () => [], querySelector: element,
            dataset: { reviewTurns: id.match(/^\[data-review-turns="(.+)"\]$/)?.[1] },
            classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {},
            addEventListener(type, handler) { actions.set(id + '.' + type, handler); },
            focus() { document.activeElement = this; },
            scrollIntoView({ block }) { this.scrolled = block; },
            getClientRects() { return this.offscreen ? [] : [{}]; },
            matches() { return Boolean(this.editable); },
            closest(selector) { return selector.includes('[inert]') ? this.blocked : element(selector); }
        });
        return elements.get(id);
    }
    function fire(name, event = {}) {
        if (name.endsWith('.keydown')) event.target ??= document.activeElement;
        return actions.get(name)(event);
    }
    function click(dataset, id) {
        fire('review-results.click', { target: { closest: () => ({ id, dataset }) } });
    }
    try {
        globalThis.document = {
            getElementById: element, querySelector: selector => selector === 'dialog[open]' ? null : element(selector),
            defaultView: { getComputedStyle: node => ({ visibility: node.visibility || 'visible' }) }
        };
        globalThis.CSS ??= { escape: value => value };
        Object.assign(state, { page: 'workspaces', workspaceView: 'review', snapshot: { startedAt: 5 } });
        bindReviewEvents(() => {});
        await run(element, click, fire);
    } finally {
        clearReview();
        Object.assign(state, before);
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousCss === undefined) delete globalThis.CSS;
    }
}

function reviewKey(fire, key, extra = {}) {
    let handled = false;
    const panel = document.activeElement.id === 'review-search' ? 'review-search' : 'review-results';
    fire(panel + '.keydown', { key, preventDefault() { handled = true; }, ...extra });
    return handled;
}

test('review keyboard movement uses visible turn buttons even for read-only windows and preserves native actions', () =>
    withReview(async (element, click, fire) => {
        await requestReview('24h', async () => report);
        state.sessions = [];
        renderReview();
        const list = element('review-results');
        expect(list.innerHTML).not.toContain('data-review-task=');
        expect(list.innerHTML).toContain('aria-keyshortcuts="ArrowUp ArrowDown Home End Escape"');
        const search = element('review-search');
        const firstButton = element('[data-review-turns="window<1>"]');
        const hidden = element('[data-review-turns="not-visible"]');
        hidden.visibility = 'hidden';
        const disabled = element('[data-review-turns="disabled"]');
        disabled.disabled = true;
        const lastButton = element('[data-review-turns="other"]');
        list.querySelectorAll = () => [firstButton, hidden, disabled, lastButton];
        search.focus();
        for (const extra of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { repeat: true },
            { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
            reviewKey(fire, 'Enter', extra);
            expect(document.activeElement).toBe(search);
        }
        for (const key of ['Escape', 'Home', 'ArrowDown', 'End']) expect(reviewKey(fire, key)).toBe(false);
        for (const [key, button] of [
            ['Enter', firstButton], ['ArrowDown', lastButton], ['ArrowDown', lastButton],
            ['Home', firstButton], ['End', lastButton], ['ArrowUp', firstButton], ['ArrowUp', firstButton]
        ]) {
            expect(reviewKey(fire, key)).toBe(true);
            expect(document.activeElement).toBe(button);
            expect(button.scrolled).toBe('nearest');
            expect(state.activityReview.detailId).toBeUndefined();
        }
        expect(reviewKey(fire, 'Enter')).toBe(false);
        expect(reviewKey(fire, ' ')).toBe(false);
        list.contains = node => node === firstButton;
        document.getSelection = () => ({ isCollapsed: false, anchorNode: firstButton });
        expect(reviewKey(fire, 'End')).toBe(false);
        expect(document.activeElement).toBe(firstButton);
        document.getSelection = () => null;
        expect(reviewKey(fire, 'Escape')).toBe(true);
        expect(document.activeElement).toBe(search);
        click({ reviewTurns: second.id });
        expect(state.activityReview.detailId).toBe(second.id);
        const pageNumber = element('review-turn-page');
        pageNumber.editable = true;
        pageNumber.focus();
        for (const key of ['Enter', 'ArrowDown', 'Escape']) expect(reviewKey(fire, key)).toBe(false);
        expect(state.activityReview.detailId).toBe(second.id);
        element('review-handoff').focus();
        for (const key of ['Enter', 'ArrowUp', 'Home', 'End']) expect(reviewKey(fire, key)).toBe(false);
        lastButton.focus();
        expect(reviewKey(fire, 'Escape', { isComposing: true })).toBe(false);
        expect(reviewKey(fire, 'Escape')).toBe(true);
        expect(state.activityReview.detailId).toBeNull();
        expect(document.activeElement).toBe(lastButton);
        list.querySelectorAll = () => [];
        search.focus();
        expect(reviewKey(fire, 'Enter')).toBe(false);
        expect(document.activeElement).toBe(search);
    }));

test('keyboard and pointer actions ignore previous results while a refresh, page or filter change is pending', () =>
    withReview(async (element, click, fire) => {
        const data = { ...report, sessions: Array.from({ length: 21 }, (_, i) => ({ ...second, id: String(i) })) };
        await requestReview('24h', async () => data);
        renderReview();
        const search = element('review-search');
        const list = element('review-results');
        const first = element('[data-review-turns="0"]');
        const last = element('[data-review-turns="20"]');
        list.querySelectorAll = () => [first];
        search.focus();
        const loading = Promise.withResolvers();
        const request = requestReview('7d', () => loading.promise);
        const stale = () => {
            expect(reviewKey(fire, 'Enter')).toBe(false);
            click({ reviewTurns: '0' });
            expect(state.activityReview.detailId ?? null).toBeNull();
            expect(document.activeElement).toBe(search);
        };
        stale();
        loading.resolve(data);
        await request;
        stale();
        renderReview();
        expect(setReviewPage(state.activityReview, 'window', 1)).toBe(true);
        stale();
        renderReview();
        search.value = '尚未应用';
        stale();
        search.value = '';
        list.querySelectorAll = () => [last];
        element('review-windows').focus();
        expect(reviewKey(fire, 'Enter')).toBe(true);
        expect(document.activeElement).toBe(last);
        fire('review-results.click', { target: { closest: () => ({ isConnected: false, dataset: { reviewTurns: '0' } }) } });
        expect(state.activityReview.detailId).toBeNull();
        search.focus();
        state.snapshot.startedAt++;
        stale();
    }));

test('paths stay out of default text and accessibility labels until opened, then close on Escape or filter changes', () =>
    withReview(async (element, click, fire) => {
        const sessions = [{ ...first, id: 'one', machineIndex: 1 }, second];
        await requestReview('24h', async () => ({ ...report, sessions }));
        renderReview();
        const markup = () => element('review-results').innerHTML;
        expect(markup()).toContain('alpha');
        expect(markup()).not.toContain('D:/work');
        expect(markup()).toContain('data-review-path="one" aria-expanded="false"');
        click({ reviewPath: 'one' });
        expect(markup()).toContain('id="review-path"');
        expect(markup()).toContain('D:/work/alpha');
        expect(markup()).toContain('data-review-path="one" aria-expanded="true"');
        expect(markup()).not.toContain('C:/beta');
        fire('review-results.keydown', { key: 'Escape', preventDefault() {} });
        expect(document.activeElement).toBe(element('[data-review-path="one"]'));
        expect(markup()).not.toContain('D:/work');
        click({ reviewPath: 'one' });
        click({ reviewDirectory: 'one' });
        expect(markup()).not.toContain('D:/work');
        expect(markup()).toContain('办公室 · alpha');
        click({ reviewPath: 'one' });
        element('review-search').value = 'D:\\work';
        fire('review-search.input');
        expect(rowIds(markup())).toEqual(['one']);
        expect(markup()).not.toContain('D:/work');
    }));

test('page changes move keyboard focus to the visible content, then Escape returns to the row', () =>
    withReview(async (element, click, fire) => {
        const turns = Array(42).fill(second.turns[0]);
        const sessions = Array.from({ length: 22 }, (_, i) => ({
            ...second, id: String(i), turns, turnCount: turns.length, machineIndex: 1
        }));
        await requestReview('7d', async () => ({ ...report, sessions }));
        renderReview();
        click({ windowPage: '1' });
        expect(document.activeElement).toBe(element('review-windows'));
        expect(document.activeElement.scrolled).toBe('start');
        click({ reviewTurns: '21' });
        const trigger = element('[data-review-turns="21"]');
        expect(document.activeElement).toBe(trigger);
        expect(element('[data-review-row]').scrolled).toBe('nearest');
        let submitted = false;
        fire('review-results.submit', {
            preventDefault() { submitted = true; },
            target: { dataset: { reviewJump: 'turn' }, elements: { page: { valueAsNumber: 3 } } }
        });
        expect(submitted).toBe(true);
        expect(state.activityReview.turnPage).toBe(2);
        expect(document.activeElement).toBe(element('review-turn-table'));
        expect(document.activeElement.scrolled).toBe('start');
        const esc = () => fire('review-results.keydown', { key: 'Escape', preventDefault() {} });
        esc();
        expect(state.activityReview.detailId).toBeNull();
        expect(document.activeElement).toBe(trigger);
        click({ reviewDirectory: '21' });
        expect(document.activeElement).toBe(element('review-directory-clear'));
        click({ reviewTurns: '1' });
        esc();
        expect(state.activityReview.directoryId).toBe('21');
        esc();
        expect(state.activityReview.directoryId).toBeNull();
        expect(state.activityReview.page).toBe(1);
        expect(document.activeElement).toBe(element('[data-review-directory="21"]'));
    }));

test('a host switch clears the handoff, directory and search while the new task list is still pending', () =>
    withReview(async (element, click) => {
        const host = { ...state.snapshot, phase: 'running', home: 'D:/one' };
        await refreshHostSessions(async () => host, async () => ({ items: [live] }));
        await requestReview('7d', async () => report);
        element('review-search').value = 'alpha';
        renderReview();
        click({ reviewPath: first.id });
        click({}, 'review-handoff');
        const preview = element('handoff-text').value;
        expect(preview).toContain('AnyHarness 执行回顾');
        expect(element('review-results').innerHTML).toContain('D:/work/alpha');
        await refreshHostSessions(async () => ({ ...host, config: { theme: 'dark' } }), async () => ({ items: [live] }));
        expect(element('handoff-text').value).toBe(preview);

        const started = Promise.withResolvers();
        const nextRows = Promise.withResolvers();
        const refreshing = refreshHostSessions(async () => ({ ...host, home: 'D:/two' }), () => {
            started.resolve();
            return nextRows.promise;
        });
        await started.promise;
        try {
            expect(state.sessionStatus).toBe('loading');
            expect(element('handoff-text').value).toBe('');
            expect(element('handoff-copy').disabled).toBe(true);
            expect(element('handoff-save').disabled).toBe(true);
            expect(element('.shell').inert).toBe(false);
            expect(element('review-search').value).toBe('');
            expect(element('review-results').innerHTML).toContain('服务已变化');
            expect(element('review-results').innerHTML).not.toContain('D:/work/alpha');
            expect(document.activeElement).toBe(element('review-refresh'));
            expect(state.activityReview.range).toBe('7d');
            expect(state.activityReview.result).toBeUndefined();
        } finally {
            nextRows.resolve({ items: [live] });
            await refreshing;
        }
    }));

test('leaving and returning to the same host or reconnecting never revives an old report', () =>
    withReview(async (element, click) => {
        const host = { ...state.snapshot, phase: 'running' };
        const list = async () => ({ items: [live] });
        await refreshHostSessions(async () => host, list);
        const old = Promise.withResolvers();
        const pending = requestReview('24h', () => old.promise);
        await refreshHostSessions(async () => ({ ...host, startedAt: 7 }), list);
        await refreshHostSessions(async () => host, list);
        old.resolve(report);
        expect(await pending).toBe(false);
        expect(state.activityReview.result).toBeUndefined();

        await requestReview('24h', async () => report);
        renderReview();
        click({}, 'review-handoff');
        expect(element('handoff-text').value).toContain('AnyHarness 执行回顾');
        await refreshSessions(Promise.resolve({ offline: true, items: [] }));
        expect(element('handoff-text').value).toBe('');
        expect(element('review-results').innerHTML).toContain('服务已停止');
        await refreshSessions(list());
        expect(state.activityReview.result).toBeUndefined();
        expect(element('review-results').innerHTML).not.toContain('alpha');
    }));

test('disconnecting cancels the pending review without taking focus from quick find', () =>
    withReview(async element => {
        await refreshSessions(Promise.resolve({ items: [live] }));
        const delayed = Promise.withResolvers();
        const pending = requestReview('24h', () => delayed.promise);
        const input = element('quick-query');
        input.closest = () => null;
        input.focus();
        await refreshSessions(Promise.resolve({ offline: true, items: [] }));
        expect(document.activeElement).toBe(input);
        expect(element('review-refresh').disabled).toBe(false);
        delayed.resolve(report);
        expect(await pending).toBe(false);
        expect(state.activityReview.result).toBeUndefined();
    }));

test('filter changes, rapid range changes, host changes and leaving clear the previous handoff', () =>
    withReview(async (element, click, fire) => {
        const open = () => {
            click({}, 'review-handoff');
            expect(element('handoff-text').value).toContain('AnyHarness 执行回顾');
            expect(element('handoff-copy').disabled).toBe(false);
            expect(element('handoff-save').disabled).toBe(false);
            expect(element('.shell').inert).toBe(true);
        };
        const closed = () => {
            expect(element('handoff-text').value).toBe('');
            expect(element('handoff-copy').disabled).toBe(true);
            expect(element('handoff-save').disabled).toBe(true);
            expect(element('.shell').inert).toBe(false);
        };
        await requestReview('24h', async () => report);
        renderReview();
        open();
        element('review-search').value = 'beta';
        fire('review-search.input');
        closed();
        open();
        const slow = Promise.withResolvers();
        const stale = requestReview('7d', () => slow.promise);
        closed();
        await requestReview('24h', async () => report);
        renderReview();
        open();
        const fresh = element('handoff-text').value;
        slow.resolve({ offline: true });
        expect(await stale).toBe(false);
        expect(element('handoff-text').value).toBe(fresh);
        state.snapshot.startedAt++;
        await fire('handoff-save.click');
        closed();
        await fire('handoff-copy.click');
        closed();
        renderReview();
        expect(element('review-results').innerHTML).toContain('服务已变化');
        expect(element('review-search').value).toBe('');
        await requestReview('7d', async () => report);
        renderReview();
        open();
        clearReview();
        state.workspaceView = 'tasks';
        closed();
        await fire('handoff-copy.click');
        closed();
        expect(state.activityReview).toBeNull();
    }));

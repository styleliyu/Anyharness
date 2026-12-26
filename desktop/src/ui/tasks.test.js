import { expect, test } from 'bun:test';
import { checkTaskTechnicalViewport, checkTaskViewport } from './tasks.test.viewport.js';

globalThis.window ??= {};
const { state, refreshHostSessions, refreshSessions } = await import('./store.js');
const { matchesSession, sessionSettings, sessionTitle } = await import('./logic.js');
const { renderSettingFilters, renderTaskBoard } = await import('./pages/tasks.js');
const { bindWorkspacesEvents, leaveWorkspaceReview, openWorkspaceTask, renderWorkspacesPage } = await import('./pages/workspaces.js');

function ids(html) {
    return Array.from(html.matchAll(/data-task-row="([^"]+)"/g), match => match[1]);
}

test('viewport checks catch collapsed titles, directory overflow and obstructed controls', () => {
    const title = { width: 160, height: 24 };
    const row = { querySelector: () => ({ getBoundingClientRect: () => title }) };
    const rows = [row];
    const first = { left: 10, right: 70, top: 0, bottom: 28, width: 60, height: 28 };
    const second = { ...first, left: 80, right: 140 };
    const controls = [first, null, second].map(rect => ({ getClientRects: () => rect ? [rect] : [] }));
    const canvas = { clientWidth: 226, scrollWidth: 226, getBoundingClientRect: () => ({ top: 42, bottom: 320 }) };
    const footer = { bottom: 306 };
    const sidebar = {
        ...canvas, clientHeight: 278, scrollHeight: 278, paddingBottom: '14px', overflowY: 'auto',
        querySelector: () => ({ getBoundingClientRect: () => footer })
    };
    const panel = {
        clientWidth: 186, scrollWidth: 186, closest: () => canvas, getBoundingClientRect: () => ({ left: 0, right: 186 }),
        querySelectorAll: selector => selector === '[data-task-row]' ? rows : controls,
        querySelector: () => null
    };
    const doc = {
        defaultView: { innerHeight: 320, getComputedStyle: node => node },
        getElementById: () => panel, querySelector: () => sidebar
    };
    const inspect = () => checkTaskViewport(doc);
    expect(inspect()).toBe('');
    footer.bottom = 242;
    expect(inspect()).toBe('sidebar footer is detached from the bottom');
    sidebar.scrollHeight = 420;
    sidebar.overflowY = 'hidden';
    expect(inspect()).toBe('sidebar actions cannot scroll into view');
    sidebar.overflowY = 'auto';
    doc.defaultView.innerHeight = 277;
    expect(inspect()).toBe('workspace extends below the viewport');
    doc.defaultView.innerHeight = 320;
    title.width = 0;
    expect(inspect()).toBe('task title collapsed');
    title.width = 160;
    Object.assign(second, { left: 60, right: 120 });
    expect(inspect()).toBe('adjacent workspace controls overlap');
    Object.assign(second, { left: 130, right: 190 });
    expect(inspect()).toBe('workspace control clipped');
    Object.assign(second, { left: 127, right: 187 });
    expect(inspect()).toBe('');
    rows.length = 0;
    expect(inspect()).toBe('no tasks or directories to measure');
    panel.querySelector = () => ({});
    expect(inspect()).toBe('');
    canvas.scrollWidth += 73;
    expect(inspect()).toBe('workspace overflows horizontally');
});

test('compact technical viewport probes keyboard focus, horizontal wrapping and vertical scrolling', () => {
    const canvas = { getBoundingClientRect: () => ({ top: 42, bottom: 320 }) };
    const sidebar = { ...canvas, clientHeight: 278, scrollHeight: 420, overflowY: 'auto' };
    let expanded = false;
    let label = '高';
    let raw = 'high';
    let leaveRawOnClose = false;
    let leaked = false;
    const control = {
        top: 56, bottom: 85,
        click() { expanded = !expanded; leaked = !expanded && leaveRawOnClose; doc.activeElement = this; },
        getAttribute() { return String(expanded); },
        getBoundingClientRect() { return this; }
    };
    const values = {
        tabIndex: 0, clientWidth: 130, scrollWidth: 130, clientHeight: 115, scrollHeight: 600,
        querySelectorAll: () => [{ textContent: raw }],
        overflowY: 'auto', focus() { doc.activeElement = this; }
    };
    const panel = {
        clientWidth: 186, closest: () => canvas, getBoundingClientRect: () => ({}), querySelectorAll: () => [],
        querySelector(selector) {
            if (selector === '#task-details') return { textContent: leaked || expanded ? label + ' ' + raw : label };
            if (selector.startsWith('#task-details button')) return control;
            if (selector.startsWith('#task-session-settings')) return { textContent: label };
            return expanded ? values : null;
        }
    };
    const doc = {
        defaultView: { innerHeight: 320, getComputedStyle: node => node },
        getElementById: () => panel, querySelector: () => sidebar
    };
    expect(checkTaskTechnicalViewport(doc)).toBe('');
    expect(doc.activeElement).toBe(control);
    expect(expanded).toBe(false);
    label = 'high';
    expect(checkTaskTechnicalViewport(doc)).toBe('reasoning is not localized or technical fields are exposed');
    label = '高';
    raw = '';
    expect(checkTaskTechnicalViewport(doc)).toBe('technical reasoning value is unavailable');
    raw = 'high';
    leaveRawOnClose = true;
    expect(checkTaskTechnicalViewport(doc)).toBe('technical values remain after close');
    leaveRawOnClose = leaked = false;
    values.overflowY = 'hidden';
    expect(checkTaskTechnicalViewport(doc)).toBe('technical values cannot scroll');
    values.scrollWidth = 290;
    expect(checkTaskTechnicalViewport(doc)).toBe('technical values overflow horizontally');
    control.bottom = 390;
    expect(checkTaskTechnicalViewport(doc)).toBe('technical toggle lost visible focus on open');
    expect(expanded).toBe(false);
});

test('scheduled focus sorts across phases by soonest send without mutating regular task groups', () => {
    const later = { id: 'later', active: true, pendingCount: 3, nextScheduledAt: 1900000000000 };
    const missing = { id: 'missing', active: true, thinking: true, pinned: true, nextScheduledAt: null };
    const soon = { id: 'soon', active: false, nextScheduledAt: 1800000000000 };
    const invalid = { id: 'invalid', active: false, nextScheduledAt: Number.MAX_SAFE_INTEGER };
    const rows = [later, missing, soon, invalid].map(row => ({ ...row, futureScheduledMessageCount: 2 }));
    const scheduled = renderTaskBoard(rows, new Map(), 'scheduled', null, [], 1700000000000);
    expect(ids(scheduled)).toEqual(['soon', 'later', 'missing', 'invalid']);
    expect(scheduled.match(/时间待确认/g)).toHaveLength(2);
    expect(scheduled).toContain('计划发送 2 条 · 下次');
    expect(scheduled).toContain('等待审批');
    expect(rows.map(row => row.id)).toEqual(['later', 'missing', 'soon', 'invalid']);
    const grouped = renderTaskBoard(rows, new Map(), 'all');
    expect(ids(grouped)).toEqual(['later', 'missing', 'soon', 'invalid']);
    expect(grouped).toContain('3 项请求，在手机上处理');
    expect(grouped).toContain('历史窗口');
});

test('elapsed schedule snapshots wait for an update behind future plans and do not imply delivery', () => {
    const now = 1800000000000;
    const row = { active: true, futureScheduledMessageCount: 2 };
    const due = { ...row, id: 'due', nextScheduledAt: now };
    const old = { ...row, id: 'old', nextScheduledAt: now - 1000 };
    const future = { ...row, id: 'future', nextScheduledAt: now + 10 };
    const unknown = { ...row, id: 'unknown', nextScheduledAt: null };
    const rows = [unknown, old, due, future];
    const render = (items, at, focus = 'scheduled') => renderTaskBoard(items, new Map(), focus, null, [], at);
    expect(render([due], now - 1)).toContain('计划发送 2 条 · 下次');
    const snapshot = render(rows, now);
    expect(ids(snapshot)).toEqual(['future', 'old', 'due', 'unknown']);
    expect(snapshot.match(/计划发送 2 条 · 下次/g)).toHaveLength(1);
    expect(snapshot.match(/原定 [^<]+ · 等待更新/g)).toHaveLength(2);
    expect(snapshot.match(/时间待确认/g)).toHaveLength(1);
    const elapsed = render([due], now, 'all');
    expect(elapsed).toContain('等待更新');
    expect(elapsed).not.toMatch(/下次|2 条|已发送|已送达|发送失败|投递中/);
    expect(render([{ ...due, futureScheduledMessageCount: 0 }], now, 'all')).not.toContain('task-schedule');
    expect(render([{ ...due, nextScheduledAt: now + 1000 }], now)).toContain('计划发送 2 条 · 下次');
    expect(rows.map(item => item.id)).toEqual(['unknown', 'old', 'due', 'future']);
    expect(due.futureScheduledMessageCount).toBe(2);
});

test('same-time schedules keep their order across normal activity and reordered Hub snapshots', () => {
    const now = 1800000000000;
    const row = { active: true, futureScheduledMessageCount: 1, nextScheduledAt: now + 1000 };
    const first = { ...row, id: 'a', updatedAt: now };
    const second = { ...row, id: 'b', updatedAt: now - 1000 };
    const pinned = { ...row, id: 'p', pinned: true };
    const ordered = items => ids(renderTaskBoard(items, new Map(), 'scheduled', null, [], now));
    expect(ordered([second, first, pinned])).toEqual(['p', 'a', 'b']);
    expect(ordered([pinned, { ...second, updatedAt: now + 1 }, first])).toEqual(['p', 'a', 'b']);
});

test('unnamed sessions show and match a readable title without advertising the ID', () => {
    const id = '0a3b98ce-other';
    for (const title of [undefined, '   ', id, id.slice(0, 8)]) {
        const row = { id, title };
        expect(sessionTitle(row)).toBe('未命名任务');
        expect(sessionTitle({ ...row, workspaceKind: 'scratch' })).toBe('未命名对话');
        expect(matchesSession(row, null, '未命名任务')).toBe(true);
        expect(matchesSession(row, null, id.slice(0, 8))).toBe(false);
    }
    expect(sessionTitle({ id, title: '修复 0a3b98ce 对应的回归' })).toBe('修复 0a3b98ce 对应的回归');
});

test('identical running tasks have distinct, reorder-stable labels without paths or machine identities', () => {
    const first = {
        id: 'private-first', title: '检查变更', active: true, thinking: true, flavor: 'codex',
        path: 'D:/private-project', machineId: 'private-machine-id', machineName: 'private-machine-name'
    };
    const second = { ...first, id: 'private-second' };
    const owner = { name: '项目 A&B', key: 'example' };
    const owners = new Map([[first.id, owner], [second.id, owner]]);
    const render = rows => renderTaskBoard(rows, owners, 'all', null);
    for (const html of [render([first, second]), render([{ ...second, updatedAt: 5 }, first])]) {
        expect(html.match(/class="task-duplicate"/g)).toHaveLength(2);
        expect(html).toMatch(/data-task-detail="private-first"[^>]*aria-label="查看详情，检查变更，同名 1\/2，项目 A&amp;B，Codex，运行中"/);
        expect(html).toMatch(/data-task-detail="private-second"[^>]*aria-label="查看详情，检查变更，同名 2\/2/);
        expect(html.replace(/data-task-(row|detail)="[^"]+"/g, '')).not.toContain('private-');
    }
    expect(render([first, { ...second, pendingCount: 1 }])).toContain('同名 2/2，项目 A&amp;B，Codex，等待审批');
    expect(render([second])).not.toContain('同名');
    expect(render([{ ...second, title: '其他任务' }, first])).not.toContain('同名');
});

test('task details reveal IDs and paths only for the requested technical section', () => {
    const row = {
        id: 'a<1>', title: '核对 "<示例>"', active: true, path: 'D:/Work/<one>', basePath: 'D:/Project',
        bridgeTarget: 'private-target', agentSessionId: 'private-agent-id', updatedAt: 1800000000000
    };
    const other = { id: 'b', active: true, path: 'D:/Other', basePath: 'd:\\other\\' };
    const owners = new Map([[row.id, { key: 'k"1', path: row.basePath, name: 'A&B', gitBranch: 'fix/<one>' }]]);
    const rows = [row, other];
    const closed = renderTaskBoard(rows, owners, 'all', null);
    expect(closed).not.toContain('id="task-details"');
    expect(closed).not.toContain('D:/Work/');
    expect(closed).not.toMatch(/复制 ID|data-session-id|技术信息|D:\/Project/);
    const open = renderTaskBoard(rows, owners, 'all', row.id);
    expect(open.match(/id="task-details"/g)).toHaveLength(1);
    expect(open).toContain('data-task-detail="a&lt;1&gt;" aria-expanded="true"');
    expect(open).toContain('data-task-technical="a&lt;1&gt;" aria-expanded="false"');
    expect(open).not.toMatch(/data-session-id|会话 ID|复制 ID|D:\//);
    expect(open).toContain('data-reveal-workspace="k&quot;1"');
    expect(open).toContain('<dt>项目</dt><dd>A&amp;B</dd>');
    expect(open).toContain('<dt>项目分支</dt><dd>fix/&lt;one&gt;</dd>');
    const technical = renderTaskBoard(rows, owners, 'all', row.id, [], Date.now(), row.id);
    expect(technical).toContain('aria-expanded="true" aria-controls="task-technical-info"');
    expect(technical).toContain('data-technical-values="a&lt;1&gt;" role="region" tabindex="0" aria-label="工作目录和会话 ID"');
    expect(technical).toContain('data-session-id="a&lt;1&gt;"');
    expect(technical).toContain('<dt>会话 ID</dt><dd>a&lt;1&gt;</dd>');
    expect(technical).toContain('D:/Work/&lt;one&gt;');
    expect(technical).toContain('<dt>主仓库</dt><dd>D:/Project</dd>');
    expect(technical).not.toContain('D:/Other');
    expect(open).not.toContain('<示例>');
    expect(technical).not.toContain('private-');
    const changed = renderTaskBoard(rows, owners, 'all', other.id, [], Date.now(), row.id);
    expect(changed).not.toMatch(/data-session-id|项目分支|会话 ID/);
    expect(changed).not.toContain('<dt>主仓库</dt>');
    expect(changed).not.toContain('D:/Work/');
});

test('settings are escaped and identified as recorded values only in expanded details', () => {
    const row = {
        id: 'one', active: true, flavor: 'codex', model: 'Custom <v2>', modelReasoningEffort: 'xhigh',
        effort: 'medium', serviceTier: 'fast'
    };
    const render = item => renderTaskBoard([item], new Map(), 'all', row.id);
    const closed = renderTaskBoard([row], new Map(), 'all', null);
    expect(closed).not.toMatch(/会话设置|Custom|xhigh|Fast/);
    const open = render(row);
    expect(open).toContain('会话设置');
    expect(open).toContain('仅显示会话记录，实际请求使用的配置可能不同。');
    expect(open).toContain('data-setting-field="model">Custom &lt;v2&gt;</code>');
    expect(open).toContain('data-setting-field="effort">极高</code>');
    expect(open).not.toContain('xhigh');
    expect(renderTaskBoard([row], new Map(), 'all', row.id, [], 0, row.id)).toContain('推理原值</dt><dd>xhigh</dd>');
    expect(open).toContain('data-setting-field="serviceTier">Fast</code>（快速）');
    expect(open.match(/data-match-setting="[^"]+" aria-pressed="false"/g)).toHaveLength(3);
    const filters = sessionSettings(row).filter(field => field.key === 'model');
    const selected = renderTaskBoard([row], new Map(), 'all', row.id, filters);
    expect(selected).toContain('data-match-setting="model" aria-pressed="true"');
    expect(selected).toContain('data-match-setting="effort" aria-pressed="false"');
    const chips = renderSettingFilters(filters);
    expect(chips).toContain('data-clear-setting="model"');
    expect(chips).toContain('模型 · Custom &lt;v2&gt;');
    expect(chips).not.toMatch(/<v2>|="[^"]*Custom|data-clear-setting="effort"/);
    expect(open).not.toMatch(/medium|<v2>|计费|子代理/);
    expect(render({ ...row, serviceTier: null })).not.toMatch(/serviceTier|服务档位|标准/);
    const standard = render({ ...row, serviceTier: 'standard' });
    expect(standard).toContain('data-setting-field="serviceTier">标准</code>');
    expect(standard).not.toContain('standard');
    expect(renderSettingFilters(sessionSettings(row))).toContain('推理 · 极高');
    const missing = render({ id: row.id, active: true, metadata: row });
    expect(missing).toMatch(/id="task-session-settings">\s*未记录\s*<\/dd>/);
    expect(missing).not.toMatch(/data-setting-field|data-match-setting|Custom|标准|Fast/);
});

async function withWorkspacePage(run) {
    const previousDocument = globalThis.document;
    const previousCss = globalThis.CSS;
    const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const before = { ...state };
    const elements = new Map();
    const handlers = new Map();
    const writes = [];
    function getElementById(id) {
        if (!elements.has(id)) elements.set(id, {
            value: '', querySelectorAll: () => [], querySelector: () => null,
            classList: { add() {}, remove() {}, toggle() {} },
            getAttribute(name) { return this[name]; },
            setAttribute(name, value) { this[name] = value; },
            addEventListener(type, handle) { handlers.set(id + '.' + type, handle); },
            focus() { document.activeElement = this; },
            select() {}, closest: () => null
        });
        return elements.get(id);
    }
    function click(id, selector, dataset, taskRow) {
        const target = {
            dataset,
            closest(match) {
                if (match === selector || match === 'button') return this;
                return taskRow && match === '[data-task-row]' ? { dataset: { taskRow } } : null;
            }
        };
        handlers.get(id + '.click')({ target, currentTarget: getElementById(id) });
        return target;
    }
    try {
        globalThis.document = { ...getElementById('document'), getElementById };
        globalThis.CSS ??= { escape: value => value };
        const localStorage = { setItem: (key, value) => writes.push([key, value]) };
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
        Object.assign(state, {
            page: 'workspaces', workspaceView: 'tasks', taskDetailId: null, taskTechnicalId: null, selectedFlavors: new Set(),
            windowPhase: 'all', windowFocus: 'all', expandedSessionGroups: new Set(), collapsedMatches: new Set(),
            expandedWorkspaces: new Set(), toastTimer: null
        });
        bindWorkspacesEvents({});
        await run(getElementById, click, handlers, writes);
    } finally {
        if (state.taskTechnicalId) leaveWorkspaceReview();
        clearTimeout(state.toastTimer);
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousCss === undefined) delete globalThis.CSS;
        if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
        else delete globalThis.localStorage;
        for (const key of Object.keys(state)) if (!(key in before)) delete state[key];
        Object.assign(state, before);
    }
}

test('quick task opening validates the current owner before changing a view or filters', () =>
    withWorkspacePage(async (get, _click, _handlers, writes) => {
        const requested = {
            id: 'one', active: true, flavor: 'codex', path: 'D:/repo', agentSessionId: 'agent',
            title: '旧任务', model: 'first', serviceTier: 'fast'
        };
        const current = { ...requested, title: '新任务', path: 'd:\\REPO\\', thinking: true, model: 'second' };
        await refreshSessions(Promise.resolve({ items: [current] }));
        state.workspaceView = 'directories';
        state.windowPhase = 'running';
        state.windowFocus = 'pinned';
        state.selectedFlavors = new Set(['codex']);
        state.taskSettingFilters = sessionSettings(requested);
        const search = get('ws-search');
        search.value = '新任务';
        for (const invalid of [
            undefined, {}, { ...requested, id: 'gone' }, { ...requested, lifecycleState: 'archived' },
            { ...requested, path: 'D:/changed' }, { ...requested, agentSessionId: 'replacement' },
            { ...requested, flavor: 'agy' }
        ]) expect(openWorkspaceTask(invalid)).toBe(false);
        for (const invalid of [{ ...current, lifecycleState: 'archived' }, { ...current, active: false }]) {
            state.sessions = [invalid];
            expect(openWorkspaceTask(requested)).toBe(false);
        }
        state.sessions = [current];
        state.sessionStatus = 'offline';
        expect(openWorkspaceTask(requested)).toBe(false);
        expect(get('toast-banner').textContent).toContain('刷新后重试');
        expect(get('toast-banner').textContent).not.toContain('D:/');
        expect(state.workspaceView).toBe('directories');
        expect(search.value).toBe('新任务');
        expect(state.windowFocus).toBe('pinned');
        expect(state.taskSettingFilters).toEqual(sessionSettings(requested));
        state.sessionStatus = 'ready';
        const detail = { ...get('button'), scrollIntoView({ block }) { this.scroll = block; } };
        get('workspace-tree').querySelector = selector => selector === '[data-task-detail="one"]' ? detail : null;
        expect(openWorkspaceTask(requested)).toBe(true);
        expect(document.activeElement).toBe(detail);
        expect(detail.scroll).toBe('center');
        expect(state.workspaceView).toBe('tasks');
        expect(state.taskDetailId).toBe('one');
        expect(state.taskSettingFilters.map(field => field.key)).toEqual(['serviceTier']);
        expect(state.windowFocus).toBe('all');
        expect(state.windowPhase).toBe('running');
        expect(search.value).toBe('新任务');
        expect(get('workspace-tree').innerHTML).toContain('新任务');
        expect(get('workspace-tree').innerHTML).not.toContain('旧任务');
        expect(writes).toBeEmpty();
    }));

test('opening a directory result focuses its task and technical details stay local to that choice', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const first = { id: '01234567-long', title: '01234567', path: 'D:/Project', active: true };
        const second = { ...first, id: 'two', title: '任务二' };
        state.workspaces = [{ name: '项目', path: first.path, key: 'project', visible: true }];
        await refreshSessions(Promise.resolve({ items: [first, second] }));
        const tree = get('workspace-tree');
        const detail = { ...get('button'), scrollIntoView() {} };
        tree.querySelector = selector => selector === '[data-task-detail="01234567-long"]' ? detail : null;
        get('ws-search').value = '项目';
        click('ws-view', '[data-view]', { view: 'directories' });
        expect(tree.innerHTML).toContain('data-open-task="01234567-long"');
        expect(tree.innerHTML).toContain('未命名任务');
        expect(tree.innerHTML).not.toMatch(/>01234567<|复制|data-session-id|后台无头|CLI/);
        click('workspace-tree', '[data-open-task]', { openTask: first.id });
        expect(state.workspaceView).toBe('tasks');
        expect(state.taskDetailId).toBe(first.id);
        expect(document.activeElement).toBe(detail);
        expect(get('ws-search').value).toBe('项目');
        const toggle = () => click('workspace-tree', '[data-task-technical]', { taskTechnical: first.id }, first.id);
        const closed = () => expect(tree.innerHTML).not.toMatch(/会话 ID|data-session-id|D:\/Project/);
        closed();
        toggle();
        expect(tree.innerHTML).toContain('data-session-id="01234567-long"');
        expect(tree.innerHTML).toContain('<dt>工作目录</dt><dd>D:/Project</dd>');
        toggle();
        closed();
        toggle();
        click('workspace-tree', '[data-task-detail]', { taskDetail: second.id });
        closed();
        toggle();
        closed();
        click('workspace-tree', '[data-task-detail]', { taskDetail: first.id });
        toggle();
        handlers.get('ws-search.input')();
        closed();
        toggle();
        leaveWorkspaceReview();
        expect(state.taskTechnicalId).toBeNull();
        closed();
        renderWorkspacesPage();
        closed();
        toggle();
        await refreshSessions(Promise.resolve({ items: [{ ...first, path: 'D:/Other' }, second] }));
        renderWorkspacesPage();
        expect(state.taskTechnicalId).toBeNull();
        expect(tree.innerHTML).not.toContain('D:/Other');
        closed();
    }));

function copyReachesRenderer(get, handlers, id, container = 'workspace-tree', connected = true) {
    let propagated = true;
    const target = {
        isConnected: connected,
        dataset: { sessionId: id },
        closest: selector => selector === '[data-session-id]' ? target : null
    };
    handlers.get(container + '.click')({
        target, currentTarget: get(container),
        stopPropagation() { propagated = false; }
    });
    return propagated;
}

test('technical information closes immediately across a native identity gap while ordinary polling retains it', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const task = {
            id: 'reused', title: '原任务', active: true, flavor: 'codex', agentSessionId: 'a',
            path: 'D:/Work', basePath: 'D:/Project', modelReasoningEffort: 'high'
        };
        const other = { id: 'other', active: true };
        const publish = update => refreshSessions(Promise.resolve({ items: [other, { ...task, ...update }] }));
        await publish({});
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: task.id });
        click('workspace-tree', '[data-task-technical]', { taskTechnical: task.id }, task.id);
        const tree = get('workspace-tree');
        expect(tree.innerHTML).toContain('<dd>high</dd>');
        expect(copyReachesRenderer(get, handlers, task.id)).toBe(true);
        await publish({ title: '更新标题', thinking: true, path: 'd:\\WORK\\', basePath: 'd:/project/' });
        renderWorkspacesPage();
        expect(state.taskTechnicalId).toBe(task.id);
        expect(copyReachesRenderer(get, handlers, task.id)).toBe(true);
        expect(copyReachesRenderer(get, handlers, task.id, 'workspace-tree', false)).toBe(false);
        expect(copyReachesRenderer(get, handlers, other.id)).toBe(false);
        await publish({ agentSessionId: null });
        expect(state.taskTechnicalId).toBeNull();
        expect(tree.innerHTML).not.toMatch(/data-session-id|D:\/Project|<dd>high<\/dd>/);
        expect(copyReachesRenderer(get, handlers, task.id)).toBe(false);
        await publish({ agentSessionId: 'b' });
        renderWorkspacesPage();
        expect(tree.innerHTML).not.toContain('task-technical-info');
        expect(copyReachesRenderer(get, handlers, task.id)).toBe(false);
    }));

test('technical copy rechecks worktree ownership and stale archive rows while the rest of a refresh is pending', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const item = { id: 'archive', lifecycleState: 'archived', path: 'D:/Work', basePath: 'D:/Old' };
        const other = { id: 'other', active: true };
        const list = get('ws-archive-list');
        list.hidden = false;
        await refreshSessions(Promise.resolve({ items: [other, item] }));
        renderWorkspacesPage();
        const reveal = () => click('ws-archive-list', '[data-task-technical]', { taskTechnical: item.id });
        const allowed = () => copyReachesRenderer(get, handlers, item.id, 'ws-archive-list');
        reveal();
        expect(allowed()).toBe(true);
        expect(copyReachesRenderer(get, handlers, item.id)).toBe(false);
        state.sessions = [other, { ...item, basePath: 'D:/New' }];
        expect(allowed()).toBe(false);
        expect(list.innerHTML).not.toMatch(/D:\/(Old|New)|data-session-id/);
        reveal();
        expect(list.innerHTML).toContain('D:/New');
        await refreshSessions(Promise.resolve({ items: [other] }));
        expect(list.innerHTML).not.toMatch(/D:\/New|data-session-id/);
        expect(allowed()).toBe(false);
        await refreshSessions(Promise.resolve({ items: [other, item, { ...item, title: '重复记录' }] }));
        renderWorkspacesPage();
        reveal();
        expect(allowed()).toBe(false);
        expect(list.innerHTML).not.toContain('data-session-id');
    }));

test('review and settings transitions discard technical markup even if a pending refresh finishes off-page', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const item = { id: 'one', active: true, path: 'D:/Private', serviceTier: 'standard' };
        const publish = () => refreshSessions(Promise.resolve({ items: [item] }));
        await publish();
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: item.id });
        const reveal = () => click('workspace-tree', '[data-task-technical]', { taskTechnical: item.id }, item.id);
        const hidden = () => {
            expect(state.taskTechnicalId).toBeNull();
            expect(get('workspace-tree').innerHTML).not.toMatch(/D:\/Private|standard|data-session-id/);
            expect(copyReachesRenderer(get, handlers, item.id)).toBe(false);
        };
        reveal();
        expect(get('workspace-tree').innerHTML).toContain('<dd>standard</dd>');
        state.workspaceView = 'review';
        renderWorkspacesPage();
        hidden();
        leaveWorkspaceReview();
        state.workspaceView = 'tasks';
        renderWorkspacesPage();
        hidden();
        reveal();
        expect(copyReachesRenderer(get, handlers, item.id)).toBe(true);
        state.page = 'settings';
        await publish();
        hidden();
        state.page = 'workspaces';
        renderWorkspacesPage();
        hidden();
    }));

test('archived windows reveal one technical section only and closing the archive removes it', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const row = { id: 'archive', lifecycleState: 'archived', path: 'D:/Old' };
        const list = get('ws-archive-list');
        list.hidden = true;
        await refreshSessions(Promise.resolve({ items: [row, { id: 'current', active: true }] }));
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: 'current' });
        click('workspace-tree', '[data-task-technical]', { taskTechnical: 'current' });
        click('ws-archive-toggle');
        expect(list.innerHTML).toContain('data-task-technical="archive" aria-expanded="false"');
        expect(list.innerHTML).not.toMatch(/data-session-id|D:\/Old/);
        click('ws-archive-list', '[data-task-technical]', { taskTechnical: row.id });
        expect(list.innerHTML).toContain('data-session-id="archive"');
        expect(get('workspace-tree').innerHTML).not.toContain('data-session-id');
        const { press } = taskKeyboard(get, handlers);
        const archiveButton = { ...get('button'), scrollIntoView() {} };
        get('page-workspaces').querySelector = selector =>
            selector === 'button[data-task-technical="archive"]' ? archiveButton : null;
        document.activeElement = {
            closest: selector => ['#ws-archive-list', '#task-technical-info'].includes(selector) ? list : null
        };
        expect(press('Escape')).toBe(true);
        expect(document.activeElement).toBe(archiveButton);
        expect(state.taskDetailId).toBe('current');
        expect(list.innerHTML).not.toContain('D:/Old');
        click('ws-archive-list', '[data-task-technical]', { taskTechnical: row.id });
        click('ws-archive-toggle');
        expect(state.taskTechnicalId).toBeNull();
        expect(list.innerHTML).toBe('');
        click('ws-archive-toggle');
        expect(list.innerHTML).not.toContain('D:/Old');
        const earlier = Array.from({ length: 6 }, (_, i) => ({ id: String(i), lifecycleState: 'archived' }));
        state.expandedSessionGroups.add('archived::unknown');
        await refreshSessions(Promise.resolve({ items: [...earlier, row] }));
        renderWorkspacesPage();
        click('ws-archive-list', '[data-task-technical]', { taskTechnical: row.id });
        expect(list.innerHTML).toContain('D:/Old');
        state.expandedSessionGroups.clear();
        renderWorkspacesPage();
        expect(state.taskTechnicalId).toBeNull();
        state.expandedSessionGroups.add('archived::unknown');
        renderWorkspacesPage();
        expect(list.innerHTML).not.toContain('D:/Old');
    }));

test('directory and task searches retain status and agent filters and discard stale details on refresh', () =>
    withWorkspacePage(async getElementById => {
        const row = {
            id: 'first', active: true, thinking: true, pinned: true, title: '任务一', flavor: 'codex',
            model: 'example-v2', modelReasoningEffort: 'xhigh', serviceTier: 'fast', path: 'D:/Project'
        };
        Object.assign(state, {
            workspaceView: 'directories', workspaces: [{ name: '项目', path: row.path, key: 'project', visible: true }],
            selectedFlavors: new Set(['codex']), windowPhase: 'running', windowFocus: 'pinned'
        });
        await refreshSessions(Promise.resolve({ items: [
            row, { ...row, id: 'different-agent', flavor: 'agy' }, { ...row, id: 'unpinned', pinned: false },
            { ...row, id: 'pending', pendingCount: 1 }, { ...row, id: 'other', model: 'another', serviceTier: null }
        ] }));
        const search = getElementById('ws-search');
        const tree = getElementById('workspace-tree');
        search.value = 'EXAMPLE-v2';
        renderWorkspacesPage();
        expect(tree.innerHTML.match(/data-open-task="[^"]+"/g)).toEqual(['data-open-task="first"']);
        expect(tree.innerHTML).not.toContain('data-session-id');
        expect(tree.innerHTML).not.toContain('data-setting-field');
        state.workspaceView = 'tasks';
        state.taskDetailId = row.id;
        search.value = '快速';
        renderWorkspacesPage();
        expect(ids(tree.innerHTML)).toEqual(['first']);
        expect(tree.innerHTML).toContain('data-setting-field="serviceTier">Fast</code>');
        await refreshSessions(Promise.resolve({ items: [{ ...row, serviceTier: 'custom-preview' }] }));
        renderWorkspacesPage();
        expect(tree.innerHTML).toContain('没有符合条件的任务');
        expect(state.taskDetailId).toBeNull();
        search.value = 'CUSTOM-preview';
        renderWorkspacesPage();
        expect(ids(tree.innerHTML)).toEqual(['first']);
        expect(tree.innerHTML).not.toContain('data-setting-field');
    }));

test('setting buttons narrow both views, toggle independently and reset without changing a matching detail', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const row = { id: 'first', active: true, model: 'm2', serviceTier: 'fast', path: 'D:/Project', title: '首个' };
        state.workspaces = [
            { key: 'p', path: row.path, name: '主目录', visible: true },
            { key: 'other', path: 'D:/Other', name: '其他目录', visible: true }
        ];
        await refreshSessions(Promise.resolve({ items: [
            row, { ...row, id: 'second', title: 'Fast', serviceTier: null },
            { ...row, id: 'third', model: 'm2-plus', title: '其他模型', path: 'D:/Other' }
        ] }));
        const tree = get('workspace-tree');
        const search = get('ws-search');
        const match = key => click('workspace-tree', '[data-match-setting]', { matchSetting: key }, 'first');
        const clear = key => click('ws-focus', '[data-clear-setting]', { clearSetting: key });
        search.value = '首个';
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: 'first' });
        match('serviceTier');
        expect(search.value).toBe('首个');
        search.value = '';
        handlers.get('ws-search.input')();
        expect(ids(tree.innerHTML)).toEqual(['first', 'third']);
        expect(get('ws-reset').disabled).toBe(false);
        expect(get('ws-focus').innerHTML).toContain('data-clear-setting="serviceTier"');
        clear('serviceTier');
        expect(ids(tree.innerHTML)).toEqual(['first', 'second', 'third']);
        expect(state.taskDetailId).toBe('first');
        expect(get('ws-reset').disabled).toBe(true);
        match('model');
        match('serviceTier');
        expect(ids(tree.innerHTML)).toEqual(['first']);
        match('serviceTier');
        expect(ids(tree.innerHTML)).toEqual(['first', 'second']);
        click('ws-view', '[data-view]', { view: 'directories' });
        expect(tree.innerHTML).toContain('主目录');
        expect(tree.innerHTML).not.toContain('其他目录');
        expect(tree.innerHTML.match(/data-open-task=/g)).toHaveLength(2);
        click('workspace-tree', '[data-toggle-ws]', { toggleWs: 'p' });
        expect(tree.innerHTML).not.toContain('data-open-task=');
        click('ws-reset');
        expect(get('ws-reset').disabled).toBe(true);
        expect(tree.innerHTML).toContain('其他目录');
        expect(get('ws-focus').innerHTML).not.toContain('data-clear-setting');
        expect(document.activeElement).toBe(search);
    }));

test('service tier filtering uses the displayed value while same-name worktrees await redraw', () =>
    withWorkspacePage(async (get, click) => {
        const source = {
            id: 'source', active: true, title: '检查发布', flavor: 'codex', agentSessionId: 'thread-a',
            path: 'D:/Branches/review', basePath: 'D:/Client/App', serviceTier: 'fast'
        };
        const peer = {
            ...source, id: 'peer', agentSessionId: 'thread-b', path: 'E:/Branches/review', basePath: 'E:/Team/App'
        };
        const ordinary = { ...peer, id: 'ordinary', serviceTier: 'standard' };
        const missing = { ...peer, id: 'missing', serviceTier: null, model: 'fast' };
        state.workspaces = [
            { key: 'client', name: 'App', visible: true, path: source.basePath },
            { key: 'team', name: 'App', visible: true, path: peer.basePath }
        ];
        const others = [peer, ordinary, missing];
        await refreshSessions(Promise.resolve({ items: [source, ...others] }));
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: source.id });
        const tree = get('workspace-tree');
        // Session IPC has completed, but workspace/readiness IPC is still pending.
        await refreshSessions(Promise.resolve({ items: [{ ...source, serviceTier: 'standard' }, ...others] }));
        expect(tree.innerHTML).toContain('data-setting-field="serviceTier">Fast</code>');
        click('workspace-tree', '[data-match-setting]', { matchSetting: 'serviceTier' }, source.id);
        expect(ids(tree.innerHTML)).toEqual([peer.id]);
        expect(state.taskSettingFilters).toMatchObject([{ key: 'serviceTier', sourceId: source.id, raw: 'fast' }]);
        expect(get('ws-focus').innerHTML).toContain('服务档位 · Fast');
        state.workspaces[0].visible = false;
        click('ws-view', '[data-view]', { view: 'directories' });
        expect(tree.innerHTML).toContain('data-toggle-ws="team"');
        expect(tree.innerHTML).not.toContain('data-toggle-ws="client"');
        expect(tree.innerHTML.match(/data-open-task="[^"]+"/g)).toEqual(['data-open-task="peer"']);
        await refreshSessions(Promise.resolve({ items: others }));
        renderWorkspacesPage();
        expect(get('ws-focus').innerHTML).toContain('data-clear-setting="serviceTier"');
        click('ws-focus', '[data-clear-setting]', { clearSetting: 'serviceTier' });
        expect(get('ws-focus').innerHTML).not.toContain('data-clear-setting');
        click('ws-view', '[data-view]', { view: 'tasks' });
        expect(ids(tree.innerHTML).sort()).toEqual(['missing', 'ordinary', 'peer']);
    }));

test('a stale service tier button cannot attach to a reused task or a different worktree owner', () =>
    withWorkspacePage(async (get, click) => {
        const source = {
            id: 'source', active: true, agentSessionId: 'a', path: 'D:/Branches/review',
            basePath: 'D:/Client/App', serviceTier: 'fast'
        };
        const peer = { ...source, id: 'peer', agentSessionId: 'b', basePath: 'E:/Team/App' };
        const publish = fields => refreshSessions(Promise.resolve({ items: [peer, { ...source, ...fields }] }));
        const filter = () => click('workspace-tree', '[data-match-setting]', { matchSetting: 'serviceTier' }, source.id);
        await publish({});
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: source.id });
        await publish({ agentSessionId: null });
        await publish({ agentSessionId: 'c', serviceTier: 'standard' });
        filter();
        expect(state.taskSettingFilters).toBeEmpty();
        renderWorkspacesPage();
        filter();
        expect(state.taskSettingFilters.map(item => item.raw)).toEqual(['standard']);
        await publish({ agentSessionId: 'c', basePath: peer.basePath, serviceTier: 'standard' });
        expect(state.taskSettingFilters).toBeEmpty();
        expect(get('ws-focus').innerHTML).not.toContain('data-clear-setting');
        filter();
        expect(state.taskSettingFilters).toBeEmpty();
    }));

test('empty-state recovery removes just the blocking setting and follows the same result into directories', () =>
    withWorkspacePage(async (get, click, _handlers, writes) => {
        const a = {
            id: 'a', title: '其他任务', active: true, thinking: true, pinned: true, flavor: 'codex',
            path: 'D:/Repo/app/src', model: 'private-one', serviceTier: 'fast', modelReasoningEffort: 'high'
        };
        const b = { ...a, id: 'b', title: '发布演示', model: 'private-two' };
        state.workspaces = [
            { key: 'main', name: '仓库', path: 'D:/Repo', visible: true },
            { key: 'app', name: '客户端', path: 'd:\\repo\\APP\\', visible: true }
        ];
        await refreshSessions(Promise.resolve({ items: [
            a, b, { ...b, id: 'extra', lifecycleState: 'archived' }, { ...b, id: 'wrong', serviceTier: null }
        ] }));
        state.windowPhase = 'running';
        state.windowFocus = 'pinned';
        state.selectedFlavors = new Set(['codex']);
        state.taskSettingFilters = sessionSettings(a);
        const search = get('ws-search');
        const tree = get('workspace-tree');
        search.value = '发布演示';
        renderWorkspacesPage();
        expect(tree.innerHTML).toContain('data-relax-filter="model">清除模型筛选，查看 1 个窗口');
        expect(tree.innerHTML).not.toMatch(/发布演示|private-|Repo/);
        click('workspace-tree', '[data-show-directories]', {});
        expect(state.workspaceView).toBe('directories');
        expect(state.taskSettingFilters).toHaveLength(3);
        expect(search.value).toBe('发布演示');
        expect(tree.innerHTML).toContain('data-relax-filter="model"');
        click('workspace-tree', '[data-relax-filter]', { relaxFilter: 'model' });
        expect(document.activeElement).toBe(search);
        expect(state.taskSettingFilters.map(item => item.key)).toEqual(['effort', 'serviceTier']);
        expect(state.windowPhase).toBe('running');
        expect(state.windowFocus).toBe('pinned');
        expect([...state.selectedFlavors]).toEqual(['codex']);
        expect(search.value).toBe('发布演示');
        expect(tree.innerHTML).toContain('data-open-task="b"');
        expect(tree.innerHTML).toContain('客户端');
        expect(tree.innerHTML).not.toContain('data-relax-filter');
        click('ws-view', '[data-view]', { view: 'tasks' });
        expect(ids(tree.innerHTML)).toEqual(['b']);
        expect(writes).toBeEmpty();
    }));

test('empty status, focus, Agent and query intersections suggest one accurate way back', () =>
    withWorkspacePage(async (get, click, handlers, writes) => {
        const row = {
            id: 'run', title: '同步', flavor: 'agy', active: true, thinking: true, futureScheduledMessageCount: 1
        };
        await refreshSessions(Promise.resolve({ items: [
            row, { ...row, id: 'idle', thinking: false }, { ...row, id: 'unused', thinking: false,
                active: false, futureScheduledMessageCount: 0 }
        ] }));
        const tree = get('workspace-tree');
        const search = get('ws-search');
        const relax = (key, count) => {
            expect(tree.innerHTML).toContain(`data-relax-filter="${key}"`);
            expect(tree.innerHTML).toContain(`查看 ${count} 个窗口`);
            click('workspace-tree', '[data-relax-filter]', { relaxFilter: key });
            expect(ids(tree.innerHTML)).toHaveLength(count);
            expect(document.activeElement).toBe(search);
            expect(tree.innerHTML).not.toContain('data-relax-filter');
        };
        search.value = '同步';
        state.windowPhase = 'pending';
        state.windowFocus = 'scheduled';
        renderWorkspacesPage();
        relax('phase', 2);
        expect(state.windowFocus).toBe('scheduled');
        click('ws-status', '[data-phase]', { phase: 'running' });
        click('ws-focus', '[data-focus]', { focus: 'background' });
        relax('focus', 1);
        expect(state.windowPhase).toBe('running');
        state.selectedFlavors = new Set(['codex', 'dsh']);
        renderWorkspacesPage();
        relax('agents', 1);
        expect(writes.map(([, value]) => value)).toEqual(['[]']);
        expect(search.value).toBe('同步');
        search.value = '无结果';
        handlers.get('ws-search.input')();
        relax('search', 1);
        expect(search.value).toBe('');
        expect(state.windowPhase).toBe('running');
    }));

test('recovery offers no false promise for multiple blockers, empty sessions or lost service', () =>
    withWorkspacePage(async (get, click) => {
        const tree = get('workspace-tree');
        await refreshSessions(Promise.resolve({ items: [{ id: 'one', active: true, title: '发布', flavor: 'agy' }] }));
        state.selectedFlavors = new Set(['codex']);
        get('ws-search').value = '无匹配';
        renderWorkspacesPage();
        expect(tree.innerHTML).not.toContain('data-relax-filter');
        await refreshSessions(Promise.resolve({ items: [] }));
        get('ws-search').value = '无匹配';
        renderWorkspacesPage();
        expect(tree.innerHTML).not.toContain('data-relax-filter');
        await refreshSessions(Promise.resolve({ offline: true }));
        state.windowPhase = 'pending';
        state.workspaces = [{ name: '本机项目', path: 'D:/Local', key: 'local', visible: true, sources: ['codex'] }];
        renderWorkspacesPage();
        expect(tree.innerHTML).not.toContain('data-relax-filter');
        click('workspace-tree', '[data-show-directories]', {});
        expect(tree.innerHTML).toContain('本机项目');
    }));

test('directory actions identify the same-name project by its visible path, and open-folder follows the toggle', () =>
    withWorkspacePage(async get => {
        state.workspaceView = 'directories';
        state.workspaces = [
            { key: 'west', name: 'demo', path: 'D:\\A&B\\demo', visible: true },
            { key: 'east', name: 'demo', path: '//server/share/demo', visible: true }
        ];
        await refreshSessions(Promise.resolve({ items: [] }));
        const tree = get('workspace-tree');
        const search = get('ws-search');
        search.value = 'demo';
        renderWorkspacesPage();
        const controls = [];
        const parser = new HTMLRewriter().on('.ws-controls button', {
            element(el) {
                controls.push({
                    key: el.getAttribute('data-toggle-ws'),
                    open: el.getAttribute('data-open-folder'),
                    path: el.getAttribute('aria-describedby'),
                    label: el.getAttribute('aria-label')
                });
            }
        });
        await parser.transform(new Response(tree.innerHTML)).text();
        for (const [index, ws] of state.workspaces.entries()) {
            const at = controls.findIndex(control => control.key === ws.key);
            const encoded = ws.path.replaceAll('&', '&amp;');
            expect(controls[at]).toMatchObject({ path: `ws-path-${index}`, label: '收起窗口，demo' });
            expect(controls[at + 1]).toMatchObject({ path: `ws-path-${index}`, open: encoded, label: '打开目录，demo' });
            expect(tree.innerHTML).toContain(`id="ws-path-${index}">${encoded}</div>`);
        }
        search.value = 'D:/a&b/demo/';
        renderWorkspacesPage();
        expect(tree.innerHTML).toContain('data-toggle-ws="west"');
        expect(tree.innerHTML).not.toContain('data-toggle-ws="east"');
        search.value = '\\\\SERVER\\SHARE\\demo\\';
        renderWorkspacesPage();
        expect(tree.innerHTML).toContain('data-toggle-ws="east"');
        expect(tree.innerHTML).not.toContain('data-toggle-ws="west"');
    }));

test('the deepest exposed Windows drive or UNC share owns only complete path segments', () =>
    withWorkspacePage(async get => {
        state.workspaces = [
            { key: 'root', name: '磁盘根', path: 'D:\\', visible: true },
            { key: 'repo', name: '团队', path: 'D:/repo/', visible: true },
            { key: 'app', name: '应用', path: 'd:\\repo\\app', visible: true },
            { key: 'share', name: '共享', path: '\\\\SERVER\\Share\\', visible: true },
            { key: 'sub', name: '嵌套', path: '//server/share/nested', visible: true }
        ];
        const samples = [
            ['root', 'd:/Repository'], ['repo', 'D:/Repo/application'], ['app', 'd:/repo/app\\src/feature'],
            ['share', '//server/share/nested-other'], ['sub', '\\\\server\\SHARE/nested/project'],
            ['outside', '//server/share-other/file'], ['drive', 'd:/']
        ];
        await refreshSessions(Promise.resolve({ items: samples.map(([id, path]) => ({ id, path, active: true })) }));
        for (const [name, expected] of [
            ['磁盘根', ['drive', 'root']], ['团队', ['repo']], ['应用', ['app']], ['共享', ['share']],
            ['嵌套', ['sub']], ['未归类', ['outside']]
        ]) {
            get('ws-search').value = name;
            renderWorkspacesPage();
            expect(ids(get('workspace-tree').innerHTML).sort()).toEqual(expected);
        }
    }));

test('directory lookup respects path segments, worktree bases, hidden roots and scratch windows', () =>
    withWorkspacePage(async get => {
        state.workspaces = [
            { key: 'main', name: '主目录', path: 'D:/Repo/', visible: true },
            { key: 'hidden', name: '子目录', path: 'D:/Repo/src', visible: false },
            { key: 'net', name: '共享目录', path: '//Server/Share', visible: true }
        ];
        await refreshSessions(Promise.resolve({ items: [
            { id: 'main', path: 'D:/external', basePath: 'd:\\REPO\\src', active: true },
            { id: 'other', path: 'D:/Repository', active: true },
            { id: 'free', workspaceKind: 'scratch', path: 'D:/Repo', active: true },
            { id: 'net', path: '\\\\server\\SHARE\\sub', active: true }
        ] }));
        for (const [name, expected] of [['主目录', ['main']], ['共享目录', ['net']], ['子目录', []], ['自由对话', ['free']]]) {
            get('ws-search').value = name;
            renderWorkspacesPage();
            expect(ids(get('workspace-tree').innerHTML)).toEqual(expected);
        }
        state.workspaces[0].visible = false;
        get('ws-search').value = '主目录';
        renderWorkspacesPage();
        expect(ids(get('workspace-tree').innerHTML)).toEqual([]);
    }));

test('refresh, return from review and host change never silently retarget a recorded-value filter', () =>
    withWorkspacePage(async (get, click) => {
        const first = { id: 'one', active: true, model: 'm1', serviceTier: 'fast' };
        const other = { id: 'two', active: true, model: 'm1', serviceTier: 'standard' };
        const host = { startedAt: 1, hostPid: 10, port: 20, phase: 'running' };
        state.snapshot = host;
        await refreshSessions(Promise.resolve({ items: [first, other] }));
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: first.id });
        click('workspace-tree', '[data-match-setting]', { matchSetting: 'model' }, first.id);
        click('workspace-tree', '[data-match-setting]', { matchSetting: 'serviceTier' }, first.id);
        await refreshSessions(Promise.resolve({ items: [{ ...first, serviceTier: null }, other] }));
        renderWorkspacesPage();
        expect(state.taskDetailId).toBeNull();
        expect(get('workspace-tree').innerHTML).toContain('没有符合条件的任务');
        expect(get('ws-focus').innerHTML).toContain('服务档位 · Fast');
        state.workspaceView = 'review';
        const { requestReview } = await import('./pages/activity.js');
        const totals = { activeMs: 1000, waitMs: 0, turnCount: 1 };
        await requestReview('24h', async () => ({
            since: 1000, until: 2000, generatedAt: 2000, totals,
            sessions: [{ ...other, ...totals, title: '另一个任务', lastActivityAt: 2000,
                turns: [{ start: 1000, end: 2000, activeMs: 1000, waitMs: 0, open: false }] }]
        }));
        click('review-results', 'button', { reviewTask: other.id });
        expect(state.taskDetailId).toBeNull();
        renderWorkspacesPage();
        expect(get('review-results').innerHTML).toContain('data-review-task="two"');
        click('review-results', 'button', { reviewTask: other.id });
        expect(state.taskDetailId).toBe('two');
        expect(get('ws-focus').innerHTML).toContain('data-clear-setting="model"');
        expect(get('ws-focus').innerHTML).not.toContain('data-clear-setting="serviceTier"');
        state.snapshot = { ...host, hostPid: 11 };
        renderWorkspacesPage();
        expect(get('ws-focus').innerHTML).not.toContain('data-clear-setting');
        expect(state.taskDetailId).toBeNull();
        expect(get('workspace-tree').innerHTML).not.toContain('data-setting-field');
        expect(get('ws-reset').disabled).toBe(true);
    }));

async function selectRecordedModel(get, click) {
    const task = {
        id: 'reused', active: true, flavor: 'codex', path: 'D:/project', title: '原任务', model: 'private-model'
    };
    state.snapshot = { startedAt: 10, hostPid: 11, port: 12, phase: 'running' };
    state.page = 'workspaces';
    await refreshSessions(Promise.resolve({ items: [task] }));
    get('ws-search').value = task.model;
    renderWorkspacesPage();
    click('workspace-tree', '[data-task-detail]', { taskDetail: task.id });
    click('workspace-tree', '[data-match-setting]', { matchSetting: 'model' }, task.id);
    expect(get('workspace-tree').innerHTML).toContain('data-setting-field="model"');
    expect(get('ws-focus').innerHTML).toContain('private-model');
    return task;
}

test('a lost list clears sensitive detail and filters even when no workspace render occurs between requests', () =>
    withWorkspacePage(async (get, click) => {
        for (const lost of [
            () => Promise.resolve({ offline: true, items: [] }),
            () => Promise.resolve({ items: [] }),
            () => Promise.reject(new Error('unavailable'))
        ]) {
            const task = await selectRecordedModel(get, click);
            state.page = 'connect';
            await refreshSessions(lost());
            expect(state.taskDetailId).toBeNull();
            expect(state.taskSettingFilters).toEqual([]);
            expect(get('ws-search').value).toBe('');
            expect(get('ws-focus').innerHTML).not.toContain('private-model');
            expect(get('workspace-tree').innerHTML).not.toContain('private-model');
            await refreshSessions(Promise.resolve({ items: [{ ...task, title: '新任务', model: 'other' }] }));
            state.page = 'workspaces';
            renderWorkspacesPage();
            expect(ids(get('workspace-tree').innerHTML)).toEqual([task.id]);
            expect(get('workspace-tree').innerHTML).not.toContain('data-setting-field');
        }
    }));

test('same-ID replacement is distinct from an ordinary update of the same task', () =>
    withWorkspacePage(async (get, click) => {
        const task = await selectRecordedModel(get, click);
        await refreshSessions(Promise.resolve({ items: [{ ...task, title: '改名后', path: 'd:\\PROJECT\\', thinking: true }] }));
        renderWorkspacesPage();
        expect(state.taskDetailId).toBe(task.id);
        expect(get('ws-focus').innerHTML).toContain('private-model');
        await refreshSessions(Promise.resolve({ items: [{ ...task, path: 'D:/unrelated', title: '新任务' }] }));
        renderWorkspacesPage();
        expect(state.taskDetailId).toBeNull();
        expect(get('ws-focus').innerHTML).not.toContain('private-model');
        expect(get('workspace-tree').innerHTML).toContain('新任务');
        expect(get('workspace-tree').innerHTML).not.toContain('data-setting-field');
    }));

test('a request started on a previous Hub cannot install its rows after a host change', () =>
    withWorkspacePage(async (get, click) => {
        const task = await selectRecordedModel(get, click);
        const delayed = Promise.withResolvers();
        const pending = refreshSessions(delayed.promise);
        state.snapshot = { ...state.snapshot, startedAt: 20 };
        delayed.resolve({ items: [task] });
        await pending;
        expect(state.sessions).toEqual([]);
        expect(state.taskDetailId).toBeNull();
        expect(state.taskSettingFilters).toEqual([]);
        expect(get('workspace-tree').innerHTML).not.toContain('private-model');
    }));

test('a reused source ID invalidates its setting even after details close while other tasks survive', () =>
    withWorkspacePage(async (get, click) => {
        const task = await selectRecordedModel(get, click);
        const other = { ...task, id: 'stable', title: '其他任务' };
        await refreshSessions(Promise.resolve({ items: [task, other] }));
        click('workspace-tree', '[data-task-detail]', { taskDetail: task.id });
        expect(state.taskDetailId).toBeNull();
        expect(state.taskSettingFilters).toHaveLength(1);
        await refreshSessions(Promise.resolve({ items: [task, { ...other, flavor: 'agy' }] }));
        expect(state.taskSettingFilters).toHaveLength(1);
        await refreshSessions(Promise.resolve({ items: [{ ...task, path: 'D:/new' }, { ...other, flavor: 'agy' }] }));
        renderWorkspacesPage();
        expect(state.taskSettingFilters).toEqual([]);
        expect(get('ws-search').value).toBe('');
        expect(get('ws-focus').innerHTML).not.toContain(task.model);
    }));

test('same-host polling preserves matching detail without flicker and reset persists no model or title', () =>
    withWorkspacePage(async (get, click, _handlers, writes) => {
        const task = await selectRecordedModel(get, click);
        const previous = get('workspace-tree').innerHTML;
        const reading = Promise.withResolvers();
        const rows = Promise.withResolvers();
        const pending = refreshHostSessions(async () => ({ ...state.snapshot, config: { theme: 'dark' } }), () => {
            reading.resolve();
            return rows.promise;
        });
        await reading.promise;
        expect(state.sessionStatus).toBe('ready');
        expect(state.sessions).toEqual([task]);
        expect(get('workspace-tree').innerHTML).toBe(previous);
        rows.resolve({ items: [{ ...task, title: '改名' }] });
        await pending;
        renderWorkspacesPage();
        expect(get('workspace-tree').innerHTML).toContain('改名');
        expect(state.taskDetailId).toBe(task.id);
        expect(state.taskSettingFilters).toHaveLength(1);
        expect(writes).toEqual([]);
        click('ws-reset');
        expect(state.taskDetailId).toBe(task.id);
        expect(get('ws-search').value).toBe('');
        expect(state.taskSettingFilters).toEqual([]);
        expect(writes).toEqual([['anyharness.desktop.selectedFlavors.v1', '[]']]);
    }));

test('a newer host read invalidates older session responses before its snapshot arrives', () =>
    withWorkspacePage(async (get, click) => {
        const task = await selectRecordedModel(get, click);
        const oldRows = Promise.withResolvers();
        const first = refreshSessions(oldRows.promise);
        const nextHost = Promise.withResolvers();
        const replacement = { ...task, title: '新实例', model: 'new-model' };
        const second = refreshHostSessions(() => nextHost.promise, async () => ({ items: [replacement] }));
        oldRows.resolve({ items: [{ ...task, title: '过期更新' }] });
        await first;
        expect(state.sessions).toEqual([task]);
        nextHost.resolve({ ...state.snapshot, startedAt: 30 });
        await second;
        expect(state.sessions).toEqual([replacement]);
        expect(state.taskDetailId).toBeNull();
        expect(state.taskSettingFilters).toEqual([]);
        expect(get('workspace-tree').innerHTML).not.toContain(task.model);
    }));

test('stale snapshots never start a session fetch and the list response determines online status', () =>
    withWorkspacePage(async () => {
        const obsolete = Promise.withResolvers();
        let staleReads = 0;
        const earlier = refreshHostSessions(() => obsolete.promise, async () => { staleReads++; return { items: [] }; });
        const stopped = { phase: 'stopped', startedAt: 13 };
        await refreshHostSessions(async () => stopped, async () => ({ offline: true, items: [] }));
        expect(state.sessionStatus).toBe('offline');
        await refreshSessions(Promise.resolve({ items: [{ id: 'current', active: true }] }));
        obsolete.resolve({ phase: 'running', startedAt: 12 });
        await earlier;
        expect(staleReads).toBe(0);
        expect(state.snapshot).toEqual(stopped);
        expect(state.sessionStatus).toBe('ready');
        expect(state.sessions.map(row => row.id)).toEqual(['current']);
    }));

function taskKeyboard(get, handlers) {
    const tree = get('workspace-tree');
    const buttons = new Map();
    document.defaultView = { getComputedStyle: button => ({ visibility: button.visibility ?? 'visible' }) };
    function detail(id) {
        if (!buttons.has(id)) {
            buttons.set(id, {
                ...get('button'), isConnected: true, 'data-task-detail': id, dataset: { taskDetail: id },
                getClientRects() { return this.displayNone ? [] : [{}]; },
                hasAttribute(name) { return name in this; },
                closest(selector) {
                    if (selector === 'button') return this;
                    if (selector === '[data-task-row]') return { dataset: { taskRow: id } };
                    return this.hidden ? this : null;
                },
                scrollIntoView(options) { this.scroll = options.block; }
            });
        }
        return buttons.get(id);
    }
    tree.querySelectorAll = selector => selector.startsWith('button[data-task-detail]')
        ? ids(tree.innerHTML).map(detail) : [];
    function press(key, options = {}) {
        let handled = false;
        handlers.get('document.keydown')({
            target: document.activeElement, key, preventDefault() { handled = true; }, ...options
        });
        return handled;
    }
    return { press, detail, buttons };
}

test('directory search navigates visible project toggles and restores the chosen project across redraws', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const { press } = taskKeyboard(get, handlers);
        state.workspaceView = 'directories';
        state.workspaces = [
            { key: 'west', name: 'demo', path: 'D:/Team/demo', visible: true },
            { key: 'east', name: 'demo', path: '//shared/area/demo', visible: true }
        ];
        await refreshSessions(Promise.resolve({ items: [] }));
        const tree = get('workspace-tree');
        const search = get('ws-search');
        const toggle = key => ({
            ...get('button'), isConnected: true, 'data-toggle-ws': key, dataset: { toggleWs: key },
            getClientRects() { return [{}]; },
            hasAttribute(name) { return name in this; },
            closest(selector) { return selector === 'button' || this.hidden ? this : null; },
            scrollIntoView({ block }) { this.scroll = block; }
        });
        const west = toggle('west');
        let east = toggle('east');
        const skipped = { ...toggle('skipped'), hidden: true };
        tree.querySelectorAll = selector => selector === 'button[data-toggle-ws]' ? [west, skipped, east] : [];
        get('page-workspaces').querySelector = selector => selector === 'button[data-toggle-ws="east"]' ? east : null;
        search.value = 'demo';
        renderWorkspacesPage();
        search.focus();
        for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { ctrlKey: true }]) {
            expect(press('Enter', options)).toBe(false);
        }
        expect(press('Enter')).toBe(true);
        expect(document.activeElement).toBe(west);
        expect(press('ArrowDown')).toBe(true);
        expect(document.activeElement).toBe(east);
        expect(east.scroll).toBe('nearest');
        expect(press('ArrowDown')).toBe(true);
        expect(document.activeElement).toBe(east);
        expect(press('ArrowUp')).toBe(true);
        expect(document.activeElement).toBe(west);
        expect(press('End')).toBe(true);
        expect(press('Home')).toBe(true);
        expect(document.activeElement).toBe(west);
        expect(press('End')).toBe(true);
        for (const key of ['Tab', 'Enter', ' ', 'Escape']) expect(press(key)).toBe(false);
        expect(press('k', { ctrlKey: true })).toBe(false);
        expect(state.collapsedMatches.size).toBe(0);
        for (const expanded of [false, true]) {
            east.isConnected = false;
            east = toggle('east');
            click('workspace-tree', '[data-toggle-ws]', { toggleWs: 'east' });
            expect(document.activeElement).toBe(east);
            expect(tree.innerHTML).toContain(`aria-expanded="${expanded}" data-toggle-ws="east"`);
            expect(tree.innerHTML).toContain('aria-expanded="true" data-toggle-ws="west"');
        }
        expect(state.expandedWorkspaces.size).toBe(0);
        expect(press('f', { ctrlKey: true })).toBe(true);
        expect(document.activeElement).toBe(search);
    }));

test('directory search reaches ungrouped windows when no project matches and restores focus on refresh', () =>
    withWorkspacePage(async (get, _click, handlers) => {
        const { press } = taskKeyboard(get, handlers);
        state.workspaceView = 'directories';
        state.workspaces = [{ key: 'repo', name: '项目', path: 'D:/repo', visible: true }];
        const free = { id: 'free', title: '查找日志', workspaceKind: 'scratch', path: 'D:/repo', active: true };
        const other = { id: 'other', title: '查找附件', path: 'D:/elsewhere', active: true };
        await refreshSessions(Promise.resolve({ items: [free, other] }));
        const tree = get('workspace-tree');
        const search = get('ws-search');
        search.value = '查找';
        renderWorkspacesPage();
        expect(tree.innerHTML).not.toContain('data-toggle-ws=');
        expect(tree.innerHTML).toContain('data-open-task="free" aria-keyshortcuts="ArrowUp ArrowDown Home End"');
        expect(tree.innerHTML).toContain('data-open-task="other"');

        const row = id => ({
            ...get('button'), isConnected: true, 'data-open-task': id, dataset: { openTask: id },
            getClientRects() { return this.hidden ? [] : [{}]; },
            hasAttribute(name) { return name in this; },
            closest(selector) { return selector === 'button' ? this : null; },
            scrollIntoView({ block }) { this.scroll = block; }
        });
        const first = row('free');
        let last = row('other');
        tree.querySelectorAll = selector => selector === 'button[data-open-task]' ? [first, { ...row('hidden'), hidden: true }, last] : [];
        get('page-workspaces').querySelector = selector => selector === 'button[data-open-task="other"]' ? last : null;
        search.focus();
        expect(press('Enter', { isComposing: true })).toBe(false);
        expect(press('Enter')).toBe(true);
        expect(document.activeElement).toBe(first);
        expect(first.scroll).toBe('nearest');
        for (const [key, target] of [['End', last], ['Home', first], ['ArrowDown', last], ['ArrowDown', last], ['ArrowUp', first], ['End', last]]) {
            expect(press(key)).toBe(true);
            expect(document.activeElement).toBe(target);
        }
        expect(press('Enter')).toBe(false);
        expect(press('Tab')).toBe(false);
        expect(state.taskDetailId).toBeNull();
        expect(state.workspaceView).toBe('directories');

        last.isConnected = false;
        last = row('other');
        await refreshSessions(Promise.resolve({ items: [free, { ...other, title: '查找新附件' }] }));
        renderWorkspacesPage();
        expect(document.activeElement).toBe(last);
        last.isConnected = false;
        last = null;
        await refreshSessions(Promise.resolve({ items: [free] }));
        renderWorkspacesPage();
        expect(document.activeElement).toBe(search);
        expect(search.value).toBe('查找');
    }));

test('workspace shortcuts yield to a native dialog without moving focus or closing a task', () =>
    withWorkspacePage(async (get, _click, handlers) => {
        const { press, detail } = taskKeyboard(get, handlers);
        await refreshSessions(Promise.resolve({ items: [{ id: 'one', active: true }] }));
        state.taskDetailId = 'one';
        renderWorkspacesPage();
        const target = detail('one');
        target.focus();
        document.querySelector = selector => selector === 'dialog[open]' ? get('quick-dialog') : null;
        expect(press('Escape')).toBe(false);
        expect(press('f', { ctrlKey: true })).toBe(false);
        expect(press('Home')).toBe(false);
        expect(document.activeElement).toBe(target);
        expect(state.taskDetailId).toBe('one');
    }));

test('technical toggle, scroll area and keyboard focus survive redraw without leaking to the next row', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const { press, detail } = taskKeyboard(get, handlers);
        let values;
        let toggle;
        let markup = '';
        Object.defineProperty(get('workspace-tree'), 'innerHTML', {
            get: () => markup,
            set(html) {
                markup = html;
                if (values) values.isConnected = false;
                const id = state.taskTechnicalId;
                values = !id ? null : {
                    ...get('button'), dataset: { technicalValues: id }, isConnected: true, scrollTop: 0,
                    closest: selector => selector === '[data-task-row]' ? { dataset: { taskRow: id } } : null
                };
                toggle = { ...get('button'), scrollIntoView({ block }) { this.block = block; } };
            }
        });
        get('page-workspaces').querySelector = selector => {
            if (selector === '[data-technical-values]') return values;
            if (selector.includes('button[data-task-technical=')) return toggle;
            if (selector === 'button[data-task-detail="one"]') return detail('one');
            return null;
        };
        const one = { id: 'one', active: true, title: '窗口', path: 'D:/' + 'work'.repeat(100) };
        const two = { ...one, id: 'two' };
        await refreshSessions(Promise.resolve({ items: [one, two] }));
        const expand = id => {
            click('workspace-tree', '[data-task-detail]', { taskDetail: id });
            click('workspace-tree', '[data-task-technical]', { taskTechnical: id }, id);
            expect(document.activeElement).toBe(toggle);
            expect(toggle.block).toBe('nearest');
        };
        expand('one');
        expect(markup).toContain(one.path);
        values.focus();
        values.scrollTop = 109;
        expect(press('ArrowDown')).toBe(false);
        expect(press('End')).toBe(false);
        const previous = values;
        await refreshSessions(Promise.resolve({ items: [{ ...one, thinking: true }, two] }));
        renderWorkspacesPage();
        expect(values).not.toBe(previous);
        expect(document.activeElement).toBe(values);
        expect(values.scrollTop).toBe(109);
        expect(press('Escape')).toBe(true);
        expect(document.activeElement).toBe(detail('one'));
        expect(markup).not.toContain(one.path);
        expand('two');
        expect(values.scrollTop).toBe(0);
        click('workspace-tree', '[data-task-technical]', { taskTechnical: two.id }, two.id);
        expect(document.activeElement).toBe(toggle);
        expect(toggle.block).toBe('nearest');
        expect(values).toBeNull();
    }));

test('Escape on the explicit copy button hides technical fields and restores the task button', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const { press, detail } = taskKeyboard(get, handlers);
        await refreshSessions(Promise.resolve({ items: [{ id: 'one', path: 'D:/work', active: true }] }));
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: 'one' });
        click('workspace-tree', '[data-task-technical]', { taskTechnical: 'one' }, 'one');
        const copy = click('workspace-tree', '[data-session-id]', { sessionId: 'one' }, 'one');
        copy.hasAttribute = name => name === 'data-session-id';
        copy.getAttribute = () => 'one';
        document.activeElement = copy;
        get('page-workspaces').querySelector = selector =>
            selector === '[data-task-row="one"] button[data-task-detail]' ? detail('one') : null;
        expect(press('Escape')).toBe(true);
        expect(state.taskDetailId).toBeNull();
        expect(state.taskTechnicalId).toBeNull();
        expect(get('workspace-tree').innerHTML).not.toContain('D:/work');
        expect(document.activeElement).toBe(detail('one'));
    }));

test('Enter in task search focuses the first visible detail and Escape returns from its setting buttons', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const search = get('ws-search');
        const keyboard = taskKeyboard(get, handlers);
        const keydown = options => keyboard.press('Enter', options);
        const row = { active: true, model: 'm1', futureScheduledMessageCount: 1 };
        await refreshSessions(Promise.resolve({ items: [
            { ...row, id: 'late', nextScheduledAt: 1900000000000 },
            { ...row, id: 'soon', nextScheduledAt: 1800000000000 }
        ] }));
        state.windowFocus = 'scheduled';
        search.value = 'm1';
        renderWorkspacesPage();
        expect(search.getAttribute('aria-keyshortcuts')).toBe('Control+f Enter');
        expect(search.placeholder).toContain('回车定位');
        expect(keydown({ key: 'f', ctrlKey: true })).toBe(true);
        expect(document.activeElement).toBe(search);
        const detail = keyboard.detail('soon');
        for (const option of [
            { isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }, { key: 'Tab' },
            { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { target: get('review-search') }
        ]) expect(keydown(option)).toBe(false);
        expect(document.activeElement).toBe(search);
        expect(keydown()).toBe(true);
        expect(document.activeElement).toBe(detail);
        expect(detail.scroll).toBe('nearest');
        expect(state.taskDetailId).toBeNull();
        click('workspace-tree', '[data-task-detail]', { taskDetail: 'soon' });
        const match = click('workspace-tree', '[data-match-setting]', { matchSetting: 'model' }, 'soon');
        match.hasAttribute = name => name === 'data-match-setting';
        match.getAttribute = () => 'model';
        document.activeElement = match;
        get('page-workspaces').querySelector = selector =>
            selector === '[data-task-row="soon"] button[data-task-detail]' ? detail : null;
        expect(keydown({ target: match, key: 'Escape' })).toBe(true);
        expect(state.taskDetailId).toBeNull();
        expect(document.activeElement).toBe(detail);
        expect(get('ws-focus').innerHTML).toContain('data-clear-setting="model"');
        search.focus();
        search.value = 'no results';
        handlers.get('ws-search.input')();
        expect(keydown()).toBe(false);
        expect(document.activeElement).toBe(search);
        click('ws-view', '[data-view]', { view: 'directories' });
        expect(search.getAttribute('aria-keyshortcuts')).toBe('Control+f Enter');
        expect(search.placeholder).toContain('搜目录');
        expect(keydown()).toBe(false);
    }));

test('detail navigation follows rendered groups and active filters without changing selection or wrapping', () =>
    withWorkspacePage(async (get, click, handlers) => {
        const { press, detail } = taskKeyboard(get, handlers);
        const row = { active: true, title: '发布', futureScheduledMessageCount: 1 };
        await refreshSessions(Promise.resolve({ items: [
            { ...row, id: 'idle', nextScheduledAt: 1800000000000 },
            { ...row, id: 'run', thinking: true, nextScheduledAt: 1900000000000 },
            { ...row, id: 'ask', pendingCount: 1, title: '检查' }
        ] }));
        renderWorkspacesPage();
        click('workspace-tree', '[data-task-detail]', { taskDetail: 'run' });
        expect(detail('run').getAttribute('aria-keyshortcuts')).toBe('ArrowUp ArrowDown Home End');
        expect(detail('run').title).toContain('Home');
        detail('ask').focus();
        for (const [key, id] of [
            ['ArrowUp', 'ask'], ['ArrowDown', 'run'], ['ArrowDown', 'idle'], ['ArrowDown', 'idle'],
            ['Home', 'ask'], ['End', 'idle'], ['ArrowUp', 'run']
        ]) {
            expect(press(key)).toBe(true);
            expect(document.activeElement).toBe(detail(id));
            expect(state.taskDetailId).toBe('run');
        }
        get('ws-search').value = '发布';
        handlers.get('ws-search.input')();
        click('ws-focus', '[data-focus]', { focus: 'scheduled' });
        expect(ids(get('workspace-tree').innerHTML)).toEqual(['idle', 'run']);
        expect(press('Home')).toBe(true);
        expect(document.activeElement).toBe(detail('idle'));
        expect(press('ArrowDown')).toBe(true);
        expect(document.activeElement).toBe(detail('run'));
        expect(detail('run').scroll).toBe('nearest');
        expect(state.taskDetailId).toBe('run');
    }));

test('navigation skips hidden details and leaves input, other controls, shortcuts and inactive views alone', () =>
    withWorkspacePage(async (get, _click, handlers) => {
        const { press, detail } = taskKeyboard(get, handlers);
        const rows = ['one', 'disabled', 'none', 'invisible', 'hidden', 'last'].map(id => ({ id, active: true }));
        await refreshSessions(Promise.resolve({ items: rows }));
        renderWorkspacesPage();
        detail('disabled').disabled = true;
        detail('none').displayNone = true;
        detail('invisible').visibility = 'hidden';
        detail('hidden').hidden = true;
        detail('one').focus();
        expect(press('ArrowDown')).toBe(true);
        expect(document.activeElement).toBe(detail('last'));
        expect(press('ArrowUp')).toBe(true);
        expect(document.activeElement).toBe(detail('one'));
        for (const option of [
            { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true },
            { keyCode: 229 }, { defaultPrevented: true }, { target: detail('last') }
        ]) expect(press('End', option)).toBe(false);
        for (const key of ['Tab', 'Enter', 'ArrowLeft', ' ']) expect(press(key)).toBe(false);
        expect(document.activeElement).toBe(detail('one'));
        for (const target of [get('ws-search'), get('copy-id'), detail('hidden'), detail('stale')]) {
            target.focus();
            expect(press('Home')).toBe(false);
            expect(document.activeElement).toBe(target);
        }
        detail('one').focus();
        for (const view of ['directories', 'review']) {
            state.workspaceView = view;
            expect(press('ArrowDown')).toBe(false);
        }
        state.workspaceView = 'tasks';
        get('ws-current').hidden = true;
        expect(press('ArrowDown')).toBe(false);
        get('ws-current').hidden = false;
        state.page = 'settings';
        expect(press('ArrowDown')).toBe(false);
        expect(state.taskDetailId).toBeNull();
    }));

test('refresh restores the focused task by ID rather than the previous rendered position', () =>
    withWorkspacePage(async (get, _click, handlers) => {
        const { press, detail, buttons } = taskKeyboard(get, handlers);
        const first = { id: 'one', active: true };
        const second = { id: 'two', active: true };
        await refreshSessions(Promise.resolve({ items: [first, second] }));
        renderWorkspacesPage();
        detail('one').focus();
        press('ArrowDown');
        const old = detail('two');
        old.isConnected = false;
        buttons.delete('two');
        get('page-workspaces').querySelector = selector => selector === '[data-task-row="two"] button[data-task-detail="two"]'
            ? detail('two') : null;
        await refreshSessions(Promise.resolve({ items: [first, { ...second, pendingCount: 1 }] }));
        renderWorkspacesPage();
        expect(ids(get('workspace-tree').innerHTML)).toEqual(['two', 'one']);
        expect(document.activeElement).not.toBe(old);
        expect(document.activeElement).toBe(detail('two'));
        expect(detail('two').scroll).toBeUndefined();
        expect(press('ArrowDown')).toBe(true);
        expect(document.activeElement).toBe(detail('one'));
    }));

test('late session results cannot restore an obsolete schedule or overwrite a newer connection state', async () => {
    const before = { sessions: state.sessions, sessionStatus: state.sessionStatus };
    try {
        const old = Promise.withResolvers();
        const first = refreshSessions(old.promise);
        const current = [{ id: 'same', futureScheduledMessageCount: 0 }];
        await refreshSessions(Promise.resolve({ items: current }));
        old.resolve({ items: [{ id: 'same', futureScheduledMessageCount: 1 }] });
        await first;
        expect(state.sessions).toEqual(current);
        expect(state.sessionStatus).toBe('ready');

        const slow = Promise.withResolvers();
        const pending = refreshSessions(slow.promise);
        await refreshSessions(Promise.resolve({ offline: true, items: current }));
        slow.reject(new Error('obsolete'));
        await pending;
        expect(state.sessions).toEqual([]);
        expect(state.sessionStatus).toBe('offline');

        await refreshSessions(Promise.reject(new Error('refresh failed')));
        expect(state.sessionStatus).toBe('error');
        expect(state.sessions).toEqual([]);
    } finally {
        Object.assign(state, before);
    }
});

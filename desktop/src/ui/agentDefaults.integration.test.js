import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createAgentDefaultsRoutes, readStoredAgentDefaults } from '../../../hub/src/web/routes/agentDefaults.ts';
import { getPermissionModeOptionsForFlavor } from '../../../shared/src/modes.ts';
import { HubClient } from '../runtime/hub-client.cjs';

const { Hono } = createRequire(join(import.meta.dir, '../../../hub/package.json'))('hono');
globalThis.window ??= {};
const { state, sessionSourceKey } = await import('./store.js');
const { bindAgentsEvents, renderAgentsPage } = await import('./pages/agents.js');

// Load the actual preload channel list and handlers without running Electron or replacing the shared module cache.
function workbenchBridge(client) {
    const channels = new Map();
    const managerUrl = 'anyharness://workbench/index.html';
    const win = { webContents: {} };
    const event = { sender: win.webContents, senderFrame: { url: managerUrl } };
    const exposed = {};
    const electron = {
        ipcMain: { handle: (name, fn) => channels.set(name, fn) },
        ipcRenderer: { invoke: async (name, ...args) => {
            try { return await channels.get(name)(event, ...args); }
            catch (error) { throw new Error(error.message); }
        } },
        contextBridge: { exposeInMainWorld: (name, bridge) => { exposed[name] = bridge; } }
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
    load('ipc.cjs').registerIpcHandlers({
        managerUrl, getMainWindow: () => win, controller: { phase: 'running', api: client.request.bind(client) }
    });
    load('preload.cjs');
    return exposed.workbench;
}

let home, app, namespace, previousState, previousDocument, elements, writes;

function element(id) {
    if (!elements.has(id)) elements.set(id, {
        id, dataset: {}, events: {}, classList: { toggle() {}, remove() {} },
        setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
        addEventListener(name, callback) { this.events[name] = callback; },
        querySelector: element, querySelectorAll: () => []
    });
    return elements.get(id);
}

async function choose(controlId, label) {
    const grid = element('agent-primary-grid');
    const select = element(controlId);
    const query = 'select#' + controlId;
    const options = [];
    await new HTMLRewriter()
        .on(query, { element(node) {
            select.disabled = node.hasAttribute('disabled');
            select.dataset.defaultAgent = node.getAttribute('data-default-agent');
            select.dataset.defaultField = node.getAttribute('data-default-field');
        } })
        .on(query + ' option', {
            element(node) { options.push({ value: node.getAttribute('value'), label: '' }); },
            text(chunk) { options.at(-1).label += chunk.text; }
        })
        .transform(new Response(grid.innerHTML)).text();
    expect(select.disabled).toBe(false);
    const option = options.find(item => item.label === label);
    expect(option).toBeDefined();
    select.value = option.value;
    const target = { closest: selector => selector === 'select[data-default-agent]' ? select : null };
    await grid.events.change({ target });
    return select;
}

async function updateFromPhone(defaults) {
    const response = await app.request('/api/agent-defaults', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaults })
    });
    expect(response.status).toBe(200);
}

beforeEach(async () => {
    previousState = { ...state };
    previousDocument = globalThis.document;
    elements = new Map();
    writes = [];
    globalThis.document = { getElementById: element, querySelectorAll: () => [] };
    home = mkdtempSync(join(tmpdir(), 'anyharness-desktop-defaults-'));
    writeFileSync(join(home, 'agent-defaults.json'), JSON.stringify({
        dsh: { permissionMode: 'auto', executionMode: 'plan' }
    }));
    namespace = 'default';
    app = new Hono();
    app.use('*', (context, next) => {
        context.set('namespace', namespace);
        return next();
    });
    app.route('/api', createAgentDefaultsRoutes(home));
    const commands = workbenchBridge(new HubClient({
        getOrigin: () => 'http://workbench.invalid', getJwt: () => 'fixture',
        fetchImpl: async (url, init) => {
            const response = await app.request(url, init);
            if (init.method === 'PUT') writes.push({ status: response.status, body: JSON.parse(init.body) });
            return response;
        }
    }));
    const agents = ['codex', 'dsh'].map(id => ({ id, label: id, primary: true, found: true }));
    Object.assign(state, {
        page: 'agents', snapshot: { phase: 'running', startedAt: 42 }, agents, sessions: [], workspaces: [],
        toastTimer: null, customAcpLoaded: true, agentDefaultsLoaded: true, capabilitiesCatalogLoaded: true,
        agentDefaults: (await commands['get-agent-defaults']()).defaults,
        capabilitiesCatalog: Object.fromEntries(agents.map(({ id }) => [id, { success: true, capabilities: {
            flavor: id, models: [{ id: id + '-model', label: 'Example' }],
            permissionModes: id === 'dsh' ? [] : getPermissionModeOptionsForFlavor(id)
        } }]))
    });
    state.agentDefaultsSource = sessionSourceKey();
    bindAgentsEvents({ commands });
    renderAgentsPage(false);
});

afterEach(() => {
    clearTimeout(state.toastTimer);
    for (const key of Object.keys(state)) if (!Object.hasOwn(previousState, key)) delete state[key];
    Object.assign(state, previousState);
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    rmSync(home, { recursive: true, force: true });
});

test('desktop model selection and clearing preserve a newer phone permission and adopt the stored result', async () => {
    await updateFromPhone({ codex: { permissionMode: 'read-only', sandbox: true } });
    await choose('agent-model-codex', 'Example');
    expect(readStoredAgentDefaults(home).codex).toMatchObject({ model: 'codex-model', permissionMode: 'read-only', sandbox: true });
    expect(element('agent-primary-grid').innerHTML).toContain('value="read-only" selected');
    await choose('agent-model-codex', '跟随工具默认');
    expect(readStoredAgentDefaults(home).codex).toMatchObject({ model: null, permissionMode: 'read-only', sandbox: true });
    await updateFromPhone({ codex: { model: 'other-model' } });
    await choose('agent-permissionMode-codex', '标准确认');
    expect(state.agentDefaults).toEqual(readStoredAgentDefaults(home));
    expect(state.agentDefaults.codex).toMatchObject({ model: 'other-model', permissionMode: 'default', sandbox: true });
    expect(writes).toEqual([
        { status: 200, body: { defaults: { codex: { model: 'codex-model' } } } },
        { status: 200, body: { defaults: { codex: { model: null } } } },
        { status: 200, body: { defaults: { codex: { permissionMode: 'default' } } } }
    ]);
});

test('a real Hub denial reverts the selection and does not expose raw errors or claim success', async () => {
    const before = readStoredAgentDefaults(home);
    namespace = 'other';
    const select = await choose('agent-model-codex', 'Example');
    expect(writes[0].status).toBe(403);
    expect(select.value).toBe('');
    expect(state.agentDefaults).toEqual(before);
    expect(readStoredAgentDefaults(home)).toEqual(before);
    expect(element('toast-banner').textContent).not.toMatch(/namespace|已保存|workbench\.invalid/);
    expect(element('toast-banner').textContent).toContain('没有修改新窗口默认设置的权限');
    expect(element('toast-banner').textContent).not.toContain('服务连接');
});

test('DSH model-only changes succeed when earlier versions left unsupported permissions on disk', async () => {
    expect(element('agent-primary-grid').innerHTML).toContain('工具未提供此选项');
    await choose('agent-model-dsh', 'Example');
    expect(writes).toEqual([{ status: 200, body: { defaults: { dsh: { model: 'dsh-model' } } } }]);
    expect(readStoredAgentDefaults(home).dsh).toMatchObject({ model: 'dsh-model', permissionMode: 'auto', executionMode: 'plan' });
    expect(state.agentDefaults).toEqual(readStoredAgentDefaults(home));
});

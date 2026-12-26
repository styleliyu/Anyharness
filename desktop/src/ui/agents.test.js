import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { agentStartupSettings, applyAgentStartupEdit } from '../services/agentStartup.cjs';
import { AgentDefaultsMapSchema, mergeAgentDefaults } from '../../../shared/src/agentDefaults.ts';
import { getPermissionModeOptionsForFlavor } from '../../../shared/src/modes.ts';

globalThis.window ??= {};
const { state, sessionSourceKey } = await import('./store.js');
const {
    agentErrorMessage, bindAgentsEvents, closeAgentModal, openAgentModal, renderAgentsPage, resetAgentAuto, saveAgentModal
} = await import('./pages/agents.js');

let previousState;
let previousDocument;
let previousConfirm;
let nodes;

function element(id) {
    if (!nodes.has(id)) {
        nodes.set(id, {
            id,
            isConnected: true,
            dataset: {},
            classList: { add() {}, remove() {}, toggle(name, value) { this[name] = value; } },
            handlers: {},
            details: [],
            setAttribute(name, value) { this[name] = value; },
            removeAttribute(name) { delete this[name]; },
            getAttribute(name) { return this[name]; },
            addEventListener(event, handler) { this.handlers[event] = handler; },
            focus() { document.activeElement = this; },
            matches(selector) { return selector === 'button' && !this.id.endsWith('-input'); },
            closest() { return null; },
            querySelector(selector) { return element(this.id + selector); },
            append(child) { nodes.set(child.id, child); },
            remove() { nodes.delete(this.id); },
            set innerHTML(value) {
                this.html = value;
                this.details = [...value.matchAll(/<details [^>]*data-agent-details="([^"]+)"/g)]
                    .map(match => ({ dataset: { agentDetails: match[1] }, open: false }));
            },
            querySelectorAll(selector) {
                if (selector.startsWith('button')) return this.controls ?? [];
                return selector.endsWith('[open]') ? this.details.filter(item => item.open) : this.details;
            }
        });
    }
    return nodes.get(id);
}

function press(scopeId, target, key, properties = {}) {
    const event = {
        key, target, ...properties,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; }
    };
    element(scopeId).handlers.keydown(event);
    return event;
}

const secret = 'example-sensitive-value';
const program = 'D:\\Example User\\bin\\agent.exe';
const rawError = 'Error: --token ' + secret + '\n    at ' + program;

function readyDefaults() {
    state.snapshot = { phase: 'running', startedAt: 100, config: {} };
    state.agentDefaultsSource = sessionSourceKey();
    state.agentDefaultsLoaded = true;
    state.capabilitiesCatalogLoaded = true;
    state.agentDefaults = mergeAgentDefaults({ codex: { model: 'test-model', permissionMode: 'read-only' } });
    state.capabilitiesCatalog = Object.fromEntries(state.agents.map(({ id }) => [id, {
        success: true,
        capabilities: {
            flavor: id,
            permissionModes: getPermissionModeOptionsForFlavor(id),
            models: [{ id: 'test-model', label: 'Example model' }]
        }
    }]));
}

function chooseDefault(id, field, value) {
    const select = element(`agent-${field}-${id}`);
    select.dataset = { defaultAgent: id, defaultField: field };
    select.value = value;
    const target = { closest: selector => selector === 'select[data-default-agent]' ? select : null };
    return element('agent-primary-grid').handlers.change({ target });
}

beforeEach(() => {
    previousState = { ...state };
    previousDocument = globalThis.document;
    previousConfirm = window.confirm;
    nodes = new Map();
    globalThis.document = {
        getElementById: element, querySelector: element, querySelectorAll: () => [],
        createElement: tag => element(Symbol(tag))
    };
    element('.shell').inert = false;
    Object.assign(state, {
        page: 'agents', agentDefaultsLoaded: true, customAcpLoaded: true, toastTimer: null,
        sessions: [], workspaces: [], snapshot: null,
        agents: ['agy', 'codex', 'dsh'].map(id => ({
            id, label: id, primary: true, found: true, credentialsReady: id !== 'dsh',
            version: '1.8.23', executable: program
        })),
        customAcpAgents: [{
            id: 'sample', displayName: 'Example', command: 'private-launcher', args: ['--token', secret],
            usageReporting: 'unavailable'
        }],
        diagnostics: { items: [{ id: 'remote', level: 'warn', ok: false, message: rawError, hint: rawError }] },
        agyBridgeStatus: { state: 'cdp_ready', ready: true, port: 9377, message: rawError },
        codexDaemonStatus: { daemonRunning: true, versionMatched: false, daemonVersion: '2.4.1', cliVersion: '2.5.0', hint: rawError },
        dshBridgeStatus: { profileExists: true, hasDuplicateConflict: true, message: rawError },
        agentDefaults: { codex: { model: 'test-model' } }, capabilitiesCatalog: {}
    });
});

afterEach(() => {
    element('custom-acp-modal-cancel').handlers.click?.();
    closeAgentModal();
    if (previousConfirm === undefined) delete window.confirm;
    else window.confirm = previousConfirm;
    clearTimeout(state.toastTimer);
    for (const key of Object.keys(state)) if (!(key in previousState)) delete state[key];
    Object.assign(state, previousState);
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
});

test('agent cards keep model choices and actionable warnings above collapsed technical details', () => {
    readyDefaults();
    renderAgentsPage();
    const html = element('agent-primary-grid').html;
    const visible = html.replace(/<details\b[\s\S]*?<\/details>/g, '');
    expect(html.match(/<details class="technical-panel" data-technical data-agent-details="[^"]+">/g)).toHaveLength(3);
    for (const detail of [program, '1.8.23', '2.4.1', '2.5.0', '9377', '9222', 'data-agy-bridge-port', 'data-dsh-bridge-action']) {
        expect(html).toContain(detail);
        expect(visible).not.toContain(detail);
    }
    for (const label of ['未检测到登录信息', '直连版本不兼容', '插件冲突', 'data-default-field="model"',
        'data-default-field="permissionMode"', 'selected>Example model</option>', 'value="read-only" selected>只读模式']) {
        expect(visible).toContain(label);
    }
    expect(visible).not.toContain('data-default-field="effort"');
    expect(visible).not.toContain('test-model');
    expect(visible).not.toContain('>已登录<');
    expect(visible).toContain('id="agent-status-codex" role="status" aria-label="codex 可用状态"');
    expect(visible).toContain('aria-controls="agent-menu-codex" aria-expanded="false"');
    expect(visible).toContain('aria-label="codex 默认模型"');
    expect(visible).toContain('aria-label="codex 启动设置"');
    expect(html).not.toContain(secret);
    expect(element('health-strip-body').html).toContain('手机连接');
    expect(element('health-strip-body').html).not.toContain(secret);
    expect(element('health-strip-body').html).not.toContain(program);
});

test('missing and mismatched programs expose a repair action but no saved path or launch arguments', () => {
    state.snapshot = { config: {}, agentStartup: {
        codex: { id: 'codex', executable: secret + '.cmd', hasExtraArgs: true },
        dsh: { id: 'dsh', executable: secret + '.exe' }
    } };
    state.agents[0].found = false;
    state.agents[2].found = false;
    renderAgentsPage(false);
    const html = element('agent-primary-grid').html;
    const visible = html.replace(/<details\b[\s\S]*?<\/details>/g, '');
    expect(visible).toContain('安装工具后重新检测');
    expect(visible).toContain('当前账户的读取权限');
    expect(visible).toContain('检测到的程序与启动设置不同');
    expect(visible).not.toContain('已找到程序');
    expect(visible).not.toContain(program);
    expect(html).not.toContain(secret);
    for (const id of ['agy', 'codex', 'dsh']) {
        expect(visible).toContain(`id="agent-fix-${id}"`);
        expect(visible).toContain(`aria-describedby="agent-path-hint-${id}"`);
    }
    state.snapshot.agentStartup.codex.executable = program.replaceAll('\\', '/').toUpperCase();
    renderAgentsPage(false);
    expect(element('agent-primary-grid').html).not.toContain('agent-fix-codex');
});

test('an unavailable selected program focuses the file input and does not echo the host error', async () => {
    state.snapshot = { config: {} };
    bindAgentsEvents({});
    openAgentModal('codex');
    const input = element('agent-exec-input');
    input.value = program;
    await saveAgentModal(() => {}, async () => { throw new Error('Codex 程序不存在 ' + rawError); });
    const feedback = element('agent-modal-feedback');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(program);
    expect(input['aria-invalid']).toBe('true');
    expect(feedback.textContent).toContain('浏览…');
    expect(feedback.textContent).not.toContain(secret);
    expect(feedback.textContent).not.toContain(program);
    element('agent-modal').handlers.input({ target: input });
    expect(input['aria-invalid']).toBeUndefined();
});

test('permission options follow the shared flavor catalog and never fall back to an unconfirmed permission', () => {
    readyDefaults();
    renderAgentsPage(false);
    const permission = id => element('agent-primary-grid').html.split(`id="agent-permissionMode-${id}"`)[1].split('</select>')[0];
    for (const id of ['agy', 'codex']) {
        const options = [...permission(id).matchAll(/<option value="([^"]*)"/g)].map(match => match[1]);
        expect(options).toEqual(getPermissionModeOptionsForFlavor(id).map(item => item.mode));
    }
    expect(permission('dsh')).not.toContain('value="default"');
    expect(permission('dsh')).toContain('工具未提供此选项');
    expect(permission('agy')).toContain('value="always-proceed" selected');
    expect(permission('agy')).toContain('aria-describedby="agent-mode-note-agy"');
    state.capabilitiesCatalog.dsh.capabilities.permissionModes = [];
    state.capabilitiesCatalog.codex.capabilities.flavor = 'agy';
    renderAgentsPage(false);
    expect(permission('dsh')).toContain('disabled');
    expect(permission('dsh')).not.toContain('yolo');
    expect(permission('codex')).toContain('disabled selected>只读模式');
    expect(element('agent-primary-grid').html).toContain('暂未读取到可选权限');
    state.snapshot.startedAt++;
    renderAgentsPage(false);
    expect(element('agent-primary-grid').html).not.toContain('data-default-field');
});

test('a tool with no advertised permissions can still change its model without choosing a permission on its behalf', async () => {
    readyDefaults();
    state.capabilitiesCatalog.dsh.capabilities.permissionModes = [];
    state.agentDefaults.dsh.permissionMode = 'auto';
    const writes = [];
    bindAgentsEvents({ commands: {
        'save-agent-defaults': async ({ defaults }) => {
            writes.push(defaults);
            return { ok: true, defaults: mergeAgentDefaults({ dsh: { ...state.agentDefaults.dsh, ...defaults.dsh } }) };
        }
    } });
    renderAgentsPage(false);
    const html = element('agent-primary-grid').html;
    expect(html.split('id="agent-permissionMode-dsh"')[1].split('</select>')[0]).toContain('disabled selected>工具未提供此选项');
    expect(html.split('id="agent-model-dsh"')[1].split('>')[0]).not.toContain('disabled');
    await chooseDefault('dsh', 'permissionMode', 'default');
    expect(writes).toEqual([]);
    await chooseDefault('dsh', 'model', '1');
    expect(writes).toEqual([{ dsh: { model: 'test-model' } }]);
});

test('default writes confirm elevated permissions, preserve other fields and serialize real model IDs only at save time', async () => {
    readyDefaults();
    const internalId = JSON.stringify([secret, 'model']);
    state.capabilitiesCatalog.codex.capabilities.models.push({ id: internalId, label: 'Second model' });
    state.agentDefaults.codex.sandbox = true;
    const writes = [];
    const prompts = [];
    bindAgentsEvents({ commands: {
        'save-agent-defaults': async ({ defaults }) => {
            writes.push(AgentDefaultsMapSchema.parse(defaults));
            const codex = { ...state.agentDefaults.codex, ...defaults.codex };
            if (defaults.codex.model === null) codex.permissionMode = 'autoReview';
            return { ok: true, defaults: mergeAgentDefaults({ codex }) };
        }
    } });
    window.confirm = message => { prompts.push(message); return false; };
    await chooseDefault('codex', 'permissionMode', 'yolo');
    expect(prompts[0]).toContain('无需逐次确认');
    expect(element('agent-permissionMode-codex').value).toBe('read-only');
    await chooseDefault('codex', 'permissionMode', 'always-proceed');
    await chooseDefault('codex', 'permissionMode', '');
    expect(writes).toHaveLength(0);
    window.confirm = () => true;
    await chooseDefault('codex', 'permissionMode', 'yolo');
    await chooseDefault('codex', 'model', '2');
    expect(writes).toEqual([
        { codex: { permissionMode: 'yolo' } },
        { codex: { model: internalId } }
    ]);
    expect(element('agent-primary-grid').html).not.toContain(secret);
    expect(element('agent-primary-grid').html).toContain('selected>Second model');
    expect(element('agent-primary-grid').html).toContain('value="yolo" selected');
    expect(element('agent-primary-grid').html).toContain('新窗口可能无需逐次确认');
    await chooseDefault('codex', 'model', '');
    expect(writes[2]).toEqual({ codex: { model: null } });
    expect(state.agentDefaults.codex).toMatchObject({ model: null, permissionMode: 'autoReview', sandbox: true });
    expect(element('agent-primary-grid').html).toContain('value="autoReview" selected');
    expect(element('toast-banner').textContent).toContain('已保存');
});

test('an explicit denial status explains the permission requirement without quoting the host error', async () => {
    readyDefaults();
    bindAgentsEvents({ commands: {
        'save-agent-defaults': async () => { throw Object.assign(new Error(rawError), { status: 403 }); }
    } });
    await chooseDefault('codex', 'permissionMode', 'default');
    expect(element('agent-permissionMode-codex').value).toBe('read-only');
    expect(element('toast-banner').textContent).toContain('没有修改新窗口默认设置的权限');
    expect(element('toast-banner').textContent).not.toContain(secret);
    expect(element('toast-banner').textContent).not.toContain(program);
});

test('a delayed save cannot overwrite a new host, and an unconfirmed reply is never called a successful save', async () => {
    readyDefaults();
    let finish;
    const commands = { 'save-agent-defaults': () => new Promise(resolve => { finish = resolve; }) };
    bindAgentsEvents({ commands });
    const change = chooseDefault('codex', 'permissionMode', 'default');
    expect(element('agent-permissionMode-codex')['aria-busy']).toBe('true');
    state.snapshot.startedAt++;
    finish({ ok: true, defaults: mergeAgentDefaults({ codex: { permissionMode: 'default' } }) });
    await change;
    expect(state.agentDefaults.codex.permissionMode).toBe('read-only');
    expect(element('agent-primary-grid').html).not.toContain('data-default-field');
    readyDefaults();
    commands['save-agent-defaults'] = async () => ({ ok: true, defaults: state.agentDefaults });
    await chooseDefault('codex', 'permissionMode', 'default');
    expect(element('toast-banner').textContent).toContain('无法确认');
    expect(element('agent-primary-grid').html).toContain('重新检测');
});

test('redetection honors the host catalog, never reports stale tools as refreshed, and ignores a late host reply', async () => {
    readyDefaults();
    const catalog = state.capabilitiesCatalog;
    const defaults = mergeAgentDefaults({ codex: { permissionMode: 'autoReview' } });
    const commands = {
        'get-agent-defaults': async () => ({ defaults }),
        'get-capabilities-catalog': async () => ({ agents: catalog })
    };
    let refresh = true;
    bindAgentsEvents({ commands, refreshAgentsAndDiagnostics: async () => {
        if (refresh) state.agents = [...state.agents];
    } });
    const button = element('agents-redetect-btn');
    await button.handlers.click();
    expect(element('agent-primary-grid').html).toContain('value="autoReview" selected');
    expect(element('toast-banner').textContent).toContain('已重新检测');
    refresh = false;
    await button.handlers.click();
    expect(element('toast-banner').textContent).toContain('未取得新的工具检测结果');

    let finish;
    const requested = new Promise(resolve => {
        commands['get-agent-defaults'] = () => new Promise(done => { finish = done; resolve(); });
    });
    const late = button.handlers.click();
    await requested;
    expect(button['aria-busy']).toBe('true');
    state.snapshot.startedAt++;
    finish({ defaults: mergeAgentDefaults(null) });
    await late;
    expect(button['aria-busy']).toBeUndefined();
    expect(state.agentDefaults.codex.permissionMode).toBe('autoReview');
    renderAgentsPage(false);
    expect(element('agent-primary-grid').html).not.toContain('data-default-field');
});

test('keeps user-opened details during an update and respects closing them on page leave', () => {
    renderAgentsPage();
    const grid = element('agent-primary-grid');
    grid.details[0].open = true;
    state.agyBridgeStatus = { state: 'port_conflict_chrome', ready: false, message: rawError };
    renderAgentsPage();
    expect(grid.details.map(item => item.open)).toEqual([true, false, false]);
    expect(grid.html).toContain('直连端口不可用');
    expect(grid.html).toContain('避免连接到浏览器');
    grid.details[0].open = false;
    state.agents[0].found = false;
    renderAgentsPage();
    expect(grid.details.some(item => item.open)).toBe(false);
    expect(grid.html).toContain('未找到程序');
});

test('custom tools omit launch material even in details and clear command inputs on dismissal', () => {
    renderAgentsPage();
    const html = element('agent-custom-acp-grid').html;
    expect(html).toContain('Example');
    expect(html).toContain('data-delete-custom-acp="sample"');
    for (const text of ['private-launcher', '--token', secret]) expect(html).not.toContain(text);
    bindAgentsEvents({});
    element('custom-acp-cmd-input').value = 'private-launcher';
    element('custom-acp-args-input').value = secret;
    element('custom-acp-modal-cancel').handlers.click();
    expect(element('custom-acp-cmd-input').value).toBe('');
    expect(element('custom-acp-args-input').value).toBe('');
    const markup = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
    expect(markup).toContain('请只添加可信程序');
    expect(markup).toContain('请勿填写密码或令牌');
});

test('still exposes the selected program and supported startup options in explicit settings only', () => {
    state.snapshot = { config: {}, agentStartup: { dsh: {
        id: 'dsh', executable: program, profile: 'local', patch: 'example.yml', hasExtraArgs: true
    } } };
    bindAgentsEvents({});
    openAgentModal('dsh');
    expect(element('agent-exec-input').value).toBe(program);
    expect(element('dsh-profile-input').value).toBe('local');
    expect(element('dsh-patch-input').value).toBe('example.yml');
    expect(element('agent-extra-args-note').classList.hidden).toBe(false);
    element('agent-modal-cancel').handlers.click();
    expect(element('agent-exec-input').value).toBe('');
    expect(element('dsh-patch-input').value).toBe('');
});

test('switching programs and resetting with hidden arguments require separate confirmations', async () => {
    const expected = { id: 'codex', executable: program, hasExtraArgs: true };
    state.snapshot = { config: {}, agentStartup: { codex: expected } };
    const writes = [];
    const prompts = [];
    let accepted = false;
    window.confirm = message => { prompts.push(message); return accepted; };
    const apply = async payload => { writes.push(payload); };
    const refresh = async () => {};
    openAgentModal('codex');
    element('agent-exec-input').value = 'new.exe';
    await saveAgentModal(refresh, apply);
    expect(writes).toEqual([]);
    expect(state.editingAgentId).toBe('codex');
    expect(prompts[0]).toContain('登录信息');
    accepted = true;
    await saveAgentModal(refresh, apply);
    expect(writes).toEqual([{ agentStartupEdit: {
        id: 'codex', action: 'save', executable: 'new.exe', confirmedExtraArgs: true, expected
    } }]);
    accepted = false;
    await resetAgentAuto('codex', refresh, apply);
    expect(writes).toHaveLength(1);
    expect(prompts.at(-1)).toContain('清除');
    accepted = true;
    await resetAgentAuto('codex', refresh, apply);
    expect(writes[1]).toEqual({ agentStartupEdit: { id: 'codex', action: 'reset', confirmedExtraArgs: true, expected } });
});

test('a path-only DSH configuration never synthesizes profile or patch options', async () => {
    const expected = { id: 'dsh', executable: program, hasExtraArgs: true, customArgsOnly: true };
    state.snapshot = { config: {}, agentStartup: { dsh: expected } };
    openAgentModal('dsh');
    expect(element('agent-dsh-flags-group').classList.hidden).toBe(true);
    expect(element('agent-custom-args-note').classList.hidden).toBe(false);
    const writes = [];
    await saveAgentModal(async () => {}, async payload => { writes.push(payload); });
    expect(writes).toEqual([{ agentStartupEdit: { id: 'dsh', action: 'save', executable: program, expected } }]);
});

test('DSH saves only displayed changes and a late refresh cannot authorize a stale form', async () => {
    window.confirm = () => true;
    let stored = { dsh: { executable: program, args: ['--token', secret, '--profile', 'work'] } };
    const refresh = () => { state.snapshot = { config: {}, agentStartup: agentStartupSettings(stored) }; };
    const writes = [];
    const apply = async input => {
        writes.push(input);
        stored = applyAgentStartupEdit(stored, input.agentStartupEdit);
    };
    refresh();
    openAgentModal('dsh');
    element('dsh-profile-input').value = 'new';
    await saveAgentModal(refresh, apply);
    expect(stored.dsh.args).toEqual(['--token', secret, '--profile', 'new']);
    openAgentModal('dsh');
    stored.dsh.args = ['--token', secret, '--profile', 'pending'];
    refresh();
    element('dsh-profile-input').value = '';
    await saveAgentModal(refresh, apply);
    expect(stored.dsh.args).toEqual(['--token', secret, '--profile', 'pending']);
    expect(element('agent-modal-feedback').textContent).toContain('工具设置已变化');
    expect(writes).toHaveLength(2);
    expect(JSON.stringify(writes)).not.toContain(secret);
});

test('shows fixed messages for authentication, permission, incompatibility and unclassified errors', () => {
    for (const [prefix, hint] of [
        ['401 Unauthorized', '认证失败'], ['EACCES', '没有操作权限'], ['version mismatch', '版本不兼容'], ['', '操作失败']
    ]) {
        const message = agentErrorMessage(new Error(prefix + ' ' + rawError), '操作失败');
        expect(message).toContain(hint);
        expect(message).not.toContain(secret);
        expect(message).not.toContain(program);
    }
});

test('menu arrows wrap actions and Escape restores the correct trigger and disclosure state', () => {
    bindAgentsEvents({});
    const trigger = element('agent-menu-btn-codex');
    const menu = element('agent-menu-codex');
    trigger.dataset.agentMenuBtn = 'codex';
    trigger.closest = selector => selector === '[data-agent-menu-btn]' ? trigger : null;
    menu.dataset.agentMenu = 'codex';
    menu.controls = [element('agent-menu-settings-codex'), element('agent-docs-codex')];
    for (const item of menu.controls) item.closest = selector => selector === '[data-agent-menu]' ? menu : null;
    document.querySelectorAll = selector => selector === '.popover-menu[data-agent-menu]' ? [menu] : [];
    expect(press('page-agents', trigger, 'ArrowDown').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(menu.controls[0]);
    expect(trigger['aria-expanded']).toBe('true');
    press('page-agents', document.activeElement, 'ArrowUp');
    expect(document.activeElement).toBe(menu.controls[1]);
    press('page-agents', document.activeElement, 'Escape');
    expect(document.activeElement).toBe(trigger);
    expect(trigger['aria-expanded']).toBe('false');
    expect(menu.classList.hidden).toBe(true);
});

test('startup dialog traps focus and discards late program choices after Escape or a new editor opens', async () => {
    const chooser = Promise.withResolvers();
    bindAgentsEvents({ commands: { 'choose-program': () => chooser.promise } });
    const dialog = element('agent-modal');
    const path = element('agent-exec-input');
    const first = element('agent-modal-close');
    const last = element('agent-modal-save');
    dialog.controls = [first, path, last];
    state.snapshot = { config: {}, agentStartup: { codex: { id: 'codex', executable: program } } };
    openAgentModal('dsh');
    expect(document.activeElement).toBe(path);
    expect(element('.shell').inert).toBe(true);
    expect(press(dialog.id, path, 'Enter').defaultPrevented).toBe(true);
    expect(press(dialog.id, last, 'Enter', { repeat: true }).defaultPrevented).toBe(true);
    expect(press(dialog.id, last, 'Enter').defaultPrevented).toBeUndefined();
    press(dialog.id, last, 'Tab');
    expect(document.activeElement).toBe(first);
    press(dialog.id, first, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(last);
    press(dialog.id, path, 'Escape', { isComposing: true });
    expect(state.editingAgentId).toBe('dsh');
    const pending = element('agent-pick-exec-btn').handlers.click();
    renderAgentsPage();
    expect(press(dialog.id, path, 'Escape').stopped).toBe(true);
    expect(state.editingAgentId).toBeNull();
    expect(element('.shell').inert).toBe(false);
    expect(document.activeElement).toBe(element('agent-menu-btn-dsh'));
    openAgentModal('codex');
    chooser.resolve('stale-program.exe');
    await pending;
    expect(path.value).toBe(program);
});

test('DSH clearing a visible profile or patch can be cancelled without issuing a write or losing draft focus', async () => {
    const writes = [];
    const prompts = [];
    window.confirm = text => { prompts.push(text); return false; };
    bindAgentsEvents({ commands: { apply: payload => writes.push(payload) } });
    state.snapshot = { config: {}, agentStartup: {
        dsh: { id: 'dsh', executable: program, profile: 'work', patch: 'saved.yml', hasExtraArgs: false }
    } };
    openAgentModal('dsh');
    element('dsh-patch-input').value = '';
    await element('agent-modal-save').handlers.click();
    renderAgentsPage();
    await element('agent-reset-auto-btn').handlers.click();
    expect(prompts).toHaveLength(2);
    expect(prompts.every(text => text.includes('清除') && !text.includes(program))).toBe(true);
    expect(writes).toEqual([]);
    expect(element('dsh-patch-input').value).toBe('');
    expect(state.editingAgentId).toBe('dsh');
    press('agent-modal', element('dsh-patch-input'), 'Escape');
    expect(writes).toEqual([]);
});

test('custom tools require explicit replacement and removal, and a pending save cannot be repeated', async () => {
    const pending = Promise.withResolvers();
    const writes = [];
    const removals = [];
    const prompts = [];
    let accepted = false;
    window.confirm = text => { prompts.push(text); return accepted; };
    bindAgentsEvents({ commands: {
        'save-custom-acp-agent': payload => { writes.push(payload); return pending.promise; },
        'delete-custom-acp-agent': async id => { removals.push(id); return { agents: [] }; }
    } });
    const open = element('add-custom-acp-btn');
    const dialog = element('custom-acp-modal');
    const save = element('custom-acp-modal-save');
    const input = element('custom-acp-id-input');
    const command = element('custom-acp-cmd-input');
    dialog.controls = [save];
    open.handlers.click();
    expect(document.activeElement).toBe(input);
    input.value = 'sample';
    element('custom-acp-name-input').value = 'Example';
    command.value = 'private-launcher';
    expect(press(dialog.id, command, 'Enter').defaultPrevented).toBe(true);
    await save.handlers.click();
    expect(writes).toHaveLength(0);
    expect(prompts[0]).toContain('替换原命令与全部参数');
    expect(prompts[0]).not.toContain(command.value);
    expect(command.value).toBe('private-launcher');
    accepted = true;
    const firstWrite = save.handlers.click();
    renderAgentsPage();
    await save.handlers.click();
    press(dialog.id, save, 'Escape');
    expect(writes).toHaveLength(1);
    expect(prompts).toHaveLength(2);
    expect(dialog['aria-busy']).toBe('true');
    expect(save['aria-disabled']).toBe('true');
    pending.resolve({ agents: [{ id: 'sample', displayName: 'Example' }] });
    await firstWrite;
    expect(dialog['aria-busy']).toBe('false');
    expect(command.value).toBe('');
    expect(document.activeElement).toBe(open);
    const remove = () => element('agent-custom-acp-grid').handlers.click({
        target: { closest: () => ({ dataset: { deleteCustomAcp: 'sample' } }) }
    });
    accepted = false;
    await remove();
    expect(removals).toEqual([]);
    accepted = true;
    await remove();
    expect(removals).toEqual(['sample']);
    open.handlers.click();
    command.value = secret;
    press(dialog.id, command, 'Escape');
    expect(command.value).toBe('');
    expect(writes).toHaveLength(1);
    expect(element('.shell').inert).toBe(false);
});

test('custom validation errors are announced in the active dialog and focus the invalid field', async () => {
    bindAgentsEvents({ commands: {} });
    element('add-custom-acp-btn').handlers.click();
    const input = element('custom-acp-id-input');
    expect(input['aria-required']).toBe('true');
    input.value = 'codex';
    await element('custom-acp-modal-save').handlers.click();
    const feedback = element('custom-acp-modal-feedback');
    expect(feedback.role).toBe('alert');
    expect(feedback.textContent).toContain('内置工具');
    expect(input['aria-errormessage']).toBe(feedback.id);
    expect(input['aria-invalid']).toBe('true');
    expect(document.activeElement).toBe(input);
    input.value = 'custom';
    element('custom-acp-modal').handlers.input({ target: input });
    expect(input['aria-invalid']).toBeUndefined();
    expect(feedback.hidden).toBe(true);
    await element('custom-acp-modal-save').handlers.click();
    expect(document.activeElement).toBe(element('custom-acp-name-input'));
    press('custom-acp-modal', document.activeElement, 'Escape');
    expect(nodes.has('custom-acp-modal-feedback')).toBe(false);
    expect(element('custom-acp-name-input')['aria-invalid']).toBeUndefined();
});

test('a missing host ends automatic detection after the first failure', async () => {
    state.customAcpLoaded = false;
    state.customAcpAgents = [];
    state.agentDefaultsLoaded = false;
    state.snapshot = { phase: 'running' };
    let draws = 0;
    globalThis.document.getElementById = id => {
        if (id === 'health-overall-dot' && ++draws > 2) state.page = 'connect';
        return element(id);
    };
    renderAgentsPage();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(draws).toBe(2);
    expect(element('agent-custom-acp-grid').html).toContain('请重新检测');
});

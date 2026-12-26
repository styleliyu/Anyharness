import { afterEach, beforeEach, expect, test } from 'bun:test';

globalThis.window ??= {};
const { state } = await import('./store.js');
const {
    bindDeviceEvents, deviceListReady, refreshDeviceList, renderDeviceList, updateQrCountdownText
} = await import('./pages/connect.js');

const first = {
    id: '12345678-0000-4abc-9000-000000000001', namespace: 'sample', name: '同名手机', device_model: 'Sample model',
    version: 0, created_at: 1760280000000, last_used_at: 1760280000012, revoked_at: null, online: true
};
const second = { ...first, id: 'abcd1234-5555-4abc-9000-000000000002', created_at: first.created_at + 900 };
const secret = 'https://private.invalid/?token=hidden';
let host = 0;
let previous;
let previousDocument;
let previousConfirm;

function element(id) {
    return {
        id, isConnected: true, handlers: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} },
        addEventListener(type, fn) { this.handlers[type] = fn; },
        setAttribute(name, value) { this[name] = value; },
        focus() { document.activeElement = this; },
        select() {},
        setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
        hasAttribute(name) { return name === 'data-device-name' && this.id.startsWith('device-input-'); }
    };
}

async function harness(initial = [first, second]) {
    const nodes = new Map();
    const get = id => {
        if (!nodes.has(id)) nodes.set(id, element(id));
        return nodes.get(id);
    };
    globalThis.document = { getElementById: get, activeElement: null };
    const panel = get('device-list');
    let details = [];
    Object.defineProperty(panel, 'innerHTML', { set(value) {
        panel.html = value;
        for (const row of details) {
            row.isConnected = false;
            row.input.isConnected = false;
            nodes.delete(row.input.id);
        }
        details = [...value.matchAll(/data-device-key="(\d+)"/g)].map(([, key]) => {
            const input = get('device-input-' + key);
            const row = {
                key, input, open: false, code: {}, isConnected: true, dataset: { deviceKey: key, deviceReview: key },
                matches: selector => selector === '[data-device-review]',
                querySelector: selector => selector === 'summary' ? get('device-review-' + key) : row.code
            };
            input.closest = () => row;
            input.matches = selector => selector === '[data-device-name]';
            return row;
        });
    } });
    panel.contains = node => Boolean(node?.isConnected);
    panel.querySelectorAll = selector => selector.endsWith('[open]') ? details.filter(row => row.open) : details;
    const actions = [];
    const pairing = [];
    let items = initial;
    const revoke = device => ({ ...device, version: device.version + 1, revoked_at: 1760290000000, online: false });
    const commands = {
        'access-devices': async () => ({ items: structuredClone(items) }),
        'rename-device': async (id, name) => {
            actions.push(['rename', id, name]);
            items = items.map(item => item.id === id ? { ...item, name } : item);
            return { device: items.find(item => item.id === id) };
        },
        'revoke-device': async id => {
            actions.push(['revoke', id]);
            items = items.map(item => item.id === id ? revoke(item) : item);
            return { device: items.find(item => item.id === id) };
        },
        'revoke-devices': async () => {
            actions.push(['all']);
            items = items.map(revoke);
            return { items };
        }
    };
    const refreshPairing = force => pairing.push(force);
    bindDeviceEvents({ commands, refreshPairing });
    const refresh = async () => {
        await refreshDeviceList(commands['access-devices']);
        renderDeviceList();
    };
    await refresh();
    return {
        get, panel, commands, actions, pairing, refresh, refreshPairing, row: index => details[index],
        replace(next) { items = next; },
        review(row, open = true) { row.open = open; panel.handlers.toggle({ target: row }); },
        draft(row, text) { row.input.value = text; panel.handlers.input({ target: row.input }); },
        click(row, action) {
            const target = {
                dataset: { deviceAction: action },
                closest: selector => selector === '[data-device-action]' ? target
                    : selector.endsWith('[open]') && !row.open ? null : row
            };
            return panel.handlers.click({ target });
        },
        all: () => get('revoke-all-btn').handlers.click()
    };
}

beforeEach(() => {
    previous = { ...state };
    previousDocument = globalThis.document;
    previousConfirm = window.confirm;
    window.confirm = () => { throw new Error('the host already confirms revocations'); };
    Object.assign(state, {
        page: 'connect', sessionSource: 'test-host-' + ++host, snapshot: { phase: 'running', lanUrl: 'http://192.0.2.8:8000' },
        devices: [], lastFetched: {}, showPairingQr: false, pairingRequest: 0, pairing: null, toastTimer: null
    });
});

afterEach(() => {
    clearTimeout(state.toastTimer);
    Object.assign(state, previous);
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousConfirm === undefined) delete window.confirm;
    else window.confirm = previousConfirm;
});

test('shows only the mobile diagnostics prefix on demand, never raw network data or ID-derived names', async () => {
    const h = await harness([
        { ...first, name: '手机 ' + first.id.slice(0, 8), device_model: 'okhttp/4.0' },
        { ...second, name: secret, device_model: '192.0.2.2' }
    ]);
    expect(h.panel.html).toContain('已配对手机');
    for (const value of [first.id.slice(0, 8), second.id.slice(0, 8), '192.0.2.2', secret, 'okhttp']) {
        expect(h.panel.html).not.toContain(value);
    }
    expect(h.panel.html).toContain('仅断开这台手机');
    expect(h.panel.html).toContain('未使用的配对码失效');
    expect(h.panel.html).toContain('确认期间新配对的手机');
    expect(h.get('revoke-all-btn').textContent).toContain('2 台');
    const row = h.row(1);
    expect(row.code.textContent).toBe('');
    h.review(row);
    expect(row.code.textContent).toBe(second.id.slice(0, 16) + '…');
    h.review(row, false);
    expect(row.code.textContent).toBe('');
});

test('a reordered same-name list keeps the rename draft, selection and original target', async () => {
    const h = await harness();
    const stale = h.row(0);
    h.click(stale, 'rename');
    const input = h.row(0).input;
    h.draft(h.row(0), '自己的手机');
    input.setSelectionRange(1, 3);
    h.replace([second, { ...first, online: false }]);
    await h.refresh();
    const moved = h.row(1);
    expect(moved.input.value).toBe('自己的手机');
    expect(document.activeElement).toBe(moved.input);
    expect([moved.input.selectionStart, moved.input.selectionEnd]).toEqual([1, 3]);
    await h.click(stale, 'save');
    expect(h.actions).toEqual([]);
    await h.panel.handlers.keydown({ key: 'Enter', target: moved.input, isComposing: true });
    expect(h.actions).toEqual([]);
    await h.panel.handlers.keydown({ key: 'Enter', target: moved.input, preventDefault() {} });
    expect(h.actions).toEqual([['rename', first.id, '自己的手机']]);
    expect(state.devices[0].name).toBe(second.name);
});

test('a name change without a version bump and a same-name replacement both invalidate a reviewed device', async () => {
    const h = await harness();
    h.click(h.row(0), 'rename');
    h.draft(h.row(0), '草稿');
    h.replace([{ ...first, name: 'another name' }, second]);
    await h.click(h.row(0), 'save');
    expect(h.actions).toEqual([]);
    expect(h.panel.html).not.toContain('data-device-name');
    h.review(h.row(0));
    h.replace([second]);
    await h.click(h.row(0), 'revoke');
    expect(h.actions).toEqual([]);
    expect(h.row(0).open).toBe(false);
});

test('invalid names stay local and Escape discards the draft before a redraw', async () => {
    const h = await harness([first]);
    h.click(h.row(0), 'rename');
    h.draft(h.row(0), secret);
    await h.click(h.row(0), 'save');
    expect(h.actions).toEqual([]);
    expect(h.get('toast-banner').textContent).not.toContain(secret);
    await h.panel.handlers.keydown({ key: 'Escape', target: h.row(0).input, preventDefault() {} });
    expect(document.activeElement.id).toBe('device-rename-' + h.row(0).key);
    await h.refresh();
    expect(h.panel.html).not.toContain('data-device-name');
    h.click(h.row(0), 'rename');
    expect(h.row(0).input.value).toBe(first.name);
    expect(h.actions).toEqual([]);
});

test('single-device cancellation is silent, with one host confirmation and no second frontend dialog', async () => {
    const h = await harness();
    await h.click(h.row(1), 'revoke');
    expect(h.actions).toEqual([]);
    const revoke = h.commands['revoke-device'];
    const cancelled = [];
    h.commands['revoke-device'] = async id => { cancelled.push(id); return { cancelled: true }; };
    h.review(h.row(1));
    await h.click(h.row(1), 'revoke');
    expect(cancelled).toEqual([second.id]);
    expect(h.get('toast-banner').textContent).toBeUndefined();
    expect(h.row(1).open).toBe(true);
    h.commands['revoke-device'] = revoke;
    await h.click(h.row(1), 'revoke');
    expect(h.actions).toEqual([['revoke', second.id]]);
    expect(h.row(1)).toBeUndefined();
    expect(h.row(0).open).toBe(false);
});

test('revoke-all checks membership, keeps pairing on cancellation and invalidates old grants on success', async () => {
    const h = await harness([first]);
    state.pairing = { expiresAt: Date.now() + 90_000 };
    state.showPairingQr = true;
    h.replace([first, second]);
    await h.all();
    expect(h.actions).toEqual([]);
    const all = h.commands['revoke-devices'];
    h.commands['revoke-devices'] = async () => ({ cancelled: true });
    await h.all();
    expect(h.get('toast-banner').textContent).not.toContain('已撤销');
    expect(state.showPairingQr).toBe(true);
    expect(state.pairing).not.toBeNull();
    h.commands['revoke-devices'] = all;
    await h.all();
    expect(h.actions).toEqual([['all']]);
    expect(state.pairing).toBeNull();
    expect(state.pairingRequest).toBe(1);
    expect(h.pairing).toEqual([false]);
});

test('stale responses, host switches and concurrent clicks cannot redirect a pending revocation', async () => {
    const h = await harness();
    const old = Promise.withResolvers();
    const late = refreshDeviceList(() => old.promise);
    h.replace([second]);
    await h.refresh();
    old.resolve({ items: [first] });
    expect(await late).toBe(false);
    expect(state.devices[0].id).toBe(second.id);
    const pending = Promise.withResolvers();
    h.commands['access-devices'] = () => pending.promise;
    h.review(h.row(0));
    const click = h.click(h.row(0), 'revoke');
    await h.all();
    state.sessionSource = 'other-host';
    pending.resolve({ items: [second] });
    await click;
    expect(h.actions).toEqual([]);
    expect(deviceListReady()).toBe(false);
    expect(state.devices).toEqual([]);
});

test('a failed read conceals stale targets and blocks automatic pairing without disclosing exception text', async () => {
    const h = await harness();
    h.commands['access-devices'] = async () => { throw new Error(secret); };
    await h.refresh();
    expect(h.panel.html).toContain('无法核对设备列表');
    expect(h.panel.html).not.toContain(secret);
    expect(h.panel.html).not.toContain('data-device-key');
    expect(deviceListReady()).toBe(false);
    expect(h.get('revoke-all-btn').disabled).toBe(true);
    state.pairing = { expiresAt: Date.now() - 1000 };
    state.showPairingQr = true;
    updateQrCountdownText(h.refreshPairing);
    expect(h.pairing).toEqual([]);
    await h.all();
    expect(h.actions).toEqual([]);
});

test('missing records, duplicate IDs and mixed namespaces are not treated as an empty or actionable list', async () => {
    const h = await harness([first]);
    for (const items of [undefined, [first, first], [first, { ...second, namespace: 'other' }], [{ ...first, version: -1 }]]) {
        h.replace(items);
        await h.refresh();
        expect(deviceListReady()).toBe(false);
        expect(h.panel.html).toContain('无法核对');
        expect(h.panel.html).not.toContain('暂无已配对手机');
        expect(h.get('revoke-all-btn').disabled).toBe(true);
        expect(state.devices).toEqual([first]);
        await h.all();
    }
    h.replace([]);
    await h.refresh();
    expect(deviceListReady()).toBe(true);
    expect(h.panel.html).toContain('暂无已配对手机');
    expect(h.actions).toEqual([]);
});

test('a partially revoked reply cannot be reported as a successful revoke-all', async () => {
    const h = await harness([first]);
    h.commands['revoke-devices'] = async () => ({ items: [{ ...first, revoked_at: Date.now(), version: 1 }, second] });
    await h.all();
    expect(h.get('toast-banner').textContent).toContain('未确认');
    expect(h.pairing).toEqual([]);
});

test('a mismatched reply or a failed write never reports a successful revocation or echoes host data', async () => {
    const h = await harness();
    h.commands['revoke-device'] = async () => ({ device: { ...second, revoked_at: Date.now() } });
    h.review(h.row(0));
    await h.click(h.row(0), 'revoke');
    expect(h.get('toast-banner').textContent).toContain('未确认');
    h.commands['revoke-device'] = async () => { throw new Error(secret); };
    await h.click(h.row(0), 'revoke');
    expect(h.get('toast-banner').textContent).not.toContain(secret);
    expect(h.get('toast-banner').textContent).not.toContain('已撤销');
    expect(h.pairing).toEqual([]);
});

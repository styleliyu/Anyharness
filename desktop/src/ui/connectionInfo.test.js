import { afterAll, expect, mock, test } from 'bun:test';
import { channelCheckFeedback, connectionInfo } from './connectionInfo.js';

const previousWindow = globalThis.window;
globalThis.window ??= {};
const store = { ...await import('./store.js') };
const { state } = store;
const copied = [];
async function rejectRequest() {
    throw new Error('EACCES https://desk.example.invalid/private?token=fixture');
}
const api = {
    'copy-text': async value => { copied.push(value); },
    'ota-info': async () => null,
    'probe-channels': rejectRequest,
    'probe-endpoint': rejectRequest,
    'choose-program': rejectRequest,
    'open-data': rejectRequest,
    'logs-query': rejectRequest,
    apply: rejectRequest
};
// Other UI tests can load store.js before a preload bridge exists.
mock.module('./store.js', () => ({ ...store, api }));
afterAll(() => {
    mock.module('./store.js', () => store);
    if (previousWindow === undefined) delete globalThis.window;
});
const { bindConnectEvents, renderConnectPage } = await import('./pages/connect.js');
const { bindSettingsEvents, renderSettingsPage } = await import('./pages/settings.js');

const lan = 'http://192.0.2.18:6381';
const remote = 'https://desk.example.invalid';
const running = { phase: 'running', hostPid: 29874, port: 6381 };

async function withPage(run) {
    const previousDocument = globalThis.document;
    const previousState = { ...state };
    const previousApi = { ...api };
    const nodes = new Map();
    function get(id) {
        if (nodes.has(id)) return nodes.get(id);
        const classes = new Set();
        const node = {
            id, dataset: {}, open: false, textContent: '', events: {}, isConnected: true,
            get className() { return [...classes].join(' '); },
            set className(value) {
                classes.clear();
                for (const name of value.split(/\s+/)) if (name) classes.add(name);
            },
            addEventListener(type, fn) { this.events[type] = fn; },
            focus() { this.focused = true; document.activeElement = this; },
            querySelector(selector) { return selector === 'summary' ? get(id + '-summary') : null; },
            matches() { return Boolean(this.editable); },
            closest(selector) {
                if (selector.includes('[inert]')) return this.inert ? this : null;
                if (selector.includes('#logs-toggle')) return this.logs ? this : null;
                if (this.panel?.open && selector.includes('#' + this.panel.id + '[open]')) return this.panel;
                return null;
            },
            removeAttribute(name) { delete this[name]; },
            setAttribute(name, value) { this[name] = value; },
            classList: {
                add: name => classes.add(name),
                remove: name => classes.delete(name),
                contains: name => classes.has(name),
                toggle: (name, active) => active ? classes.add(name) : classes.delete(name)
            }
        };
        nodes.set(id, node);
        return node;
    }
    function toggle(open) {
        const details = get('pairing-addresses');
        details.open = open;
        details.events.toggle();
    }
    try {
        copied.length = 0;
        const modes = ['auto', 'custom', 'cloudflared'].map(name => {
            const node = get('mode-' + name);
            node.dataset.ingressMode = name;
            return node;
        });
        globalThis.document = {
            getElementById: get,
            querySelector: () => document.modal,
            querySelectorAll: selector => selector === '[data-ingress-mode]' ? modes : []
        };
        Object.assign(state, {
            snapshot: { ...running }, readiness: { hub: true, runner: true }, sessionStatus: 'ready',
            devices: [], pairing: null, pairingRequest: 0, showPairingQr: false, sessionSource: null,
            page: 'connect', sessions: [], workspaces: [], logEntries: [], toastTimer: null,
            otaCheck: null, urlInputDirty: false, cloudflaredDirty: false,
            collapsedMatches: new Set(), expandedSessionGroups: new Set()
        });
        bindConnectEvents({});
        await run(get, toggle);
    } finally {
        clearTimeout(state.toastTimer);
        Object.assign(api, previousApi);
        for (const key of Object.keys(state)) if (!(key in previousState)) delete state[key];
        Object.assign(state, previousState);
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
}

function escape(panel, target, extra = {}) {
    let prevented = false;
    let stopped = false;
    panel.events.keydown({
        key: 'Escape', target, currentTarget: panel, ...extra,
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; }
    });
    expect(prevented).toBe(stopped);
    return prevented;
}

test('Esc closes only the active address panel and withdraws both copy actions synchronously', () =>
    withPage(async (get, toggle) => {
        state.snapshot = { ...running, publicUrl: remote, lanUrl: lan };
        renderConnectPage();
        toggle(true);
        const panel = get('pairing-addresses');
        const copy = get('copy-lan-btn');
        const title = panel.querySelector('summary');
        expect(title['aria-keyshortcuts']).toBe('Escape');
        expect(escape(panel, copy)).toBe(false);
        copy.focus();
        for (const extra of [{ key: 'Enter' }, { keyCode: 229 }, { isComposing: true }, { repeat: true },
            { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
            expect(escape(panel, copy, extra)).toBe(false);
        }
        state.page = 'settings';
        expect(escape(panel, copy)).toBe(false);
        state.page = 'connect';
        document.modal = true;
        expect(escape(panel, copy)).toBe(false);
        document.modal = false;
        copy.inert = true;
        expect(escape(panel, copy)).toBe(false);
        copy.inert = false;
        expect(panel.open).toBe(true);
        expect(escape(panel, copy)).toBe(true);
        expect(panel.open).toBe(false);
        expect(get('pairing-url-text').textContent).toBe('');
        expect(get('copy-url-btn').disabled).toBe(true);
        expect(copy.disabled).toBe(true);
        expect(document.activeElement).toBe(title);
        expect(escape(panel, title)).toBe(false);
        await copy.events.click();
        expect(copied).toEqual([]);
    }));

test('Esc in diagnostics respects native editing, preserves drafts and ignores a late log response', () =>
    withPage(async get => {
        state.snapshot.config = { ingressMode: 'custom', publicUrl: remote };
        state.page = 'settings';
        bindSettingsEvents({});
        renderSettingsPage();
        const page = get('page-settings');
        const advanced = get('advanced-network');
        const address = get('public-url-input');
        advanced.open = true;
        address.value = 'https://draft.invalid';
        address.events.input();
        address.editable = true;
        address.panel = advanced;
        address.focus();
        expect(escape(page, address)).toBe(false);
        const diag = get('desktop-technical');
        const command = get('export-diag-btn');
        command.panel = diag;
        diag.open = true;
        const slow = Promise.withResolvers();
        api['logs-query'] = () => slow.promise;
        const toggle = get('logs-toggle');
        const pending = toggle.events.click();
        const filter = get('log-filter-keyword');
        filter.value = 'draft';
        filter.events.input({ target: filter });
        filter.logs = filter.editable = true;
        filter.focus();
        expect(escape(page, filter)).toBe(false);
        command.focus();
        expect(escape(page, command, { isComposing: true })).toBe(false);
        expect(escape(page, command)).toBe(true);
        expect(diag.open).toBe(false);
        expect(document.activeElement).toBe(diag.querySelector('summary'));
        expect(state.logsExpanded).toBe(true);
        const pause = get('log-pause-btn');
        pause.logs = true;
        pause.focus();
        expect(escape(page, pause)).toBe(true);
        expect(document.activeElement).toBe(toggle);
        expect(toggle['aria-expanded']).toBe('false');
        expect(get('logs-body').classList.contains('hidden')).toBe(true);
        slow.resolve([{ text: 'draft returned too late' }]);
        await pending;
        expect(get('log-output').textContent).toBe('');
        expect(state.logFilterKeyword).toBe('draft');
        expect(address.value).toBe('https://draft.invalid');
        expect(advanced.open).toBe(true);
        expect(state.urlInputDirty).toBe(true);
    }));

test('the actual shell keeps diagnostics and copy controls inside initially closed disclosures', async () => {
    const shell = Bun.file(new URL('./index.html', import.meta.url));
    const rewriter = new HTMLRewriter();
    const disclosures = {
        'desktop-technical': ['app-version', 'local-service-address', 'local-service-pid', 'local-service-lan'],
        'advanced-network': ['cloudflared-bin-input', 'cloudflared-token-input', 'cloudflared-public-url-input',
            'public-url-input', 'sw-tcp', 'sw-overlay-vpn', 'proxy-snippet', 'discard-ingress-btn'],
        'ota-qr-wrap': ['ota-qr-img'],
        'pairing-addresses': ['pairing-url-text', 'copy-url-btn', 'copy-lan-btn']
    };
    const open = new Map();
    const parents = new Map();
    for (const id of Object.keys(disclosures)) {
        const selector = `details[data-technical]#${id}`;
        rewriter.on(selector, { element: el => { open.set(id, el.hasAttribute('open')); } });
        rewriter.on(selector + ' [id]', { element: el => { parents.set(el.getAttribute('id'), id); } });
    }
    const switches = [];
    rewriter.on('#page-settings [role="switch"]', { element: el => { switches.push(el.getAttribute('aria-label')); } });
    await rewriter.transform(new Response(shell)).text();
    expect(switches.length).toBe(8);
    expect(switches.every(Boolean)).toBe(true);
    for (const [id, children] of Object.entries(disclosures)) {
        expect(open.get(id)).toBe(false);
        for (const child of children) expect(parents.get(child)).toBe(id);
    }
});

test('only running, plain connection origins can be displayed or copied', () => {
    expect(connectionInfo({ ...running, lanUrl: lan + '/', publicUrl: remote + ':443/' })).toMatchObject({ lan, remote });
    for (const phase of ['starting', 'stopped', 'error']) {
        expect(connectionInfo({ phase, lanUrl: lan, publicUrl: remote })).toMatchObject({ lan: '', remote: '' });
    }
    for (const url of [
        'https://name:password@desk.example.invalid', remote + '?secret=example', remote + '#code',
        remote + '/api', 'file:///path', 'invalid', remote + 'x'.repeat(2050), 42
    ]) {
        expect(connectionInfo({ ...running, lanUrl: url, publicUrl: url })).toMatchObject({ lan: '', remote: '' });
    }
    expect(connectionInfo({ ...running, publicUrl: lan }).remote).toBe('');
});

for (const [description, lanUrl, publicUrl, summary] of [
    ['LAN only', lan, '', '手机需连接同一网络'],
    ['remote only', '', remote, '可以远程访问'],
    ['dual channel', lan, remote, '同一网络或外出时均可访问']
]) {
    test(description + ' stays private until expanded and copies only a selected address', () =>
        withPage(async (get, toggle) => {
            state.snapshot = { ...running, lanUrl, publicUrl };
            renderConnectPage();
            const addresses = get('pairing-url-text');
            const primary = get('copy-url-btn');
            const secondary = get('copy-lan-btn');
            expect(get('pairing-addresses').hidden).toBe(false);
            expect(get('metric-remote-sub').textContent).toBe(summary);
            expect(get('qr-refresh-btn').disabled).toBe(false);
            expect(addresses.textContent).toBe('');
            expect(primary.disabled).toBe(true);
            expect(secondary.disabled).toBe(true);
            await primary.events.click();
            expect(copied).toEqual([]);
            toggle(true);
            renderConnectPage();
            expect(addresses.textContent.includes(lan)).toBe(Boolean(lanUrl));
            expect(addresses.textContent.includes(remote)).toBe(Boolean(publicUrl));
            expect(primary.textContent).toBe(publicUrl ? '复制远程地址' : '复制局域网地址');
            expect(primary.disabled).toBe(false);
            expect(secondary.disabled).toBe(!lanUrl || !publicUrl);
            expect(secondary.classList.contains('hidden')).toBe(!lanUrl || !publicUrl);
            expect(copied).toEqual([]);
            await primary.events.click();
            expect(copied).toEqual([publicUrl || lanUrl]);
            if (lanUrl && publicUrl) {
                await secondary.events.click();
                expect(copied).toEqual([publicUrl, lanUrl]);
            }
            toggle(false);
            expect(addresses.textContent).toBe('');
            expect(primary.disabled).toBe(true);
            expect(secondary.disabled).toBe(true);
        }));
}

test('a change to either endpoint closes the open panel before copying, even between renders', () =>
    withPage(async (get, toggle) => {
        state.snapshot = { ...running, lanUrl: lan, publicUrl: remote };
        renderConnectPage();
        const panel = get('pairing-addresses');
        const text = get('pairing-url-text');
        const primary = get('copy-url-btn');
        const local = get('copy-lan-btn');
        toggle(true);
        state.snapshot.lanUrl = 'http://192.0.2.93:6381';
        renderConnectPage();
        expect(panel.open).toBe(false);
        expect(text.textContent).toBe('');
        expect(primary.disabled).toBe(true);
        toggle(true);
        expect(text.textContent).not.toContain(lan);
        state.snapshot.publicUrl = 'https://next.example.invalid';
        await primary.events.click();
        expect(panel.open).toBe(false);
        expect(text.textContent).toBe('');
        expect(copied).toEqual([]);
        toggle(true);
        expect(text.textContent).not.toContain(remote);
        await primary.events.click();
        expect(copied).toEqual([state.snapshot.publicUrl]);
        state.snapshot.phase = 'stopped';
        await local.events.click();
        renderConnectPage();
        expect(panel.open).toBe(false);
        expect(panel.hidden).toBe(true);
        expect(text.textContent).toBe('');
        expect(get('qr-refresh-btn').disabled).toBe(true);
        expect(copied).toEqual([state.snapshot.publicUrl]);
    }));

test('service launch errors and missing routes never expose a stale address or raw exception', () =>
    withPage(async get => {
        state.snapshot = {
            ...running, phase: 'stopped', error: 'EACCES D:/sensitive/system.log 127.0.0.1:6381',
            lanUrl: lan, publicUrl: remote
        };
        renderConnectPage();
        expect(get('metric-hub-sub').textContent).toContain('诊断');
        expect(get('metric-remote-sub').textContent).toBe('尚无可用连接');
        expect(get('pairing-addresses').hidden).toBe(true);
        for (const id of ['metric-hub-val', 'metric-hub-sub', 'metric-remote-sub', 'host-title', 'host-detail', 'pairing-url-text']) {
            expect(get(id).textContent).not.toMatch(/EACCES|sensitive|6381|example\.invalid|29874/);
        }
    }));

test('an unavailable host hides a previously visible pairing code and blocks stale address clicks', () =>
    withPage(async (get, toggle) => {
        state.snapshot = { ...running, publicUrl: remote, lanUrl: lan };
        state.pairing = { qrDataUrl: 'fixture-only-code', expiresAt: Date.now() + 60000 };
        renderConnectPage();
        toggle(true);
        const image = get('qr-img');
        expect(image.src).toBe('fixture-only-code');
        expect(get('qr-countdown').textContent).toContain('秒');
        state.snapshot = { ...state.snapshot, phase: 'unavailable' };
        renderConnectPage();
        expect(image.src).toBeUndefined();
        expect(image.dataset.lastSrc).toBeUndefined();
        expect(image.classList.contains('hidden')).toBe(true);
        expect(get('qr-note').classList.contains('hidden')).toBe(true);
        expect(get('qr-countdown').textContent).not.toContain('秒');
        expect(get('pairing-addresses').open).toBe(false);
        expect(get('pairing-addresses').hidden).toBe(true);
        expect(get('qr-refresh-btn').disabled).toBe(true);
        await get('copy-lan-btn').events.click();
        await get('copy-url-btn').events.click();
        expect(copied).toEqual([]);
    }));

test('host read failure invalidates the open panel and recovery requires a fresh choice', () =>
    withPage(async (get, toggle) => {
        state.snapshot = { ...running, publicUrl: remote, lanUrl: lan };
        state.pairing = { qrDataUrl: 'old-code', expiresAt: Date.now() + 60000 };
        state.showPairingQr = true;
        renderConnectPage();
        toggle(true);
        expect(get('pairing-url-text').textContent).toContain(remote);
        await store.refreshHostSessions(
            async () => { throw new Error('fixture state unavailable'); },
            async () => ({ items: [] })
        );
        expect(state.snapshot.phase).toBe('unavailable');
        expect(state.pairing).toBeNull();
        expect(state.showPairingQr).toBe(false);
        renderConnectPage();
        expect(get('host-action').disabled).toBe(true);
        await get('copy-url-btn').events.click();
        expect(copied).toEqual([]);
        expect(get('pairing-addresses').open).toBe(false);
        expect(get('pairing-url-text').textContent).toBe('');
        expect(get('copy-url-btn').disabled).toBe(true);
        expect(get('copy-lan-btn').disabled).toBe(true);
        const recovered = { ...running, publicUrl: 'https://recovered.example.invalid' };
        await store.refreshHostSessions(async () => recovered, async () => ({ items: [] }));
        renderConnectPage();
        expect(get('pairing-addresses').hidden).toBe(false);
        expect(get('pairing-addresses').open).toBe(false);
        expect(get('pairing-url-text').textContent).toBe('');
        expect(get('qr-refresh-btn').disabled).toBe(false);
        expect(get('host-action').disabled).toBe(false);
        expect(get('qr-img').src).toBeUndefined();
        toggle(true);
        expect(get('pairing-url-text').textContent).toContain(recovered.publicUrl);
        expect(get('pairing-url-text').textContent).not.toContain(remote);
        await get('copy-url-btn').events.click();
        expect(copied).toEqual([recovered.publicUrl]);
    }));

test('pairing survives an ordinary poll but a host or route change invalidates its pending request', () =>
    withPage(async get => {
        const snapshot = { ...running, publicUrl: remote, lanUrl: lan };
        const poll = async next => store.refreshHostSessions(async () => next, async () => ({ items: [] }));
        await poll(snapshot);
        for (const change of [{ lanUrl: 'http://192.0.2.77:6381' }, { publicUrl: '' }, { hostPid: 12345 }]) {
            const code = { qrDataUrl: 'old-code', expiresAt: Date.now() + 60000 };
            state.pairing = code;
            const request = state.pairingRequest;
            await poll({ ...snapshot, lanUrl: snapshot.lanUrl + '/' });
            renderConnectPage();
            expect(state.pairing).toBe(code);
            expect(state.pairingRequest).toBe(request);
            expect(get('qr-img').src).toBe(code.qrDataUrl);
            Object.assign(snapshot, change);
            await poll({ ...snapshot });
            renderConnectPage();
            expect(state.pairingRequest).toBeGreaterThan(request);
            expect(state.pairing).toBeNull();
            expect(get('qr-img').src).toBeUndefined();
        }
    }));

test('a late host failure or a window-list failure cannot invalidate a newer confirmed address', () =>
    withPage(async (get, toggle) => {
        const late = Promise.withResolvers();
        const pending = store.refreshHostSessions(() => late.promise, async () => ({ items: [] }));
        const readHost = async () => ({ ...running, publicUrl: remote });
        await store.refreshHostSessions(readHost, async () => ({ items: [] }));
        renderConnectPage();
        toggle(true);
        late.reject(new Error('obsolete response'));
        await pending;
        renderConnectPage();
        expect(get('pairing-addresses').open).toBe(true);
        await store.refreshHostSessions(readHost, rejectRequest);
        renderConnectPage();
        expect(state.sessionStatus).toBe('error');
        expect(get('pairing-addresses').open).toBe(true);
        expect(get('pairing-url-text').textContent).toContain(remote);
    }));

test('settings failures provide recovery guidance without the exception, address, or query string', () =>
    withPage(async get => {
        state.snapshot.config = { ingressMode: 'custom', publicUrl: remote };
        renderSettingsPage();
        bindSettingsEvents({});
        for (const [button, guidance] of [
            ['probe-channels-btn', '网络检查失败'],
            ['save-remote-btn', 'HTTPS'],
            ['pick-cloudflared-btn', '手动填写'],
            ['open-data-btn', '数据目录'],
            ['save-cloudflared-btn', '隧道未启动']
        ]) {
            await get(button).events.click();
            const toast = get('toast-banner');
            expect(toast.classList.contains('error')).toBe(true);
            expect(toast.textContent).toContain(guidance);
            expect(toast.textContent).not.toMatch(/EACCES|example\.invalid|private|token/);
        }
    }));

test('settings show useful route feedback without raw diagnostics and clear technical values on stop', () =>
    withPage(async get => {
        const error = 'ETIMEDOUT https://desk.example.invalid/private?token=fixture';
        state.snapshot = {
            ...running, lanUrl: lan, publicUrl: remote, config: { ingressMode: 'cloudflared' },
            ingress: { lan: { ready: true }, tunnel: { error } },
            endpointProbe: { url: remote, ok: true, latencyMs: 50 }, lanProbe: { url: lan, ok: false, error }
        };
        renderSettingsPage();
        const feedback = get('probe-feedback');
        expect(feedback.className).toContain('error');
        expect(feedback.textContent).toContain('局域网暂不可用');
        expect(feedback.textContent).toContain('远程连接启动失败');
        expect(feedback.textContent).not.toContain('远程连接正常');
        expect(feedback.textContent).not.toMatch(/ETIMEDOUT|example\.invalid|token/);
        expect(get('settings-lan-sub').textContent).not.toContain(lan);
        expect(get('local-service-address').textContent).toBe('127.0.0.1:6381');
        expect(get('local-service-pid').textContent).toBe('29874');
        expect(get('local-service-lan').textContent).toBe(lan);
        state.snapshot.endpointProbe = { url: remote, ok: false, error };
        state.snapshot.config.ingressMode = 'custom';
        state.snapshot.lanProbe = { url: lan, ok: true };
        renderSettingsPage();
        expect(feedback.textContent).toContain('局域网连接正常');
        expect(feedback.textContent).toContain('无法访问远程地址');
        expect(feedback.textContent).not.toMatch(/ETIMEDOUT|example\.invalid|token|隧道/);
        state.snapshot = { ...running, phase: 'stopped', lanUrl: lan };
        renderSettingsPage();
        expect(feedback.classList.contains('hidden')).toBe(true);
        expect(get('local-service-address').textContent).toBe('未启动');
        expect(get('local-service-pid').textContent).toBe('—');
        expect(get('local-service-lan').textContent).toBe('未连接');
    }));

test('a failed tunnel overrides stale success metrics, while a confirmed LAN remains usable', () =>
    withPage(async get => {
        state.snapshot = {
            ...running,
            config: { ingressMode: 'cloudflared' },
            ingress: { tunnel: { error: 'tunnel failed' } },
            publicUrl: remote, endpointProbe: { url: remote, ok: true, latencyMs: 15 },
            networkHealth: { activeChannel: 'cloudflared', grade: 'excellent', gradeLabel: '极速', bestLatencyMs: 15 }
        };
        renderSettingsPage();
        expect(get('settings-probe-pill').textContent).toBe('远程未连通');
        state.snapshot.lanUrl = lan;
        state.snapshot.ingress.lan = { ready: true };
        state.snapshot.lanProbe = { url: lan, ok: true, latencyMs: 3 };
        renderSettingsPage();
        expect(get('settings-probe-pill').textContent).toBe('仅局域网');
        expect(get('probe-feedback').textContent).toContain('远程连接启动失败');
        expect(get('probe-feedback').textContent).toContain('局域网连接正常');
    }));

test('a settings poll preserves the selected form and a cancelled edit restores saved values', () =>
    withPage(async get => {
        state.snapshot.config = { ingressMode: 'auto', cloudflaredBin: 'C:/saved/program.exe' };
        bindSettingsEvents({});
        renderSettingsPage();
        await get('mode-custom').events.click();
        renderSettingsPage();
        expect(get('mode-custom')['aria-pressed']).toBe('true');
        expect(get('ingress-custom-box').classList.contains('hidden')).toBe(false);
        get('public-url-input').value = remote;
        get('public-url-input').events.input();
        await get('mode-cloudflared').events.click();
        get('cloudflared-token-input').value = 'fixture-secret';
        get('cloudflared-token-input').events.input();
        renderSettingsPage();
        expect(get('mode-cloudflared')['aria-pressed']).toBe('true');
        expect(get('cloudflared-token-input').value).toBe('fixture-secret');
        const summary = get('settings-ingress-title').textContent;
        expect(summary).toContain('未保存');
        expect(summary).not.toMatch(/example\.invalid|fixture-secret|program\.exe/);
        expect(get('discard-ingress-btn').classList.contains('hidden')).toBe(false);
        get('discard-ingress-btn').events.click();
        expect(get('advanced-network').dataset.editing).toBeUndefined();
        expect(get('cloudflared-token-input').value).toBe('');
        expect(get('public-url-input').value).toBe('');
        expect(get('mode-auto')['aria-pressed']).toBe('true');
        expect(get('discard-ingress-btn').classList.contains('hidden')).toBe(true);
        expect(get('settings-ingress-title').focused).toBe(true);
    }));

test('hidden paths and the restore action require opening a directory, even for duplicate names', () =>
    withPage(async get => {
        state.workspaces = [
            { visible: false, path: 'C:/private/root/project', name: 'C:/private/root/project' },
            { visible: false, path: 'C:/private/other/project', name: 'project' },
            { visible: true, path: 'C:/never-render', name: 'visible' }
        ];
        renderSettingsPage();
        const html = get('settings-hidden-list').innerHTML;
        expect(html).not.toContain('never-render');
        const summaries = [];
        const folders = [];
        const actions = [];
        const rewriter = new HTMLRewriter()
            .on('details[data-technical]', { element: e => { folders.push(e.hasAttribute('open')); } })
            .on('details > summary', { text: t => { if (t.text) summaries.push(t.text); } })
            .on('details > button', { element: e => { actions.push(e.getAttribute('data-ws-toggle')); } });
        await rewriter.transform(new Response(html)).text();
        expect(folders).toEqual([false, false]);
        expect(summaries).toEqual(['project · 核对位置', 'project · 核对位置']);
        expect(actions).toEqual(state.workspaces.slice(0, 2).map(item => item.path));
    }));

test('network refresh distinguishes failed, partial and obsolete checks without exposing errors', () =>
    withPage(async get => {
        const host = { ...running, lanUrl: lan, publicUrl: remote };
        state.snapshot = host;
        const results = { lan: { url: lan, ok: true }, remote: { url: remote, ok: false, error: 'EACCES' } };
        expect(channelCheckFeedback(host, results).message).toContain('局域网可用');
        results.remote.ok = true;
        expect(channelCheckFeedback(host, results).error).toBe(false);
        expect(channelCheckFeedback({ ...host, publicUrl: 'https://next.invalid' }, results).error).toBe(true);
        expect(channelCheckFeedback({ ...host, phase: 'stopped' }, results).error).toBe(true);
        const refreshAll = mock(async () => {});
        bindConnectEvents({ refreshAll });
        await get('connect-refresh-btn').events.click();
        expect(refreshAll).toHaveBeenCalledTimes(1);
        expect(get('connect-refresh-btn').disabled).toBe(false);
        expect(get('toast-banner').textContent).toContain('网络检查失败');
        expect(get('toast-banner').textContent).not.toMatch(/EACCES|example\.invalid|token/);
    }));

test('old route measurements disappear from both views when the network changes', () =>
    withPage(async get => {
        state.snapshot = {
            ...running, publicUrl: remote, config: { ingressMode: 'custom' },
            endpointProbe: { url: remote, ok: true, latencyMs: 28 },
            networkHealth: { activeChannel: 'custom', grade: 'excellent', gradeLabel: '极速', bestLatencyMs: 28 }
        };
        renderSettingsPage();
        renderConnectPage();
        expect(get('metric-remote-val').textContent).toContain('极速');
        expect(get('settings-probe-pill').textContent).toContain('28');
        state.snapshot.publicUrl = 'https://new.example.invalid';
        renderSettingsPage();
        renderConnectPage();
        expect(get('probe-feedback').textContent).toBe('');
        expect(get('settings-probe-pill').textContent).toBe('等待检测');
        expect(get('metric-remote-val').textContent).not.toContain('极速');
    }));

test('diagnostics close on a host change and late log reads cannot refill hidden text', () =>
    withPage(async get => {
        state.page = 'settings';
        state.sessionSource = 'first';
        state.snapshot.config = {};
        state.snapshot.structuredLogs = [{ text: 'first host' }];
        bindSettingsEvents({});
        renderSettingsPage();
        const output = get('log-output');
        const toggle = get('logs-toggle');
        expect(output.textContent).toBe('');
        const pending = Promise.withResolvers();
        api['logs-query'] = () => pending.promise;
        const request = toggle.events.click();
        get('desktop-technical').open = true;
        state.sessionSource = 'next';
        state.snapshot.structuredLogs = [{ text: 'second host' }];
        renderSettingsPage();
        pending.resolve([{ text: 'late log' }]);
        await request;
        expect(get('desktop-technical').open).toBe(false);
        expect(toggle['aria-expanded']).toBe('false');
        expect(output.textContent).toBe('');
        api['logs-query'] = async () => state.snapshot.structuredLogs;
        await toggle.events.click();
        expect(output.textContent).toContain('second host');
        expect(output.textContent).not.toContain('late log');
        await toggle.events.click();
        expect(output.textContent).toBe('');
    }));

test('a changed host closes the address view and the install code even at the same URL', () =>
    withPage(async (get, toggle) => {
        state.snapshot = { ...running, publicUrl: remote, config: {} };
        state.sessionSource = 'first';
        renderConnectPage();
        toggle(true);
        bindSettingsEvents({});
        api['ota-info'] = async () => ({
            available: true, versionName: '0.20.0', size: 25000000,
            updateUrl: remote + '/anyharness/update', qrDataUrl: 'data:image/png;base64,dGVzdA=='
        });
        await get('ota-refresh-btn').events.click();
        const details = get('ota-qr-wrap');
        const image = get('ota-qr-img');
        const copy = get('ota-copy-url-btn');
        expect(details.open).toBe(false);
        expect(image.src).toBeUndefined();
        details.open = true;
        details.events.toggle();
        expect(image.src).toBe('data:image/png;base64,dGVzdA==');
        const summary = details.querySelector('summary');
        summary.panel = details;
        summary.focus();
        state.page = 'settings';
        expect(escape(get('page-settings'), summary)).toBe(true);
        expect(details.open).toBe(false);
        expect(image.src).toBeUndefined();
        expect(document.activeElement).toBe(summary);
        details.open = true;
        details.events.toggle();
        await copy.events.click();
        expect(copied).toEqual([remote + '/anyharness/update']);
        state.sessionSource = 'second';
        await copy.events.click();
        await get('copy-url-btn').events.click();
        expect(details.open).toBe(false);
        expect(image.src).toBeUndefined();
        expect(copy.disabled).toBe(true);
        expect(get('pairing-addresses').open).toBe(false);
        expect(copied).toHaveLength(1);
    }));

test('a late QR response cannot replace a current download or survive a stopped service', () =>
    withPage(async get => {
        state.snapshot = { ...running, publicUrl: remote, config: {} };
        bindSettingsEvents({});
        const pending = Promise.withResolvers();
        api['ota-info'] = () => pending.promise;
        const earlier = get('ota-refresh-btn').events.click();
        const current = { available: true, versionName: '0.20.0', size: 2000,
            updateUrl: lan + '/anyharness/update', qrDataUrl: 'data:image/png;base64,ZmFrZQ==' };
        state.snapshot.lanUrl = lan;
        state.page = 'settings';
        api['ota-info'] = async () => current;
        renderSettingsPage();
        await Promise.resolve();
        pending.resolve({ ...current, updateUrl: remote + '/anyharness/update' });
        await earlier;
        await get('ota-copy-url-btn').events.click();
        expect(copied).toEqual([current.updateUrl]);
        expect(get('ota-version-sub').textContent).toContain('同一网络');
        for (const invalid of [remote + '/anyharness/update', current.updateUrl + '?token=fixture', lan + '/other']) {
            api['ota-info'] = async () => ({ ...current, updateUrl: invalid });
            await get('ota-refresh-btn').events.click();
            expect(get('ota-qr-wrap').classList.contains('hidden')).toBe(true);
            await get('ota-copy-url-btn').events.click();
        }
        state.snapshot.phase = 'stopped';
        api['ota-info'] = async () => current;
        renderSettingsPage();
        await Promise.resolve();
        expect(get('ota-qr-img').src).toBeUndefined();
        expect(get('ota-copy-url-btn').disabled).toBe(true);
        expect(get('ota-version-sub').textContent).toContain('启动');
        expect(copied).toHaveLength(1);
    }));

import { state } from './store.js';
import { bindAddressEvents } from './pages/connect.js?settings-address-check';
import { bindSettingsEvents, renderSettingsPage } from './pages/settings.js?settings-check';

function copySettings(node) {
    const copy = node.cloneNode(false);
    if (node.id === 'settings-hidden-list' || node.id === 'log-output') return copy;
    if (node.localName === 'input') copy.value = '';
    if (node.localName === 'img') copy.removeAttribute('src');
    if (node.localName === 'details') copy.open = false;
    for (const child of node.childNodes) copy.append(copySettings(child));
    return copy;
}

// Render on the Connect route so installing the cloned controls never starts a package lookup.
export function checkSettings(doc = document) {
    const win = doc.defaultView;
    const active = doc.querySelector('#page-connect.active');
    const canvas = doc.querySelector('.canvas');
    const original = doc.getElementById('page-settings');
    const originalAddresses = active?.querySelector('#pairing-addresses');
    if (doc !== document || !win || !originalAddresses || !canvas || !original || state.page !== 'connect' ||
        doc.querySelector('dialog[open], .modal-backdrop:not(.hidden)')) {
        return 'settings check requires the connection page with dialogs closed';
    }
    const page = copySettings(original);
    const addresses = originalAddresses.cloneNode(true);
    const get = id => page.querySelector('#' + id);
    const focus = doc.activeElement;
    const scroll = [canvas.scrollLeft, canvas.scrollTop];
    const lan = 'http://192.0.2.51:61234';
    const remote = 'https://sample.example.invalid';
    const hidden = 'D:/private-folder/sample';
    const bitmap = doc.createElement('canvas');
    bitmap.width = bitmap.height = 1;
    const qr = bitmap.toDataURL('image/png');
    const source = 'settings-host-1';
    const installation = base => ({
        source, base, pending: false,
        info: { available: true, updateUrl: base + '/anyharness/update', qrDataUrl: qr, versionName: '1.2.3', size: 2097152 }
    });
    const sample = {
        sessionSource: source,
        snapshot: {
            phase: 'running', hostPid: 47008, port: 61234, publicUrl: remote, lanUrl: lan, home: 'sample-home',
            config: { ingressMode: 'custom', publicUrl: remote, cloudflaredBin: 'D:/private-folder/tunnel.exe' },
            structuredLogs: [{ text: 'private-log-line' }]
        },
        workspaces: [{ name: 'sample', path: hidden, visible: false }], otaCheck: installation(lan),
        logEntries: [], logFilterKeyword: '', logsExpanded: false, proxyGuideExpanded: false,
        urlInputDirty: false, cloudflaredDirty: false
    };
    const previous = new Map(Object.keys(sample).filter(key => Object.hasOwn(state, key)).map(key => [key, state[key]]));
    const visible = node => !!node?.getClientRects().length && node.checkVisibility();
    const toggle = (details, open) => {
        details.open = open;
        details.dispatchEvent(new win.Event('toggle'));
    };
    const escape = (control, route = 'settings', extra = {}) => {
        const previousPage = state.page;
        try {
            state.page = route;
            control.focus({ preventScroll: true });
            if (doc.activeElement !== control) throw new Error('fixture control did not take focus');
            const event = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...extra });
            control.dispatchEvent(event);
            return event.defaultPrevented;
        } finally {
            state.page = previousPage;
        }
    };
    const suppressLateToggle = event => { if (event.isTrusted) event.stopImmediatePropagation(); };
    let phase = 'mount';
    try {
        Object.assign(state, sample);
        phase = 'connection address Escape';
        originalAddresses.replaceWith(addresses);
        addresses.addEventListener('toggle', suppressLateToggle, true);
        bindAddressEvents();
        toggle(addresses, true);
        const local = addresses.querySelector('#copy-lan-btn');
        if (!addresses.innerText.includes(lan) || escape(local, 'connect', { isComposing: true }) ||
            !escape(local, 'connect') || addresses.open || !local.disabled ||
            addresses.querySelector('#pairing-url-text').textContent || doc.activeElement !== addresses.querySelector('summary')) {
            return 'connection address Escape did not suppress copying or restore focus';
        }
        addresses.replaceWith(originalAddresses);
        phase = 'settings controls';
        original.replaceWith(page);
        active.classList.remove('active');
        page.classList.add('active');
        canvas.scrollTop = 0;
        page.addEventListener('click', event => event.stopPropagation());
        const code = get('ota-qr-wrap');
        const image = get('ota-qr-img');
        const copy = get('ota-copy-url-btn');
        // Only the synchronous synthetic toggle belongs to this probe. Native events can arrive after unmount.
        code.addEventListener('toggle', suppressLateToggle, true);
        bindSettingsEvents({});
        renderSettingsPage();

        phase = 'default disclosure';
        const advanced = get('advanced-network');
        const diagnostics = get('desktop-technical');
        const folder = get('settings-hidden-list').querySelector('details[data-technical]');
        if (page.querySelector('details[open]') || !visible(advanced.querySelector('summary')) || !visible(folder?.querySelector('summary')) ||
            !visible(get('sw-lan')) || !visible(get('sw-relay')) || visible(get('public-url-input')) ||
            visible(get('local-service-lan')) || visible(folder.querySelector('[data-ws-toggle]')) ||
            /61234|47008|private-folder|example\.invalid|private-log-line|--hidden/.test(page.innerText)) {
            return 'settings reveal technical details or hide primary controls by default';
        }
        if (!visible(code.querySelector('summary')) || image.hasAttribute('src') || !visible(copy) || copy.disabled ||
            !get('ota-version-title').innerText.includes('1.2.3') || !get('ota-version-sub').innerText.includes('同一网络')) {
            return 'installation guidance missing or download code shown without consent';
        }

        phase = 'network editor';
        toggle(advanced, true);
        if (!visible(get('public-url-input')) || get('public-url-input').value !== remote) return 'saved address unavailable on demand';
        const tunnel = page.querySelector('[data-ingress-mode="cloudflared"]');
        tunnel.click();
        renderSettingsPage();
        const token = get('cloudflared-token-input');
        if (tunnel.getAttribute('aria-pressed') !== 'true' || !visible(token) || token.type !== 'password' ||
            visible(get('public-url-input'))) return 'settings polling reset the selected mode or exposed a tunnel token';
        token.value = 'fixture-secret';
        token.dispatchEvent(new win.Event('input'));
        renderSettingsPage();
        if (!visible(get('discard-ingress-btn')) || escape(token) || !advanced.open || token.value !== 'fixture-secret' ||
            page.innerText.includes('fixture-secret')) return 'tunnel draft missing or exposed';
        get('discard-ingress-btn').click();
        if (token.value || !visible(get('public-url-input')) || doc.activeElement !== get('settings-ingress-title')) {
            return 'cancelling network edits did not clear the secret and restore the saved mode';
        }
        toggle(advanced, false);
        toggle(folder, true);
        if (!folder.innerText.includes(hidden) || !visible(folder.querySelector('[data-ws-toggle]'))) return 'hidden folder cannot be verified';
        toggle(diagnostics, true);
        if (!diagnostics.innerText.includes(lan) || !diagnostics.innerText.includes('47008')) return 'service diagnostics unavailable on demand';
        phase = 'diagnostic Escape';
        if (!escape(folder.querySelector('[data-ws-toggle]')) || folder.open || !diagnostics.open ||
            doc.activeElement !== folder.querySelector('summary')) return 'Escape closed another sensitive area';
        if (!escape(get('open-data-btn')) || diagnostics.open ||
            doc.activeElement !== diagnostics.querySelector('summary')) return 'diagnostics lost the disclosure control';
        toggle(diagnostics, true);
        state.logsExpanded = true;
        get('logs-toggle').setAttribute('aria-expanded', 'true');
        get('logs-body').classList.remove('hidden');
        if (escape(get('log-filter-keyword')) || !escape(get('log-pause-btn')) || state.logsExpanded ||
            visible(get('logs-body')) || !diagnostics.open || doc.activeElement !== get('logs-toggle')) {
            return 'run log Escape interrupted editing or lost the toggle';
        }

        phase = 'installation route changes';
        const withdrawn = () => !code.open && !image.hasAttribute('src') && !visible(code) && !visible(copy) && copy.disabled;
        toggle(code, true);
        if (image.getAttribute('src') !== qr || !visible(image)) return 'download code did not open';
        const codeTrigger = code.querySelector('summary');
        if (!escape(codeTrigger) || code.open || image.hasAttribute('src') ||
            doc.activeElement !== codeTrigger || !diagnostics.open) return 'Escape did not withdraw just the download code';
        toggle(code, true);
        state.snapshot.lanUrl = '';
        renderSettingsPage();
        if (!withdrawn()) return 'LAN download remained available after a network change';
        state.otaCheck = installation(remote);
        renderSettingsPage();
        if (code.open || image.hasAttribute('src') || copy.disabled || !visible(copy) ||
            !get('ota-version-sub').innerText.includes('远程连接')) return 'remote download did not require a fresh disclosure';
        toggle(code, true);
        state.sessionSource = 'settings-host-2';
        renderSettingsPage();
        if (!withdrawn() || diagnostics.open) return 'old downloads or diagnostics survived a host change';
        state.otaCheck = { source: state.sessionSource, base: remote, pending: false, info: { available: false } };
        renderSettingsPage();
        if (!withdrawn() || get('ota-version-title').innerText.includes('1.2.3')) return 'missing installation still shows stale package details';
        return '';
    } catch {
        return 'settings check interrupted during ' + phase;
    } finally {
        if (addresses.isConnected) addresses.replaceWith(originalAddresses);
        if (page.isConnected) page.replaceWith(original);
        active.classList.add('active');
        for (const key of Object.keys(sample)) {
            if (previous.has(key)) state[key] = previous.get(key);
            else delete state[key];
        }
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        [canvas.scrollLeft, canvas.scrollTop] = scroll;
    }
}

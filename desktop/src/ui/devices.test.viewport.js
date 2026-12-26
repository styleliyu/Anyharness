import { state } from './store.js';
// Keep the renderer’s private device keys, pending reads and rename draft untouched.
import { bindDeviceEvents, refreshDeviceList, renderDeviceList } from './pages/connect.js?device-list-check';

export async function checkDeviceList(doc = document) {
    if (doc !== document || !doc.defaultView) return 'device check requires the active document';
    const page = doc.querySelector('#page-connect.active');
    const canvas = doc.querySelector('.canvas');
    const originalList = page?.querySelector('#device-list');
    const originalAll = page?.querySelector('#revoke-all-btn');
    if (!canvas || !originalList || !originalAll || doc.querySelector('dialog[open], .modal-backdrop:not(.hidden)')) {
        return 'device check requires the connection page with dialogs closed';
    }
    const panel = originalList.cloneNode(false);
    const all = originalAll.cloneNode(false);
    const focus = doc.activeElement;
    const scroll = [canvas.scrollLeft, canvas.scrollTop];
    const previous = {
        snapshot: state.snapshot, sessionSource: state.sessionSource, devices: state.devices, lastFetched: state.lastFetched
    };
    const one = {
        id: 'aabbccdd-0001-4abc-8000-000000000001', namespace: 'fixture', name: '同名手机',
        device_model: 'https://example.invalid/private', created_at: 1760280000000, last_used_at: null,
        online: false, revoked_at: null, version: 0
    };
    const two = { ...one, id: 'aabbccdd-0002-4abc-8000-000000000002', created_at: one.created_at + 1000 };
    const load = async items => {
        if (!await refreshDeviceList(() => ({ items }))) throw new Error('device fixture rejected');
        renderDeviceList();
    };
    const reviews = () => [...panel.querySelectorAll('details[data-technical][data-device-review]')];
    const prefix = device => device.id.slice(0, 16) + '…';
    const code = review => review.querySelector('[data-device-code]');
    const concealed = () => !panel.innerHTML.includes('aabbccdd') && !reviews().some(review => review.open);
    // Complete the toggle in this turn, before any background refresh can see the fixture.
    const toggle = (review, open) => {
        review.open = open;
        review.dispatchEvent(new doc.defaultView.Event('toggle'));
    };
    let phase = 'mount';
    try {
        Object.assign(state, {
            snapshot: { phase: 'running' }, sessionSource: 'device-check-1', devices: [], lastFetched: {}
        });
        originalList.replaceWith(panel);
        originalAll.replaceWith(all);
        bindDeviceEvents({ commands: {} });
        await load([one, two]);
        phase = 'same-name list';
        const rows = [...panel.querySelectorAll('[data-device-key]')];
        const [left, right] = reviews();
        if (rows.length !== 2 || !left || !right || !concealed() || panel.innerHTML.includes('example.invalid') ||
            rows.some(row => !row.innerText.includes(one.name) || !row.innerText.includes('核对与撤销') ||
                !row.querySelector('summary')?.getClientRects().length ||
                !row.querySelector('[data-device-action="rename"]')?.getClientRects().length)) {
            return 'device labels missing or private information exposed before review';
        }
        if (!all.getClientRects().length || all.disabled || !all.innerText.includes('2 台') ||
            !panel.innerText.includes('确认期间新配对的手机') || !panel.innerText.includes('未使用的配对码失效')) {
            return 'revoke-all scope or device count missing';
        }
        phase = 'individual review';
        toggle(left, true);
        if (code(left).textContent !== prefix(one) || code(right).textContent || !code(left).getClientRects().length ||
            !left.innerText.includes('连接详情与诊断') || !left.innerText.includes('配对时间') ||
            !left.innerText.includes('仅断开这台手机') || !left.innerText.includes('重新扫码') ||
            !left.querySelector('[data-device-action="revoke"]:enabled')?.getClientRects().length) {
            return 'single-device review lacks the mobile identifier or revocation consequences';
        }
        toggle(left, false);
        if (!concealed()) return 'closing the review retained a device identifier';
        toggle(right, true);
        if (code(right).textContent !== prefix(two) || panel.innerHTML.includes(one.id) || panel.innerHTML.includes(two.id)) {
            return 'same-name reviews failed to distinguish mobile identifiers safely';
        }
        phase = 'list reorder';
        await load([{ ...two, online: true }, one]);
        const [moved, other] = reviews();
        if (!moved.open || code(moved).textContent !== prefix(two) || other.open || code(other).textContent) {
            return 'open review followed the list position instead of the phone';
        }
        phase = 'host change';
        state.sessionSource = 'device-check-2';
        renderDeviceList();
        if (!concealed() || reviews().length || !all.disabled) return 'old device controls survived a host change';
        await load([two, one]);
        if (reviews().length !== 2 || !concealed()) return 'device identifier reopened on a different host';
        state.snapshot = { phase: 'unavailable' };
        renderDeviceList();
        if (reviews().length || !all.disabled || !panel.innerText.includes('服务恢复')) {
            return 'device operations remain available while disconnected';
        }
        return '';
    } catch {
        return 'device list check interrupted during ' + phase;
    } finally {
        // Detach queued native toggle events from the test listener before restoring live state.
        panel.replaceChildren();
        if (panel.isConnected) panel.replaceWith(originalList);
        if (all.isConnected) all.replaceWith(originalAll);
        Object.assign(state, previous);
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        [canvas.scrollLeft, canvas.scrollTop] = scroll;
    }
}

// Run on the two injected directories and one free-standing conversation before changing their expansion state.
export function checkDirectoryKeys(doc = document) {
    const panel = doc.getElementById('ws-current');
    const search = doc.getElementById('ws-search');
    const canvas = panel?.closest('.canvas');
    if (!canvas || panel.hidden || !search || search.value || doc.querySelector('dialog[open]') ||
        !doc.querySelector('#ws-view [data-view="directories"][aria-pressed="true"]')) return 'expected unfiltered directories';
    const root = 'D:/Projects/AnyHarness';
    const paths = [root, root + '/android'];
    const buttons = Array.from(panel.querySelectorAll('button[data-toggle-ws]'));
    if (buttons.length !== paths.length) return 'expected both project directories';
    const expanded = buttons.map(button => button.getAttribute('aria-expanded'));
    for (const [index, button] of buttons.entries()) {
        const path = paths[index];
        const name = path.split('/').pop();
        const card = button.closest('.ws-card');
        const address = card?.querySelector('.ws-path');
        const folder = button.nextElementSibling;
        if (button.dataset.toggleWs !== path || card?.querySelector('.ws-name')?.textContent !== name ||
            address?.textContent !== path || !['true', 'false'].includes(expanded[index])) return 'incorrect directory identity';
        if (!folder || folder.dataset.openFolder !== path || folder.disabled || folder.tabIndex !== 0) {
            return 'open-folder is not the next action for this project';
        }
        for (const action of [button, folder]) {
            if (!action.getAttribute('aria-label')?.includes(name) ||
                doc.getElementById(action.getAttribute('aria-describedby')) !== address) return 'directory lacks its name or path description';
        }
    }

    const original = doc.activeElement;
    const top = canvas.scrollTop;
    const left = canvas.scrollLeft;
    const press = (key, options = {}) => {
        const event = new doc.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
        doc.activeElement.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const type = value => {
        search.value = value;
        search.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
    };
    try {
        search.focus({ preventScroll: true });
        if (doc.activeElement !== search) return 'directory search cannot receive focus';
        const steps = [['Enter', 0], ['ArrowDown', 1], ['ArrowDown', 1], ['Home', 0], ['End', 1], ['ArrowUp', 0], ['ArrowUp', 0]];
        for (const [key, index] of steps) {
            if (!press(key) || doc.activeElement !== buttons[index]) return 'directory navigation failed on ' + key;
        }
        if (buttons.some((button, index) => button.getAttribute('aria-expanded') !== expanded[index])) {
            return 'directory navigation changed an expansion';
        }
        if (!press('f', { ctrlKey: true }) || doc.activeElement !== search) return 'cannot return to directory search';
        type('发布');
        const results = panel.querySelectorAll('#workspace-tree button[data-open-task]');
        const free = results[0];
        if (panel.querySelector('button[data-toggle-ws]') || results.length !== 1 || free.dataset.openTask !== 'free' ||
            free.querySelector('.session-item-title')?.textContent !== '整理发布说明') return 'expected just the free conversation';
        if (press('Enter', { isComposing: true }) || doc.activeElement !== search) return 'IME confirmation moved directory focus';
        for (const key of ['Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
            if (!press(key) || doc.activeElement !== free) return 'free conversation navigation failed on ' + key;
        }
        const box = free.getBoundingClientRect();
        if (!free.contains(doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) {
            return 'focused free conversation is outside the visible results';
        }
        if (!press('f', { ctrlKey: true }) || doc.activeElement !== search || search.value !== '发布') {
            return 'returning from a free conversation lost the search';
        }
        type('');
        const restored = panel.querySelectorAll('button[data-toggle-ws]');
        if (restored.length !== paths.length || paths.some((path, index) => restored[index].dataset.toggleWs !== path ||
            restored[index].getAttribute('aria-expanded') !== expanded[index])) return 'search changed directory expansion';
        return '';
    } finally {
        if (search.value) type('');
        if (original?.isConnected && original !== doc.body) original.focus({ preventScroll: true });
        else doc.activeElement?.blur();
        canvas.scrollTop = top;
        canvas.scrollLeft = left;
    }
}

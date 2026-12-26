// Exercise the native dialog on the populated task page without activating any result.
export function checkQuickFindViewport(doc = document) {
    const view = doc.defaultView;
    const panel = doc.getElementById('ws-current');
    const search = doc.getElementById('ws-search');
    const canvas = panel?.closest('.canvas');
    const dialog = doc.getElementById('quick-dialog');
    const input = doc.getElementById('quick-query');
    const close = doc.getElementById('quick-close');
    const list = doc.getElementById('quick-options');
    const count = doc.getElementById('quick-count');
    const scopes = ['all', 'windows', 'pages'].map(name => doc.getElementById('quick-scope-' + name));
    if (!canvas || panel.hidden || !search || !dialog || !input || !close || !list || !count ||
        scopes.some(button => !button) || doc.querySelector('dialog[open]')) {
        return 'expected task page with no open dialog';
    }
    const original = doc.activeElement;
    const anchor = panel.contains(original) ? original : search;
    const top = canvas.scrollTop;
    const left = canvas.scrollLeft;
    const controlState = () => Array.from(panel.querySelectorAll('button, input'), node =>
        [node.value, node.disabled, node.getAttribute('aria-pressed'), node.getAttribute('aria-expanded')]);
    const before = JSON.stringify(controlState());
    const unchanged = () => !panel.hidden && canvas.scrollTop === top && canvas.scrollLeft === left &&
        JSON.stringify(controlState()) === before;
    const press = (key, ctrlKey = false) => {
        const event = new view.KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true });
        doc.activeElement.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const type = text => {
        input.value = text;
        input.dispatchEvent(new view.Event('input', { bubbles: true }));
    };
    const hit = node => {
        const box = node.getBoundingClientRect();
        return node.contains(doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    };
    const layout = () => {
        const box = dialog.getBoundingClientRect();
        if (!dialog.matches(':modal') || box.left < -1 || box.top < -1 ||
            box.right > view.innerWidth + 1 || box.bottom > view.innerHeight + 1 ||
            dialog.scrollWidth > dialog.clientWidth + 1 || dialog.scrollHeight > dialog.clientHeight + 1) {
            return 'quick dialog is clipped';
        }
        const controls = [input, close, ...scopes];
        // Compact counts live in the scope buttons. Empty-state guidance must be visible.
        if (count.dataset.compact !== 'true') controls.push(count);
        const boxes = [];
        const results = list.getBoundingClientRect();
        for (const node of controls) {
            const rect = node.getBoundingClientRect();
            if (node.disabled || rect.width < 1 || rect.height < 1 || rect.left < box.left - 1 ||
                rect.right > box.right + 1 || rect.top < box.top - 1 || rect.bottom > results.top + 1 ||
                node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1 || !hit(node)) {
                return node.id + ' is clipped or covered';
            }
            if (boxes.some(other => rect.left < other.right - 1 && rect.right > other.left + 1 &&
                rect.top < other.bottom - 1 && rect.bottom > other.top + 1)) return 'quick controls overlap';
            boxes.push(rect);
        }
        const help = dialog.querySelector('.quick-help');
        if (help?.clientHeight && (help.scrollWidth > help.clientWidth + 1 ||
            help.getBoundingClientRect().top < results.bottom - 1)) return 'quick help overlaps results';
        if (results.left < box.left - 1 || results.right > box.right + 1 || results.bottom > box.bottom + 1 ||
            list.scrollWidth > list.clientWidth + 1) return 'quick results are clipped';
        return '';
    };
    const scopeMatches = (index, windows, pages) => {
        const labels = ['全部', '窗口 ' + windows, '页面 ' + pages];
        return doc.activeElement === input && scopes.every((button, i) =>
            button.textContent.trim() === labels[i] && button.getAttribute('aria-pressed') === String(i === index) &&
            button.getAttribute('aria-controls') === list.id && button.getAttribute('aria-keyshortcuts') === 'Control+' + (i + 1));
    };
    const selected = item => {
        if (!item) return false;
        const box = list.getBoundingClientRect();
        const rect = item.getBoundingClientRect();
        return doc.activeElement === input && input.getAttribute('aria-activedescendant') === item.id &&
            item.getAttribute('aria-selected') === 'true' && list.querySelectorAll('[aria-selected="true"]').length === 1 &&
            rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && hit(item);
    };
    try {
        anchor.focus({ preventScroll: true });
        if (doc.activeElement !== anchor || !press('k', true) || !dialog.open || !dialog.matches(':modal') ||
            doc.activeElement !== input) return 'quick find did not open modally';
        let issue = layout();
        if (issue) return issue;
        if (!scopeMatches(0, 4, 6) || input.getAttribute('aria-describedby') !== count.id ||
            count.getAttribute('role') !== 'status' || count.textContent.replace(/\s/g, '') !== '4个窗口·6个页面') {
            return 'scope counts do not match the mixed results';
        }
        const items = Array.from(list.querySelectorAll('[role="option"]'));
        if (items.length !== 10 || !selected(items[0])) return 'initial quick selection missing';
        const scrolls = list.scrollHeight > list.clientHeight + 1;
        if (!list.clientHeight || (!scrolls && view.innerHeight <= 400) || !['auto', 'scroll'].includes(view.getComputedStyle(list).overflowY)) {
            return 'quick options cannot scroll';
        }
        const start = list.getBoundingClientRect().left + list.clientLeft;
        if (list.scrollWidth > list.clientWidth + 1) return 'quick options overflow horizontally';
        for (const item of items) {
            const row = item.getBoundingClientRect();
            const main = item.querySelector('.quick-option-main')?.getBoundingClientRect();
            const tag = item.querySelector('.quick-option-tag')?.getBoundingClientRect();
            if (!main || !tag || main.width < 1 || tag.width < 1 || main.right > tag.left + 1 ||
                row.left < start - 1 || row.right > start + list.clientWidth + 1 || item.scrollWidth > item.clientWidth + 1) {
                return 'quick option text or badge is clipped';
            }
        }
        press('f', true);
        if (!selected(items[0]) || !unchanged()) return 'Ctrl+F disturbed the task page';
        if (!press('ArrowUp') || !selected(items.at(-1)) || (scrolls && list.scrollTop < 1)) return 'last quick option is out of view';
        if (!unchanged()) return 'ArrowUp changed the task page';
        if (!press('ArrowDown') || !selected(items[0]) || !unchanged()) return 'ArrowDown did not return to first option';
        const active = () => doc.getElementById(input.getAttribute('aria-activedescendant'));
        if (!press('PageDown') || !selected(active()) || active() === items[0]) return 'PageDown lost quick selection';
        const pageEnd = items.indexOf(active());
        if (!press('PageUp') || !selected(active()) || items.indexOf(active()) >= pageEnd) return 'PageUp lost quick selection';
        for (const [index, length] of [[1, 4], [2, 6], [0, 10]]) {
            scopes[index].focus({ preventScroll: true });
            if (doc.activeElement !== scopes[index]) return 'quick scope cannot receive focus';
            scopes[index].click();
            issue = layout();
            if (issue) return issue;
            if (!scopeMatches(index, 4, 6) || list.childElementCount !== length || !selected(list.firstElementChild) ||
                !press('End') || !selected(list.lastElementChild) || !press('Home') || !selected(list.firstElementChild) ||
                !unchanged()) return 'quick scope lost its count, selection or focus';
        }
        type('AGY');
        if (!press('3', true) || !scopeMatches(2, 1, 0) || input.value !== 'AGY' || list.childElementCount ||
            input.hasAttribute('aria-activedescendant') || count.dataset.compact !== 'false' ||
            !count.textContent.includes('没有匹配的页面')) return 'empty page scope has no guidance';
        issue = layout();
        if (issue) return issue;
        if (!press('Escape') || dialog.open || doc.activeElement !== anchor || !unchanged()) return 'Escape did not restore task focus';
        if (input.value || input.hasAttribute('aria-activedescendant') || list.childElementCount || count.textContent) return 'closed quick results retained';

        if (!press('k', true) || !scopeMatches(0, 4, 6)) return 'scope survived reopening';
        type('no-match-fixture');
        input.dispatchEvent(new view.CompositionEvent('compositionstart', { bubbles: true }));
        type('配对');
        if (press('2', true) || press('Enter') || press('Escape') || list.childElementCount ||
            dialog.dispatchEvent(new view.Event('cancel', { cancelable: true })) || !dialog.open) return 'IME interrupted';
        input.dispatchEvent(new view.CompositionEvent('compositionend', { bubbles: true, data: '配对' }));
        if (!scopeMatches(0, 1, 1) || list.childElementCount !== 2 || !selected(list.firstElementChild)) return 'IME commit lost matches';
        close.click();
        if (dialog.open || doc.activeElement !== anchor || !unchanged()) return 'close button did not restore task focus';
        return '';
    } finally {
        if (dialog.open) close.click();
        if (dialog.open) dialog.close();
        if (original && original !== doc.body) original.focus({ preventScroll: true });
        else doc.activeElement?.blur();
        canvas.scrollTop = top;
        canvas.scrollLeft = left;
    }
}

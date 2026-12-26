// Run against a populated workspace in the isolated Electron smoke test.
export function checkTaskViewport(doc = document) {
    const panel = doc.getElementById('ws-current');
    const canvas = panel?.closest('.canvas');
    if (!canvas || panel.hidden || !panel.clientWidth) return 'workspace is not visible';
    const bounds = panel.getBoundingClientRect();
    // Browser rounding can differ by one CSS pixel at fractional scales.
    if (canvas.scrollWidth > canvas.clientWidth + 1 || panel.scrollWidth > panel.clientWidth + 1) {
        return 'workspace overflows horizontally';
    }
    const sidebar = doc.querySelector('.sidebar');
    if (!sidebar || [canvas, sidebar].some(node => node.getBoundingClientRect().bottom > doc.defaultView.innerHeight + 1)) {
        return 'workspace extends below the viewport';
    }
    const sideStyle = doc.defaultView.getComputedStyle(sidebar);
    if (sidebar.scrollHeight > sidebar.clientHeight + 1) {
        if (!['auto', 'scroll'].includes(sideStyle.overflowY)) return 'sidebar actions cannot scroll into view';
    } else {
        const footer = sidebar.querySelector('.sidebar-footer')?.getBoundingClientRect();
        if (!footer || sidebar.getBoundingClientRect().bottom - footer.bottom > parseFloat(sideStyle.paddingBottom) + 1) {
            return 'sidebar footer is detached from the bottom';
        }
    }
    const rows = panel.querySelectorAll('[data-task-row]');
    if (!rows.length && !panel.querySelector('.ws-card')) return 'no tasks or directories to measure';
    for (const row of rows) {
        const title = row.querySelector('.task-content h3')?.getBoundingClientRect();
        if (!title || title.width < 1 || title.height < 1) return 'task title collapsed';
    }
    let previous;
    for (const control of panel.querySelectorAll('button, input')) {
        const rect = control.getClientRects()[0];
        if (!rect) continue;
        if (rect.width < 1 || rect.height < 1 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1) {
            return 'workspace control clipped';
        }
        if (previous && rect.top < previous.bottom - 1 && rect.bottom > previous.top + 1 &&
            rect.left < previous.right - 1 && rect.right > previous.left + 1) return 'adjacent workspace controls overlap';
        previous = rect;
    }
    return '';
}

// The fixture's selected task reports high reasoning. Exercise its disclosure without copying.
export function checkTaskTechnicalViewport(doc = document) {
    const panel = doc.getElementById('ws-current');
    const toggle = () => panel?.querySelector('#task-details button[data-task-technical]');
    const ordinaryEffort = () => panel.querySelector('#task-session-settings [data-setting-field="effort"]')?.textContent.trim();
    const privateFieldsHidden = () => !panel.querySelector('#task-technical-info, [data-technical-values], [data-session-id]') &&
        !/\bhigh\b/i.test(panel.querySelector('#task-details')?.textContent);
    const visibleFocus = () => {
        const button = toggle();
        if (!button || doc.activeElement !== button) return false;
        const bounds = button.getBoundingClientRect();
        const canvas = panel.closest('.canvas').getBoundingClientRect();
        return bounds.top >= canvas.top - 1 && bounds.bottom <= Math.min(canvas.bottom, doc.defaultView.innerHeight) + 1;
    };
    if (toggle()?.getAttribute('aria-expanded') !== 'false') return 'expected closed technical information';
    if (ordinaryEffort() !== '高' || !privateFieldsHidden()) return 'reasoning is not localized or technical fields are exposed';
    try {
        toggle().click();
        if (!visibleFocus()) return 'technical toggle lost visible focus on open';
        const values = panel.querySelector('[data-technical-values]');
        if (!values || values.tabIndex !== 0 || !values.clientHeight) return 'technical values are inaccessible';
        if (ordinaryEffort() !== '高' || !Array.from(values.querySelectorAll('dd')).some(node => node.textContent.trim() === 'high')) {
            return 'technical reasoning value is unavailable';
        }
        const issue = checkTaskViewport(doc);
        if (issue) return issue;
        if (values.scrollWidth > values.clientWidth + 1) return 'technical values overflow horizontally';
        if (values.scrollHeight > values.clientHeight + 1 &&
            !['auto', 'scroll'].includes(doc.defaultView.getComputedStyle(values).overflowY)) return 'technical values cannot scroll';
        values.focus({ preventScroll: true });
        if (doc.activeElement !== values) return 'technical values cannot receive keyboard focus';
        values.scrollTop = values.scrollHeight;
        if (values.scrollHeight > values.clientHeight + values.scrollTop + 1) return 'technical values cannot scroll to the end';
        toggle().click();
        if (!visibleFocus()) return 'technical toggle lost visible focus on close';
        if (toggle().getAttribute('aria-expanded') !== 'false' || ordinaryEffort() !== '高' || !privateFieldsHidden()) {
            return 'technical values remain after close';
        }
        return '';
    } finally {
        if (toggle()?.getAttribute('aria-expanded') === 'true') toggle().click();
    }
}

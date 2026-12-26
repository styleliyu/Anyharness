import { state } from './store.js';
import { renderReview } from './pages/activity.js';

function checkHandoffControls(doc, key) {
    const trigger = doc.getElementById('review-handoff');
    const modal = doc.getElementById('handoff-modal');
    const card = modal.querySelector('.modal-card');
    const save = doc.getElementById('handoff-save');
    const copy = doc.getElementById('handoff-copy');
    const cancel = doc.getElementById('handoff-cancel');
    const close = doc.getElementById('handoff-close');
    const field = doc.getElementById('handoff-text');
    const previousWidth = card.style.maxWidth;
    try {
        trigger.click();
        if (doc.activeElement !== field || !field.readOnly || save.disabled || copy.disabled ||
            save.getAttribute('aria-haspopup') !== 'dialog' || doc.getElementById('handoff-titles').checked) {
            return 'handoff actions are not ready for a private preview';
        }
        card.style.maxWidth = '320px';
        const bounds = card.getBoundingClientRect();
        if (card.scrollWidth > card.clientWidth + 1 || [save, cancel, copy].some(button => {
            const rect = button.getBoundingClientRect();
            return !rect.height || rect.left < bounds.left || rect.right > bounds.right;
        })) return 'narrow handoff actions overflow the dialog';
        copy.focus();
        if (!key('Tab') || doc.activeElement !== close || !key('Tab', { shiftKey: true }) || doc.activeElement !== copy) {
            return 'handoff Tab boundary lost';
        }
        save.focus();
        if (key('Escape', { isComposing: true }) || doc.activeElement !== save || !key('Escape') ||
            doc.activeElement !== trigger || field.value || !save.disabled || !copy.disabled) {
            return 'handoff dismissal left a live save or copy action';
        }
        return '';
    } finally {
        card.style.maxWidth = previousWidth;
        if (!modal.classList.contains('hidden')) cancel.click();
    }
}

// Exercise the two projected windows before the Electron check returns to the live task.
export function checkReviewKeys(doc = document) {
    const review = doc.getElementById('ws-review');
    const canvas = review?.closest('.canvas');
    const search = doc.getElementById('review-search');
    const buttons = () => Array.from(review.querySelectorAll('button[data-review-turns]'));
    const view = state.activityReview;
    if (doc !== document || !canvas || review.hidden || !search || search.value || view?.status !== 'ready' ||
        doc.querySelector('dialog[open], .modal-backdrop:not(.hidden)')) return 'expected the active review fixture';
    const [first, second] = buttons();
    if (buttons().length !== 2 || first.dataset.reviewTurns !== view.detailId ||
        !second.closest('[data-review-row]').querySelector('.review-unavailable')) return 'expected expanded and read-only rows';
    const original = doc.activeElement;
    const originalIndex = buttons().indexOf(original);
    const scroll = [canvas.scrollLeft, canvas.scrollTop];
    const detail = { detailId: view.detailId, turnPage: view.turnPage };
    const key = (name, extra = {}) => {
        const event = new doc.defaultView.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra });
        doc.activeElement.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const visible = node => {
        const rect = node.getBoundingClientRect();
        const bounds = canvas.getBoundingClientRect();
        return rect.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    };
    try {
        search.focus({ preventScroll: true });
        if (key('Enter', { isComposing: true }) || key('Enter', { ctrlKey: true }) || key('Home') || doc.activeElement !== search) {
            return 'review interrupted search editing or text composition';
        }
        for (const [name, target] of [
            ['Enter', first], ['ArrowDown', second], ['ArrowDown', second],
            ['Home', first], ['End', second], ['ArrowUp', first], ['ArrowUp', first], ['End', second]
        ]) {
            if (!key(name) || doc.activeElement !== target || !visible(target)) return 'review focus failed on ' + name;
        }
        if (key('Enter') || key('ArrowUp', { shiftKey: true }) || key('Escape', { isComposing: true }) ||
            view.detailId !== detail.detailId || doc.activeElement !== second) return 'review overrode a native button action';
        // Untrusted key events cannot activate buttons in Chromium.
        second.click();
        if (view.detailId !== second.dataset.reviewTurns || buttons()[1] !== doc.activeElement ||
            !review.querySelector('#review-turns tbody tr')) return 'read-only review turns did not open';
        if (!key('Escape') || view.detailId || doc.activeElement !== buttons()[1] || !visible(doc.activeElement)) {
            return 'closing read-only turns did not restore the trigger';
        }
        if (!key('Escape') || doc.activeElement !== search || !visible(search)) return 'review did not return to search';
        if (state.activityReview !== view || state.workspaceView !== 'review') return 'keyboard movement left the review';
        return checkHandoffControls(doc, key);
    } catch {
        return 'review keyboard check interrupted';
    } finally {
        if (state.activityReview === view && view.status === 'ready') {
            Object.assign(view, detail);
            renderReview();
            const focus = original?.isConnected ? original : buttons()[originalIndex];
            focus?.focus({ preventScroll: true });
        }
        [canvas.scrollLeft, canvas.scrollTop] = scroll;
    }
}

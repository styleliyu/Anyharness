import type { ElectronChatSelectorMap } from './selectorSchema'

export interface ExpectedConversationTarget {
    conversationId?: string | null
    title?: string | null
}

export interface ActiveConversationSnapshot {
    conversationId: string | null
    title: string | null
    selectorMatched: string | null
}

function normalizeLabel(value: string | null | undefined): string {
    return (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function conversationMatchesTarget(
    actual: ActiveConversationSnapshot | null,
    expected: ExpectedConversationTarget
): boolean {
    if (!actual) return false
    const expectedId = expected.conversationId?.trim() || ''
    const expectedTitle = normalizeLabel(expected.title)

    if (!expectedId && !expectedTitle) {
        return false
    }

    if (expectedId && actual.conversationId) {
        return actual.conversationId.trim() === expectedId
    }

    if (expectedTitle && actual.title) {
        return normalizeLabel(actual.title) === expectedTitle
    }

    return false
}

/**
 * Browser-side script builder for strict visibility + uniqueness + interactivity assertion (RL-4).
 */
export function buildAssertUniqueVisibleScript(
    selectors: readonly string[],
    options: { requireEditable?: boolean; requireClickable?: boolean; action?: 'none' | 'focus' | 'click' } = {}
): string {
    const serializedSelectors = JSON.stringify(selectors)
    const requireEditable = Boolean(options.requireEditable)
    const requireClickable = Boolean(options.requireClickable)
    const action = options.action ?? 'none'

    return `(() => {
        const selectors = ${serializedSelectors};
        const isVisible = (el) => {
            if (!el || !(el instanceof Element)) return false;
            const style = window.getComputedStyle(el);
            if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        };
        const isInteractive = (el) => {
            const style = window.getComputedStyle(el);
            if (style.pointerEvents === 'none') return false;
            if ('disabled' in el && el.disabled) return false;
            if (el.getAttribute('aria-disabled') === 'true') return false;
            return true;
        };
        const isEditable = (el) => {
            if (el.isContentEditable) return true;
            const tag = (el.tagName || '').toLowerCase();
            if (tag === 'textarea' || tag === 'input') {
                return !el.readOnly && !el.disabled;
            }
            return el.getAttribute('role') === 'textbox' && el.getAttribute('aria-readonly') !== 'true';
        };

        for (const sel of selectors) {
            let nodes;
            try {
                nodes = Array.from(document.querySelectorAll(sel));
            } catch {
                continue;
            }
            const visible = nodes.filter(isVisible);
            if (visible.length === 0) continue;
            if (visible.length > 1) {
                return {
                    ok: false,
                    matchedSelector: sel,
                    matchCount: visible.length,
                    interactive: false,
                    editable: false,
                    reason: 'ambiguous'
                };
            }
            const target = visible[0];
            const interactive = isInteractive(target);
            const editable = isEditable(target);
            if (${requireClickable} && !interactive) {
                return { ok: false, matchedSelector: sel, matchCount: 1, interactive, editable, reason: 'not_interactive' };
            }
            if (${requireEditable} && (!interactive || !editable)) {
                return { ok: false, matchedSelector: sel, matchCount: 1, interactive, editable, reason: 'not_editable' };
            }
            if (${JSON.stringify(action)} === 'focus') {
                target.focus();
            } else if (${JSON.stringify(action)} === 'click') {
                target.click();
            }
            return { ok: true, matchedSelector: sel, matchCount: 1, interactive, editable };
        }
        return { ok: false, matchedSelector: null, matchCount: 0, interactive: false, editable: false, reason: 'not_found' };
    })()`
}

export function buildReadActiveConversationScript(
    titleSelectors: readonly string[],
    idAttr?: string
): string {
    return `(() => {
        const selectors = ${JSON.stringify(titleSelectors)};
        const idAttr = ${JSON.stringify(idAttr ?? 'data-conversation-id')};
        const urlMatch = /^\\/c\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\\/|$)/i.exec(window.location.pathname || '');
        const urlConversationId = urlMatch ? urlMatch[1] : null;
        const isVisible = (el) => {
            if (!el || !(el instanceof Element)) return false;
            const style = window.getComputedStyle(el);
            if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        };
        for (const sel of selectors) {
            let nodes;
            try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
            const visible = nodes.filter(isVisible);
            if (visible.length !== 1) continue;
            const el = visible[0];
            const idEl = el.hasAttribute(idAttr) ? el : el.closest('[' + idAttr + ']');
            const conversationId = (idEl ? idEl.getAttribute(idAttr) : null) || urlConversationId;
            const rawText = (el.textContent || '').replace(/\\s+/g, ' ').trim();
            const rawAria = (el.getAttribute('aria-label') || '').replace(/^Conversation:\\s*/i, '').replace(/\\s+/g, ' ').trim();
            const title = rawText || rawAria || null;
            return { conversationId, title, selectorMatched: sel };
        }
        if (urlConversationId) {
            const docTitle = (document.title || '').replace(/\\s*-\\s*Antigravity\\s*$/i, '').trim() || null;
            return { conversationId: urlConversationId, title: docTitle, selectorMatched: 'location.pathname' };
        }
        return null;
    })()`
}

export function buildSafeSwitchConversationScript(
    itemSelectors: readonly string[],
    expected: ExpectedConversationTarget,
    idAttr?: string
): string {
    return `(() => {
        const selectors = ${JSON.stringify(itemSelectors)};
        const expectedId = ${JSON.stringify(expected.conversationId?.trim().toLowerCase() || '')};
        const expectedTitle = ${JSON.stringify(normalizeLabel(expected.title))};
        const idAttr = ${JSON.stringify(idAttr ?? 'data-conversation-id')};
        const isVisible = (el) => {
            if (!el || !(el instanceof Element)) return false;
            const style = window.getComputedStyle(el);
            if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        };
        const matches = [];
        for (const sel of selectors) {
            let nodes;
            try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
            for (const el of nodes.filter(isVisible)) {
                const attrId = (el.getAttribute(idAttr) || '').trim().toLowerCase();
                const href = (el.getAttribute('href') || '').trim();
                const hrefMatch = /^\\/c\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\/?#]|$)/i.exec(href);
                const itemId = attrId || (hrefMatch ? hrefMatch[1].toLowerCase() : '');
                const itemText = (el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                const itemAria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                const titleMatched = Boolean(expectedTitle && (itemText === expectedTitle || itemAria === expectedTitle));
                if ((expectedId && itemId && itemId === expectedId) || titleMatched) {
                    matches.push(el);
                }
            }
            if (matches.length > 0) break;
        }
        if (matches.length !== 1) {
            return { switched: false, matchCount: matches.length };
        }
        matches[0].click();
        return { switched: true, matchCount: 1 };
    })()`
}

export function buildDomSnapshotScript(selectors: ElectronChatSelectorMap): string {
    return `(() => {
        const isVisible = (el) => {
            if (!el || !(el instanceof Element)) return false;
            const style = window.getComputedStyle(el);
            if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        };
        const findRoot = (sels) => {
            for (const sel of sels) {
                let nodes;
                try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(isVisible);
                if (visible.length > 0) return { root: visible.length === 1 ? visible[0] : null, count: visible.length };
            }
            return { root: null, count: 0 };
        };
        const extractCleanText = (node, stripAgentNoise) => {
            if (!stripAgentNoise) {
                return (node.innerText || node.textContent || '').trim();
            }
            const clone = node.cloneNode(true);
            if (clone instanceof Element) {
                const noiseSelectors = [
                    'style',
                    'script',
                    'noscript',
                    'template',
                    'svg',
                    'button',
                    '[role="button"]',
                    '[role="toolbar"]',
                    '.sr-only',
                    '[data-testid="worked-for-collapsible"]',
                    '[data-testid="tool-group-collapsible"]',
                    '[data-testid*="thinking-timer"]',
                    '[data-testid*="diff-summary"]',
                    '[data-testid*="file-changes"]',
                    '[data-testid*="review-changes"]',
                    '[aria-hidden="true"]'
                ];
                for (const nSel of noiseSelectors) {
                    try {
                        clone.querySelectorAll(nSel).forEach(el => el.remove());
                    } catch { /* ignore */ }
                }
            }
            // Semantic DOM-to-Markdown conversion so live preview preserves structure without CSS/UI leaks
            const toMarkdown = (el) => {
                if (!el) return '';
                if (el.nodeType === 3) {
                    return el.nodeValue || '';
                }
                if (el.nodeType !== 1) return '';
                const tag = el.tagName.toLowerCase();
                if (tag === 'style' || tag === 'script' || tag === 'noscript' || tag === 'template' || tag === 'svg' || tag === 'button') {
                    return '';
                }
                if (tag === 'br') return '\\n';
                if (tag === 'hr') return '\\n\\n---\\n\\n';
                if (tag === 'pre') {
                    const codeEl = el.querySelector('code');
                    const langMatch = (codeEl?.className || el.className || '').match(/language-([a-z0-9_+-]+)/i);
                    const lang = langMatch ? langMatch[1] : '';
                    const codeText = (codeEl ? codeEl.textContent : el.textContent || '').replace(/\\r\\n/g, '\\n').replace(/^\\n+|\\n+$/g, '');
                    const fence = String.fromCharCode(96, 96, 96);
                    return codeText ? '\\n\\n' + fence + lang + '\\n' + codeText + '\\n' + fence + '\\n\\n' : '';
                }
                if (tag === 'code') {
                    const inline = (el.textContent || '').replace(/\\r?\\n/g, ' ').trim();
                    const tick = String.fromCharCode(96);
                    return inline ? tick + inline + tick : '';
                }
                const children = Array.from(el.childNodes).map(toMarkdown).join('');
                if (/^h[1-6]$/.test(tag)) {
                    const level = Number(tag.slice(1));
                    const content = children.trim();
                    return content ? '\\n\\n' + '#'.repeat(level) + ' ' + content + '\\n\\n' : '';
                }
                if (tag === 'strong' || tag === 'b') {
                    const content = children.trim();
                    return content ? '**' + content + '**' : '';
                }
                if (tag === 'em' || tag === 'i') {
                    const content = children.trim();
                    return content ? '*' + content + '*' : '';
                }
                if (tag === 'a') {
                    const content = children.trim();
                    const href = el.getAttribute('href') || '';
                    if (!content) return '';
                    return href && /^https?:\\/\\//i.test(href) ? '[' + content + '](' + href + ')' : content;
                }
                if (tag === 'blockquote') {
                    const content = children.trim();
                    if (!content) return '';
                    return '\\n\\n' + content.split('\\n').map(l => '> ' + l).join('\\n') + '\\n\\n';
                }
                if (tag === 'li') {
                    const content = children.trim().replace(/\\n+/g, '\\n  ');
                    return content ? '- ' + content + '\\n' : '';
                }
                if (tag === 'ul' || tag === 'ol') {
                    return children.trim() ? '\\n\\n' + children.trim() + '\\n\\n' : '';
                }
                if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'tr') {
                    const content = children.trim();
                    return content ? '\\n\\n' + content + '\\n\\n' : '';
                }
                if (tag === 'td' || tag === 'th') {
                    return children.trim() + ' | ';
                }
                return children;
            };
            const raw = toMarkdown(clone).replace(/\\r\\n/g, '\\n');
            const lines = raw
                .split('\\n')
                .map(line => line.replace(/[ \\t]+$/g, ''))
                .filter(line => {
                    const t = line.trim();
                    if (!t) return true;
                    if (/^正在思考\\s*\\d+\\s*s$/i.test(t)) return false;
                    if (/^Thought for\\s+\\d+\\s*(?:s|sec|seconds?|m)?$/i.test(t)) return false;
                    if (/^\\d+\\s*个文件已更改/.test(t)) return false;
                    if (/^\\d+\\s+files?\\s+changed/i.test(t)) return false;
                    return true;
                });
            return lines.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
        };
        const queryTexts = (scope, sels, stripAgentNoise = false) => {
            for (const sel of sels) {
                let nodes;
                try { nodes = Array.from(scope.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(isVisible);
                if (visible.length > 0) {
                    return visible.map(n => extractCleanText(n, stripAgentNoise)).filter(Boolean);
                }
            }
            return [];
        };
        const hasVisible = (scope, sels) => {
            for (const sel of sels) {
                let nodes;
                try { nodes = Array.from(scope.querySelectorAll(sel)); } catch { continue; }
                if (nodes.some(isVisible)) return true;
            }
            return false;
        };
        const { root, count } = findRoot(${JSON.stringify(selectors.messageListRoot)});
        if (!root) {
            return { ok: false, rootMatchCount: count, assistantMessages: [], userMessages: [], thinking: false, approvalVisible: false };
        }
        return {
            ok: true,
            rootMatchCount: 1,
            assistantMessages: queryTexts(root, ${JSON.stringify(selectors.assistantMessage)}, true),
            userMessages: queryTexts(root, ${JSON.stringify(selectors.userMessage)}, false),
            thinking: hasVisible(document, ${JSON.stringify(selectors.thinkingIndicator)}),
            approvalVisible: hasVisible(document, ${JSON.stringify(selectors.approvalAllowButton)}),
        };
    })()`
}

export function buildInstallMutationObserverScript(
    selectors: ElectronChatSelectorMap,
    bindingName: string,
    throttleMs: number
): string {
    return `(() => {
        const snapshotFn = () => ${buildDomSnapshotScript(selectors)};
        const prev = window.__anyharnessCdpObserver;
        if (prev && typeof prev.disconnect === 'function') {
            prev.disconnect();
        }
        const initial = snapshotFn();
        if (!initial.ok) {
            return initial;
        }
        let timer = null;
        const emit = () => {
            timer = null;
            const snap = snapshotFn();
            if (typeof window[${JSON.stringify(bindingName)}] === 'function') {
                window[${JSON.stringify(bindingName)}](JSON.stringify(snap));
            }
        };
        const schedule = () => {
            if (timer !== null) return;
            timer = setTimeout(emit, ${throttleMs});
        };
        const findObserveRoot = (sels) => {
            for (const sel of sels) {
                let nodes;
                try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(el => {
                    if (!el || !(el instanceof Element)) return false;
                    const st = window.getComputedStyle(el);
                    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                });
                if (visible.length === 1) return visible[0];
            }
            return null;
        };
        const observeRoot = findObserveRoot(${JSON.stringify(selectors.messageListRoot)});
        if (!observeRoot) {
            return { ok: false, rootMatchCount: 0, assistantMessages: [], userMessages: [], thinking: false, approvalVisible: false };
        }
        const observers = [];
        const listObserver = new MutationObserver(schedule);
        // RL-3 / FR-2.1: Strictly scope MutationObserver to conversation-view + composerRoot (never document.body).
        listObserver.observe(observeRoot, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['disabled', 'aria-disabled', 'aria-busy', 'data-streaming', 'style', 'class']
        });
        observers.push(listObserver);
        const composerRootSelectors = ${JSON.stringify(selectors.composerRoot ?? ['[data-testid="agent-input-box"]'])};
        const composerRoot = findObserveRoot(composerRootSelectors);
        if (composerRoot && composerRoot !== observeRoot && !observeRoot.contains(composerRoot)) {
            const composerObserver = new MutationObserver(schedule);
            composerObserver.observe(composerRoot, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['disabled', 'aria-disabled', 'aria-busy', 'data-streaming', 'style', 'class']
            });
            observers.push(composerObserver);
        }
        window.__anyharnessCdpObserver = {
            disconnect: () => {
                if (timer !== null) clearTimeout(timer);
                for (const obs of observers) obs.disconnect();
            }
        };
        return initial;
    })()`
}

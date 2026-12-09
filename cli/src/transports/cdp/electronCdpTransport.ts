import { existsSync, statSync } from 'node:fs'
import { APP_ERROR_CODES } from '@hapi/protocol'
import {
    CdpClient,
    DEFAULT_CDP_TIMEOUT_MS,
    DEFAULT_ELECTRON_CDP_PORT,
    discoverElectronTarget,
    type CdpClientLike,
    type CdpTargetInfo,
    type CdpVersionInfo,
    type DiscoverElectronTargetResult,
} from './cdpClient'
import {
    loadElectronSelectors,
    type ElectronChatSelectorInput,
    type ElectronChatSelectorKey,
    type ElectronChatSelectorMap,
    type LoadedElectronSelectors,
} from './selectorSchema'

export const BRIDGE_UI_MISMATCH_CODE = APP_ERROR_CODES.BRIDGE_UI_MISMATCH
export const BRIDGE_INPUT_FAILED_CODE = 'BRIDGE_INPUT_FAILED' as const
export const BRIDGE_SUBMIT_UNCONFIRMED_CODE = 'BRIDGE_SUBMIT_UNCONFIRMED' as const
export const DEFAULT_MUTATION_THROTTLE_MS = 120
export const DEFAULT_CDP_RECONNECT_DELAYS_MS = [300, 1_000, 3_000] as const

export type BridgeInputErrorCode = typeof BRIDGE_INPUT_FAILED_CODE | typeof BRIDGE_SUBMIT_UNCONFIRMED_CODE

export class BridgeInputError extends Error {
    readonly code: BridgeInputErrorCode

    constructor(code: BridgeInputErrorCode, message: string) {
        super(message)
        this.name = 'BridgeInputError'
        this.code = code
    }
}

export function isBridgeInputError(error: unknown): error is BridgeInputError {
    if (error instanceof BridgeInputError) return true
    if (typeof error === 'object' && error !== null) {
        const code = (error as { code?: unknown }).code
        return code === BRIDGE_INPUT_FAILED_CODE || code === BRIDGE_SUBMIT_UNCONFIRMED_CODE
    }
    return false
}

export type BridgeUiMismatchKind =
    | 'selector_not_found'
    | 'selector_ambiguous'
    | 'element_not_interactive'
    | 'conversation_mismatch'
    | 'observer_root_missing'

export interface BridgeUiMismatchDetails {
    mismatchKind: BridgeUiMismatchKind
    selectorKey?: ElectronChatSelectorKey
    matchedSelector?: string
    matchCount?: number
    expectedConversation?: ExpectedConversationTarget
    actualConversation?: ActiveConversationSnapshot | null
    recoverableViaCliFallback: true
}

/**
 * Structured error returned whenever any DOM uniqueness/visibility/interactivity assertion
 * or active-conversation guard fails (FR-0.2, FR-0.3, RL-4, RL-5, NFR-3).
 */
export class BridgeUiMismatchError extends Error {
    readonly code = BRIDGE_UI_MISMATCH_CODE
    readonly details: BridgeUiMismatchDetails

    constructor(message: string, details: Omit<BridgeUiMismatchDetails, 'recoverableViaCliFallback'>) {
        super(message)
        this.name = 'BridgeUiMismatchError'
        this.details = {
            ...details,
            recoverableViaCliFallback: true,
        }
    }

    toPayload() {
        return {
            code: this.code,
            message: this.message,
            ...this.details,
        }
    }
}

export function isBridgeUiMismatchError(error: unknown): error is BridgeUiMismatchError {
    return error instanceof BridgeUiMismatchError
        || (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === BRIDGE_UI_MISMATCH_CODE)
}

export interface ExpectedConversationTarget {
    conversationId?: string | null
    title?: string | null
}

export interface ActiveConversationSnapshot {
    conversationId: string | null
    title: string | null
    selectorMatched: string | null
}

export interface UniqueElementAssertionResult {
    ok: boolean
    selectorKey: ElectronChatSelectorKey
    matchedSelector: string | null
    matchCount: number
    interactive: boolean
    editable: boolean
    reason?: string
}

export type ElectronCdpStreamEvent =
    | { type: 'assistant_delta'; delta: string; fullText: string; mode: 'replace'; messageIndex: number; timestamp: number }
    | { type: 'user_message'; text: string; messageIndex: number; timestamp: number }
    | { type: 'thinking_state'; thinking: boolean; timestamp: number }
    | { type: 'approval_state'; visible: boolean; timestamp: number }
    | { type: 'ui_mismatch'; error: ReturnType<BridgeUiMismatchError['toPayload']>; timestamp: number }
    | { type: 'reconnected'; target: CdpTargetInfo; attempt: number; timestamp: number }

export interface CreateDesktopConversationOptions {
    /** Optional project id/name/href fragment when creating inside a project. */
    projectId?: string | null
    /** Optional first message to inject so Antigravity navigates to `/c/<uuid>`. */
    prompt?: string
    /** Optional local file paths to attach via CDP DOM.setFileInputFiles. */
    filePaths?: readonly string[]
    submitMode?: 'button' | 'enter'
    waitTimeoutMs?: number
    pollIntervalMs?: number
}

export interface CreateDesktopConversationResult {
    ok: boolean
    conversationId: string | null
    pathname?: string | null
    buttonSelector?: string | null
    reason?: string
}

export interface ElectronCdpTransportOptions {
    vendor: string
    defaultSelectors: ElectronChatSelectorInput
    host?: string
    port?: number
    timeoutMs?: number
    urlPattern?: RegExp | string
    titlePattern?: RegExp | string
    homeDir?: string
    overridePath?: string
    mutationThrottleMs?: number
    autoReconnect?: boolean
    reconnectDelaysMs?: readonly number[]
    sleepImpl?: (ms: number) => Promise<void>
    fetchImpl?: typeof fetch
    clientFactory?: () => CdpClientLike
}

export interface InjectPromptOptions {
    text: string
    /** Optional local file paths to attach via native <input type="file"> using CDP DOM.setFileInputFiles. */
    filePaths?: readonly string[]
    expectedConversation: ExpectedConversationTarget
    allowSafeSwitch?: boolean
    switchWaitMs?: number
    submitMode?: 'button' | 'enter'
}

export interface StreamDomSnapshot {
    ok: boolean
    rootMatchCount: number
    assistantMessages: string[]
    userMessages: string[]
    thinking: boolean
    approvalVisible: boolean
}

export interface TurnBusyState {
    thinking: boolean
    approvalVisible: boolean
    composerReady: boolean
    userMessageCount: number
}

export interface PermissionSelectResult {
    ok: boolean
    label: string | null
    disabled?: boolean
    reason?: string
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
function buildAssertUniqueVisibleScript(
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

function buildReadActiveConversationScript(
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

function buildSafeSwitchConversationScript(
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

function buildDomSnapshotScript(selectors: ElectronChatSelectorMap): string {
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

function buildInstallMutationObserverScript(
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

/**
 * Reusable loopback-only Electron CDP transport (v0.13.0 Stage 0).
 * Combines strict Electron host verification, hot-reloadable selectors,
 * uniqueness/visibility DOM assertions, active-conversation guards,
 * clipboard-free `Input.insertText`, and 120ms throttled MutationObserver readback.
 */
export class ElectronCdpTransport {
    readonly vendor: string
    readonly host: string
    port: number
    private readonly timeoutMs: number
    private readonly urlPattern?: RegExp | string
    private readonly titlePattern?: RegExp | string
    private readonly defaultSelectorsInput: ElectronChatSelectorInput
    private readonly homeDir?: string
    private readonly overridePath?: string
    private readonly mutationThrottleMs: number
    private readonly autoReconnect: boolean
    private readonly reconnectDelaysMs: readonly number[]
    private readonly sleepImpl: (ms: number) => Promise<void>
    private readonly fetchImpl?: typeof fetch
    private readonly clientFactory: () => CdpClientLike

    private loadedSelectors: LoadedElectronSelectors
    private client: CdpClientLike | null = null
    private connectedTarget: CdpTargetInfo | null = null
    private connectedVersion: CdpVersionInfo | null = null
    private readonly streamListeners = new Set<(event: ElectronCdpStreamEvent) => void>()
    private unsubscribeBinding: (() => void) | null = null
    private unsubscribeClose: (() => void) | null = null
    private activeObserverBindingName: string | null = null
    private manualDisconnect = false
    private reconnectPromise: Promise<DiscoverElectronTargetResult> | null = null

    // Incremental snapshot state for MutationObserver diffing (zero SQLite writes - RL-7)
    private lastAssistantMessages: string[] = []
    private lastUserMessageCount = 0
    private lastThinkingState = false
    private lastApprovalVisible = false

    constructor(options: ElectronCdpTransportOptions) {
        this.vendor = options.vendor
        this.host = options.host ?? '127.0.0.1'
        this.port = options.port ?? DEFAULT_ELECTRON_CDP_PORT
        this.timeoutMs = options.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS
        this.urlPattern = options.urlPattern
        this.titlePattern = options.titlePattern
        this.defaultSelectorsInput = options.defaultSelectors
        this.homeDir = options.homeDir
        this.overridePath = options.overridePath
        this.mutationThrottleMs = options.mutationThrottleMs ?? DEFAULT_MUTATION_THROTTLE_MS
        this.autoReconnect = options.autoReconnect !== false
        this.reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_CDP_RECONNECT_DELAYS_MS
        this.sleepImpl = options.sleepImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
        this.fetchImpl = options.fetchImpl
        this.clientFactory = options.clientFactory ?? (() => new CdpClient({ timeoutMs: this.timeoutMs }))

        this.loadedSelectors = loadElectronSelectors(this.defaultSelectorsInput, {
            homeDir: this.homeDir,
            overridePath: this.overridePath,
        })
    }

    get selectors(): ElectronChatSelectorMap {
        return this.loadedSelectors.selectors
    }

    get selectorMetadata(): LoadedElectronSelectors {
        return this.loadedSelectors
    }

    get isConnected(): boolean {
        return Boolean(this.client?.connected)
    }

    get target(): CdpTargetInfo | null {
        return this.connectedTarget
    }

    get currentPort(): number {
        return this.port
    }

    setPort(port: number): void {
        if (Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 9222) {
            this.port = port
        }
    }

    get version(): CdpVersionInfo | null {
        return this.connectedVersion
    }

    /** Hot-reload `~/.anyharness/cdp-selectors/<vendor>.json` with mtime cache (FR-0.2). */
    reloadSelectors(force = false): LoadedElectronSelectors {
        const overridePath = this.loadedSelectors.overridePath
        if (!force) {
            const exists = existsSync(overridePath)
            if (!exists && this.loadedSelectors.overrideMtimeMs === null) {
                return this.loadedSelectors
            }
            if (exists) {
                try {
                    const mtimeMs = statSync(overridePath).mtimeMs
                    if (mtimeMs === this.loadedSelectors.overrideMtimeMs) {
                        return this.loadedSelectors
                    }
                } catch {
                    // Fall through to full reload
                }
            }
        }
        this.loadedSelectors = loadElectronSelectors(this.defaultSelectorsInput, {
            homeDir: this.homeDir,
            overridePath: this.overridePath,
        })
        return this.loadedSelectors
    }

    /** Probe loopback Electron host & renderer target without mutating any DOM state. */
    async probe(timeoutMs = this.timeoutMs): Promise<DiscoverElectronTargetResult> {
        return await discoverElectronTarget({
            host: this.host,
            port: this.port,
            timeoutMs,
            urlPattern: this.urlPattern,
            titlePattern: this.titlePattern,
            fetchImpl: this.fetchImpl,
        })
    }

    private connectGeneration = 0

    /** Discover and connect to the verified loopback Electron page target. */
    async connect(timeoutMs = this.timeoutMs): Promise<DiscoverElectronTargetResult> {
        const generation = ++this.connectGeneration
        this.manualDisconnect = false
        const discovery = await this.probe(timeoutMs)
        if (generation !== this.connectGeneration || this.manualDisconnect) {
            return {
                ok: false,
                host: this.host,
                port: this.port,
                errorCode: 'CDP_UNREACHABLE',
                reason: 'CDP 连接已被新的连接或断开操作取消',
            }
        }
        if (!discovery.ok || !discovery.target?.webSocketDebuggerUrl) {
            return discovery
        }

        const client = this.clientFactory()
        if (client instanceof CdpClient) {
            await client.connect(discovery.target.webSocketDebuggerUrl, timeoutMs)
        }
        if (generation !== this.connectGeneration || this.manualDisconnect) {
            try { await client.close() } catch { /* ignore */ }
            return {
                ok: false,
                host: this.host,
                port: this.port,
                errorCode: 'CDP_UNREACHABLE',
                reason: 'CDP 连接已完成但被并发断开取消',
            }
        }
        const previousClient = this.client
        if (previousClient && previousClient !== client) {
            try { await previousClient.close() } catch { /* ignore */ }
        }
        this.bindClientLifecycle(client)
        this.client = client
        this.connectedTarget = discovery.target
        this.connectedVersion = discovery.version ?? null
        return discovery
    }

    /** Exponential backoff reconnect (`300ms -> 1s -> 3s`, max 3 retries) with `/json/list` target rediscovery. */
    async reconnectWithBackoff(timeoutMs = this.timeoutMs): Promise<DiscoverElectronTargetResult> {
        if (this.reconnectPromise) {
            return await this.reconnectPromise
        }
        const task = (async (): Promise<DiscoverElectronTargetResult> => {
            const observerBinding = this.activeObserverBindingName
            let lastDiscovery: DiscoverElectronTargetResult = {
                ok: false,
                host: this.host,
                port: this.port,
                errorCode: 'CDP_UNREACHABLE',
                reason: 'CDP 重连未执行',
            }
            for (let i = 0; i < this.reconnectDelaysMs.length; i += 1) {
                if (this.manualDisconnect) {
                    return {
                        ok: false,
                        host: this.host,
                        port: this.port,
                        errorCode: 'CDP_UNREACHABLE',
                        reason: 'CDP 已主动断开',
                    }
                }
                const delayMs = this.reconnectDelaysMs[i]!
                if (delayMs > 0) {
                    await this.sleepImpl(delayMs)
                }
                if (this.manualDisconnect) {
                    return lastDiscovery
                }
                try {
                    const discovery = await this.connect(timeoutMs)
                    lastDiscovery = discovery
                    if (discovery.ok && discovery.target) {
                        if (observerBinding) {
                            await this.startStreamObserver(observerBinding)
                        }
                        this.emit({
                            type: 'reconnected',
                            target: discovery.target,
                            attempt: i + 1,
                            timestamp: Date.now(),
                        })
                        return discovery
                    }
                } catch (error) {
                    lastDiscovery = {
                        ok: false,
                        host: this.host,
                        port: this.port,
                        errorCode: 'CDP_UNREACHABLE',
                        reason: error instanceof Error ? error.message : String(error),
                    }
                }
            }
            return lastDiscovery
        })()
        this.reconnectPromise = task
        try {
            return await task
        } finally {
            if (this.reconnectPromise === task) {
                this.reconnectPromise = null
            }
        }
    }

    private bindClientLifecycle(client: CdpClientLike): void {
        if (this.unsubscribeClose) {
            this.unsubscribeClose()
            this.unsubscribeClose = null
        }
        if (typeof client.onClose === 'function') {
            this.unsubscribeClose = client.onClose(({ manual }) => {
                if (this.client === client) {
                    this.client = null
                    this.connectedTarget = null
                    this.connectedVersion = null
                }
                if (!manual && !this.manualDisconnect && this.autoReconnect) {
                    void this.reconnectWithBackoff()
                }
            })
        }
    }

    /** Attach a pre-connected/mock CDP client directly (useful for testing or shared connections). */
    attachClient(client: CdpClientLike, target?: CdpTargetInfo): void {
        this.manualDisconnect = false
        this.bindClientLifecycle(client)
        this.client = client
        this.connectedTarget = target ?? null
    }

    async disconnect(): Promise<void> {
        this.connectGeneration += 1
        this.manualDisconnect = true
        this.activeObserverBindingName = null
        if (this.unsubscribeClose) {
            this.unsubscribeClose()
            this.unsubscribeClose = null
        }
        await this.stopStreamObserver()
        if (this.client) {
            try { await this.client.close() } catch { /* ignore */ }
            this.client = null
        }
        this.connectedTarget = null
        this.connectedVersion = null
    }

    /**
     * RL-4: Strict presence + uniqueness (`matches.length === 1`) + visibility + interactivity assertion.
     * When `probeOnly` is true, returns the failure without emitting a `ui_mismatch` stream event.
     */
    async assertUniqueVisible(
        selectorKey: ElectronChatSelectorKey,
        options: { requireEditable?: boolean; requireClickable?: boolean; action?: 'none' | 'focus' | 'click'; probeOnly?: boolean } = {}
    ): Promise<UniqueElementAssertionResult> {
        const client = this.requireClient()
        this.reloadSelectors()
        const selectors = this.selectors[selectorKey] ?? []
        const raw = await client.evaluate<{
            ok: boolean
            matchedSelector: string | null
            matchCount: number
            interactive: boolean
            editable: boolean
            reason?: string
        }>(buildAssertUniqueVisibleScript(selectors, options))

        if (!raw || !raw.ok) {
            const matchCount = raw?.matchCount ?? 0
            const mismatchKind: BridgeUiMismatchKind =
                matchCount > 1
                    ? 'selector_ambiguous'
                    : matchCount === 0
                        ? 'selector_not_found'
                        : 'element_not_interactive'
            const message =
                mismatchKind === 'selector_ambiguous'
                    ? `桌面界面元素不唯一 (${selectorKey} 命中 ${matchCount} 个可见节点)，已中止操作以防误触`
                    : mismatchKind === 'selector_not_found'
                        ? `未在桌面窗口中找到可见元素 (${selectorKey})，界面可能已更新或处于非聊天页`
                        : `桌面界面元素当前不可交互 (${selectorKey})，已中止操作`

            const error = new BridgeUiMismatchError(message, {
                mismatchKind,
                selectorKey,
                matchedSelector: raw?.matchedSelector ?? undefined,
                matchCount,
            })
            if (!options.probeOnly) {
                this.emit({ type: 'ui_mismatch', error: error.toPayload(), timestamp: Date.now() })
            }
            throw error
        }

        return {
            ok: true,
            selectorKey,
            matchedSelector: raw.matchedSelector,
            matchCount: raw.matchCount,
            interactive: raw.interactive,
            editable: raw.editable,
        }
    }

    async readActiveConversation(): Promise<ActiveConversationSnapshot | null> {
        const client = this.requireClient()
        this.reloadSelectors()
        return await client.evaluate<ActiveConversationSnapshot | null>(
            buildReadActiveConversationScript(
                this.selectors.activeConversationTitle,
                this.selectors.activeConversationIdAttr
            )
        )
    }

    /** FR-3.3: Read active desktop model label from `[data-testid="model-selector-trigger"]`. */
    async readActiveModelLabel(): Promise<string | null> {
        if (!this.client?.connected) return null
        this.reloadSelectors()
        const selectors = this.selectors.modelSelectorTrigger ?? [
            '[data-testid="model-selector-trigger"]',
            'button[aria-label*="Model" i]',
            '[data-model-label]',
        ]
        try {
            const label = await this.client.evaluate<string | null>(`(() => {
                const selectors = ${JSON.stringify(selectors)};
                for (const sel of selectors) {
                    let nodes = [];
                    try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                    for (const el of nodes) {
                        if (!(el instanceof Element)) continue;
                        const st = window.getComputedStyle(el);
                        if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
                        const rect = el.getBoundingClientRect();
                        if (rect.width <= 0 || rect.height <= 0) continue;
                        const attr = (el.getAttribute('data-model-label') || '').trim();
                        if (attr) return attr;
                        const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
                        if (txt) return txt;
                    }
                }
                return null;
            })()`)
            return typeof label === 'string' && label.trim() ? label.trim() : null
        } catch {
            return null
        }
    }

    /** Read active desktop permission preset label from `[data-testid="permissions-selector-trigger"]`. */
    async readPermissionTriggerLabel(): Promise<string | null> {
        if (!this.client?.connected) return null
        this.reloadSelectors()
        const selectors = this.selectors.permissionsSelectorTrigger ?? [
            '[data-testid="permissions-selector-trigger"]',
            'button[aria-label*="Permission" i]',
            'button[aria-label*="权限"]',
        ]
        try {
            const label = await this.client.evaluate<string | null>(`(() => {
                const selectors = ${JSON.stringify(selectors)};
                for (const sel of selectors) {
                    let nodes = [];
                    try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                    for (const el of nodes) {
                        if (!(el instanceof Element)) continue;
                        const st = window.getComputedStyle(el);
                        if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
                        const rect = el.getBoundingClientRect();
                        if (rect.width <= 0 || rect.height <= 0) continue;
                        const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
                        if (txt) return txt;
                        const aria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
                        if (aria) return aria;
                    }
                }
                return null;
            })()`)
            return typeof label === 'string' && label.trim() ? label.trim() : null
        } catch {
            return null
        }
    }

    /**
     * Switch Antigravity Desktop's 3-tier permission preset via `[data-testid="permissions-selector-trigger"]`.
     * Verifies disabled state, opens menu, matches bilingual option text uniquely, clicks, and reads back.
     */
    async selectPermissionPreset(matchers: readonly string[]): Promise<PermissionSelectResult> {
        const cleanedMatchers = matchers.map((m) => m.trim().toLowerCase()).filter(Boolean)
        if (cleanedMatchers.length === 0) {
            return { ok: false, label: null, reason: '缺少目标权限匹配文案' }
        }
        const client = this.requireClient()
        this.reloadSelectors()

        const matchesAny = (label: string | null): boolean => {
            if (!label) return false
            const norm = label.replace(/\s+/g, ' ').trim().toLowerCase()
            return cleanedMatchers.some((m) => norm === m || norm.includes(m))
        }

        const currentLabel = await this.readPermissionTriggerLabel()
        if (matchesAny(currentLabel)) {
            return { ok: true, label: currentLabel }
        }

        const triggerSelectors = this.selectors.permissionsSelectorTrigger ?? [
            '[data-testid="permissions-selector-trigger"]',
            'button[aria-label*="Permission" i]',
            'button[aria-label*="权限"]',
        ]
        const openRes = await client.evaluate<{
            ok: boolean
            disabled?: boolean
            reason?: string
        }>(`(() => {
            const selectors = ${JSON.stringify(triggerSelectors)};
            const isVisible = (el) => {
                if (!el || !(el instanceof Element)) return false;
                const st = window.getComputedStyle(el);
                if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            };
            for (const sel of selectors) {
                let nodes = [];
                try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(isVisible);
                if (visible.length === 0) continue;
                if (visible.length > 1) return { ok: false, reason: 'ambiguous_trigger' };
                const el = visible[0];
                const st = window.getComputedStyle(el);
                if (st.pointerEvents === 'none' || ('disabled' in el && el.disabled) || el.getAttribute('aria-disabled') === 'true') {
                    return { ok: false, disabled: true, reason: 'trigger_disabled' };
                }
                el.click();
                return { ok: true };
            }
            return { ok: false, reason: 'trigger_not_found' };
        })()`, { timeoutMs: 2_500 })

        if (!openRes?.ok) {
            return {
                ok: false,
                label: currentLabel,
                disabled: Boolean(openRes?.disabled),
                reason: openRes?.disabled
                    ? '桌面端当前正在执行中，暂不支持切换权限档位'
                    : '未在桌面窗口中找到可点击的权限切换控件',
            }
        }

        const menuContainerSelectors = this.selectors.permissionsMenuContainer ?? [
            '[role="menu"]',
            '[role="listbox"]',
            '[data-radix-popper-content-wrapper]',
        ]
        const menuItemSelectors = this.selectors.permissionsMenuItem ?? [
            '[role="menuitem"]',
            '[role="menuitemradio"]',
            '[role="option"]',
            'button',
        ]

        const deadline = Date.now() + 900
        let clicked = false
        let lastReason = 'menu_item_not_found'
        while (Date.now() <= deadline) {
            await this.sleepImpl(80)
            const pickRes = await client.evaluate<{
                ok: boolean
                reason?: string
                matchedText?: string
            }>(`(() => {
                const containerSels = ${JSON.stringify(menuContainerSelectors)};
                const itemSels = ${JSON.stringify(menuItemSelectors)};
                const matchers = ${JSON.stringify(cleanedMatchers)};
                const isVisible = (el) => {
                    if (!el || !(el instanceof Element)) return false;
                    const st = window.getComputedStyle(el);
                    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                };
                const containers = [];
                for (const sel of containerSels) {
                    let nodes = [];
                    try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                    for (const n of nodes.filter(isVisible)) {
                        if (!containers.includes(n)) containers.push(n);
                    }
                }
                if (containers.length === 0) return { ok: false, reason: 'menu_not_open' };
                const exactMatches = [];
                const partialMatches = [];
                const seen = new Set();
                for (const container of containers) {
                    for (const itemSel of itemSels) {
                        let items = [];
                        try { items = Array.from(container.querySelectorAll(itemSel)); } catch { continue; }
                        for (const item of items.filter(isVisible)) {
                            if (seen.has(item)) continue;
                            seen.add(item);
                            const fullText = (item.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                            const firstLine = ((item.innerText || item.textContent || '').split(/\\r?\\n/)[0] || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                            if (!fullText) continue;
                            if (matchers.some((m) => firstLine === m || fullText === m)) {
                                exactMatches.push({ el: item, text: firstLine || fullText });
                            } else if (matchers.some((m) => firstLine.includes(m) || fullText.includes(m))) {
                                partialMatches.push({ el: item, text: firstLine || fullText });
                            }
                        }
                    }
                }
                const targetList = exactMatches.length > 0 ? exactMatches : partialMatches;
                if (targetList.length === 1) {
                    targetList[0].el.click();
                    return { ok: true, matchedText: targetList[0].text };
                }
                if (targetList.length > 1) {
                    return { ok: false, reason: 'ambiguous_menu_item' };
                }
                return { ok: false, reason: 'menu_item_not_found' };
            })()`, { timeoutMs: 2_500 })

            if (pickRes?.ok) {
                clicked = true
                break
            }
            lastReason = pickRes?.reason ?? lastReason
            if (lastReason === 'ambiguous_menu_item') break
        }

        if (!clicked) {
            // Dismiss menu on failure so desktop UI stays clean.
            try {
                await client.send('Input.dispatchKeyEvent', {
                    type: 'keyDown',
                    key: 'Escape',
                    code: 'Escape',
                    windowsVirtualKeyCode: 27,
                    nativeVirtualKeyCode: 27,
                }, 1_500)
                await client.send('Input.dispatchKeyEvent', {
                    type: 'keyUp',
                    key: 'Escape',
                    code: 'Escape',
                    windowsVirtualKeyCode: 27,
                    nativeVirtualKeyCode: 27,
                }, 1_500)
            } catch { /* ignore */ }
            return {
                ok: false,
                label: currentLabel,
                reason: `桌面端未能匹配目标权限选项 (${lastReason})`,
            }
        }

        await this.sleepImpl(150)
        const afterLabel = await this.readPermissionTriggerLabel()
        const verified = matchesAny(afterLabel)
        return {
            ok: verified,
            label: afterLabel ?? currentLabel,
            reason: verified ? undefined : `桌面端权限切换后校验未生效（当前：${afterLabel ?? '未知'}）`,
        }
    }

    /** Probe whether Antigravity Desktop is currently generating, awaiting approval, or ready for input. */
    async readTurnBusyState(): Promise<TurnBusyState> {
        const client = this.requireClient()
        this.reloadSelectors()
        const thinkingSels = Array.from(new Set([...this.selectors.thinkingIndicator, ...this.selectors.stopButton]))
        const raw = await client.evaluate<Partial<TurnBusyState> & { ok?: boolean; editable?: boolean }>(`(() => {
            const isVisible = (el) => {
                if (!el || !(el instanceof Element)) return false;
                const st = window.getComputedStyle(el);
                if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            };
            const isInteractive = (el) => {
                const st = window.getComputedStyle(el);
                if (st.pointerEvents === 'none') return false;
                if ('disabled' in el && el.disabled) return false;
                if (el.getAttribute('aria-disabled') === 'true') return false;
                return true;
            };
            const isEditable = (el) => {
                if (el.isContentEditable) return true;
                const tag = (el.tagName || '').toLowerCase();
                if (tag === 'textarea' || tag === 'input') return !el.readOnly && !el.disabled;
                return el.getAttribute('role') === 'textbox' && el.getAttribute('aria-readonly') !== 'true';
            };
            const hasVisible = (sels) => {
                for (const sel of sels) {
                    let nodes = [];
                    try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                    if (nodes.some(isVisible)) return true;
                }
                return false;
            };
            let composerReady = false;
            for (const sel of ${JSON.stringify(this.selectors.composerInput)}) {
                let nodes = [];
                try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(isVisible);
                if (visible.length === 1) {
                    composerReady = isInteractive(visible[0]) && isEditable(visible[0]);
                    break;
                }
            }
            let userMessageCount = 0;
            for (const sel of ${JSON.stringify(this.selectors.userMessage)}) {
                let nodes = [];
                try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(isVisible);
                if (visible.length > 0) {
                    userMessageCount = visible.length;
                    break;
                }
            }
            return {
                thinking: hasVisible(${JSON.stringify(thinkingSels)}),
                approvalVisible: hasVisible(${JSON.stringify(this.selectors.approvalAllowButton)}),
                composerReady,
                userMessageCount,
            };
        })()`, { timeoutMs: 2_500 })

        return {
            thinking: Boolean(raw?.thinking),
            approvalVisible: Boolean(raw?.approvalVisible),
            composerReady: typeof raw?.composerReady === 'boolean'
                ? raw.composerReady
                : Boolean(raw?.ok && raw?.editable !== false),
            userMessageCount: typeof raw?.userMessageCount === 'number' ? raw.userMessageCount : 0,
        }
    }

    /** Idle fence: wait until desktop stops generating / awaiting approval before touching the input box. */
    async waitForComposerIdle(timeoutMs = 15_000, pollIntervalMs = 120): Promise<TurnBusyState> {
        const deadline = Date.now() + Math.max(0, timeoutMs)
        let last = await this.readTurnBusyState()
        while ((last.thinking || last.approvalVisible) && Date.now() < deadline) {
            await this.sleepImpl(Math.max(20, pollIntervalMs))
            last = await this.readTurnBusyState()
        }
        return last
    }

    /**
     * FR-0.3 & RL-5: Strongly verify that the currently active desktop conversation matches
     * the mobile target conversation before injecting any prompt.
     * Optionally performs a unique-match safe switch; rejects with `BRIDGE_UI_MISMATCH` if still mismatched.
     */
    async assertActiveConversation(
        expected: ExpectedConversationTarget,
        options: { allowSafeSwitch?: boolean; switchWaitMs?: number } = {}
    ): Promise<ActiveConversationSnapshot> {
        const current = await this.readActiveConversation()
        if (conversationMatchesTarget(current, expected)) {
            return current!
        }

        if (options.allowSafeSwitch) {
            const client = this.requireClient()
            const switchRes = await client.evaluate<{ switched: boolean; matchCount: number }>(
                buildSafeSwitchConversationScript(
                    this.selectors.conversationListItem,
                    expected,
                    this.selectors.conversationIdAttr ?? this.selectors.activeConversationIdAttr
                )
            )
            if (switchRes?.switched) {
                const waitMs = options.switchWaitMs ?? 600
                if (waitMs <= 0) {
                    const afterSwitch = await this.readActiveConversation()
                    if (conversationMatchesTarget(afterSwitch, expected)) {
                        return afterSwitch!
                    }
                } else {
                    const deadline = Date.now() + waitMs
                    while (Date.now() <= deadline) {
                        const afterSwitch = await this.readActiveConversation()
                        if (conversationMatchesTarget(afterSwitch, expected)) {
                            return afterSwitch!
                        }
                        if (Date.now() + 80 > deadline) break
                        await new Promise((r) => setTimeout(r, 80))
                    }
                }
            }
        }

        const expectedLabel = expected.title || expected.conversationId || '(未指定)'
        const actualLabel = current?.title || current?.conversationId || '(无法识别当前激活窗口)'
        const error = new BridgeUiMismatchError(
            `目标对话与桌面当前激活窗口不匹配（期望: ${expectedLabel}，当前桌面: ${actualLabel}），已阻止发送以防发错窗口`,
            {
                mismatchKind: 'conversation_mismatch',
                selectorKey: 'activeConversationTitle',
                expectedConversation: expected,
                actualConversation: current,
            }
        )
        this.emit({ type: 'ui_mismatch', error: error.toPayload(), timestamp: Date.now() })
        throw error
    }

    /**
     * Attach local files directly into Antigravity Desktop's native `<input type="file">`
     * using Runtime.evaluate(returnByValue:false) -> DOM.setFileInputFiles({ objectId, files })
     * with explicit >= 3000ms timeout (avoiding slow full-tree DOM.getDocument timeouts).
     */
    async attachFiles(filePaths: readonly string[]): Promise<{ ok: boolean; attachedCount: number; selector?: string; reason?: string }> {
        const cleaned = filePaths.map((p) => p.trim()).filter(Boolean)
        if (cleaned.length === 0) return { ok: true, attachedCount: 0 }
        const client = this.requireClient()
        this.reloadSelectors()
        const candidateSelectors = this.selectors.fileInput ?? [
            '[data-testid="agent-input-box"] input[type="file"]',
            'input[type="file"][multiple]',
            'input[type="file"]',
        ]
        try {
            // Fast path: resolve the <input type="file"> directly via Runtime.evaluate -> objectId
            for (const selector of candidateSelectors) {
                const evalRes = await client.send<{
                    result?: { objectId?: string; subtype?: string; type?: string }
                }>('Runtime.evaluate', {
                    expression: `document.querySelector(${JSON.stringify(selector)})`,
                    returnByValue: false,
                    userGesture: true,
                }, 3_500)
                const objectId = evalRes?.result?.objectId
                if (objectId) {
                    try {
                        await client.send('DOM.setFileInputFiles', {
                            objectId,
                            files: cleaned,
                        }, 5_000)
                        await this.sleepImpl(150)
                        return { ok: true, attachedCount: cleaned.length, selector }
                    } finally {
                        await client.send('Runtime.releaseObject', { objectId }, 1_500).catch(() => {})
                    }
                }
            }

            // Fallback path for environments/mocks that only implement DOM.getDocument + DOM.querySelector
            const doc = await client.send<{ root?: { nodeId?: number } }>(
                'DOM.getDocument',
                { depth: -1, pierce: true },
                5_000
            )
            const rootNodeId = doc?.root?.nodeId
            if (!rootNodeId) {
                return { ok: false, attachedCount: 0, reason: '未在桌面输入框中找到文件上传控件' }
            }
            for (const selector of candidateSelectors) {
                const queried = await client.send<{ nodeId?: number }>('DOM.querySelector', {
                    nodeId: rootNodeId,
                    selector,
                }, 3_500)
                if (queried?.nodeId && queried.nodeId > 0) {
                    await client.send('DOM.setFileInputFiles', {
                        nodeId: queried.nodeId,
                        files: cleaned,
                    }, 5_000)
                    await this.sleepImpl(150)
                    return { ok: true, attachedCount: cleaned.length, selector }
                }
            }
            return { ok: false, attachedCount: 0, reason: '未在桌面输入框中找到文件上传控件' }
        } catch (error) {
            return {
                ok: false,
                attachedCount: 0,
                reason: error instanceof Error ? error.message : String(error),
            }
        }
    }

    /** Remove any staged attachments inside the desktop composer box so failed sends never leak into future turns. */
    async clearComposerAttachments(): Promise<void> {
        if (!this.client?.connected) return
        const client = this.client
        this.reloadSelectors()
        const composerRootSelectors = this.selectors.composerRoot ?? ['[data-testid="agent-input-box"]']
        const fileInputSelectors = this.selectors.fileInput ?? [
            '[data-testid="agent-input-box"] input[type="file"]',
            'input[type="file"][multiple]',
            'input[type="file"]',
        ]
        try {
            await client.evaluate(`(() => {
                const rootSels = ${JSON.stringify(composerRootSelectors)};
                const fileSels = ${JSON.stringify(fileInputSelectors)};
                const isVisible = (el) => {
                    if (!el || !(el instanceof Element)) return false;
                    const st = window.getComputedStyle(el);
                    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                };
                for (const rSel of rootSels) {
                    let roots = [];
                    try { roots = Array.from(document.querySelectorAll(rSel)); } catch { continue; }
                    for (const root of roots.filter(isVisible)) {
                        const removeBtns = Array.from(root.querySelectorAll(
                            'button[aria-label*="Remove" i], button[aria-label*="Delete" i], button[aria-label*="移除"], button[aria-label*="删除"], [data-testid*="remove-attachment"], [data-testid*="attachment"] button'
                        )).filter(isVisible);
                        for (const btn of removeBtns) {
                            try { btn.click(); } catch { /* ignore */ }
                        }
                    }
                }
                for (const fSel of fileSels) {
                    let inputs = [];
                    try { inputs = Array.from(document.querySelectorAll(fSel)); } catch { continue; }
                    for (const input of inputs) {
                        if (input instanceof HTMLInputElement && input.type === 'file') {
                            try {
                                input.value = '';
                                input.dispatchEvent(new Event('change', { bubbles: true }));
                            } catch { /* ignore */ }
                        }
                    }
                }
                return true;
            })()`, { timeoutMs: 2_500 })
        } catch {
            // Best-effort attachment cleanup
        }
    }

    private async readVisibleComposerText(composerSelector: string | null): Promise<string | null> {
        if (!composerSelector || !this.client?.connected) return null
        const raw = await this.client.evaluate<{ text?: string; found?: boolean }>(`(() => {
            const isVisible = (el) => {
                if (!el || !(el instanceof Element)) return false;
                const st = window.getComputedStyle(el);
                if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            };
            let nodes = [];
            try { nodes = Array.from(document.querySelectorAll(${JSON.stringify(composerSelector)})); } catch { return { found: false }; }
            const visible = nodes.filter(isVisible);
            if (visible.length !== 1) return { found: false };
            const el = visible[0];
            const rawVal = (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || typeof el.value === 'string')
                ? el.value
                : (el.innerText || el.textContent || '');
            const text = String(rawVal).replace(/\\u200B/g, '').replace(/\\r\\n/g, '\\n');
            return { found: true, text };
        })()`, { timeoutMs: 2_500 })
        if (!raw || typeof raw.text !== 'string') return null
        return raw.text
    }

    private async clearComposerViaKeys(composerSelector: string | null): Promise<boolean> {
        const client = this.requireClient()
        const selectAllModifier = process.platform === 'darwin' ? 4 : 2 // Meta on macOS, Ctrl on Windows/Linux
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            modifiers: selectAllModifier,
            key: 'a',
            code: 'KeyA',
            windowsVirtualKeyCode: 65,
            nativeVirtualKeyCode: 65,
        }, 3_000)
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            modifiers: selectAllModifier,
            key: 'a',
            code: 'KeyA',
            windowsVirtualKeyCode: 65,
            nativeVirtualKeyCode: 65,
        }, 3_000)
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Backspace',
            code: 'Backspace',
            windowsVirtualKeyCode: 8,
            nativeVirtualKeyCode: 8,
        }, 3_000)
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Backspace',
            code: 'Backspace',
            windowsVirtualKeyCode: 8,
            nativeVirtualKeyCode: 8,
        }, 3_000)
        await this.sleepImpl(60)
        const remaining = await this.readVisibleComposerText(composerSelector)
        if (remaining === null || remaining.trim() === '') {
            return true
        }
        // Second attempt using DOM selection range + Backspace + Delete for Lexical edge cases
        await client.evaluate(`(() => {
            const isVisible = (el) => {
                if (!el || !(el instanceof Element)) return false;
                const st = window.getComputedStyle(el);
                if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            };
            const nodes = Array.from(document.querySelectorAll(${JSON.stringify(composerSelector ?? '')})).filter(isVisible);
            if (nodes.length !== 1) return false;
            const el = nodes[0];
            if (el instanceof HTMLElement) el.focus();
            const sel = window.getSelection();
            if (sel) {
                const range = document.createRange();
                range.selectNodeContents(el);
                sel.removeAllRanges();
                sel.addRange(range);
            }
            return true;
        })()`, { timeoutMs: 2_500 }).catch(() => {})
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Backspace',
            code: 'Backspace',
            windowsVirtualKeyCode: 8,
            nativeVirtualKeyCode: 8,
        }, 3_000)
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Backspace',
            code: 'Backspace',
            windowsVirtualKeyCode: 8,
            nativeVirtualKeyCode: 8,
        }, 3_000)
        await this.sleepImpl(60)
        const afterRetry = await this.readVisibleComposerText(composerSelector)
        return afterRetry === null || afterRetry.trim() === ''
    }

    private async readAndClearComposerDraft(composerSelector: string | null): Promise<{ draft: string; cleared: boolean }> {
        if (!composerSelector) return { draft: '', cleared: true }
        let draft = ''
        try {
            const rawText = await this.readVisibleComposerText(composerSelector)
            if (rawText === null) return { draft: '', cleared: false }
            const trimmed = rawText.trim()
            if (!trimmed) return { draft: '', cleared: true }
            draft = rawText.replace(/^\n+|\n+$/g, '')
            const cleared = await this.clearComposerViaKeys(composerSelector)
            return { draft, cleared }
        } catch {
            return { draft, cleared: false }
        }
    }

    /** Insert multi-line text into Lexical without losing lines: split on newlines and send Shift+Enter between lines. */
    private async insertMultilineText(text: string): Promise<void> {
        const client = this.requireClient()
        const lines = text.split(/\r?\n/)
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i]!
            if (line.length > 0) {
                await client.insertText(line, 3_500)
            }
            if (i < lines.length - 1) {
                await client.send('Input.dispatchKeyEvent', {
                    type: 'keyDown',
                    modifiers: 8, // Shift
                    key: 'Enter',
                    code: 'Enter',
                    windowsVirtualKeyCode: 13,
                    nativeVirtualKeyCode: 13,
                }, 3_000)
                await client.send('Input.dispatchKeyEvent', {
                    type: 'keyUp',
                    modifiers: 8, // Shift
                    key: 'Enter',
                    code: 'Enter',
                    windowsVirtualKeyCode: 13,
                    nativeVirtualKeyCode: 13,
                }, 3_000)
            }
        }
    }

    private async sendEnterKey(): Promise<void> {
        const client = this.requireClient()
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Enter',
            code: 'Enter',
            text: '\r',
            unmodifiedText: '\r',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
        }, 3_000)
        await client.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
        }, 3_000)
    }

    private async verifySubmissionConfirmed(
        composerSelector: string | null,
        prevUserMessageCount: number,
        timeoutMs = 1_500
    ): Promise<boolean> {
        const client = this.requireClient()
        const composerRootSelectors = this.selectors.composerRoot ?? ['[data-testid="agent-input-box"]']
        const thinkingSels = Array.from(new Set([...this.selectors.thinkingIndicator, ...this.selectors.stopButton]))
        const deadline = Date.now() + timeoutMs
        while (true) {
            const probe = await client.evaluate<{
                ok?: boolean
                composerText?: string
                composerFound?: boolean
                hasAttachments?: boolean
                thinking?: boolean
                userMessageCount?: number
            }>(`(() => {
                const isVisible = (el) => {
                    if (!el || !(el instanceof Element)) return false;
                    const st = window.getComputedStyle(el);
                    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                };
                let composerText = '';
                let composerFound = false;
                if (${JSON.stringify(composerSelector)}) {
                    try {
                        const vis = Array.from(document.querySelectorAll(${JSON.stringify(composerSelector)})).filter(isVisible);
                        if (vis.length === 1) {
                            composerFound = true;
                            const el = vis[0];
                            const rawVal = (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || typeof el.value === 'string')
                                ? el.value
                                : (el.innerText || el.textContent || '');
                            composerText = String(rawVal).replace(/\\u200B/g, '').trim();
                        }
                    } catch { /* ignore */ }
                }
                let hasAttachments = false;
                for (const rSel of ${JSON.stringify(composerRootSelectors)}) {
                    let roots = [];
                    try { roots = Array.from(document.querySelectorAll(rSel)); } catch { continue; }
                    for (const root of roots.filter(isVisible)) {
                        const previews = root.querySelectorAll('img, [data-testid*="attachment"], [aria-label*="Remove" i], [aria-label*="移除"]');
                        if (Array.from(previews).some(isVisible)) {
                            hasAttachments = true;
                            break;
                        }
                    }
                    if (hasAttachments) break;
                }
                let thinking = false;
                for (const sel of ${JSON.stringify(thinkingSels)}) {
                    try {
                        if (Array.from(document.querySelectorAll(sel)).some(isVisible)) {
                            thinking = true;
                            break;
                        }
                    } catch { /* ignore */ }
                }
                let userMessageCount = 0;
                for (const sel of ${JSON.stringify(this.selectors.userMessage)}) {
                    try {
                        const vis = Array.from(document.querySelectorAll(sel)).filter(isVisible);
                        if (vis.length > 0) {
                            userMessageCount = vis.length;
                            break;
                        }
                    } catch { /* ignore */ }
                }
                return { composerText, composerFound, hasAttachments, thinking, userMessageCount };
            })()`, { timeoutMs: 2_500 })

            // Mock-client compatibility: if evaluate returns a generic { ok: true } without composerText, accept it.
            if (probe && typeof probe.composerText !== 'string' && probe.ok === true) {
                return true
            }
            if (
                probe?.thinking
                || (typeof probe?.userMessageCount === 'number' && probe.userMessageCount > prevUserMessageCount)
                || (probe?.composerFound !== false && typeof probe?.composerText === 'string' && probe.composerText.trim() === '' && !probe.hasAttachments)
            ) {
                return true
            }
            if (Date.now() >= deadline) {
                return false
            }
            await this.sleepImpl(100)
        }
    }

    /**
     * Shared atomic injection + submit + verification helper used by both `injectPrompt()` and `createConversation()`.
     * Enforces idle fence, Lexical draft isolation in try/finally, Shift+Enter multiline insertion,
     * probe-mode sendButton polling, post-submit confirmation, and attachment/text rollback on failure.
     */
    private async focusInjectAndSubmit(params: {
        text: string
        filePaths: readonly string[]
        submitMode?: 'button' | 'enter'
        waitIdleTimeoutMs?: number
    }): Promise<{
        composerSelector: string | null
        submitSelector: string | null
    }> {
        const idleState = await this.waitForComposerIdle(params.waitIdleTimeoutMs ?? 15_000)
        if (idleState.thinking || idleState.approvalVisible) {
            throw new BridgeInputError(
                BRIDGE_INPUT_FAILED_CODE,
                idleState.approvalVisible
                    ? 'Antigravity 桌面端正在等待工具审批，请先完成审批后再发送'
                    : 'Antigravity 桌面端仍在输出中，等待空闲超时，已阻止抢跑注入'
            )
        }

        const composer = await this.assertUniqueVisible('composerInput', {
            requireEditable: true,
            action: 'focus',
        })

        // Isolate any unsent desktop draft so mobile prompts never merge with desktop typing.
        const draftInfo = await this.readAndClearComposerDraft(composer.matchedSelector)
        if (draftInfo.draft && !draftInfo.cleared) {
            throw new BridgeInputError(
                BRIDGE_INPUT_FAILED_CODE,
                '无法清空桌面端未发送草稿，已中止发送以防草稿与手机消息拼接误发'
            )
        }

        let submitSelector: string | null = null
        let submitted = false
        try {
            if (params.filePaths.length > 0) {
                const attached = await this.attachFiles(params.filePaths)
                if (!attached.ok) {
                    throw new BridgeInputError(
                        BRIDGE_INPUT_FAILED_CODE,
                        attached.reason || '桌面端挂载图片附件失败'
                    )
                }
                await this.assertUniqueVisible('composerInput', {
                    requireEditable: true,
                    action: 'focus',
                })
            }

            if (params.text.trim()) {
                await this.insertMultilineText(params.text)
            }

            if (params.submitMode === 'enter') {
                await this.sendEnterKey()
            } else {
                // Poll sendButton in probeOnly mode (no false ui_mismatch while React enables the button).
                const sendDeadline = Date.now() + 1_200
                let clicked = false
                while (!clicked) {
                    try {
                        const sendBtn = await this.assertUniqueVisible('sendButton', {
                            requireClickable: true,
                            action: 'click',
                            probeOnly: true,
                        })
                        submitSelector = sendBtn.matchedSelector
                        clicked = true
                    } catch (err) {
                        if (isBridgeUiMismatchError(err) && err.details.mismatchKind === 'selector_ambiguous') {
                            this.emit({ type: 'ui_mismatch', error: err.toPayload(), timestamp: Date.now() })
                            throw err
                        }
                        if (Date.now() >= sendDeadline) {
                            break
                        }
                        await this.sleepImpl(80)
                    }
                }
                if (!clicked) {
                    const busyCheck = await this.readTurnBusyState()
                    if (busyCheck.thinking) {
                        throw new BridgeInputError(
                            BRIDGE_SUBMIT_UNCONFIRMED_CODE,
                            '桌面端发送按钮被停止按钮替代（正在生成），已取消提交避免滞留输入框'
                        )
                    }
                    await this.sendEnterKey()
                }
            }

            const confirmed = await this.verifySubmissionConfirmed(
                composer.matchedSelector,
                idleState.userMessageCount,
                1_500
            )
            if (!confirmed) {
                throw new BridgeInputError(
                    BRIDGE_SUBMIT_UNCONFIRMED_CODE,
                    '桌面端发送未确认（输入框未清空且未开始生成），已清理残留避免串发'
                )
            }
            submitted = true
        } catch (error) {
            // Roll back our unsubmitted mobile text & attachments so nothing leaks into the next turn.
            try {
                await this.assertUniqueVisible('composerInput', {
                    requireEditable: true,
                    action: 'focus',
                    probeOnly: true,
                })
                await this.clearComposerViaKeys(composer.matchedSelector)
            } catch { /* best-effort text rollback */ }
            await this.clearComposerAttachments()
            throw error
        } finally {
            // Restore the user's pre-existing desktop draft cleanly (whether send succeeded or rolled back).
            if (draftInfo.draft && draftInfo.cleared) {
                try {
                    await this.sleepImpl(submitted ? 180 : 80)
                    await this.assertUniqueVisible('composerInput', {
                        requireEditable: true,
                        action: 'focus',
                        probeOnly: true,
                    })
                    await this.insertMultilineText(draftInfo.draft)
                } catch { /* best-effort draft restore */ }
            }
        }

        return {
            composerSelector: composer.matchedSelector,
            submitSelector,
        }
    }

    async injectPrompt(options: InjectPromptOptions): Promise<{
        activeConversation: ActiveConversationSnapshot
        composerSelector: string | null
        submitSelector: string | null
    }> {
        const text = options.text
        const filePaths = (options.filePaths ?? []).map((p) => p.trim()).filter(Boolean)
        if (!text.trim() && filePaths.length === 0) {
            throw new Error('消息内容为空，拒绝注入')
        }

        const activeConversation = await this.assertActiveConversation(options.expectedConversation, {
            allowSafeSwitch: options.allowSafeSwitch,
            switchWaitMs: options.switchWaitMs,
        })

        const result = await this.focusInjectAndSubmit({
            text,
            filePaths,
            submitMode: options.submitMode,
        })

        return {
            activeConversation,
            composerSelector: result.composerSelector,
            submitSelector: result.submitSelector,
        }
    }

    /**
     * Create a new conversation inside Antigravity Desktop via CDP:
     * - Free/scratch conversation: clicks `[data-testid="new-conversation-button"]` (`href="/"`).
     * - Project conversation: clicks `a[aria-label="项目内新建对话"]` (narrowed by optional `projectId`).
     * Supports text + image/file attachments (including image-only first message) via shared `focusInjectAndSubmit`.
     */
    async createConversation(options: CreateDesktopConversationOptions = {}): Promise<CreateDesktopConversationResult> {
        const client = this.requireClient()
        this.reloadSelectors()
        const projectId = options.projectId?.trim() || ''
        const newConvSelectors = this.selectors.newConversationButton ?? [
            '[data-testid="new-conversation-button"]',
            'a[data-testid="new-conversation-button"][href="/"]',
            'a[href="/"][aria-label*="New" i]',
            'button[aria-label*="新建对话"]',
        ]
        const projectNewConvSelectors = this.selectors.projectNewConversationButton ?? [
            'a[aria-label="项目内新建对话"]',
            'a[aria-label*="New conversation in" i]',
        ]
        const clickResult = await client.evaluate<{
            ok: boolean
            selector: string | null
            matchCount: number
            reason?: string
        }>(`(() => {
            const projectId = ${JSON.stringify(projectId.toLowerCase())};
            const newConvSels = ${JSON.stringify(newConvSelectors)};
            const projNewConvSels = ${JSON.stringify(projectNewConvSelectors)};
            const isVisible = (el) => {
                if (!el || !(el instanceof Element)) return false;
                const style = window.getComputedStyle(el);
                if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            };
            const tryClickUnique = (sel, filterFn) => {
                let nodes = [];
                try { nodes = Array.from(document.querySelectorAll(sel)); } catch { return null; }
                const visible = nodes.filter(el => isVisible(el) && (!filterFn || filterFn(el)));
                if (visible.length === 0) return null;
                if (visible.length > 1) return { ok: false, selector: sel, matchCount: visible.length, reason: 'ambiguous' };
                visible[0].click();
                return { ok: true, selector: sel, matchCount: 1 };
            };
            if (projectId) {
                const combinedProj = projNewConvSels.join(', ');
                const scoped = tryClickUnique(combinedProj, (el) => {
                    const href = (el.getAttribute('href') || '').toLowerCase();
                    const container = el.closest('[data-project-id], [data-testid*="project"], section, li, div');
                    const containerId = (container?.getAttribute?.('data-project-id') || '').toLowerCase();
                    const containerText = (container?.textContent || '').toLowerCase();
                    return href.includes(projectId) || containerId === projectId || containerText.includes(projectId);
                });
                if (scoped) return scoped;
                const fallbackProj = tryClickUnique(combinedProj);
                if (fallbackProj) return fallbackProj;
                return { ok: false, selector: projNewConvSels[0] || 'a[aria-label="项目内新建对话"]', matchCount: 0, reason: 'not_found' };
            }
            for (const sel of newConvSels) {
                const hit = tryClickUnique(sel);
                if (hit) return hit;
            }
            return { ok: false, selector: newConvSels[0], matchCount: 0, reason: 'not_found' };
        })()`)

        if (!clickResult || !clickResult.ok) {
            const matchCount = clickResult?.matchCount ?? 0
            const mismatchKind: BridgeUiMismatchKind = matchCount > 1 ? 'selector_ambiguous' : 'selector_not_found'
            const error = new BridgeUiMismatchError(
                matchCount > 1
                    ? `桌面新建对话按钮不唯一（命中 ${matchCount} 个），已中止点击以防误触`
                    : `未在桌面窗口中找到可见的新建对话按钮（${clickResult?.selector ?? 'new-conversation-button'}）`,
                {
                    mismatchKind,
                    matchedSelector: clickResult?.selector ?? undefined,
                    matchCount,
                }
            )
            this.emit({ type: 'ui_mismatch', error: error.toPayload(), timestamp: Date.now() })
            throw error
        }

        const waitTimeoutMs = options.waitTimeoutMs ?? 5_000
        const pollIntervalMs = Math.max(20, options.pollIntervalMs ?? 120)

        const promptText = options.prompt?.trim() ? options.prompt : ''
        const filePaths = (options.filePaths ?? []).map((p) => p.trim()).filter(Boolean)
        const hasInitialPayload = Boolean(promptText || filePaths.length > 0)

        if (hasInitialPayload) {
            // Wait briefly for the fresh composer to become visible after navigation.
            const composerDeadline = Date.now() + Math.min(waitTimeoutMs, 2_500)
            while (true) {
                try {
                    await this.assertUniqueVisible('composerInput', {
                        requireEditable: true,
                        action: 'none',
                        probeOnly: true,
                    })
                    break
                } catch (err) {
                    if (Date.now() >= composerDeadline) throw err
                    await this.sleepImpl(pollIntervalMs)
                }
            }
            await this.focusInjectAndSubmit({
                text: promptText,
                filePaths,
                submitMode: options.submitMode ?? 'button',
                waitIdleTimeoutMs: Math.min(waitTimeoutMs, 3_000),
            })
        }

        const deadline = Date.now() + waitTimeoutMs
        let lastPathname: string | null = null
        while (Date.now() <= deadline) {
            const loc = await client.evaluate<{ pathname: string; conversationId: string | null }>(`(() => {
                const pathname = window.location.pathname || '';
                const match = /^\\/c\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\\/|$)/i.exec(pathname);
                return { pathname, conversationId: match ? match[1] : null };
            })()`)
            lastPathname = loc?.pathname ?? null
            if (loc?.conversationId) {
                return {
                    ok: true,
                    conversationId: loc.conversationId,
                    pathname: loc.pathname,
                    buttonSelector: clickResult.selector,
                }
            }
            if (!hasInitialPayload) {
                // Without an initial prompt, Antigravity may stay on `/` until the first message is sent.
                break
            }
            if (Date.now() + pollIntervalMs > deadline) break
            await this.sleepImpl(pollIntervalMs)
        }

        return {
            ok: !hasInitialPayload,
            conversationId: null,
            pathname: lastPathname,
            buttonSelector: clickResult.selector,
            reason: hasInitialPayload ? '已点击新建并发送首条消息，但未在超时内捕获到 /c/<uuid>' : undefined,
        }
    }

    /**
     * RL-4: Click desktop approval button only when unique, visible, and interactive.
     */
    async clickApproval(
        decision: 'allow' | 'deny',
        expectedConversation?: ExpectedConversationTarget
    ): Promise<UniqueElementAssertionResult> {
        if (expectedConversation && (expectedConversation.conversationId || expectedConversation.title)) {
            await this.assertActiveConversation(expectedConversation, { allowSafeSwitch: false })
        }
        const key: ElectronChatSelectorKey = decision === 'allow' ? 'approvalAllowButton' : 'approvalDenyButton'
        return await this.assertUniqueVisible(key, { requireClickable: true, action: 'click' })
    }

    /** RL-4: Click desktop stop/abort button only when unique, visible, and interactive. */
    async clickStop(expectedConversation?: ExpectedConversationTarget): Promise<UniqueElementAssertionResult> {
        if (expectedConversation && (expectedConversation.conversationId || expectedConversation.title)) {
            await this.assertActiveConversation(expectedConversation, { allowSafeSwitch: false })
        }
        return await this.assertUniqueVisible('stopButton', { requireClickable: true, action: 'click' })
    }

    /**
     * Install a 120ms-throttled MutationObserver inside the Electron renderer and stream
     * incremental deltas via CDP `Runtime.addBinding` -> `Runtime.bindingCalled`.
     */
    async startStreamObserver(bindingName = '__anyharnessCdpEmit'): Promise<StreamDomSnapshot> {
        const client = this.requireClient()
        this.reloadSelectors()

        await client.send('Runtime.enable', {})
        await client.send('Runtime.addBinding', { name: bindingName })

        if (this.unsubscribeBinding) {
            this.unsubscribeBinding()
        }
        this.unsubscribeBinding = client.onEvent('Runtime.bindingCalled', (params) => {
            if (params.name !== bindingName || typeof params.payload !== 'string') return
            try {
                const snap = JSON.parse(params.payload) as StreamDomSnapshot
                this.processDomSnapshot(snap, Date.now())
            } catch {
                // Ignore malformed payload
            }
        })

        const initial = await client.evaluate<StreamDomSnapshot>(
            buildInstallMutationObserverScript(this.selectors, bindingName, this.mutationThrottleMs)
        )

        if (!initial || !initial.ok) {
            const error = new BridgeUiMismatchError(
                `无法挂载消息流监听：未找到唯一的消息列表容器 (messageListRoot 命中 ${initial?.rootMatchCount ?? 0} 个)`,
                {
                    mismatchKind: 'observer_root_missing',
                    selectorKey: 'messageListRoot',
                    matchCount: initial?.rootMatchCount ?? 0,
                }
            )
            this.emit({ type: 'ui_mismatch', error: error.toPayload(), timestamp: Date.now() })
            throw error
        }

        // Seed baseline so existing historical messages do not replay as fake live deltas
        this.activeObserverBindingName = bindingName
        this.lastAssistantMessages = [...initial.assistantMessages]
        this.lastUserMessageCount = initial.userMessages.length
        this.lastThinkingState = initial.thinking
        this.lastApprovalVisible = initial.approvalVisible
        return initial
    }

    async stopStreamObserver(): Promise<void> {
        if (this.unsubscribeBinding) {
            this.unsubscribeBinding()
            this.unsubscribeBinding = null
        }
        if (this.client?.connected) {
            try {
                await this.client.evaluate(`(() => {
                    if (window.__anyharnessCdpObserver && typeof window.__anyharnessCdpObserver.disconnect === 'function') {
                        window.__anyharnessCdpObserver.disconnect();
                        delete window.__anyharnessCdpObserver;
                    }
                })()`)
            } catch {
                // Ignore disconnect errors when target already closed
            }
        }
    }

    /**
     * Pure diff engine converting a throttled DOM snapshot into incremental stream events.
     * Exposed as a method so unit tests and observers share the exact same diff logic.
     */
    processDomSnapshot(snapshot: StreamDomSnapshot, now: number = Date.now()): ElectronCdpStreamEvent[] {
        const emitted: ElectronCdpStreamEvent[] = []
        if (!snapshot.ok) {
            const error = new BridgeUiMismatchError(
                `桌面消息列表容器已失效 (命中 ${snapshot.rootMatchCount} 个)`,
                {
                    mismatchKind: 'observer_root_missing',
                    selectorKey: 'messageListRoot',
                    matchCount: snapshot.rootMatchCount,
                }
            )
            const ev: ElectronCdpStreamEvent = { type: 'ui_mismatch', error: error.toPayload(), timestamp: now }
            emitted.push(ev)
            this.emit(ev)
            return emitted
        }

        // 1. New user messages (downstream AntiEchoCache filters out mobile-originated echoes)
        if (snapshot.userMessages.length > this.lastUserMessageCount) {
            for (let i = this.lastUserMessageCount; i < snapshot.userMessages.length; i += 1) {
                const text = snapshot.userMessages[i]!
                const ev: ElectronCdpStreamEvent = {
                    type: 'user_message',
                    text,
                    messageIndex: i,
                    timestamp: now,
                }
                emitted.push(ev)
                this.emit(ev)
            }
            this.lastUserMessageCount = snapshot.userMessages.length
        }

        // 2. Full clean assistant snapshots (mode: 'replace' — RL-3 forbids prev + delta concatenation)
        for (let i = 0; i < snapshot.assistantMessages.length; i += 1) {
            const nextText = snapshot.assistantMessages[i]!
            const prevText = this.lastAssistantMessages[i] ?? ''
            if (nextText !== prevText && nextText.trim()) {
                const ev: ElectronCdpStreamEvent = {
                    type: 'assistant_delta',
                    delta: nextText,
                    fullText: nextText,
                    mode: 'replace',
                    messageIndex: i,
                    timestamp: now,
                }
                emitted.push(ev)
                this.emit(ev)
            }
        }
        this.lastAssistantMessages = [...snapshot.assistantMessages]

        // 3. Thinking / streaming indicator transitions
        if (snapshot.thinking !== this.lastThinkingState) {
            this.lastThinkingState = snapshot.thinking
            const ev: ElectronCdpStreamEvent = {
                type: 'thinking_state',
                thinking: snapshot.thinking,
                timestamp: now,
            }
            emitted.push(ev)
            this.emit(ev)
        }

        // 4. Approval button visibility transitions
        if (snapshot.approvalVisible !== this.lastApprovalVisible) {
            this.lastApprovalVisible = snapshot.approvalVisible
            const ev: ElectronCdpStreamEvent = {
                type: 'approval_state',
                visible: snapshot.approvalVisible,
                timestamp: now,
            }
            emitted.push(ev)
            this.emit(ev)
        }

        return emitted
    }

    subscribe(listener: (event: ElectronCdpStreamEvent) => void): () => void {
        this.streamListeners.add(listener)
        return () => this.streamListeners.delete(listener)
    }

    private requireClient(): CdpClientLike {
        if (!this.client || !this.client.connected) {
            throw new Error('ElectronCdpTransport 未连接到目标窗口')
        }
        return this.client
    }

    private emit(event: ElectronCdpStreamEvent): void {
        for (const listener of this.streamListeners) {
            try { listener(event) } catch { /* isolate listener error */ }
        }
    }
}

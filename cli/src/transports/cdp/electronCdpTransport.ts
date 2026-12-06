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

export const BRIDGE_UI_MISMATCH_CODE = 'BRIDGE_UI_MISMATCH' as const
export const DEFAULT_MUTATION_THROTTLE_MS = 120
export const DEFAULT_CDP_RECONNECT_DELAYS_MS = [300, 1_000, 3_000] as const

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
            if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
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
            if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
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
            if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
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
                    if (!st || st.display === 'none' || st.visibility === 'hidden') return false;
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
        const observer = new MutationObserver(schedule);
        // RL-3 / FR-2.1: Strictly scope MutationObserver to [data-testid="conversation-view"] (never document.body).
        observer.observe(observeRoot, { childList: true, subtree: true, characterData: true });
        window.__anyharnessCdpObserver = {
            disconnect: () => {
                if (timer !== null) clearTimeout(timer);
                observer.disconnect();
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

    /** Hot-reload `~/.anyharness/cdp-selectors/<vendor>.json` without recompiling (FR-0.2). */
    reloadSelectors(): LoadedElectronSelectors {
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

    /** Discover and connect to the verified loopback Electron page target. */
    async connect(timeoutMs = this.timeoutMs): Promise<DiscoverElectronTargetResult> {
        this.manualDisconnect = false
        const discovery = await this.probe(timeoutMs)
        if (!discovery.ok || !discovery.target?.webSocketDebuggerUrl) {
            return discovery
        }

        const client = this.clientFactory()
        if (client instanceof CdpClient) {
            await client.connect(discovery.target.webSocketDebuggerUrl, timeoutMs)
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
                            try {
                                await this.startStreamObserver(observerBinding)
                            } catch {
                                // Best-effort re-mount; caller can still interact on reconnect.
                            }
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
        this.manualDisconnect = true
        this.activeObserverBindingName = null
        if (this.unsubscribeClose) {
            this.unsubscribeClose()
            this.unsubscribeClose = null
        }
        await this.stopStreamObserver()
        if (this.client) {
            this.client.close()
            this.client = null
        }
        this.connectedTarget = null
        this.connectedVersion = null
    }

    /**
     * RL-4: Strict presence + uniqueness (`matches.length === 1`) + visibility + interactivity assertion.
     * Immediately aborts with `BRIDGE_UI_MISMATCH` on 0 matches, >1 matches, or non-interactive elements.
     */
    async assertUniqueVisible(
        selectorKey: ElectronChatSelectorKey,
        options: { requireEditable?: boolean; requireClickable?: boolean; action?: 'none' | 'focus' | 'click' } = {}
    ): Promise<UniqueElementAssertionResult> {
        const client = this.requireClient()
        this.reloadSelectors()
        const selectors = this.selectors[selectorKey]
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
            this.emit({ type: 'ui_mismatch', error: error.toPayload(), timestamp: Date.now() })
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
        try {
            const label = await this.client.evaluate<string | null>(`(() => {
                const selectors = [
                    '[data-testid="model-selector-trigger"]',
                    'button[aria-label*="Model" i]',
                    '[data-model-label]'
                ];
                for (const sel of selectors) {
                    let nodes = [];
                    try { nodes = Array.from(document.querySelectorAll(sel)); } catch { continue; }
                    for (const el of nodes) {
                        if (!(el instanceof Element)) continue;
                        const st = window.getComputedStyle(el);
                        if (!st || st.display === 'none' || st.visibility === 'hidden') continue;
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
     * End-to-end safe prompt injection:
     * 1. Assert active conversation matches target (RL-5).
     * 2. Assert unique visible & editable composerInput and focus it (RL-4).
     * 3. Inject text strictly via CDP `Input.insertText` — zero clipboard touch (RL-7).
     * 4. Assert unique visible & clickable sendButton and click it (or send Enter key).
     */
    /**
     * Attach local files directly into Antigravity Desktop's native `<input type="file">`
     * using CDP `DOM.setFileInputFiles` so images are sent as true attachments rather than `@path` text.
     */
    async attachFiles(filePaths: readonly string[]): Promise<{ ok: boolean; attachedCount: number; selector?: string; reason?: string }> {
        const cleaned = filePaths.map((p) => p.trim()).filter(Boolean)
        if (cleaned.length === 0) return { ok: true, attachedCount: 0 }
        const client = this.requireClient()
        try {
            const doc = await client.send<{ root?: { nodeId?: number } }>('DOM.getDocument', { depth: -1, pierce: true })
            const rootNodeId = doc?.root?.nodeId
            if (!rootNodeId) {
                return { ok: false, attachedCount: 0, reason: 'CDP DOM root unavailable' }
            }
            const candidateSelectors = [
                '[data-testid="agent-input-box"] input[type="file"]',
                'input[type="file"][multiple]',
                'input[type="file"]',
            ]
            for (const selector of candidateSelectors) {
                const queried = await client.send<{ nodeId?: number }>('DOM.querySelector', {
                    nodeId: rootNodeId,
                    selector,
                })
                if (queried?.nodeId && queried.nodeId > 0) {
                    await client.send('DOM.setFileInputFiles', {
                        nodeId: queried.nodeId,
                        files: cleaned,
                    })
                    // Trigger React/Lexical change listener if needed
                    await this.sleepImpl(120)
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

    private async readAndClearComposerDraft(composerSelector: string | null): Promise<string> {
        if (!composerSelector) return ''
        const client = this.requireClient()
        try {
            const draft = await client.evaluate<string>(`(() => {
                const el = document.querySelector(${JSON.stringify(composerSelector)});
                if (!el) return '';
                const text = (el.innerText || el.textContent || '').replace(/\\u200B/g, '').trim();
                if (!text) return '';
                if (el instanceof HTMLElement) el.focus();
                try {
                    const sel = window.getSelection();
                    if (sel) {
                        const range = document.createRange();
                        range.selectNodeContents(el);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                    document.execCommand('delete', false);
                } catch { /* fallback below */ }
                return text;
            })()`)
            return typeof draft === 'string' ? draft : ''
        } catch {
            return ''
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

        const composer = await this.assertUniqueVisible('composerInput', {
            requireEditable: true,
            action: 'focus',
        })

        const client = this.requireClient()
        // Isolate any unsent desktop draft so mobile prompts never merge with desktop typing.
        const savedDesktopDraft = await this.readAndClearComposerDraft(composer.matchedSelector)

        if (filePaths.length > 0) {
            const attached = await this.attachFiles(filePaths)
            if (!attached.ok) {
                throw new Error(attached.reason || '桌面端挂载图片附件失败')
            }
            // Re-focus composer after file attachment updates React state.
            await this.assertUniqueVisible('composerInput', {
                requireEditable: true,
                action: 'focus',
            })
        }

        if (text.trim()) {
            await client.insertText(text)
        }

        let submitSelector: string | null = null
        const sendViaEnter = async () => {
            await client.send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'Enter',
                code: 'Enter',
                text: '\r',
                unmodifiedText: '\r',
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
            })
            await client.send('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: 'Enter',
                code: 'Enter',
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
            })
        }

        if (options.submitMode === 'enter') {
            await sendViaEnter()
        } else {
            try {
                const sendBtn = await this.assertUniqueVisible('sendButton', {
                    requireClickable: true,
                    action: 'click',
                })
                submitSelector = sendBtn.matchedSelector
            } catch (err) {
                // If button wasn't found after text/attachment insert, fall back to Enter only when
                // the failure was not an ambiguity safety refusal.
                if (isBridgeUiMismatchError(err) && err.details.mismatchKind === 'selector_ambiguous') {
                    throw err
                }
                await sendViaEnter()
            }
        }

        // Restore any desktop draft that existed prior to mobile prompt injection.
        if (savedDesktopDraft) {
            try {
                await this.sleepImpl(120)
                await this.assertUniqueVisible('composerInput', { requireEditable: true, action: 'focus' })
                await client.insertText(savedDesktopDraft)
            } catch { /* best-effort draft restore */ }
        }

        return {
            activeConversation,
            composerSelector: composer.matchedSelector,
            submitSelector,
        }
    }

    /**
     * Create a new conversation inside Antigravity Desktop via CDP:
     * - Free/scratch conversation: clicks `[data-testid="new-conversation-button"]` (`href="/"`).
     * - Project conversation: clicks `a[aria-label="项目内新建对话"]` (narrowed by optional `projectId`).
     * Optionally injects the initial prompt via `Input.insertText` and polls `window.location.pathname`
     * to extract `/c/<uuid>`.
     */
    async createConversation(options: CreateDesktopConversationOptions = {}): Promise<CreateDesktopConversationResult> {
        const client = this.requireClient()
        this.reloadSelectors()
        const projectId = options.projectId?.trim() || ''
        const clickResult = await client.evaluate<{
            ok: boolean
            selector: string | null
            matchCount: number
            reason?: string
        }>(`(() => {
            const projectId = ${JSON.stringify(projectId.toLowerCase())};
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
                const scoped = tryClickUnique('a[aria-label="项目内新建对话"], a[aria-label*="New conversation in" i]', (el) => {
                    const href = (el.getAttribute('href') || '').toLowerCase();
                    const container = el.closest('[data-project-id], [data-testid*="project"], section, li, div');
                    const containerId = (container?.getAttribute?.('data-project-id') || '').toLowerCase();
                    const containerText = (container?.textContent || '').toLowerCase();
                    return href.includes(projectId) || containerId === projectId || containerText.includes(projectId);
                });
                if (scoped) return scoped;
                const fallbackProj = tryClickUnique('a[aria-label="项目内新建对话"], a[aria-label*="New conversation in" i]');
                if (fallbackProj) return fallbackProj;
                return { ok: false, selector: 'a[aria-label="项目内新建对话"]', matchCount: 0, reason: 'not_found' };
            }
            const selectors = [
                '[data-testid="new-conversation-button"]',
                'a[data-testid="new-conversation-button"][href="/"]',
                'a[href="/"][aria-label*="New" i]',
                'button[aria-label*="新建对话"]'
            ];
            for (const sel of selectors) {
                const hit = tryClickUnique(sel);
                if (hit) return hit;
            }
            return { ok: false, selector: selectors[0], matchCount: 0, reason: 'not_found' };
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
        if (promptText) {
            // Wait briefly for the fresh composer to become visible after navigation.
            const composerDeadline = Date.now() + Math.min(waitTimeoutMs, 2_000)
            let composerFocused = false
            while (!composerFocused) {
                try {
                    await this.assertUniqueVisible('composerInput', {
                        requireEditable: true,
                        action: 'focus',
                    })
                    composerFocused = true
                } catch (err) {
                    if (Date.now() >= composerDeadline) throw err
                    await this.sleepImpl(pollIntervalMs)
                }
            }
            await client.insertText(promptText)
            if (options.submitMode === 'button') {
                await this.assertUniqueVisible('sendButton', { requireClickable: true, action: 'click' })
            } else {
                await client.send('Input.dispatchKeyEvent', {
                    type: 'keyDown',
                    key: 'Enter',
                    code: 'Enter',
                    text: '\r',
                    unmodifiedText: '\r',
                    windowsVirtualKeyCode: 13,
                    nativeVirtualKeyCode: 13,
                })
                await client.send('Input.dispatchKeyEvent', {
                    type: 'keyUp',
                    key: 'Enter',
                    code: 'Enter',
                    windowsVirtualKeyCode: 13,
                    nativeVirtualKeyCode: 13,
                })
            }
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
            if (!promptText) {
                // Without an initial prompt, Antigravity may stay on `/` until the first message is sent.
                break
            }
            if (Date.now() + pollIntervalMs > deadline) break
            await this.sleepImpl(pollIntervalMs)
        }

        return {
            ok: !promptText,
            conversationId: null,
            pathname: lastPathname,
            buttonSelector: clickResult.selector,
            reason: promptText ? '已点击新建并发送首条消息，但未在超时内捕获到 /c/<uuid>' : undefined,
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
    async startStreamObserver(bindingName = '__anyharnessCdpEmit'): Promise<void> {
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

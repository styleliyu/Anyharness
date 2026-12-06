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
    | { type: 'assistant_delta'; delta: string; fullText: string; messageIndex: number; timestamp: number }
    | { type: 'user_message'; text: string; messageIndex: number; timestamp: number }
    | { type: 'thinking_state'; thinking: boolean; timestamp: number }
    | { type: 'approval_state'; visible: boolean; timestamp: number }
    | { type: 'ui_mismatch'; error: ReturnType<BridgeUiMismatchError['toPayload']>; timestamp: number }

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
    fetchImpl?: typeof fetch
    clientFactory?: () => CdpClientLike
}

export interface InjectPromptOptions {
    text: string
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
            const conversationId = idEl ? idEl.getAttribute(idAttr) : null;
            const title = (el.textContent || '').replace(/\\s+/g, ' ').trim() || null;
            return { conversationId, title, selectorMatched: sel };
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
        const expectedId = ${JSON.stringify(expected.conversationId?.trim() || '')};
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
                const itemId = (el.getAttribute(idAttr) || '').trim();
                const itemTitle = (el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                if ((expectedId && itemId === expectedId) || (expectedTitle && itemTitle === expectedTitle)) {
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
        const queryTexts = (scope, sels) => {
            for (const sel of sels) {
                let nodes;
                try { nodes = Array.from(scope.querySelectorAll(sel)); } catch { continue; }
                const visible = nodes.filter(isVisible);
                if (visible.length > 0) {
                    return visible.map(n => (n.innerText || n.textContent || '').trim()).filter(Boolean);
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
            assistantMessages: queryTexts(root, ${JSON.stringify(selectors.assistantMessage)}),
            userMessages: queryTexts(root, ${JSON.stringify(selectors.userMessage)}),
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
        const observer = new MutationObserver(schedule);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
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
    readonly port: number
    private readonly timeoutMs: number
    private readonly urlPattern?: RegExp | string
    private readonly titlePattern?: RegExp | string
    private readonly defaultSelectorsInput: ElectronChatSelectorInput
    private readonly homeDir?: string
    private readonly overridePath?: string
    private readonly mutationThrottleMs: number
    private readonly fetchImpl?: typeof fetch
    private readonly clientFactory: () => CdpClientLike

    private loadedSelectors: LoadedElectronSelectors
    private client: CdpClientLike | null = null
    private connectedTarget: CdpTargetInfo | null = null
    private connectedVersion: CdpVersionInfo | null = null
    private readonly streamListeners = new Set<(event: ElectronCdpStreamEvent) => void>()
    private unsubscribeBinding: (() => void) | null = null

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
        const discovery = await this.probe(timeoutMs)
        if (!discovery.ok || !discovery.target?.webSocketDebuggerUrl) {
            return discovery
        }

        const client = this.clientFactory()
        if (client instanceof CdpClient) {
            await client.connect(discovery.target.webSocketDebuggerUrl, timeoutMs)
        }
        this.client = client
        this.connectedTarget = discovery.target
        this.connectedVersion = discovery.version ?? null
        return discovery
    }

    /** Attach a pre-connected/mock CDP client directly (useful for testing or shared connections). */
    attachClient(client: CdpClientLike, target?: CdpTargetInfo): void {
        this.client = client
        this.connectedTarget = target ?? null
    }

    async disconnect(): Promise<void> {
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
                const waitMs = options.switchWaitMs ?? 150
                if (waitMs > 0) {
                    await new Promise((r) => setTimeout(r, waitMs))
                }
                const afterSwitch = await this.readActiveConversation()
                if (conversationMatchesTarget(afterSwitch, expected)) {
                    return afterSwitch!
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
    async injectPrompt(options: InjectPromptOptions): Promise<{
        activeConversation: ActiveConversationSnapshot
        composerSelector: string | null
        submitSelector: string | null
    }> {
        const text = options.text
        if (!text.trim()) {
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
        await client.insertText(text)

        let submitSelector: string | null = null
        if (options.submitMode === 'enter') {
            await client.send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'Enter',
                code: 'Enter',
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
        } else {
            const sendBtn = await this.assertUniqueVisible('sendButton', {
                requireClickable: true,
                action: 'click',
            })
            submitSelector = sendBtn.matchedSelector
        }

        return {
            activeConversation,
            composerSelector: composer.matchedSelector,
            submitSelector,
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

        // 2. Incremental assistant text deltas
        for (let i = 0; i < snapshot.assistantMessages.length; i += 1) {
            const nextText = snapshot.assistantMessages[i]!
            const prevText = this.lastAssistantMessages[i] ?? ''
            if (nextText !== prevText) {
                const delta = nextText.startsWith(prevText)
                    ? nextText.slice(prevText.length)
                    : nextText
                if (delta) {
                    const ev: ElectronCdpStreamEvent = {
                        type: 'assistant_delta',
                        delta,
                        fullText: nextText,
                        messageIndex: i,
                        timestamp: now,
                    }
                    emitted.push(ev)
                    this.emit(ev)
                }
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

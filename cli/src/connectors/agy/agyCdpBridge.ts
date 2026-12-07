import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    AGY_CDP_CAPABILITY_FLAGS,
    BUILTIN_CONNECTOR_MANIFESTS,
    type AgyPermissionMode,
    type ConnectorBridgeChannel,
    type ConnectorCapabilityFlags,
} from '@hapi/protocol'
import { ConnectorAntiEchoCache } from '@/connectors/registry'
import type {
    ConnectorApprovalDecision,
    ConnectorRealtimeEvent,
    ConnectorTransportSlot,
    TransportProbeResult,
} from '@/connectors/types'
import {
    BRIDGE_INPUT_FAILED_CODE,
    BRIDGE_SUBMIT_UNCONFIRMED_CODE,
    BRIDGE_UI_MISMATCH_CODE,
    DEFAULT_CDP_TIMEOUT_MS,
    DEFAULT_ELECTRON_CDP_PORT,
    ElectronCdpTransport,
    isBridgeInputError,
    isBridgeUiMismatchError,
    type BridgeInputErrorCode,
    type BridgeUiMismatchKind,
    type CdpClientLike,
    type DiscoverElectronTargetResult,
    type ElectronCdpStreamEvent,
    type ExpectedConversationTarget,
} from '@/transports/cdp'
import {
    AGY_DESKTOP_PERMISSION_MATCHERS,
    ANTIGRAVITY_CDP_VENDOR,
    ANTIGRAVITY_DEFAULT_SELECTORS,
    ANTIGRAVITY_TARGET_TITLE_PATTERN,
    ANTIGRAVITY_TARGET_URL_PATTERN,
    mapDesktopPermissionLabelToMode,
} from './cdpSelectors'

export const AGY_CDP_BRIDGE_TARGET = 'antigravity-desktop' as const

export interface AgyCdpBridgeOptions {
    port?: number
    host?: string
    timeoutMs?: number
    homeDir?: string
    overridePath?: string
    mutationThrottleMs?: number
    antiEchoTtlMs?: number
    fetchImpl?: typeof fetch
    clientFactory?: () => CdpClientLike
    onLiveStreamEvent?: (event: ConnectorRealtimeEvent) => void
}

export interface AgyBridgeConnectResult {
    mode: 'electron-cdp' | 'stream-json-cli'
    bridgeChannel: ConnectorBridgeChannel
    bridgeTarget?: string
    fallbackUsed: boolean
    capabilities: ConnectorCapabilityFlags
    discovery: DiscoverElectronTargetResult
    reason?: string
}

export interface AgyBridgeSendResult {
    delivered: boolean
    errorCode?: typeof BRIDGE_UI_MISMATCH_CODE | BridgeInputErrorCode | 'CDP_DISCONNECTED'
    mismatchKind?: BridgeUiMismatchKind
    message?: string
    recoverableViaCliFallback?: boolean
}

export function resolveConfiguredAgyCdpPort(explicitPort?: number): number {
    if (typeof explicitPort === 'number' && Number.isInteger(explicitPort) && explicitPort >= 1024 && explicitPort <= 65535) {
        return explicitPort
    }
    const rawEnv = process.env.ANYHARNESS_AGY_CDP_PORT?.trim()
    if (rawEnv) {
        const parsed = Number.parseInt(rawEnv, 10)
        if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
            return parsed
        }
    }
    return DEFAULT_ELECTRON_CDP_PORT
}

/**
 * Read Antigravity Desktop's dynamic CDP port from `DevToolsActivePort`
 * (written when Antigravity is launched with `--remote-debugging-port=0`).
 * Strictly rejects Chrome's default port 9222.
 */
export function readAntigravityDevToolsActivePort(): number | null {
    const candidates: string[] = []
    if (process.platform === 'win32' && process.env.APPDATA) {
        candidates.push(join(process.env.APPDATA, 'Antigravity', 'DevToolsActivePort'))
    } else if (process.platform === 'darwin' && process.env.HOME) {
        candidates.push(join(process.env.HOME, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'))
    } else if (process.env.HOME) {
        candidates.push(join(process.env.HOME, '.config', 'Antigravity', 'DevToolsActivePort'))
    }
    for (const filePath of candidates) {
        try {
            if (!existsSync(filePath)) continue
            const raw = readFileSync(filePath, 'utf8')
            const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? ''
            const port = Number.parseInt(firstLine, 10)
            if (Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 9222) {
                return port
            }
        } catch { /* ignore unreadable DevToolsActivePort */ }
    }
    return null
}

/**
 * Antigravity Desktop 2.0 live-sync bridge built directly on generic `ElectronCdpTransport`.
 * Mounts into `agy` connector slot #1 (`electron-cdp`, priority 1) and transparently falls back
 * to slot #2 (`stream-json-cli`) whenever loopback CDP port (default 9333) is not open.
 *
 * Future-proofing (DESIGN#arch-stage1): when Google ships an official multi-turn streaming RPC,
 * it can be inserted as priority 0 without modifying any upper-layer caller.
 */
export class AgyCdpBridge {
    readonly transport: ElectronCdpTransport
    readonly antiEcho: ConnectorAntiEchoCache
    private _port: number
    private readonly hasExplicitPort: boolean
    private readonly listeners = new Set<(event: ConnectorRealtimeEvent) => void>()
    private readonly onLiveStreamEvent?: (event: ConnectorRealtimeEvent) => void
    private boundSessionId: string | null = null
    private unsubscribeTransport: (() => void) | null = null
    private observerMounted = false
    private observedConversationId: string | null = null

    get port(): number {
        return this._port
    }

    constructor(options: AgyCdpBridgeOptions = {}) {
        this.hasExplicitPort = typeof options.port === 'number' || Boolean(process.env.ANYHARNESS_AGY_CDP_PORT?.trim())
        this._port = resolveConfiguredAgyCdpPort(options.port)
        this.antiEcho = new ConnectorAntiEchoCache(options.antiEchoTtlMs)
        this.onLiveStreamEvent = options.onLiveStreamEvent
        this.transport = new ElectronCdpTransport({
            vendor: ANTIGRAVITY_CDP_VENDOR,
            defaultSelectors: ANTIGRAVITY_DEFAULT_SELECTORS,
            host: options.host ?? '127.0.0.1',
            port: this._port,
            timeoutMs: options.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS,
            urlPattern: ANTIGRAVITY_TARGET_URL_PATTERN,
            titlePattern: ANTIGRAVITY_TARGET_TITLE_PATTERN,
            homeDir: options.homeDir,
            overridePath: options.overridePath,
            mutationThrottleMs: options.mutationThrottleMs,
            fetchImpl: options.fetchImpl,
            clientFactory: options.clientFactory,
        })
    }

    /**
     * Honest capability matrix (FR-1.1):
     * - In `electron-cdp` mode: `liveDesktopSync = true`, `bidirectionalUserEcho = true`,
     *   `remoteApproval = true`, `structuredToolArgs = false`, `dormantPreConfig = true`.
     * - In `stream-json-cli` fallback mode: returns built-in `agy` CLI capabilities.
     */
    getCapabilities(mode: 'electron-cdp' | 'stream-json-cli' = this.transport.isConnected ? 'electron-cdp' : 'stream-json-cli'): ConnectorCapabilityFlags {
        if (mode === 'electron-cdp') {
            return { ...AGY_CDP_CAPABILITY_FLAGS }
        }
        const builtin = BUILTIN_CONNECTOR_MANIFESTS.find(m => m.id === 'agy')
        return builtin ? { ...builtin.capabilities } : { ...AGY_CDP_CAPABILITY_FLAGS, liveDesktopSync: false, bidirectionalUserEcho: false }
    }

    /** Expose slot #1 for ConnectorRegistry (`electron-cdp`, priority 1). */
    createTransportSlot(): ConnectorTransportSlot {
        return {
            kind: 'electron-cdp',
            priority: 1,
            probe: async (timeoutMs: number): Promise<TransportProbeResult> => {
                const start = Date.now()
                const probeBudget = Math.min(timeoutMs, DEFAULT_CDP_TIMEOUT_MS)
                let discovery = await this.transport.probe(probeBudget)
                if (!discovery.ok && !this.hasExplicitPort) {
                    const activePort = readAntigravityDevToolsActivePort()
                    if (activePort && activePort !== this._port) {
                        const prevPort = this._port
                        this.transport.setPort(activePort)
                        const alt = await this.transport.probe(probeBudget)
                        if (alt.ok) {
                            this._port = activePort
                            discovery = alt
                        } else {
                            this.transport.setPort(prevPort)
                        }
                    }
                }
                return {
                    available: discovery.ok,
                    installed: discovery.ok || discovery.errorCode !== 'CDP_UNREACHABLE',
                    loggedIn: discovery.ok,
                    desktopRunning: discovery.ok,
                    latencyMs: Date.now() - start,
                    target: AGY_CDP_BRIDGE_TARGET,
                    reason: discovery.ok
                        ? undefined
                        : (discovery.reason || `Antigravity Desktop 调试端口 127.0.0.1:${this.port} 未开启，已自动回落无头 CLI`),
                }
            },
        }
    }

    /**
     * Attempt to connect to Antigravity Desktop via 127.0.0.1:<port> and mount 120ms MutationObserver.
     * Falls back cleanly to `stream-json-cli` when port is closed or host is not Electron.
     */
    async connectWithFallback(options: {
        sessionId: string
        timeoutMs?: number
        startObserver?: boolean
        allowDeferredObserver?: boolean
    }): Promise<AgyBridgeConnectResult> {
        const timeoutMs = options.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS
        let discovery = await this.transport.connect(timeoutMs)
        if (!discovery.ok && !this.hasExplicitPort) {
            const activePort = readAntigravityDevToolsActivePort()
            if (activePort && activePort !== this._port) {
                const prevPort = this._port
                this.transport.setPort(activePort)
                const alt = await this.transport.connect(timeoutMs)
                if (alt.ok) {
                    this._port = activePort
                    discovery = alt
                } else {
                    this.transport.setPort(prevPort)
                }
            }
        }
        if (!discovery.ok) {
            return {
                mode: 'stream-json-cli',
                bridgeChannel: 'cli-headless',
                fallbackUsed: true,
                capabilities: this.getCapabilities('stream-json-cli'),
                discovery,
                reason: discovery.reason,
            }
        }

        this.bindSession(options.sessionId)
        this.observerMounted = false
        this.observedConversationId = null
        if (options.startObserver !== false) {
            try {
                await this.transport.startStreamObserver()
                this.observerMounted = true
                try {
                    const active = await this.transport.readActiveConversation()
                    this.observedConversationId = active?.conversationId ?? null
                } catch { /* best-effort snapshot */ }
            } catch (error) {
                if (
                    options.allowDeferredObserver
                    && isBridgeUiMismatchError(error)
                    && error.details.mismatchKind === 'observer_root_missing'
                ) {
                    // Desktop is open on landing/home page; keep CDP connected and mount observer after switching to target conversation.
                    this.observerMounted = false
                } else {
                    await this.disconnect()
                    return {
                        mode: 'stream-json-cli',
                        bridgeChannel: 'cli-headless',
                        fallbackUsed: true,
                        capabilities: this.getCapabilities('stream-json-cli'),
                        discovery,
                        reason: error instanceof Error ? error.message : String(error),
                    }
                }
            }
        }

        return {
            mode: 'electron-cdp',
            bridgeChannel: 'desktop-bridge',
            bridgeTarget: AGY_CDP_BRIDGE_TARGET,
            fallbackUsed: false,
            capabilities: this.getCapabilities('electron-cdp'),
            discovery,
        }
    }

    /** Bind an active session to stream events (also usable when a client is attached directly in tests). */
    bindSession(sessionId: string): void {
        this.boundSessionId = sessionId
        if (this.unsubscribeTransport) {
            this.unsubscribeTransport()
        }
        this.unsubscribeTransport = this.transport.subscribe((event) => {
            this.handleTransportEvent(sessionId, event)
        })
    }

    async disconnect(): Promise<void> {
        if (this.unsubscribeTransport) {
            this.unsubscribeTransport()
            this.unsubscribeTransport = null
        }
        if (this.boundSessionId) {
            this.antiEcho.clearSession(this.boundSessionId)
            this.boundSessionId = null
        }
        this.observerMounted = false
        this.observedConversationId = null
        await this.transport.disconnect()
    }

    /**
     * Mobile -> Antigravity Desktop prompt injection:
     * 1. Ensures active desktop conversation matches target (optionally safe-switching first) and
     *    re-seeds the MutationObserver if the conversation changed so history is never replayed.
     * 2. Marks AntiEchoCache so MutationObserver seeing the new user bubble does not echo it back to mobile.
     * 3. Injects strictly via `Input.insertText` (RL-7) and submits.
     * 4. Returns structured `BRIDGE_UI_MISMATCH` without blind clicking/typing on any UI/window mismatch.
     */
    async sendPromptFromMobile(params: {
        sessionId: string
        text: string
        filePaths?: readonly string[]
        localId?: string
        expectedConversation: ExpectedConversationTarget
        allowSafeSwitch?: boolean
        submitMode?: 'button' | 'enter'
        now?: number
    }): Promise<AgyBridgeSendResult> {
        if (!this.transport.isConnected) {
            return {
                delivered: false,
                errorCode: 'CDP_DISCONNECTED',
                message: 'Antigravity 桌面直连已断开，请一键转后台 CLI 继续聊。',
                recoverableViaCliFallback: true,
            }
        }

        const now = params.now ?? Date.now()
        const fp = this.textFingerprint(params.text)
        if (params.localId) this.antiEcho.mark(params.sessionId, params.localId, now)
        this.antiEcho.mark(params.sessionId, fp, now)

        try {
            if (params.allowSafeSwitch) {
                const verified = await this.transport.assertActiveConversation(params.expectedConversation, {
                    allowSafeSwitch: true,
                })
                const targetId = verified.conversationId ?? null
                if (!this.observerMounted || (targetId && targetId !== this.observedConversationId)) {
                    try {
                        await this.transport.startStreamObserver()
                        this.observerMounted = true
                        this.observedConversationId = targetId
                    } catch {
                        // Best-effort observer re-mount; prompt injection still verifies composer/active conversation.
                    }
                }
            }

            await this.transport.injectPrompt({
                text: params.text,
                filePaths: params.filePaths,
                expectedConversation: params.expectedConversation,
                allowSafeSwitch: false,
                submitMode: params.submitMode,
            })
            return { delivered: true }
        } catch (error) {
            if (isBridgeUiMismatchError(error)) {
                return {
                    delivered: false,
                    errorCode: BRIDGE_UI_MISMATCH_CODE,
                    mismatchKind: error.details.mismatchKind,
                    message: error.message,
                    recoverableViaCliFallback: true,
                }
            }
            if (isBridgeInputError(error)) {
                return {
                    delivered: false,
                    errorCode: error.code,
                    message: error.message,
                    recoverableViaCliFallback: false,
                }
            }
            const disconnected = !this.transport.isConnected
            return {
                delivered: false,
                errorCode: disconnected ? 'CDP_DISCONNECTED' : BRIDGE_INPUT_FAILED_CODE,
                message: error instanceof Error ? error.message : String(error),
                recoverableViaCliFallback: disconnected,
            }
        }
    }

    /**
     * Mobile -> Antigravity Desktop: open a new free or project-scoped conversation via CDP,
     * optionally inject the first message (text and/or files), capture `/c/<uuid>`, and mount the stream observer.
     */
    async createConversationFromMobile(params: {
        sessionId: string
        projectId?: string | null
        prompt?: string
        filePaths?: readonly string[]
        localId?: string
        submitMode?: 'button' | 'enter'
        waitTimeoutMs?: number
        now?: number
    }): Promise<{
        ok: boolean
        conversationId: string | null
        initialThinking?: boolean
        errorCode?: typeof BRIDGE_UI_MISMATCH_CODE | BridgeInputErrorCode | 'CDP_DISCONNECTED'
        mismatchKind?: BridgeUiMismatchKind
        message?: string
    }> {
        if (!this.transport.isConnected) {
            return {
                ok: false,
                conversationId: null,
                errorCode: 'CDP_DISCONNECTED',
                message: 'Antigravity 桌面直连已断开，无法在桌面新建对话。',
            }
        }
        const now = params.now ?? Date.now()
        if (params.prompt?.trim()) {
            if (params.localId) this.antiEcho.mark(params.sessionId, params.localId, now)
            this.antiEcho.mark(params.sessionId, this.textFingerprint(params.prompt), now)
        }
        try {
            const res = await this.transport.createConversation({
                projectId: params.projectId,
                prompt: params.prompt,
                filePaths: params.filePaths,
                submitMode: params.submitMode,
                waitTimeoutMs: params.waitTimeoutMs,
            })
            let initialThinking = false
            if (res.conversationId) {
                try {
                    const initialSnap = await this.transport.startStreamObserver()
                    this.observerMounted = true
                    this.observedConversationId = res.conversationId
                    initialThinking = Boolean(initialSnap?.thinking)
                    if (initialThinking) {
                        this.emit({
                            type: 'turn_state',
                            sessionId: params.sessionId,
                            state: 'started',
                            timestamp: Date.now(),
                        })
                    }
                } catch {
                    // Best-effort observer mount on newly created conversation.
                }
            }
            return {
                ok: res.ok,
                conversationId: res.conversationId,
                initialThinking,
                message: res.reason,
            }
        } catch (error) {
            if (isBridgeUiMismatchError(error)) {
                return {
                    ok: false,
                    conversationId: null,
                    errorCode: BRIDGE_UI_MISMATCH_CODE,
                    mismatchKind: error.details.mismatchKind,
                    message: error.message,
                }
            }
            if (isBridgeInputError(error)) {
                return {
                    ok: false,
                    conversationId: null,
                    errorCode: error.code,
                    message: error.message,
                }
            }
            const disconnected = !this.transport.isConnected
            return {
                ok: false,
                conversationId: null,
                errorCode: disconnected ? 'CDP_DISCONNECTED' : BRIDGE_INPUT_FAILED_CODE,
                message: error instanceof Error ? error.message : String(error),
            }
        }
    }

    /** Read Antigravity Desktop's current 3-tier permission preset and map to canonical AgyPermissionMode. */
    async readDesktopPermissionMode(): Promise<{ mode: AgyPermissionMode | null; label: string | null }> {
        if (!this.transport.isConnected) return { mode: null, label: null }
        const label = await this.transport.readPermissionTriggerLabel()
        return {
            mode: mapDesktopPermissionLabelToMode(label),
            label,
        }
    }

    /** Switch Antigravity Desktop's 3-tier permission preset from mobile. */
    async setDesktopPermissionMode(mode: AgyPermissionMode): Promise<{
        ok: boolean
        mode: AgyPermissionMode | null
        label: string | null
        disabled?: boolean
        reason?: string
    }> {
        if (!this.transport.isConnected) {
            return { ok: false, mode: null, label: null, reason: 'Antigravity 桌面直连未连接' }
        }
        const matchers = AGY_DESKTOP_PERMISSION_MATCHERS[mode]
        const res = await this.transport.selectPermissionPreset(matchers)
        return {
            ok: res.ok,
            mode: mapDesktopPermissionLabelToMode(res.label) ?? (res.ok ? mode : null),
            label: res.label,
            disabled: res.disabled,
            reason: res.reason,
        }
    }

    /** Mobile -> Antigravity Desktop approval click with uniqueness & interactivity assertion. */
    async respondApprovalFromMobile(params: {
        sessionId: string
        decision: ConnectorApprovalDecision
        expectedConversation?: ExpectedConversationTarget
    }): Promise<AgyBridgeSendResult> {
        if (!this.transport.isConnected) {
            return {
                delivered: false,
                errorCode: 'CDP_DISCONNECTED',
                message: 'Antigravity 桌面直连已断开，无法远程点击审批按钮。',
                recoverableViaCliFallback: true,
            }
        }
        const action = params.decision.decision === 'approved' || params.decision.decision === 'approved_for_session'
            ? 'allow'
            : 'deny'
        try {
            await this.transport.clickApproval(action, params.expectedConversation)
            this.emit({
                type: 'approval_resolved',
                sessionId: params.sessionId,
                requestId: params.decision.requestId,
                decision: params.decision.decision,
                resolvedBy: 'mobile',
                reason: params.decision.reason,
                timestamp: Date.now(),
            })
            return { delivered: true }
        } catch (error) {
            if (isBridgeUiMismatchError(error)) {
                return {
                    delivered: false,
                    errorCode: BRIDGE_UI_MISMATCH_CODE,
                    mismatchKind: error.details.mismatchKind,
                    message: error.message,
                    recoverableViaCliFallback: true,
                }
            }
            return {
                delivered: false,
                errorCode: 'CDP_DISCONNECTED',
                message: error instanceof Error ? error.message : String(error),
                recoverableViaCliFallback: true,
            }
        }
    }

    /** Mobile -> Antigravity Desktop stop button click with uniqueness assertion. */
    async abortTurnFromMobile(params: {
        sessionId: string
        expectedConversation?: ExpectedConversationTarget
    }): Promise<AgyBridgeSendResult> {
        if (!this.transport.isConnected) {
            return {
                delivered: false,
                errorCode: 'CDP_DISCONNECTED',
                message: 'Antigravity 桌面直连已断开。',
                recoverableViaCliFallback: true,
            }
        }
        try {
            await this.transport.clickStop(params.expectedConversation)
            this.emit({
                type: 'turn_state',
                sessionId: params.sessionId,
                state: 'aborted',
                timestamp: Date.now(),
            })
            return { delivered: true }
        } catch (error) {
            if (isBridgeUiMismatchError(error)) {
                return {
                    delivered: false,
                    errorCode: BRIDGE_UI_MISMATCH_CODE,
                    mismatchKind: error.details.mismatchKind,
                    message: error.message,
                    recoverableViaCliFallback: true,
                }
            }
            return {
                delivered: false,
                errorCode: 'CDP_DISCONNECTED',
                message: error instanceof Error ? error.message : String(error),
                recoverableViaCliFallback: true,
            }
        }
    }

    subscribe(listener: (event: ConnectorRealtimeEvent) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    private handleTransportEvent(sessionId: string, event: ElectronCdpStreamEvent): void {
        if (event.type === 'user_message') {
            const fp = this.textFingerprint(event.text)
            if (this.antiEcho.consumeOrMark(sessionId, fp, event.timestamp)) {
                return // Drop mobile-originated echo (RL-7)
            }
            this.emit({
                type: 'user_message',
                sessionId,
                text: event.text,
                origin: 'desktop',
                timestamp: event.timestamp,
            })
            return
        }

        if (event.type === 'assistant_delta') {
            this.emit({
                type: 'assistant_delta',
                sessionId,
                channel: 'text',
                delta: event.fullText,
                fullText: event.fullText,
                mode: 'replace',
                streamId: `agy-cdp-${event.messageIndex}`,
                timestamp: event.timestamp,
            })
            return
        }

        if (event.type === 'thinking_state') {
            this.emit({
                type: 'turn_state',
                sessionId,
                state: event.thinking ? 'started' : 'completed',
                timestamp: event.timestamp,
            })
            return
        }

        if (event.type === 'approval_state' && event.visible) {
            this.emit({
                type: 'approval_request',
                sessionId,
                requestId: `agy-cdp-approval-${event.timestamp}`,
                toolName: 'desktop_action',
                timestamp: event.timestamp,
            })
            return
        }

        if (event.type === 'ui_mismatch') {
            this.emit({
                type: 'turn_state',
                sessionId,
                state: 'error',
                error: `${BRIDGE_UI_MISMATCH_CODE}: ${event.error.message}`,
                timestamp: event.timestamp,
            })
        }
    }

    private textFingerprint(text: string): string {
        return `agy-txt:${text.trim().slice(0, 256)}:${text.trim().length}`
    }

    private emit(event: ConnectorRealtimeEvent): void {
        this.onLiveStreamEvent?.(event)
        for (const listener of this.listeners) {
            try { listener(event) } catch { /* isolate subscriber errors */ }
        }
    }
}

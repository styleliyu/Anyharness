import type { ConnectorRealtimeEvent, ConnectorTransportSlot, TransportProbeResult } from '@/connectors/types'
import { ConnectorAntiEchoCache } from '@/connectors/registry'

export const DEFAULT_BRIDGE_HEARTBEAT_TIMEOUT_MS = 3_000

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * RL-3 / NFR-2: Strictly validate that a bridge endpoint or client address is loopback-only.
 */
export function isLoopbackEndpoint(rawHostOrUrl: string): boolean {
    const trimmed = rawHostOrUrl.trim()
    if (!trimmed) return false
    if (LOOPBACK_HOSTS.has(trimmed.toLowerCase())) return true
    if (trimmed.startsWith('::ffff:127.0.0.1')) return true
    try {
        const parsed = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`)
        return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
    } catch {
        return false
    }
}

/**
 * RL-3: Validate `CLI_API_TOKEN:<namespace>` namespace-scoped bridge credential.
 */
export function validateBridgeToken(
    presentedToken: string | undefined,
    expectedToken: string,
    expectedNamespace = 'default'
): boolean {
    if (!presentedToken || !expectedToken) return false
    const idx = presentedToken.lastIndexOf(':')
    if (idx <= 0) {
        return expectedNamespace === 'default' && presentedToken === expectedToken
    }
    const tokenPart = presentedToken.slice(0, idx)
    const nsPart = presentedToken.slice(idx + 1)
    return tokenPart === expectedToken && nsPart === expectedNamespace
}

export interface PluginBridgeSessionInfo {
    sessionId: string
    nativeSessionId: string
    cwd: string
    title?: string
    active: boolean
    registeredAt: number
    lastEventAt: number
}

export interface PendingBridgeApproval {
    requestId: string
    sessionId: string
    toolName: string
    args?: unknown
    createdAt: number
    resolvedBy?: 'mobile' | 'desktop'
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    reason?: string
    resolvedAt?: number
}

export interface ApprovalArbitrationResult {
    accepted: boolean
    requestId: string
    winner: 'mobile' | 'desktop'
    decision: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    alreadyResolvedBy?: 'mobile' | 'desktop'
}

export interface BridgeOutboundDispatch {
    sendPromptToDesktop?: (sessionId: string, payload: { text: string; localId: string }) => Promise<void> | void
    sendApprovalToDesktop?: (sessionId: string, payload: {
        requestId: string
        decision: 'approved' | 'approved_for_session' | 'denied' | 'abort'
        reason?: string
    }) => Promise<void> | void
    onLiveStreamEvent?: (event: ConnectorRealtimeEvent) => void
}

/**
 * Reusable local plugin bridge transport (`cli/src/transports/localPluginBridgeTransport.ts`).
 * Manages host-embedded desktop plugin <-> `hapi host` (`127.0.0.1`) heartbeats (3s timeout -> fallback),
 * session registration, 30s TTL AntiEcho deduplication, and first-wins bidirectional approval arbitration.
 * Designed for DSH Desktop Cordis plugin in v0.12.0 and future VS Code / Cursor / Windsurf bridges.
 */
export class LocalPluginBridgeTransport {
    readonly antiEcho: ConnectorAntiEchoCache
    private readonly sessions = new Map<string, PluginBridgeSessionInfo>()
    private readonly approvals = new Map<string, PendingBridgeApproval>()
    private readonly listeners = new Set<(event: ConnectorRealtimeEvent) => void>()

    private connected = false
    private pluginId: string | null = null
    private pluginVersion: string | null = null
    private lastHeartbeatAt = 0
    private readonly heartbeatTimeoutMs: number
    private readonly targetName: string
    private readonly dispatch: BridgeOutboundDispatch

    constructor(options: {
        targetName: string
        heartbeatTimeoutMs?: number
        antiEchoTtlMs?: number
        dispatch?: BridgeOutboundDispatch
    }) {
        this.targetName = options.targetName
        this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_BRIDGE_HEARTBEAT_TIMEOUT_MS
        this.antiEcho = new ConnectorAntiEchoCache(options.antiEchoTtlMs)
        this.dispatch = options.dispatch ?? {}
    }

    /** Authenticate and accept a plugin handshake strictly from loopback. */
    connectPlugin(params: {
        remoteAddress: string
        token: string
        expectedToken: string
        expectedNamespace?: string
        pluginId: string
        pluginVersion?: string
        now?: number
    }): { ok: boolean; reason?: string } {
        if (!isLoopbackEndpoint(params.remoteAddress)) {
            return { ok: false, reason: 'RL-3: 拒绝非本机回环地址的插件桥接连接' }
        }
        if (!validateBridgeToken(params.token, params.expectedToken, params.expectedNamespace ?? 'default')) {
            return { ok: false, reason: 'RL-3: 插件桥接令牌或命名空间校验失败' }
        }
        const now = params.now ?? Date.now()
        this.connected = true
        this.pluginId = params.pluginId
        this.pluginVersion = params.pluginVersion ?? null
        this.lastHeartbeatAt = now
        return { ok: true }
    }

    disconnectPlugin(reason = 'plugin disconnected', now: number = Date.now()): void {
        const wasConnected = this.connected
        this.connected = false
        if (wasConnected) {
            for (const session of this.sessions.values()) {
                this.emit({
                    type: 'transport_state_changed',
                    sessionId: session.sessionId,
                    from: 'desktop-plugin-bridge',
                    to: 'acp-stdio',
                    bridgeChannel: 'cli-headless',
                    reason,
                    timestamp: now,
                })
            }
        }
    }

    recordHeartbeat(now: number = Date.now()): boolean {
        if (!this.connected) return false
        this.lastHeartbeatAt = now
        return true
    }

    /**
     * Checks whether the desktop plugin is alive within the 3s heartbeat window.
     * If timed out, automatically transitions connected sessions to fallback (`acp-stdio`).
     */
    isAlive(now: number = Date.now()): boolean {
        if (!this.connected) return false
        if (now - this.lastHeartbeatAt > this.heartbeatTimeoutMs) {
            this.disconnectPlugin(`heartbeat timeout > ${this.heartbeatTimeoutMs}ms`, now)
            return false
        }
        return true
    }

    registerSession(info: Omit<PluginBridgeSessionInfo, 'registeredAt' | 'lastEventAt'>, now: number = Date.now()): PluginBridgeSessionInfo {
        const entry: PluginBridgeSessionInfo = {
            ...info,
            registeredAt: now,
            lastEventAt: now,
        }
        this.sessions.set(info.sessionId, entry)
        return entry
    }

    unregisterSession(sessionId: string): boolean {
        this.antiEcho.clearSession(sessionId)
        return this.sessions.delete(sessionId)
    }

    listSessions(): PluginBridgeSessionInfo[] {
        return Array.from(this.sessions.values())
    }

    /** Mobile -> Desktop user prompt injection with AntiEcho stamp so desktop echo is ignored. */
    async sendPromptFromMobile(
        sessionId: string,
        text: string,
        localId: string,
        now: number = Date.now()
    ): Promise<{ delivered: boolean; reason?: string }> {
        if (!this.isAlive(now)) {
            return { delivered: false, reason: 'bridge_disconnected' }
        }
        // Mark fingerprint before forwarding so when DSH echoes this user turn back we drop the duplicate
        this.antiEcho.mark(sessionId, localId, now)
        this.antiEcho.mark(sessionId, this.textFingerprint(text), now)
        await this.dispatch.sendPromptToDesktop?.(sessionId, { text, localId })
        return { delivered: true }
    }

    /** Desktop -> Mobile incoming user message (deduplicated via AntiEchoCache). */
    receiveUserMessageFromDesktop(
        sessionId: string,
        text: string,
        localId?: string,
        now: number = Date.now()
    ): { forwarded: boolean; deduped: boolean } {
        const fp = this.textFingerprint(text)
        if ((localId && this.antiEcho.has(sessionId, localId, now)) || this.antiEcho.has(sessionId, fp, now)) {
            return { forwarded: false, deduped: true }
        }
        if (localId) this.antiEcho.mark(sessionId, localId, now)
        this.antiEcho.mark(sessionId, fp, now)
        this.touchSession(sessionId, now)
        this.emit({
            type: 'user_message',
            sessionId,
            localId,
            text,
            origin: 'desktop',
            timestamp: now,
        })
        return { forwarded: true, deduped: false }
    }

    /** Desktop -> Mobile streaming event (thin pass-through to LiveStreamBuffer, zero SQLite double write). */
    receiveLiveEventFromDesktop(event: ConnectorRealtimeEvent, now: number = Date.now()): void {
        this.touchSession(event.sessionId, now)
        this.emit(event)
    }

    /** Register a pending permission/sandbox approval raised in desktop session. */
    registerApprovalRequest(params: {
        sessionId: string
        requestId: string
        toolName: string
        args?: unknown
        now?: number
    }): PendingBridgeApproval {
        const now = params.now ?? Date.now()
        const entry: PendingBridgeApproval = {
            requestId: params.requestId,
            sessionId: params.sessionId,
            toolName: params.toolName,
            args: params.args,
            createdAt: now,
        }
        this.approvals.set(params.requestId, entry)
        this.emit({
            type: 'approval_request',
            sessionId: params.sessionId,
            requestId: params.requestId,
            toolName: params.toolName,
            args: params.args,
            timestamp: now,
        })
        return entry
    }

    /**
     * Bidirectional first-wins approval arbitration:
     * Whichever side (mobile or desktop) resolves first wins; the other side gets `accepted: false`
     * and receives `approval_resolved` to dismiss its prompt immediately.
     */
    async resolveApproval(params: {
        requestId: string
        actor: 'mobile' | 'desktop'
        decision: 'approved' | 'approved_for_session' | 'denied' | 'abort'
        reason?: string
        now?: number
    }): Promise<ApprovalArbitrationResult> {
        const now = params.now ?? Date.now()
        const pending = this.approvals.get(params.requestId)
        if (!pending) {
            return {
                accepted: false,
                requestId: params.requestId,
                winner: params.actor,
                decision: params.decision,
            }
        }
        if (pending.resolvedBy) {
            return {
                accepted: false,
                requestId: params.requestId,
                winner: pending.resolvedBy,
                decision: pending.decision ?? params.decision,
                alreadyResolvedBy: pending.resolvedBy,
            }
        }
        pending.resolvedBy = params.actor
        pending.decision = params.decision
        pending.reason = params.reason
        pending.resolvedAt = now

        if (params.actor === 'mobile') {
            await this.dispatch.sendApprovalToDesktop?.(pending.sessionId, {
                requestId: pending.requestId,
                decision: params.decision,
                reason: params.reason,
            })
        }

        this.emit({
            type: 'approval_resolved',
            sessionId: pending.sessionId,
            requestId: pending.requestId,
            decision: params.decision,
            resolvedBy: params.actor,
            reason: params.reason,
            timestamp: now,
        })

        return {
            accepted: true,
            requestId: params.requestId,
            winner: params.actor,
            decision: params.decision,
        }
    }

    subscribe(listener: (event: ConnectorRealtimeEvent) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    /** Expose slot #1 probe for ConnectorRegistry (`desktop-plugin-bridge`). */
    createTransportSlot(): ConnectorTransportSlot {
        return {
            kind: 'desktop-plugin-bridge',
            priority: 1,
            probe: async (): Promise<TransportProbeResult> => {
                const start = Date.now()
                const alive = this.isAlive(start)
                return {
                    available: alive,
                    installed: Boolean(this.pluginId),
                    loggedIn: alive,
                    desktopRunning: alive,
                    latencyMs: Date.now() - start,
                    target: this.targetName,
                    reason: alive ? undefined : `${this.targetName} 插件未连接或心跳超时，已回落 CLI 模式`,
                }
            },
        }
    }

    getStatus(now: number = Date.now()) {
        const alive = this.isAlive(now)
        return {
            connected: alive,
            targetName: this.targetName,
            pluginId: this.pluginId,
            pluginVersion: this.pluginVersion,
            lastHeartbeatAt: this.lastHeartbeatAt || null,
            activeSessionCount: this.sessions.size,
            pendingApprovalCount: Array.from(this.approvals.values()).filter(a => !a.resolvedBy).length,
        }
    }

    private touchSession(sessionId: string, now: number): void {
        const s = this.sessions.get(sessionId)
        if (s) s.lastEventAt = now
    }

    private textFingerprint(text: string): string {
        return `txt:${text.trim().slice(0, 256)}:${text.trim().length}`
    }

    private emit(event: ConnectorRealtimeEvent): void {
        this.dispatch.onLiveStreamEvent?.(event)
        for (const listener of this.listeners) {
            try { listener(event) } catch { /* isolate subscriber errors */ }
        }
    }
}

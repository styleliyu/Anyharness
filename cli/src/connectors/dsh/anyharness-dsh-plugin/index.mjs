/**
 * AnyHarness DSH Desktop Native Cordis Bridge Plugin (v0.12.0 Stage 1)
 *
 * Technical Red Lines enforced:
 * - RL-3: Strictly loopback-only (`127.0.0.1` / `localhost`), never connects to remote hosts.
 * - RL-4: Thin live pass-through with 30s TTL AntiEchoCache (zero duplicate bubbles / zero SQLite double store).
 * - RL-5: Top-level Fail-Safe circuit breaker — ANY error, offline host, or DSH API drift silently
 *         degrades/disables this plugin and NEVER crashes or blocks DSH Desktop startup.
 */

const PLUGIN_ID = 'anyharness-dsh-bridge'
const PLUGIN_VERSION = '0.12.0'
const DEFAULT_HOST_ORIGIN = 'http://127.0.0.1:3006'
const DEFAULT_HEARTBEAT_MS = 1000
const DEFAULT_ANTI_ECHO_TTL_MS = 30_000
const MAX_CONSECUTIVE_FAILURES = 5

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function isStrictLoopbackUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl || ''))
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') return false
        return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
    } catch {
        return false
    }
}

export class PluginAntiEchoCache {
    constructor(ttlMs = DEFAULT_ANTI_ECHO_TTL_MS) {
        this.ttlMs = ttlMs
        this.seen = new Map()
    }

    mark(sessionId, fingerprint, now = Date.now()) {
        if (this.seen.size > 256) {
            for (const [k, exp] of this.seen) {
                if (exp <= now) this.seen.delete(k)
            }
        }
        this.seen.set(`${sessionId}:${fingerprint}`, now + this.ttlMs)
    }

    has(sessionId, fingerprint, now = Date.now()) {
        const key = `${sessionId}:${fingerprint}`
        const exp = this.seen.get(key)
        if (exp === undefined) return false
        if (exp <= now) {
            this.seen.delete(key)
            return false
        }
        return true
    }
}

/**
 * Top-level Fail-Safe circuit breaker (RL-5).
 * Wraps every synchronous or asynchronous hook so exceptions never escape into DSH Desktop.
 */
export class FailSafeCircuitBreaker {
    constructor(maxFailures = MAX_CONSECUTIVE_FAILURES, onTripped = null) {
        this.maxFailures = maxFailures
        this.failures = 0
        this.tripped = false
        this.lastError = null
        this.onTripped = onTripped
    }

    run(fn) {
        if (this.tripped) return undefined
        try {
            const out = fn()
            if (out && typeof out.then === 'function') {
                return out.then(
                    val => {
                        this.failures = 0
                        return val
                    },
                    err => {
                        this.recordFailure(err)
                        return undefined
                    }
                )
            }
            this.failures = 0
            return out
        } catch (err) {
            this.recordFailure(err)
            return undefined
        }
    }

    recordFailure(err) {
        this.failures += 1
        this.lastError = err instanceof Error ? err.message : String(err)
        if (this.failures >= this.maxFailures && !this.tripped) {
            this.tripped = true
            try { this.onTripped?.(this.lastError) } catch { /* never throw */ }
        }
    }

    reset() {
        this.failures = 0
        this.tripped = false
        this.lastError = null
    }
}

export function createBridgeRuntime(ctx, config = {}, deps = {}) {
    const hostOrigin = String(config.hostOrigin || process.env.ANYHARNESS_HOST_ORIGIN || DEFAULT_HOST_ORIGIN)
    const heartbeatMs = Number(config.heartbeatMs) > 0 ? Number(config.heartbeatMs) : DEFAULT_HEARTBEAT_MS
    const antiEcho = new PluginAntiEchoCache(config.antiEchoTtlMs || DEFAULT_ANTI_ECHO_TTL_MS)
    const disposers = []
    const sessions = new Map()
    const resolvedApprovals = new Map()
    const transportSend = typeof deps.sendToHost === 'function' ? deps.sendToHost : defaultSendToHost

    let heartbeatTimer = null
    let disposed = false

    const stopAll = () => {
        if (disposed) return
        disposed = true
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer)
            heartbeatTimer = null
        }
        while (disposers.length > 0) {
            const dispose = disposers.pop()
            try { dispose?.() } catch { /* ignore */ }
        }
    }

    const breaker = new FailSafeCircuitBreaker(
        Number(config.maxFailures) > 0 ? Number(config.maxFailures) : MAX_CONSECUTIVE_FAILURES,
        () => stopAll()
    )

    if (!isStrictLoopbackUrl(hostOrigin)) {
        // RL-3: Silently refuse non-loopback host target without crashing DSH Desktop.
        breaker.tripped = true
        breaker.lastError = 'non-loopback hostOrigin rejected'
        return {
            pluginId: PLUGIN_ID,
            pluginVersion: PLUGIN_VERSION,
            breaker,
            antiEcho,
            dispose: stopAll,
            handleMobilePrompt: async () => ({ delivered: false, reason: 'loopback_rejected' }),
            handleApprovalDecision: async () => ({ accepted: false, reason: 'loopback_rejected' }),
        }
    }

    const emitToHost = (payload) => breaker.run(() => transportSend(hostOrigin, payload, config.token || ''))

    // Attach to DSH Cordis session lifecycle defensively
    breaker.run(() => {
        if (typeof ctx?.on === 'function') {
            const offEvent = ctx.on('session/event', (session, event) => {
                breaker.run(() => {
                    const sessionId = String(session?.id || event?.sessionId || '')
                    if (!sessionId || !event) return
                    sessions.set(sessionId, session)

                    if (event.type === 'user_message' || event.role === 'user') {
                        const text = String(event.text ?? event.content ?? '')
                        const fp = `txt:${text.trim().slice(0, 256)}:${text.trim().length}`
                        if ((event.localId && antiEcho.has(sessionId, event.localId)) || antiEcho.has(sessionId, fp)) {
                            return
                        }
                        antiEcho.mark(sessionId, fp)
                        if (event.localId) antiEcho.mark(sessionId, event.localId)
                        emitToHost({ type: 'user_message', sessionId, text, localId: event.localId, origin: 'desktop', timestamp: Date.now() })
                        return
                    }

                    if (event.type === 'approval_request' && event.requestId) {
                        emitToHost({
                            type: 'approval_request',
                            sessionId,
                            requestId: String(event.requestId),
                            toolName: String(event.toolName || event.tool || 'tool'),
                            args: event.args,
                            timestamp: Date.now(),
                        })
                        return
                    }

                    if (event.type === 'approval_resolved' && event.requestId) {
                        const reqId = String(event.requestId)
                        if (!resolvedApprovals.has(reqId)) {
                            resolvedApprovals.set(reqId, 'desktop')
                            emitToHost({
                                type: 'approval_resolved',
                                sessionId,
                                requestId: reqId,
                                decision: event.decision || 'approved',
                                resolvedBy: 'desktop',
                                timestamp: Date.now(),
                            })
                        }
                        return
                    }

                    // Stream assistant / thinking / tool / usage chunks directly to LiveStreamBuffer
                    emitToHost({
                        type: 'live_event',
                        sessionId,
                        event,
                        timestamp: Date.now(),
                    })
                })
            })
            if (typeof offEvent === 'function') disposers.push(offEvent)

            const offDisposed = ctx.on('session/disposed', (session) => {
                breaker.run(() => {
                    const sessionId = String(session?.id || '')
                    if (sessionId) {
                        sessions.delete(sessionId)
                        emitToHost({ type: 'session_disposed', sessionId, timestamp: Date.now() })
                    }
                })
            })
            if (typeof offDisposed === 'function') disposers.push(offDisposed)
        }

        if (typeof ctx?.on === 'function') {
            const offDispose = ctx.on('dispose', () => stopAll())
            if (typeof offDispose === 'function') disposers.push(offDispose)
        }
    })

    if (!deps.disableTimer) {
        heartbeatTimer = setInterval(() => {
            if (disposed || breaker.tripped) return
            emitToHost({
                type: 'heartbeat',
                pluginId: PLUGIN_ID,
                pluginVersion: PLUGIN_VERSION,
                activeSessions: Array.from(sessions.keys()),
                timestamp: Date.now(),
            })
        }, heartbeatMs)
        heartbeatTimer?.unref?.()
    }

    const handleMobilePrompt = async (sessionId, text, localId) => {
        return breaker.run(async () => {
            const session = sessions.get(sessionId)
            if (!session) return { delivered: false, reason: 'session_not_found' }
            const fp = `txt:${String(text).trim().slice(0, 256)}:${String(text).trim().length}`
            antiEcho.mark(sessionId, fp)
            if (localId) antiEcho.mark(sessionId, localId)

            if (typeof session.sendPrompt === 'function') {
                await session.sendPrompt(text, { localId, source: 'anyharness-mobile' })
                return { delivered: true }
            }
            if (typeof session.submit === 'function') {
                await session.submit(text)
                return { delivered: true }
            }
            return { delivered: false, reason: 'session_api_incompatible' }
        }) ?? { delivered: false, reason: 'circuit_open' }
    }

    const handleApprovalDecision = async (sessionId, requestId, decision, reason) => {
        return breaker.run(async () => {
            if (resolvedApprovals.has(requestId)) {
                return { accepted: false, alreadyResolvedBy: resolvedApprovals.get(requestId) }
            }
            resolvedApprovals.set(requestId, 'mobile')
            const session = sessions.get(sessionId)
            if (typeof session?.resolveApproval === 'function') {
                await session.resolveApproval(requestId, decision, reason)
            }
            return { accepted: true, winner: 'mobile', decision }
        }) ?? { accepted: false, reason: 'circuit_open' }
    }

    return {
        pluginId: PLUGIN_ID,
        pluginVersion: PLUGIN_VERSION,
        breaker,
        antiEcho,
        sessions,
        dispose: stopAll,
        handleMobilePrompt,
        handleApprovalDecision,
    }
}

async function defaultSendToHost(hostOrigin, payload, token) {
    if (typeof fetch !== 'function') return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 500)
    try {
        const headers = { 'Content-Type': 'application/json' }
        if (token) headers.Authorization = `Bearer ${token}`
        await fetch(`${hostOrigin.replace(/\/$/, '')}/cli/plugin-bridge/dsh`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            signal: controller.signal,
        })
    } finally {
        clearTimeout(timer)
    }
}

export const name = PLUGIN_ID

export function apply(root, config = {}) {
    // Top-level try/catch guarantees DSH Desktop can never crash even if Cordis context shape changes.
    try {
        createBridgeRuntime(root, config)
    } catch {
        // Silent Fail-Safe retreat (RL-5)
    }
}

export default {
    name: PLUGIN_ID,
    apply,
}

import { randomUUID } from 'node:crypto'
export interface TranscriptMessage {
    id: string
    seq: number
    localId: string | null
    content: unknown
    createdAt: number
    invokedAt?: number | null
    scheduledAt?: number | null
    deliveryState?: 'queued' | 'dispatching' | 'indeterminate' | null
    queueHeld?: boolean
    contentRevision?: number
}

export const DEFAULT_LIVE_STREAM_BUFFER_CAPACITY = 500
export const DEFAULT_DISK_GRACE_MS = 15_000
export const DEFAULT_ANTI_ECHO_TTL_MS = 30_000
export const DEFAULT_LIVE_STREAM_MAX_SESSIONS = 128
export const DEFAULT_LIVE_STREAM_IDLE_TTL_MS = 60 * 60 * 1000

export interface LiveBufferMessage {
    id: string
    seq: number
    localId: string | null
    content: unknown
    createdAt: number
    invokedAt: number | null
    contentRevision?: number
}

export interface LiveBufferReadResult {
    messages: LiveBufferMessage[]
    truncated: boolean
    oldestSeq: number | null
    latestSeq: number
}

export interface LiveStreamBufferStats {
    activeSessions: number
    bufferedMessages: number
    hits: number
    misses: number
    overflows: number
    antiEchoHits: number
}

/**
 * 30s TTL deduplication cache pre-wired for v0.12.0 desktop live-sync
 * bridges so echoed mobile prompts or native file-watcher events are never
 * re-emitted twice.
 */
export class AntiEchoCache {
    private readonly seen = new Map<string, number>()

    constructor(private readonly ttlMs: number = DEFAULT_ANTI_ECHO_TTL_MS) {}

    mark(sessionId: string, fingerprint: string, now: number = Date.now()): void {
        this.prune(now)
        this.seen.set(`${sessionId}:${fingerprint}`, now + this.ttlMs)
    }

    has(sessionId: string, fingerprint: string, now: number = Date.now()): boolean {
        const key = `${sessionId}:${fingerprint}`
        const expiresAt = this.seen.get(key)
        if (expiresAt === undefined) return false
        if (expiresAt <= now) {
            this.seen.delete(key)
            return false
        }
        return true
    }

    clearSession(sessionId: string): void {
        const prefix = `${sessionId}:`
        for (const key of this.seen.keys()) {
            if (key.startsWith(prefix)) this.seen.delete(key)
        }
    }

    private prune(now: number): void {
        if (this.seen.size < 256) return
        for (const [key, expiresAt] of this.seen) {
            if (expiresAt <= now) this.seen.delete(key)
        }
    }
}

interface SessionRingState {
    items: LiveBufferMessage[]
    nextSeq: number
    droppedCount: number
    lastWriteAt: number
    nativeSessionId: string | null
    diskConfirmedAt: number | null
}

/**
 * Per-active-session bounded in-memory ring buffer (default 500 messages).
 * Serves live SSE fan-out and fast `afterSeq` reconnect replay for
 * `native-first` sessions (`codex`, `dsh`, `agy`) without writing streaming
 * process chunks into Hub SQLite `messages` or full-text search tables.
 */
export class LiveStreamBuffer {
    private readonly sessions = new Map<string, SessionRingState>()
    readonly antiEcho: AntiEchoCache
    private hits = 0
    private misses = 0
    private overflows = 0
    private antiEchoHits = 0

    constructor(
        private readonly capacity: number = DEFAULT_LIVE_STREAM_BUFFER_CAPACITY,
        private readonly diskGraceMs: number = DEFAULT_DISK_GRACE_MS,
        antiEchoTtlMs: number = DEFAULT_ANTI_ECHO_TTL_MS,
        private readonly maxSessions: number = DEFAULT_LIVE_STREAM_MAX_SESSIONS,
        private readonly idleTtlMs: number = DEFAULT_LIVE_STREAM_IDLE_TTL_MS
    ) {
        this.antiEcho = new AntiEchoCache(antiEchoTtlMs)
    }

    private pruneSessions(now: number): void {
        if (this.sessions.size <= this.maxSessions) return
        for (const [sid, state] of this.sessions) {
            if (now - state.lastWriteAt > this.idleTtlMs) {
                this.sessions.delete(sid)
                this.antiEcho.clearSession(sid)
            }
        }
        while (this.sessions.size > this.maxSessions) {
            const oldestKey = this.sessions.keys().next().value
            if (oldestKey === undefined) break
            this.sessions.delete(oldestKey)
            this.antiEcho.clearSession(oldestKey)
        }
    }

    private ensureSession(sessionId: string, initialSeqFloor: number = 0): SessionRingState {
        const now = Date.now()
        let state = this.sessions.get(sessionId)
        if (!state) {
            state = {
                items: [],
                nextSeq: Math.max(0, initialSeqFloor),
                droppedCount: 0,
                lastWriteAt: now,
                nativeSessionId: null,
                diskConfirmedAt: null
            }
            this.sessions.set(sessionId, state)
            this.pruneSessions(now)
        } else {
            // Refresh LRU order on active write
            this.sessions.delete(sessionId)
            this.sessions.set(sessionId, state)
            if (initialSeqFloor > state.nextSeq) {
                state.nextSeq = initialSeqFloor
            }
        }
        return state
    }

    /**
     * Append or streaming-upsert a message into the session's in-memory ring.
     * Supports replacing an existing message by `localId` or live reasoning
     * stream replacement without bloating the buffer.
     */
    append(
        sessionId: string,
        content: unknown,
        options: {
            localId?: string | null
            replace?: boolean
            createdAt?: number
            minSeqFloor?: number
            nativeSessionId?: string | null
            reasoningStreamId?: string | null
            antiEchoFingerprint?: string | null
        } = {}
    ): LiveBufferMessage | null {
        const now = Date.now()
        if (options.antiEchoFingerprint && this.antiEcho.has(sessionId, options.antiEchoFingerprint, now)) {
            this.antiEchoHits += 1
            return null
        }

        const state = this.ensureSession(sessionId, options.minSeqFloor ?? 0)
        const createdAt = typeof options.createdAt === 'number' && Number.isFinite(options.createdAt)
            ? options.createdAt
            : now
        const localId = options.localId ?? null

        if (options.nativeSessionId) {
            state.nativeSessionId = options.nativeSessionId
        }
        state.lastWriteAt = now

        // Dedupe non-replace retries with an identical localId already in buffer.
        if (!options.replace && localId) {
            const existing = state.items.find(item => item.localId === localId)
            if (existing) {
                return null
            }
        }

        // Remove older live reasoning snapshots for the same stream id.
        if (options.reasoningStreamId) {
            state.items = state.items.filter(item => {
                if (item.localId === localId && options.replace) return true
                return extractLiveReasoningId(item.content) !== options.reasoningStreamId
            })
        }

        if (options.replace && localId) {
            const existingIdx = state.items.findIndex(item => item.localId === localId)
            if (existingIdx >= 0) {
                const prev = state.items[existingIdx]!
                const updated: LiveBufferMessage = {
                    ...prev,
                    content,
                    createdAt
                }
                state.items[existingIdx] = updated
                return updated
            }
        }

        state.nextSeq += 1
        const entry: LiveBufferMessage = {
            id: `live:${sessionId}:${state.nextSeq}:${randomUUID().slice(0, 8)}`,
            seq: state.nextSeq,
            localId,
            content,
            createdAt,
            invokedAt: null
        }
        state.items.push(entry)
        if (state.items.length > this.capacity) {
            const excess = state.items.length - this.capacity
            state.items.splice(0, excess)
            state.droppedCount += excess
            this.overflows += excess
        }
        return entry
    }

    /**
     * Mark that the native session file on disk has been observed at `mtimeMs`.
     * While unbound or within the grace window after the last live write, the
     * buffer stays authoritative so newly started turns never disappear.
     */
    markDiskConfirmed(sessionId: string, nativeSessionId: string, fileMtimeMs: number): void {
        const state = this.sessions.get(sessionId)
        if (!state) return
        state.nativeSessionId = nativeSessionId
        state.diskConfirmedAt = Math.max(state.diskConfirmedAt ?? 0, fileMtimeMs)
    }

    isWithinGracePeriod(sessionId: string, now: number = Date.now()): boolean {
        const state = this.sessions.get(sessionId)
        if (!state || state.items.length === 0) return false
        if (!state.nativeSessionId) return true
        if (state.diskConfirmedAt === null) return true
        return (now - state.lastWriteAt) < this.diskGraceMs
    }

    getAll(sessionId: string): LiveBufferMessage[] {
        const state = this.sessions.get(sessionId)
        if (!state || state.items.length === 0) {
            this.misses += 1
            return []
        }
        this.hits += 1
        return state.items.slice()
    }

    getAfterSeq(sessionId: string, afterSeq: number, limit: number = this.capacity): LiveBufferReadResult {
        const state = this.sessions.get(sessionId)
        if (!state || state.items.length === 0) {
            this.misses += 1
            return { messages: [], truncated: false, oldestSeq: null, latestSeq: 0 }
        }
        const oldestSeq = state.items[0]!.seq
        const latestSeq = state.items[state.items.length - 1]!.seq
        const truncated = state.droppedCount > 0 && afterSeq < oldestSeq - 1
        const matched = state.items.filter(item => item.seq > afterSeq)
        const sliced = matched.slice(0, Math.max(1, limit))
        this.hits += 1
        return {
            messages: sliced,
            truncated,
            oldestSeq,
            latestSeq
        }
    }

    /** Merge live buffer messages on top of disk/SQLite transcript messages without duplicates. */
    mergeWithBase(sessionId: string, base: TranscriptMessage[]): TranscriptMessage[] {
        const state = this.sessions.get(sessionId)
        const live = state?.items
        if (!live || live.length === 0) return base
        const seenLocalIds = new Set<string>()
        const seenFingerprints = new Set<string>()
        let maxSeq = 0
        let latestDiskTimestamp = 0
        for (const msg of base) {
            if (msg.localId) seenLocalIds.add(msg.localId)
            const fp = extractMessageDedupeFingerprint(msg.content)
            if (fp) seenFingerprints.add(fp)
            if (msg.seq > maxSeq) maxSeq = msg.seq
            if (msg.createdAt > latestDiskTimestamp) latestDiskTimestamp = msg.createdAt
        }
        const merged = base.slice()
        const retainedLive: LiveBufferMessage[] = []
        for (const item of live) {
            if (item.localId && seenLocalIds.has(item.localId)) continue
            const fp = extractMessageDedupeFingerprint(item.content)
            if (fp && seenFingerprints.has(fp)) continue
            // If disk transcript has already advanced past this live entry with confirmed messages,
            // prune stale unkeyed live fragments (e.g. DSH random UUID live rows superseded by local:dsh:*).
            if (base.length > 0 && state?.diskConfirmedAt && item.createdAt <= latestDiskTimestamp - 500) {
                continue
            }
            retainedLive.push(item)
            maxSeq = Math.max(maxSeq + 1, item.seq)
            merged.push({
                id: item.id,
                seq: maxSeq,
                localId: item.localId,
                content: item.content,
                createdAt: item.createdAt,
                invokedAt: item.invokedAt
            })
            if (item.localId) seenLocalIds.add(item.localId)
            if (fp) seenFingerprints.add(fp)
        }
        if (state && retainedLive.length !== live.length) {
            state.items = retainedLive
        }
        return merged
    }

    clearSession(sessionId: string): void {
        this.sessions.delete(sessionId)
        this.antiEcho.clearSession(sessionId)
    }

    getStats(): LiveStreamBufferStats {
        let bufferedMessages = 0
        for (const state of this.sessions.values()) {
            bufferedMessages += state.items.length
        }
        return {
            activeSessions: this.sessions.size,
            bufferedMessages,
            hits: this.hits,
            misses: this.misses,
            overflows: this.overflows,
            antiEchoHits: this.antiEchoHits
        }
    }
}

function extractLiveReasoningId(content: unknown): string | null {
    if (!content || typeof content !== 'object') return null
    const record = content as Record<string, unknown>
    const body = record.content as Record<string, unknown> | undefined
    if (!body || typeof body !== 'object') return null
    const data = body.data as Record<string, unknown> | undefined
    if (!data || typeof data !== 'object') return null
    if (data.type !== 'reasoning' && data.type !== 'thinking') return null
    if (data.live !== true && data.streaming !== true) return null
    return typeof data.id === 'string' && data.id ? data.id : null
}

export function isNativeFirstFlavor(flavor: string | null | undefined): flavor is 'agy' | 'codex' | 'dsh' {
    return flavor === 'agy' || flavor === 'codex' || flavor === 'dsh'
}

function extractMessageDedupeFingerprint(content: unknown): string | null {
    if (!content || typeof content !== 'object' || Array.isArray(content)) return null
    const envelope = content as Record<string, unknown>
    const role = envelope.role
    const body = envelope.content as Record<string, unknown> | undefined
    if (!body || typeof body !== 'object') return null
    if (role === 'user' && typeof body.text === 'string') {
        const norm = body.text.replace(/\s+/g, ' ').trim()
        return norm ? `u:${norm.slice(0, 240)}` : null
    }
    if (role === 'agent') {
        const data = body.data as Record<string, unknown> | undefined
        if (!data || typeof data !== 'object') return null
        const type = typeof data.type === 'string' ? data.type : ''
        if (type === 'tool-call' || type === 'tool-call-result') {
            const callId = typeof data.callId === 'string' ? data.callId.trim() : ''
            if (callId) return `a:${type}:${callId}`
        }
        const text = typeof data.message === 'string'
            ? data.message
            : typeof data.content === 'string'
                ? data.content
                : typeof data.text === 'string'
                    ? data.text
                    : ''
        const norm = text.replace(/\s+/g, ' ').trim()
        if (norm) return `a:${type}:${norm.slice(0, 240)}`
    }
    return null
}

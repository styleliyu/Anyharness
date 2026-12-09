export const DEFAULT_CONNECTOR_ANTI_ECHO_TTL_MS = 30_000

/**
 * 30s TTL deduplication cache for desktop live-sync bridges (RL-4).
 * Prevents mobile -> desktop -> mobile or desktop -> mobile -> desktop echo loops.
 */
export class ConnectorAntiEchoCache {
    private readonly seen = new Map<string, number>()

    constructor(private readonly ttlMs: number = DEFAULT_CONNECTOR_ANTI_ECHO_TTL_MS) {}

    private key(sessionId: string, fingerprint: string): string {
        return `${sessionId}:${fingerprint}`
    }

    mark(sessionId: string, fingerprint: string, now: number = Date.now()): void {
        this.prune(now)
        this.seen.set(this.key(sessionId, fingerprint), now + this.ttlMs)
    }

    has(sessionId: string, fingerprint: string, now: number = Date.now()): boolean {
        const k = this.key(sessionId, fingerprint)
        const expiresAt = this.seen.get(k)
        if (expiresAt === undefined) return false
        if (expiresAt <= now) {
            this.seen.delete(k)
            return false
        }
        return true
    }

    /** Returns true if this fingerprint was already seen (echo); otherwise marks it and returns false. */
    consumeOrMark(sessionId: string, fingerprint: string, now: number = Date.now()): boolean {
        if (this.has(sessionId, fingerprint, now)) {
            return true
        }
        this.mark(sessionId, fingerprint, now)
        return false
    }

    clearSession(sessionId: string): void {
        const prefix = `${sessionId}:`
        for (const k of this.seen.keys()) {
            if (k.startsWith(prefix)) this.seen.delete(k)
        }
    }

    private prune(now: number): void {
        if (this.seen.size < 256) return
        for (const [k, exp] of this.seen) {
            if (exp <= now) this.seen.delete(k)
        }
    }
}

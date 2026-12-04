/**
 * Lightweight sliding-window failure rate limiter for authentication endpoints (RL-5).
 * Only failed attempts consume quota; successful auth resets the caller's bucket.
 */
export class AuthFailureRateLimiter {
    private readonly buckets = new Map<string, number[]>()
    private readonly maxBuckets = 1024

    constructor(
        private readonly maxFailures: number = 10,
        private readonly windowMs: number = 60_000,
        private readonly now: () => number = Date.now
    ) {}

    check(key: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
        const now = this.now()
        const cutoff = now - this.windowMs
        const recent = this.pruneKey(key, cutoff)
        if (recent.length < this.maxFailures) {
            return { allowed: true }
        }
        const oldest = recent[0] ?? now
        const retryAfterMs = Math.max(1_000, oldest + this.windowMs - now)
        return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) }
    }

    recordFailure(key: string): void {
        const now = this.now()
        const cutoff = now - this.windowMs
        const recent = this.pruneKey(key, cutoff)
        recent.push(now)
        this.buckets.set(key, recent)
        if (this.buckets.size > this.maxBuckets) {
            const firstKey = this.buckets.keys().next().value
            if (firstKey !== undefined && firstKey !== key) {
                this.buckets.delete(firstKey)
            }
        }
    }

    recordSuccess(key: string): void {
        this.buckets.delete(key)
    }

    private pruneKey(key: string, cutoff: number): number[] {
        const existing = this.buckets.get(key)
        if (!existing) return []
        const filtered = existing.filter((ts) => ts > cutoff)
        if (filtered.length === 0) {
            this.buckets.delete(key)
        } else if (filtered.length !== existing.length) {
            this.buckets.set(key, filtered)
        }
        return filtered
    }
}

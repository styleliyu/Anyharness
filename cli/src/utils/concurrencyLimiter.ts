/**
 * Lightweight bounded concurrency limiter + TTL cache for Git / filesystem /
 * executable probes (v0.11.0 Stage 2 · RL-3).
 *
 * Ensures heavy directory / Git scans never saturate the Bun event loop or
 * spawn unbounded concurrent child processes on Windows.
 */
export class ConcurrencyLimiter {
    private active = 0
    private readonly queue: Array<() => void> = []
    public readonly maxConcurrency: number

    constructor(maxConcurrency = 2) {
        if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
            throw new Error(`maxConcurrency must be a positive integer, got ${maxConcurrency}`)
        }
        this.maxConcurrency = maxConcurrency
    }

    get runningCount(): number {
        return this.active
    }

    get pendingCount(): number {
        return this.queue.length
    }

    async run<T>(task: () => Promise<T>): Promise<T> {
        if (this.active >= this.maxConcurrency) {
            await new Promise<void>((resolve) => {
                this.queue.push(resolve)
            })
        }
        this.active += 1
        try {
            return await task()
        } finally {
            this.active -= 1
            const next = this.queue.shift()
            if (next) next()
        }
    }
}

export class TtlValueCache<T> {
    private readonly entries = new Map<string, { value: T; expiresAt: number }>()
    private readonly ttlMs: number

    constructor(ttlMs = 30_000) {
        this.ttlMs = ttlMs
    }

    get(key: string, now = Date.now()): T | undefined {
        const entry = this.entries.get(key)
        if (!entry) return undefined
        if (now >= entry.expiresAt) {
            this.entries.delete(key)
            return undefined
        }
        return entry.value
    }

    set(key: string, value: T, now = Date.now()): T {
        this.entries.set(key, { value, expiresAt: now + this.ttlMs })
        return value
    }

    clear(): void {
        this.entries.clear()
    }

    get size(): number {
        return this.entries.size
    }
}

/** Shared global limiter capping concurrent Git status/branch scans to 2 (RL-3). */
export const gitScanLimiter = new ConcurrencyLimiter(2)

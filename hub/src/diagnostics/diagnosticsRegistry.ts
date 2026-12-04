const MAX_LATENCY_SAMPLES = 200

export interface DiagnosticsSnapshot {
    generatedAt: number
    process: {
        uptimeSec: number
        rssBytes: number
    }
    sse: {
        activeConnections: number
        resumeOk: number
        resumeGap: number
        backpressureDrops: number
    }
    rpc: {
        total: number
        errors: number
        timeouts: number
        recentP95Ms: number | null
    }
}

/**
 * Lightweight in-memory diagnostics registry (zero external dependencies).
 * Keeps O(1) counters plus a fixed-size circular latency buffer so memory
 * stays strictly bounded (< 64 KiB) and snapshot() completes in < 1 ms.
 */
export class DiagnosticsRegistry {
    private readonly startedAtMs: number
    private activeConnections = 0
    private resumeOk = 0
    private resumeGap = 0
    private backpressureDrops = 0
    private rpcTotal = 0
    private rpcErrors = 0
    private rpcTimeouts = 0
    private readonly latencySamples: number[] = []
    private latencyIndex = 0

    constructor(nowMs: number = Date.now()) {
        this.startedAtMs = nowMs
    }

    setActiveConnections(count: number): void {
        this.activeConnections = Math.max(0, Math.floor(count))
    }

    recordSseResume(verdict: 'ok' | 'gap'): void {
        if (verdict === 'ok') {
            this.resumeOk += 1
        } else {
            this.resumeGap += 1
        }
    }

    recordSseBackpressureDrop(): void {
        this.backpressureDrops += 1
    }

    recordRpc(durationMs: number, outcome: 'ok' | 'error' | 'timeout'): void {
        this.rpcTotal += 1
        if (outcome === 'error') {
            this.rpcErrors += 1
        } else if (outcome === 'timeout') {
            this.rpcTimeouts += 1
        }
        const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0
        if (this.latencySamples.length < MAX_LATENCY_SAMPLES) {
            this.latencySamples.push(safeDuration)
        } else {
            this.latencySamples[this.latencyIndex] = safeDuration
            this.latencyIndex = (this.latencyIndex + 1) % MAX_LATENCY_SAMPLES
        }
    }

    computeRecentP95Ms(): number | null {
        if (this.latencySamples.length === 0) return null
        const sorted = [...this.latencySamples].sort((a, b) => a - b)
        const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))
        return Math.round(sorted[idx] * 100) / 100
    }

    snapshot(nowMs: number = Date.now()): DiagnosticsSnapshot {
        const mem = process.memoryUsage()
        return {
            generatedAt: nowMs,
            process: {
                uptimeSec: Math.max(0, Math.floor((nowMs - this.startedAtMs) / 1000)),
                rssBytes: mem.rss
            },
            sse: {
                activeConnections: this.activeConnections,
                resumeOk: this.resumeOk,
                resumeGap: this.resumeGap,
                backpressureDrops: this.backpressureDrops
            },
            rpc: {
                total: this.rpcTotal,
                errors: this.rpcErrors,
                timeouts: this.rpcTimeouts,
                recentP95Ms: this.computeRecentP95Ms()
            }
        }
    }
}

export const defaultDiagnosticsRegistry = new DiagnosticsRegistry()

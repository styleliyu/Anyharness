export function isStrictLoopbackUrl(rawUrl: string): boolean

export class PluginAntiEchoCache {
    constructor(ttlMs?: number)
    mark(sessionId: string, fingerprint: string, now?: number): void
    has(sessionId: string, fingerprint: string, now?: number): boolean
}

export class FailSafeCircuitBreaker {
    failures: number
    tripped: boolean
    lastError: string | null
    constructor(maxFailures?: number, onTripped?: ((err: string | null) => void) | null)
    run<T>(fn: () => T): T | undefined
    recordFailure(err: unknown): void
    reset(): void
}

export function createBridgeRuntime(
    ctx: unknown,
    config?: Record<string, unknown>,
    deps?: Record<string, unknown>
): {
    pluginId: string
    pluginVersion: string
    breaker: FailSafeCircuitBreaker
    antiEcho: PluginAntiEchoCache
    dispose: () => void
    handleMobilePrompt: (sessionId: string, text: string, localId?: string) => Promise<{ delivered: boolean; reason?: string }>
    handleApprovalDecision: (sessionId: string, requestId: string, decision: string, reason?: string) => Promise<{ accepted: boolean; winner?: string; decision?: string; alreadyResolvedBy?: string; reason?: string }>
}

export const name: string
export function apply(root: unknown, config?: Record<string, unknown>): void

declare const plugin: {
    name: string
    apply: typeof apply
}
export default plugin

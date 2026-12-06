import {
    BUILTIN_CONNECTOR_MANIFESTS,
    isDesktopBridgeTransport,
    transportToBridgeChannel,
    type AgentConnectorManifest,
    type ConnectorBridgeChannel,
    type ConnectorHealthSnapshot,
    type ConnectorHealthState,
    type ConnectorTransportKind,
} from '@hapi/protocol'
import type {
    AgentConnector,
    ConnectorDiagnosticEntry,
    ConnectorTransportSlot,
    TransportProbeResult,
} from './types'

export const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 500
export const DEFAULT_HEALTH_CACHE_TTL_MS = 5_000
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

export interface TransportSelection {
    connectorId: string
    selectedTransport: ConnectorTransportKind | null
    bridgeChannel: ConnectorBridgeChannel
    bridgeTarget?: string
    fallbackUsed: boolean
    reason?: string
    health: ConnectorHealthSnapshot
}

async function runProbeWithTimeout(
    slot: ConnectorTransportSlot,
    timeoutMs: number
): Promise<TransportProbeResult> {
    const start = Date.now()
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
        const result = await Promise.race<TransportProbeResult>([
            slot.probe(timeoutMs),
            new Promise<TransportProbeResult>((resolve) => {
                timer = setTimeout(() => {
                    resolve({
                        available: false,
                        latencyMs: Date.now() - start,
                        reason: `probe timeout after ${timeoutMs}ms`,
                    })
                }, timeoutMs)
            }),
        ])
        return {
            ...result,
            latencyMs: result.latencyMs ?? (Date.now() - start),
        }
    } catch (error) {
        return {
            available: false,
            latencyMs: Date.now() - start,
            reason: error instanceof Error ? error.message : String(error),
        }
    } finally {
        if (timer) clearTimeout(timer)
    }
}

interface CachedHealthEntry {
    selection: TransportSelection
    expiresAt: number
}

/**
 * Lightweight ConnectorRegistry & HealthMonitor (v0.12.0 FR-0.1).
 * Orchestrates ordered transport preference (desktop-bridge first, headless CLI fallback),
 * <= 500ms short-timeout health probes with TTL caching, and unified diagnostics.
 */
export class ConnectorRegistry {
    private readonly connectors = new Map<string, AgentConnector>()
    private readonly healthCache = new Map<string, CachedHealthEntry>()
    readonly antiEcho = new ConnectorAntiEchoCache()

    constructor(
        private readonly options: {
            probeTimeoutMs?: number
            cacheTtlMs?: number
        } = {}
    ) {}

    register(connector: AgentConnector): void {
        this.connectors.set(connector.manifest.id, connector)
        this.healthCache.delete(connector.manifest.id)
    }

    unregister(id: string): boolean {
        this.healthCache.delete(id)
        return this.connectors.delete(id)
    }

    get(id: string): AgentConnector | undefined {
        return this.connectors.get(id)
    }

    list(): AgentConnector[] {
        return Array.from(this.connectors.values())
    }

    listManifests(): AgentConnectorManifest[] {
        return this.list().map(c => c.manifest)
    }

    clearHealthCache(id?: string): void {
        if (id) this.healthCache.delete(id)
        else this.healthCache.clear()
    }

    /**
     * Evaluate ordered transport stack for a connector and pick the best healthy transport.
     * Respects <= 500ms per-slot probe budget and caches results for `cacheTtlMs`.
     */
    async selectTransport(
        id: string,
        opts: { force?: boolean; timeoutMs?: number; now?: number } = {}
    ): Promise<TransportSelection | null> {
        const connector = this.connectors.get(id)
        if (!connector) return null

        const now = opts.now ?? Date.now()
        const cacheTtlMs = this.options.cacheTtlMs ?? DEFAULT_HEALTH_CACHE_TTL_MS
        const cached = this.healthCache.get(id)
        if (!opts.force && cached && cached.expiresAt > now) {
            return cached.selection
        }

        const timeoutMs = opts.timeoutMs ?? this.options.probeTimeoutMs ?? DEFAULT_HEALTH_PROBE_TIMEOUT_MS
        const orderedSlots = [...connector.transports].sort((a, b) => a.priority - b.priority)

        let selectedSlot: ConnectorTransportSlot | null = null
        let selectedResult: TransportProbeResult | null = null
        let installed = false
        let loggedIn = false
        let desktopRunning = false
        let lastReason: string | undefined
        let totalLatencyMs = 0

        for (let i = 0; i < orderedSlots.length; i += 1) {
            const slot = orderedSlots[i]!
            const probe = await runProbeWithTimeout(slot, timeoutMs)
            totalLatencyMs += probe.latencyMs ?? 0
            if (probe.installed) installed = true
            if (probe.loggedIn) loggedIn = true
            if (probe.desktopRunning) desktopRunning = true
            if (probe.reason && !probe.available) lastReason = probe.reason

            if (probe.available && !selectedSlot) {
                selectedSlot = slot
                selectedResult = probe
                if (isDesktopBridgeTransport(slot.kind)) {
                    desktopRunning = true
                }
                installed = true
                break
            }
        }

        const activeTransport = selectedSlot?.kind ?? null
        const primarySlot = orderedSlots[0] ?? null
        const fallbackUsed = Boolean(
            selectedSlot
            && primarySlot
            && selectedSlot.kind !== primarySlot.kind
        )

        let state: ConnectorHealthState
        if (activeTransport && isDesktopBridgeTransport(activeTransport)) {
            state = 'desktop-live'
        } else if (activeTransport) {
            state = fallbackUsed && primarySlot && isDesktopBridgeTransport(primarySlot.kind)
                ? 'cli-ready'
                : 'cli-ready'
        } else if (!installed) {
            state = 'unconfigured'
        } else {
            state = 'unavailable'
        }

        const health: ConnectorHealthSnapshot = {
            id,
            installed,
            loggedIn,
            desktopRunning,
            activeTransport,
            state,
            latencyMs: totalLatencyMs,
            reason: selectedResult?.reason ?? lastReason,
            checkedAt: now,
        }

        const selection: TransportSelection = {
            connectorId: id,
            selectedTransport: activeTransport,
            bridgeChannel: transportToBridgeChannel(activeTransport),
            bridgeTarget: selectedResult?.target,
            fallbackUsed,
            reason: health.reason,
            health,
        }

        this.healthCache.set(id, {
            selection,
            expiresAt: now + cacheTtlMs,
        })

        return selection
    }

    async probeAll(opts: { force?: boolean; timeoutMs?: number } = {}): Promise<ConnectorHealthSnapshot[]> {
        const results = await Promise.all(
            this.list().map(c => this.selectTransport(c.manifest.id, opts))
        )
        return results
            .filter((r): r is TransportSelection => r !== null)
            .map(r => r.health)
    }

    async getDiagnostics(opts: { force?: boolean; timeoutMs?: number } = {}): Promise<ConnectorDiagnosticEntry[]> {
        const entries = await Promise.all(
            this.list().map(async (connector): Promise<ConnectorDiagnosticEntry | null> => {
                const selection = await this.selectTransport(connector.manifest.id, opts)
                if (!selection) return null
                return {
                    id: connector.manifest.id,
                    displayName: connector.manifest.displayName,
                    source: connector.manifest.source,
                    health: selection.health,
                    transportStack: [...connector.transports]
                        .sort((a, b) => a.priority - b.priority)
                        .map(s => s.kind),
                    selectedBridgeChannel: selection.bridgeChannel,
                    bridgeTarget: selection.bridgeTarget,
                }
            })
        )
        return entries.filter((e): e is ConnectorDiagnosticEntry => e !== null)
    }
}

export interface BuiltinConnectorProbes {
    agyCdpProbe?: (timeoutMs: number) => Promise<TransportProbeResult>
    codexDaemonProbe?: (timeoutMs: number) => Promise<TransportProbeResult>
    codexStandaloneProbe?: (timeoutMs: number) => Promise<TransportProbeResult>
    dshPluginProbe?: (timeoutMs: number) => Promise<TransportProbeResult>
    dshAcpProbe?: (timeoutMs: number) => Promise<TransportProbeResult>
    agyCliProbe?: (timeoutMs: number) => Promise<TransportProbeResult>
}

const unavailableProbe = (reason: string) => async (): Promise<TransportProbeResult> => ({
    available: false,
    installed: false,
    desktopRunning: false,
    reason,
})

/**
 * Builds the default thin registry with the 3 builtin primary connectors (`agy`, `codex`, `dsh`)
 * wired to their ordered transport stacks.
 */
export function createBuiltinConnectorRegistry(probes: BuiltinConnectorProbes = {}): ConnectorRegistry {
    const registry = new ConnectorRegistry()
    const byId = new Map(BUILTIN_CONNECTOR_MANIFESTS.map(m => [m.id, m]))

    const agyManifest = byId.get('agy')!
    registry.register({
        manifest: agyManifest,
        transports: [
            {
                kind: 'electron-cdp',
                priority: 1,
                probe: probes.agyCdpProbe ?? unavailableProbe('antigravity desktop CDP port (9333) not enabled'),
            },
            {
                kind: 'stream-json-cli',
                priority: 2,
                probe: probes.agyCliProbe ?? unavailableProbe('agy CLI probe not wired'),
            },
        ],
        getCapabilities: () => agyManifest.capabilities,
    })

    const codexManifest = byId.get('codex')!
    registry.register({
        manifest: codexManifest,
        transports: [
            {
                kind: 'shared-daemon',
                priority: 1,
                probe: probes.codexDaemonProbe ?? unavailableProbe('codex shared daemon not running'),
            },
            {
                kind: 'standalone-app-server',
                priority: 2,
                probe: probes.codexStandaloneProbe ?? unavailableProbe('codex standalone app-server probe not wired'),
            },
        ],
        getCapabilities: () => codexManifest.capabilities,
    })

    const dshManifest = byId.get('dsh')!
    registry.register({
        manifest: dshManifest,
        transports: [
            {
                kind: 'desktop-plugin-bridge',
                priority: 1,
                probe: probes.dshPluginProbe ?? unavailableProbe('dsh desktop plugin bridge not connected'),
            },
            {
                kind: 'acp-stdio',
                priority: 2,
                probe: probes.dshAcpProbe ?? unavailableProbe('dsh acp probe not wired'),
            },
        ],
        getCapabilities: () => dshManifest.capabilities,
    })

    return registry
}

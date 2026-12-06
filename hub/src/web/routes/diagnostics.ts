import { Hono } from 'hono'
import type { DiagnosticsRegistry } from '../../diagnostics/diagnosticsRegistry'
import type { SSEManager } from '../../sse/sseManager'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

export function createDiagnosticsRoutes(options: {
    diagnostics: DiagnosticsRegistry
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/diagnostics', (c) => {
        c.header('Cache-Control', 'no-store')
        const namespace = c.get('namespace')
        const sse = options.getSseManager()
        if (sse) {
            options.diagnostics.setActiveConnections(sse.getActiveConnectionCount())
        }
        const engine = options.getSyncEngine()
        const machines = engine
            ? engine.getMachinesByNamespace(namespace)
                .filter((m) => m.active)
                .map((m) => ({
                    id: m.id,
                    host: m.metadata?.host ?? null,
                    displayName: m.metadata?.displayName ?? null,
                    platform: m.metadata?.platform ?? null,
                    active: m.active,
                    activeAt: m.activeAt,
                    health: m.health ?? null
                }))
            : []

        const liveStreamBuffer = engine?.liveStreamBuffer?.getStats() ?? null
        const nativeTranscriptReader = engine?.nativeTranscriptReader?.getStats() ?? null
        const hostMode = process.env.HAPI_HOST_MODE === 'unified' ? 'unified-host' : 'standalone-hub'

        return c.json({
            ...options.diagnostics.snapshot(),
            hostMode,
            storageMode: 'native-first',
            liveStreamBuffer,
            nativeTranscriptReader,
            machines
        })
    })

    return app
}

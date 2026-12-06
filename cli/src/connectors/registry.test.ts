import { describe, expect, it } from 'vitest'
import {
    ConnectorAntiEchoCache,
    ConnectorRegistry,
    createBuiltinConnectorRegistry,
} from './registry'

describe('ConnectorRegistry & HealthMonitor (v0.12.0 Stage 0)', () => {
    it('selects desktop-bridge transport first when healthy and falls back to CLI when unavailable', async () => {
        let desktopUp = true
        const registry = createBuiltinConnectorRegistry({
            dshPluginProbe: async () => ({
                available: desktopUp,
                installed: true,
                loggedIn: true,
                desktopRunning: desktopUp,
                target: 'dsh-desktop',
                reason: desktopUp ? undefined : 'DSH Desktop 未运行',
            }),
            dshAcpProbe: async () => ({
                available: true,
                installed: true,
                loggedIn: true,
                desktopRunning: false,
            }),
        })

        const first = await registry.selectTransport('dsh', { force: true })
        expect(first?.selectedTransport).toBe('desktop-plugin-bridge')
        expect(first?.bridgeChannel).toBe('desktop-bridge')
        expect(first?.bridgeTarget).toBe('dsh-desktop')
        expect(first?.fallbackUsed).toBe(false)
        expect(first?.health.state).toBe('desktop-live')

        // Simulate DSH Desktop closed -> automatic fallback to acp-stdio
        desktopUp = false
        const second = await registry.selectTransport('dsh', { force: true })
        expect(second?.selectedTransport).toBe('acp-stdio')
        expect(second?.bridgeChannel).toBe('cli-headless')
        expect(second?.fallbackUsed).toBe(true)
        expect(second?.health.state).toBe('cli-ready')
    })

    it('enforces <= 500ms short-timeout probe and falls back cleanly on slow desktop probe', async () => {
        const registry = createBuiltinConnectorRegistry({
            codexDaemonProbe: async () => new Promise(() => {
                // Intentionally hang forever to verify timeout guard
            }),
            codexStandaloneProbe: async () => ({
                available: true,
                installed: true,
                loggedIn: true,
            }),
        })

        const start = Date.now()
        const sel = await registry.selectTransport('codex', { force: true, timeoutMs: 80 })
        const elapsed = Date.now() - start

        expect(elapsed).toBeLessThan(400)
        expect(sel?.selectedTransport).toBe('standalone-app-server')
        expect(sel?.bridgeChannel).toBe('cli-headless')
        expect(sel?.fallbackUsed).toBe(true)
    })

    it('caches health snapshots within TTL and returns unified diagnostics', async () => {
        let probeCalls = 0
        const registry = createBuiltinConnectorRegistry({
            agyCliProbe: async () => {
                probeCalls += 1
                return { available: true, installed: true, loggedIn: true }
            },
        })

        await registry.selectTransport('agy', { now: 1000 })
        await registry.selectTransport('agy', { now: 2000 })
        expect(probeCalls).toBe(1)

        await registry.selectTransport('agy', { now: 10_000 })
        expect(probeCalls).toBe(2)

        const diagnostics = await registry.getDiagnostics()
        expect(diagnostics.map(d => d.id)).toEqual(['agy', 'codex', 'dsh'])
        expect(diagnostics.find(d => d.id === 'codex')?.transportStack).toEqual(['shared-daemon', 'standalone-app-server'])
    })

    it('deduplicates echoes with 30s TTL in ConnectorAntiEchoCache', () => {
        const cache = new ConnectorAntiEchoCache(30_000)
        expect(cache.consumeOrMark('s1', 'local-1', 1_000)).toBe(false)
        expect(cache.consumeOrMark('s1', 'local-1', 15_000)).toBe(true)
        expect(cache.consumeOrMark('s1', 'local-1', 31_001)).toBe(false)
        expect(cache.has('s2', 'local-1', 31_001)).toBe(false)

        cache.clearSession('s1')
        expect(cache.has('s1', 'local-1', 31_002)).toBe(false)
    })

    it('supports unregistering custom connectors', () => {
        const registry = new ConnectorRegistry()
        expect(registry.list()).toEqual([])
        expect(registry.unregister('missing')).toBe(false)
    })
})

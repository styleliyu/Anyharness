import { describe, expect, it } from 'bun:test'
import {
    BUILTIN_CONNECTOR_MANIFESTS,
    CONNECTOR_CAPABILITY_KEYS,
    AgentConnectorManifestSchema,
    ConnectorHealthSnapshotSchema,
    CustomAcpAgentConfigSchema,
    buildCustomAcpManifest,
    isDesktopBridgeTransport,
    mergeConnectorManifests,
    transportToBridgeChannel,
} from './connectorContract'
import { MetadataSchema } from './schemas'
import { toSessionSummaryMetadata } from './sessionSummary'
import { APP_ERROR_CODES, APP_ERROR_MESSAGES_ZH } from './errorCodes'

describe('connectorContract (v0.12.0 Stage 0)', () => {
    it('defines exactly 16 capability flags and validates builtin manifests', () => {
        expect(CONNECTOR_CAPABILITY_KEYS.length).toBe(16)
        expect(BUILTIN_CONNECTOR_MANIFESTS.map(m => m.id)).toEqual(['agy', 'codex', 'dsh'])

        for (const manifest of BUILTIN_CONNECTOR_MANIFESTS) {
            const parsed = AgentConnectorManifestSchema.parse(manifest)
            expect(Object.keys(parsed.capabilities).sort()).toEqual([...CONNECTOR_CAPABILITY_KEYS].sort())
        }
    })

    it('keeps codex on native strongest protocols rather than downgrading to acp', () => {
        const codex = BUILTIN_CONNECTOR_MANIFESTS.find(m => m.id === 'codex')!
        expect(codex.supportedTransports).toEqual(['shared-daemon', 'standalone-app-server'])
        expect(codex.capabilities.turnDiff).toBe(true)
        expect(codex.capabilities.steerMidTurn).toBe(true)
        expect(codex.capabilities.liveDesktopSync).toBe(true)
    })

    it('builds and merges custom ACP manifests without overwriting builtins', () => {
        const custom = CustomAcpAgentConfigSchema.parse({
            id: 'opencode-acp',
            displayName: 'OpenCode ACP',
            command: 'opencode',
            args: ['acp'],
            capabilitiesOverride: { turnDiff: true },
        })
        const manifest = buildCustomAcpManifest(custom)
        expect(manifest.source).toBe('acp-custom')
        expect(manifest.supportedTransports).toEqual(['acp-stdio'])
        expect(manifest.usageReporting).toBe('unavailable')
        expect(manifest.capabilities.turnDiff).toBe(true)
        expect(manifest.capabilities.liveDesktopSync).toBe(false)

        // Builtin collision must be ignored
        const collision = CustomAcpAgentConfigSchema.parse({
            id: 'codex',
            displayName: 'Fake Codex ACP',
            command: 'codex-acp',
            args: [],
        })
        const merged = mergeConnectorManifests([collision, custom])
        expect(merged.map(m => m.id)).toEqual(['agy', 'codex', 'dsh', 'opencode-acp'])
        expect(merged.find(m => m.id === 'codex')?.source).toBe('builtin')
    })

    it('maps desktop bridge transports and validates health snapshots', () => {
        expect(isDesktopBridgeTransport('desktop-plugin-bridge')).toBe(true)
        expect(isDesktopBridgeTransport('shared-daemon')).toBe(true)
        expect(isDesktopBridgeTransport('electron-cdp')).toBe(true)
        expect(isDesktopBridgeTransport('acp-stdio')).toBe(false)
        expect(transportToBridgeChannel('shared-daemon')).toBe('desktop-bridge')
        expect(transportToBridgeChannel('standalone-app-server')).toBe('cli-headless')

        const health = ConnectorHealthSnapshotSchema.parse({
            id: 'dsh',
            installed: true,
            loggedIn: true,
            desktopRunning: true,
            activeTransport: 'desktop-plugin-bridge',
            state: 'desktop-live',
            latencyMs: 18,
            checkedAt: Date.now(),
        })
        expect(health.state).toBe('desktop-live')
    })

    it('keeps MetadataSchema and SessionSummaryMetadata optional for bridgeChannel/bridgeTarget', () => {
        const legacy = MetadataSchema.parse({ path: '/repo', host: 'win-box' })
        expect(legacy.bridgeChannel).toBeUndefined()
        expect(legacy.bridgeTarget).toBeUndefined()
        const legacySummary = toSessionSummaryMetadata(legacy)
        expect(legacySummary?.bridgeChannel).toBeUndefined()

        const bridged = MetadataSchema.parse({
            path: '/repo',
            host: 'win-box',
            bridgeChannel: 'desktop-bridge',
            bridgeTarget: 'dsh-desktop',
        })
        expect(bridged.bridgeChannel).toBe('desktop-bridge')
        expect(bridged.bridgeTarget).toBe('dsh-desktop')
        const bridgedSummary = toSessionSummaryMetadata(bridged)
        expect(bridgedSummary?.bridgeChannel).toBe('desktop-bridge')
        expect(bridgedSummary?.bridgeTarget).toBe('dsh-desktop')
    })

    it('defines bridge error codes with Chinese messages', () => {
        expect(APP_ERROR_CODES.BRIDGE_UNAVAILABLE).toBe('bridge_unavailable')
        expect(APP_ERROR_CODES.BRIDGE_DISCONNECTED).toBe('bridge_disconnected')
        expect(APP_ERROR_CODES.BRIDGE_SETUP_REQUIRED).toBe('bridge_setup_required')
        expect(APP_ERROR_CODES.BRIDGE_UI_MISMATCH).toBe('BRIDGE_UI_MISMATCH')
        expect(APP_ERROR_CODES.BRIDGE_CONVERSATION_MISMATCH).toBe('bridge_conversation_mismatch')
        expect(APP_ERROR_MESSAGES_ZH[APP_ERROR_CODES.BRIDGE_UNAVAILABLE]).toContain('CLI')
        expect(APP_ERROR_MESSAGES_ZH[APP_ERROR_CODES.BRIDGE_DISCONNECTED]).toContain('CLI')
        expect(APP_ERROR_MESSAGES_ZH[APP_ERROR_CODES.BRIDGE_SETUP_REQUIRED]).toContain('插件')
        expect(APP_ERROR_MESSAGES_ZH[APP_ERROR_CODES.BRIDGE_UI_MISMATCH]).toContain('CLI')
        expect(APP_ERROR_MESSAGES_ZH[APP_ERROR_CODES.BRIDGE_CONVERSATION_MISMATCH]).toContain('窗口')
    })

    it('wires agy manifest to electron-cdp slot #1 with stream-json-cli fallback', () => {
        const agy = BUILTIN_CONNECTOR_MANIFESTS.find(m => m.id === 'agy')!
        expect(agy.supportedTransports).toEqual(['electron-cdp', 'stream-json-cli'])
    })
})

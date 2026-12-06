import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    AcpGenericConnector,
    detectAcpRateLimitFromError,
    loadCustomAcpAgents,
    normalizeAcpUsageReport,
    removeCustomAcpAgent,
    resolveAcpSessionConfigFallback,
    upsertCustomAcpAgent,
} from './acpGeneric'

const tempDirs: string[] = []

function makeTempConfigPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'anyharness-acp-test-'))
    tempDirs.push(dir)
    return join(dir, 'custom-acp-agents.json')
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        rmSync(dir, { recursive: true, force: true })
    }
})

describe('acpGeneric connector & Pitfall #6 mitigations (v0.12.0 Stage 0)', () => {
    it('loads, upserts, and removes custom ACP agents atomically', () => {
        const cfgPath = makeTempConfigPath()
        expect(loadCustomAcpAgents(cfgPath)).toEqual([])

        upsertCustomAcpAgent({
            id: 'claude-acp',
            displayName: 'Claude ACP',
            command: 'claude-agent-acp',
            args: [],
        }, cfgPath)

        upsertCustomAcpAgent({
            id: 'opencode-acp',
            displayName: 'OpenCode ACP',
            command: 'opencode',
            args: ['acp'],
            capabilitiesOverride: { turnDiff: true },
        }, cfgPath)

        const loaded = loadCustomAcpAgents(cfgPath)
        expect(loaded.map(a => a.id)).toEqual(['claude-acp', 'opencode-acp'])

        removeCustomAcpAgent('claude-acp', cfgPath)
        expect(loadCustomAcpAgents(cfgPath).map(a => a.id)).toEqual(['opencode-acp'])
    })

    it('rejects overwriting builtin primary connectors (RL-2: never downgrade codex to codex-acp)', () => {
        const cfgPath = makeTempConfigPath()
        expect(() => upsertCustomAcpAgent({
            id: 'codex',
            displayName: 'Codex ACP',
            command: 'codex-acp',
            args: [],
        }, cfgPath)).toThrow(/不允许覆盖内置主力连接器/)
    })

    it('marks missing ACP token usage as unavailable instead of fabricating 0', () => {
        expect(normalizeAcpUsageReport(null)).toEqual({
            status: 'unavailable',
            reason: 'ACP adapter did not report token usage',
        })
        expect(normalizeAcpUsageReport({})).toEqual({
            status: 'unavailable',
            reason: 'ACP adapter reported empty token fields',
        })
        expect(normalizeAcpUsageReport({ inputTokens: 120, outputTokens: 80 })).toEqual({
            status: 'available',
            inputTokens: 120,
            outputTokens: 80,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            contextWindowTokens: null,
        })
    })

    it('extracts structured rate_limit_hit from generic ACP -32603 rate-limit messages', () => {
        const event = detectAcpRateLimitFromError('sess-1', {
            code: -32603,
            message: 'Internal error: 429 Too Many Requests - 5h usage limit reached, retry-after: 120s',
        }, 123456)
        expect(event).not.toBeNull()
        expect(event?.type).toBe('rate_limit_hit')
        expect(event?.code).toBe(-32603)
        expect(event?.retryAfterSeconds).toBe(120)
        expect(event?.windowHint).toBe('5h')

        const nonRateLimit = detectAcpRateLimitFromError('sess-1', {
            code: -32603,
            message: 'Internal error: file not found',
        })
        expect(nonRateLimit).toBeNull()
    })

    it('falls back to host recorded model/mode when ACP session/load omits config', () => {
        const merged = resolveAcpSessionConfigFallback(
            { model: undefined, permissionMode: null },
            { model: 'claude-sonnet-4', effort: 'high', permissionMode: 'default' }
        )
        expect(merged).toEqual({
            model: 'claude-sonnet-4',
            effort: 'high',
            permissionMode: 'default',
            executionMode: null,
            sandbox: null,
        })

        const connector = new AcpGenericConnector({
            config: {
                id: 'gemini-acp',
                displayName: 'Gemini ACP',
                command: 'gemini',
                args: ['--experimental-acp'],
            },
            probeCommand: async () => true,
        })
        connector.recordHostConfig('s-1', { model: 'gemini-2.5-pro', permissionMode: 'auto' })
        expect(connector.resolveLoadedSessionConfig('s-1', {})).toMatchObject({
            model: 'gemini-2.5-pro',
            permissionMode: 'auto',
        })
        expect(connector.manifest.usageReporting).toBe('unavailable')
    })
})

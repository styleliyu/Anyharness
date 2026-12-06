import { describe, expect, it } from 'vitest'
import {
    LocalPluginBridgeTransport,
    isLoopbackEndpoint,
    validateBridgeToken,
} from './localPluginBridgeTransport'
import { createBuiltinConnectorRegistry } from '@/connectors/registry'
import type { ConnectorRealtimeEvent } from '@/connectors/types'

// Import ESM DSH Cordis plugin directly to verify Fail-Safe circuit breaker & anti-echo
import dshPlugin, {
    FailSafeCircuitBreaker,
    createBridgeRuntime,
    isStrictLoopbackUrl,
} from '@/connectors/dsh/anyharness-dsh-plugin/index.mjs'

describe('LocalPluginBridgeTransport & DSH Cordis Plugin (v0.12.0 Stage 1)', () => {
    it('enforces RL-3 loopback-only & namespace token validation', () => {
        expect(isLoopbackEndpoint('127.0.0.1')).toBe(true)
        expect(isLoopbackEndpoint('http://127.0.0.1:3006')).toBe(true)
        expect(isLoopbackEndpoint('localhost')).toBe(true)
        expect(isLoopbackEndpoint('192.168.1.5')).toBe(false)
        expect(isLoopbackEndpoint('https://evil.example.com')).toBe(false)

        expect(validateBridgeToken('secret123:default', 'secret123', 'default')).toBe(true)
        expect(validateBridgeToken('secret123:other', 'secret123', 'default')).toBe(false)
        expect(validateBridgeToken('wrong:default', 'secret123', 'default')).toBe(false)

        const transport = new LocalPluginBridgeTransport({ targetName: 'dsh-desktop' })
        const remoteReject = transport.connectPlugin({
            remoteAddress: '10.0.0.8',
            token: 'tok:default',
            expectedToken: 'tok',
            pluginId: 'anyharness-dsh-bridge',
        })
        expect(remoteReject.ok).toBe(false)

        const tokenReject = transport.connectPlugin({
            remoteAddress: '127.0.0.1',
            token: 'tok:guest',
            expectedToken: 'tok',
            expectedNamespace: 'default',
            pluginId: 'anyharness-dsh-bridge',
        })
        expect(tokenReject.ok).toBe(false)
    })

    it('deduplicates mobile->desktop->mobile user messages via 30s AntiEchoCache', async () => {
        const forwardedToDesktop: Array<{ sessionId: string; text: string; localId: string }> = []
        const events: ConnectorRealtimeEvent[] = []
        const transport = new LocalPluginBridgeTransport({
            targetName: 'dsh-desktop',
            dispatch: {
                sendPromptToDesktop: (sessionId, payload) => {
                    forwardedToDesktop.push({ sessionId, ...payload })
                },
                onLiveStreamEvent: (ev) => events.push(ev),
            },
        })

        transport.connectPlugin({
            remoteAddress: '127.0.0.1',
            token: 'secret:default',
            expectedToken: 'secret',
            pluginId: 'anyharness-dsh-bridge',
            now: 1_000,
        })
        transport.registerSession({
            sessionId: 's-1',
            nativeSessionId: 'dsh-native-1',
            cwd: 'D:\\repo',
            active: true,
        }, 1_000)

        const sent = await transport.sendPromptFromMobile('s-1', '重构这个模块', 'local-msg-1', 1_100)
        expect(sent.delivered).toBe(true)
        expect(forwardedToDesktop).toHaveLength(1)

        // Desktop echoes the same prompt back -> MUST be dropped (zero duplicate bubble)
        const echo1 = transport.receiveUserMessageFromDesktop('s-1', '重构这个模块', 'local-msg-1', 1_200)
        expect(echo1).toEqual({ forwarded: false, deduped: true })

        // Even without localId, identical text fingerprint within 30s is dropped
        const echo2 = transport.receiveUserMessageFromDesktop('s-1', '重构这个模块', undefined, 5_000)
        expect(echo2).toEqual({ forwarded: false, deduped: true })

        // Fresh desktop-originated prompt MUST be forwarded to mobile
        const fresh = transport.receiveUserMessageFromDesktop('s-1', '电脑端直接输入的新问题', 'desk-1', 6_000)
        expect(fresh).toEqual({ forwarded: true, deduped: false })
        expect(events.filter(e => e.type === 'user_message')).toHaveLength(1)
    })

    it('arbitrates bidirectional approvals strictly first-wins', async () => {
        const desktopApprovals: string[] = []
        const events: ConnectorRealtimeEvent[] = []
        const transport = new LocalPluginBridgeTransport({
            targetName: 'dsh-desktop',
            dispatch: {
                sendApprovalToDesktop: (_sid, p) => { desktopApprovals.push(`${p.requestId}:${p.decision}`) },
                onLiveStreamEvent: (ev) => events.push(ev),
            },
        })
        transport.connectPlugin({
            remoteAddress: '127.0.0.1',
            token: 't:default',
            expectedToken: 't',
            pluginId: 'anyharness-dsh-bridge',
            now: 1_000,
        })
        transport.registerApprovalRequest({
            sessionId: 's-1',
            requestId: 'req-1',
            toolName: 'bash',
            args: { cmd: 'bun test' },
            now: 1_100,
        })

        // Mobile approves first -> wins and forwards to desktop
        const first = await transport.resolveApproval({
            requestId: 'req-1',
            actor: 'mobile',
            decision: 'approved',
            now: 1_200,
        })
        expect(first).toEqual({
            accepted: true,
            requestId: 'req-1',
            winner: 'mobile',
            decision: 'approved',
        })
        expect(desktopApprovals).toEqual(['req-1:approved'])

        // Desktop later clicks deny -> rejected cleanly because mobile already won
        const second = await transport.resolveApproval({
            requestId: 'req-1',
            actor: 'desktop',
            decision: 'denied',
            now: 1_500,
        })
        expect(second.accepted).toBe(false)
        expect(second.alreadyResolvedBy).toBe('mobile')
        expect(events.filter(e => e.type === 'approval_resolved')).toHaveLength(1)
    })

    it('falls back to acp-stdio automatically after 3s heartbeat timeout', async () => {
        const events: ConnectorRealtimeEvent[] = []
        const transport = new LocalPluginBridgeTransport({
            targetName: 'dsh-desktop',
            heartbeatTimeoutMs: 3_000,
            dispatch: { onLiveStreamEvent: (ev) => events.push(ev) },
        })
        transport.connectPlugin({
            remoteAddress: '127.0.0.1',
            token: 't:default',
            expectedToken: 't',
            pluginId: 'anyharness-dsh-bridge',
            now: 10_000,
        })
        transport.registerSession({
            sessionId: 's-1',
            nativeSessionId: 'n-1',
            cwd: 'D:\\repo',
            active: true,
        }, 10_000)

        expect(transport.isAlive(12_500)).toBe(true)
        // After 3001ms without heartbeat -> disconnect + transport_state_changed -> acp-stdio
        expect(transport.isAlive(13_001)).toBe(false)
        const switchEv = events.find(e => e.type === 'transport_state_changed')
        expect(switchEv).toBeDefined()
        if (switchEv?.type === 'transport_state_changed') {
            expect(switchEv.from).toBe('desktop-plugin-bridge')
            expect(switchEv.to).toBe('acp-stdio')
            expect(switchEv.bridgeChannel).toBe('cli-headless')
        }

        // Plugged into ConnectorRegistry, slot #1 fails over to slot #2 (`acp-stdio`)
        const slot1 = transport.createTransportSlot()
        const registry = createBuiltinConnectorRegistry({
            dshPluginProbe: slot1.probe,
            dshAcpProbe: async () => ({ available: true, installed: true, loggedIn: true }),
        })
        const selection = await registry.selectTransport('dsh', { force: true })
        expect(selection?.selectedTransport).toBe('acp-stdio')
        expect(selection?.fallbackUsed).toBe(true)
    })

    it('DSH Cordis plugin Fail-Safe circuit breaker silently retreats on exceptions and rejects remote URLs', async () => {
        expect(isStrictLoopbackUrl('http://127.0.0.1:3006')).toBe(true)
        expect(isStrictLoopbackUrl('https://remote.example.com')).toBe(false)

        // Broken Cordis context throwing synchronously must NEVER escape apply()
        const brokenCtx = {
            on() {
                throw new Error('DSH internal API changed')
            },
        }
        expect(() => dshPlugin.apply(brokenCtx, { hostOrigin: 'http://127.0.0.1:3006' })).not.toThrow()

        // Non-loopback hostOrigin trips immediately without crashing
        const remoteRuntime = createBridgeRuntime(
            { on: () => () => {} },
            { hostOrigin: 'http://192.168.1.99:3006' },
            { disableTimer: true }
        )
        expect(remoteRuntime.breaker.tripped).toBe(true)

        // Repeated host send failures trip Fail-Safe breaker silently
        const breaker = new FailSafeCircuitBreaker(2)
        breaker.run(() => { throw new Error('ECONNREFUSED') })
        expect(breaker.tripped).toBe(false)
        breaker.run(() => { throw new Error('ECONNREFUSED') })
        expect(breaker.tripped).toBe(true)
        expect(breaker.run(() => 'should-not-run')).toBeUndefined()
    })
})

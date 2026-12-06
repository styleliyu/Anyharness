import { describe, expect, it } from 'vitest'
import { createBuiltinConnectorRegistry } from '@/connectors/registry'
import type { ConnectorRealtimeEvent } from '@/connectors/types'
import {
    BRIDGE_UI_MISMATCH_CODE,
    DEFAULT_ELECTRON_CDP_PORT,
    type CdpClientLike,
} from '@/transports/cdp'
import {
    AGY_CDP_BRIDGE_TARGET,
    AgyCdpBridge,
} from './agyCdpBridge'

function createFakeFetch(routes: Record<string, { status?: number; body: unknown }>): typeof fetch {
    return (async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        const hit = routes[url]
        if (!hit) throw new Error(`ECONNREFUSED ${url}`)
        const status = hit.status ?? 200
        return {
            ok: status >= 200 && status < 300,
            status,
            statusText: status === 200 ? 'OK' : 'ERR',
            json: async () => hit.body,
        } as Response
    }) as typeof fetch
}

function createMockCdpClient(evaluateImpl: (expr: string) => unknown) {
    const insertedTexts: string[] = []
    const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
    const client: CdpClientLike & {
        insertedTexts: string[]
        emitEvent: (method: string, params: Record<string, unknown>) => void
    } = {
        connected: true,
        insertedTexts,
        async send<T = Record<string, unknown>>(): Promise<T> {
            return {} as T
        },
        async evaluate<T = unknown>(expression: string): Promise<T> {
            return evaluateImpl(expression) as T
        },
        async insertText(text: string): Promise<void> {
            insertedTexts.push(text)
        },
        onEvent(method, listener) {
            let set = listeners.get(method)
            if (!set) {
                set = new Set()
                listeners.set(method, set)
            }
            set.add(listener)
            return () => set?.delete(listener)
        },
        emitEvent(method, params) {
            for (const fn of listeners.get(method) ?? []) fn(params)
        },
        close() {
            // no-op
        },
    }
    return client
}

describe('Stage 1: AgyCdpBridge & agy connector slot #1', () => {
    it('plugs into agy connector slot #1 (electron-cdp) and falls back cleanly to stream-json-cli when port 9333 is closed', async () => {
        let portOpen = true
        const bridge = new AgyCdpBridge({
            port: DEFAULT_ELECTRON_CDP_PORT,
            fetchImpl: createFakeFetch({
                'http://127.0.0.1:9333/json/version': {
                    body: { Browser: 'Electron/35.0.0', 'User-Agent': 'Antigravity/2.0 Electron/35.0.0' },
                },
                'http://127.0.0.1:9333/json/list': {
                    body: [{
                        id: 'agy-main',
                        type: 'page',
                        title: 'Antigravity - AnyHarness',
                        url: 'vscode-file://vscode-app/antigravity/workbench.html',
                        webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/agy-main',
                    }],
                },
            }),
        })

        const closedBridge = new AgyCdpBridge({
            port: DEFAULT_ELECTRON_CDP_PORT,
            fetchImpl: createFakeFetch({}),
        })

        const registry = createBuiltinConnectorRegistry({
            agyCdpProbe: (timeoutMs) => (portOpen ? bridge : closedBridge).createTransportSlot().probe(timeoutMs),
            agyCliProbe: async () => ({ available: true, installed: true, loggedIn: true }),
        })

        const liveSelection = await registry.selectTransport('agy', { force: true })
        expect(liveSelection?.selectedTransport).toBe('electron-cdp')
        expect(liveSelection?.bridgeChannel).toBe('desktop-bridge')
        expect(liveSelection?.bridgeTarget).toBe(AGY_CDP_BRIDGE_TARGET)
        expect(liveSelection?.fallbackUsed).toBe(false)
        expect(liveSelection?.health.state).toBe('desktop-live')

        // When CDP port 9333 is not enabled -> auto fallback to headless agy CLI
        portOpen = false
        const fallbackSelection = await registry.selectTransport('agy', { force: true })
        expect(fallbackSelection?.selectedTransport).toBe('stream-json-cli')
        expect(fallbackSelection?.bridgeChannel).toBe('cli-headless')
        expect(fallbackSelection?.fallbackUsed).toBe(true)
        expect(fallbackSelection?.health.state).toBe('cli-ready')

        const diag = await registry.getDiagnostics({ force: true })
        expect(diag.find(d => d.id === 'agy')?.transportStack).toEqual(['electron-cdp', 'stream-json-cli'])
    })

    it('declares honest capability flags in CDP mode vs headless CLI mode (FR-1.1)', () => {
        const bridge = new AgyCdpBridge()
        const cdpCaps = bridge.getCapabilities('electron-cdp')
        expect(cdpCaps.liveDesktopSync).toBe(true)
        expect(cdpCaps.bidirectionalUserEcho).toBe(true)
        expect(cdpCaps.remoteApproval).toBe(true)
        expect(cdpCaps.structuredToolArgs).toBe(false)
        expect(cdpCaps.dormantPreConfig).toBe(true)

        const cliCaps = bridge.getCapabilities('stream-json-cli')
        expect(cliCaps.liveDesktopSync).toBe(false)
        expect(cliCaps.structuredToolArgs).toBe(true)
    })

    it('injects mobile prompt, drops AntiEcho duplicate, streams deltas to LiveStreamBuffer, and blocks wrong-window sends', async () => {
        const streamEvents: ConnectorRealtimeEvent[] = []
        let activeConv = { conversationId: 'conv-anyharness', title: 'AnyHarness v0.13.0', selectorMatched: '[data-testid="antigravity-active-conversation-title"]' }

        const mockClient = createMockCdpClient((expr) => {
            if (expr.includes('antigravity-active-conversation-title')) return activeConv
            if (expr.includes('window.__anyharnessCdpObserver')) {
                return {
                    ok: true,
                    rootMatchCount: 1,
                    assistantMessages: ['你好'],
                    userMessages: ['初始消息'],
                    thinking: false,
                    approvalVisible: false,
                }
            }
            return { ok: true, matchedSelector: '[data-testid="antigravity-composer-input"]', matchCount: 1, interactive: true, editable: true }
        })

        const bridge = new AgyCdpBridge({
            port: 9333,
            fetchImpl: createFakeFetch({
                'http://127.0.0.1:9333/json/version': { body: { Browser: 'Electron/35.0.0' } },
                'http://127.0.0.1:9333/json/list': {
                    body: [{
                        id: 'agy-main',
                        type: 'page',
                        title: 'Antigravity',
                        url: 'app://antigravity/index.html',
                        webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/agy-main',
                    }],
                },
            }),
            clientFactory: () => mockClient,
            onLiveStreamEvent: (ev) => streamEvents.push(ev),
        })

        const conn = await bridge.connectWithFallback({ sessionId: 'sess-agy-1' })
        expect(conn.mode).toBe('electron-cdp')
        expect(conn.fallbackUsed).toBe(false)

        // 1. Mobile sends prompt to matching active conversation -> injected via Input.insertText
        const sent = await bridge.sendPromptFromMobile({
            sessionId: 'sess-agy-1',
            text: '请检查 CDP 桥接状态',
            localId: 'loc-1',
            expectedConversation: { conversationId: 'conv-anyharness', title: 'AnyHarness v0.13.0' },
        })
        expect(sent.delivered).toBe(true)
        expect(mockClient.insertedTexts).toEqual(['请检查 CDP 桥接状态'])

        // 2. MutationObserver reports echoed user message + desktop streaming assistant reply
        mockClient.emitEvent('Runtime.bindingCalled', {
            name: '__anyharnessCdpEmit',
            payload: JSON.stringify({
                ok: true,
                rootMatchCount: 1,
                assistantMessages: ['你好', '已连接本机 9333 端口'],
                userMessages: ['初始消息', '请检查 CDP 桥接状态'],
                thinking: true,
                approvalVisible: false,
            }),
        })

        // Echoed mobile prompt MUST be dropped by AntiEchoCache!
        expect(streamEvents.filter(e => e.type === 'user_message')).toHaveLength(0)
        expect(streamEvents.filter(e => e.type === 'assistant_delta').map(e => e.delta)).toEqual(['已连接本机 9333 端口'])
        expect(streamEvents.filter(e => e.type === 'turn_state').map(e => e.state)).toEqual(['started'])

        // 3. Desktop user types a brand new message -> forwarded to mobile!
        mockClient.emitEvent('Runtime.bindingCalled', {
            name: '__anyharnessCdpEmit',
            payload: JSON.stringify({
                ok: true,
                rootMatchCount: 1,
                assistantMessages: ['你好', '已连接本机 9333 端口'],
                userMessages: ['初始消息', '请检查 CDP 桥接状态', '桌面端直接输入的消息'],
                thinking: false,
                approvalVisible: true,
            }),
        })
        expect(streamEvents.filter(e => e.type === 'user_message').map(e => e.text)).toEqual(['桌面端直接输入的消息'])
        expect(streamEvents.some(e => e.type === 'approval_request')).toBe(true)

        // 4. Desktop switches to Project B -> mobile tries to send to Project A -> MUST block with BRIDGE_UI_MISMATCH
        activeConv = { conversationId: 'conv-other', title: 'Other Project', selectorMatched: '[data-testid="antigravity-active-conversation-title"]' }
        const blocked = await bridge.sendPromptFromMobile({
            sessionId: 'sess-agy-1',
            text: '不要发错窗口',
            expectedConversation: { conversationId: 'conv-anyharness', title: 'AnyHarness v0.13.0' },
        })
        expect(blocked.delivered).toBe(false)
        expect(blocked.errorCode).toBe(BRIDGE_UI_MISMATCH_CODE)
        expect(blocked.mismatchKind).toBe('conversation_mismatch')
        expect(blocked.recoverableViaCliFallback).toBe(true)
        expect(mockClient.insertedTexts).toEqual(['请检查 CDP 桥接状态'])
    })
})

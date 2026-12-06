import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
    BRIDGE_UI_MISMATCH_CODE,
    BridgeUiMismatchError,
    CdpClient,
    DEFAULT_ELECTRON_CDP_PORT,
    ElectronCdpTransport,
    FORBIDDEN_DEFAULT_CHROME_PORT,
    assertStrictLoopbackUrl,
    discoverElectronTarget,
    getSelectorOverridePath,
    isElectronVersionInfo,
    isStrictLoopbackHost,
    loadElectronSelectors,
    type CdpClientLike,
    type CdpWebSocketLike,
    type ElectronChatSelectorInput,
    type ElectronCdpStreamEvent,
} from './index'

const SAMPLE_SELECTORS: ElectronChatSelectorInput = {
    vendor: 'sample-electron',
    activeConversationIdAttr: 'data-conversation-id',
    composerInput: ['[data-testid="composer-input"]', 'textarea[role="textbox"]'],
    sendButton: ['[data-testid="send-btn"]'],
    stopButton: ['[data-testid="stop-btn"]'],
    activeConversationTitle: ['[data-testid="active-conv-title"]'],
    conversationListItem: ['[data-testid="conv-item"]'],
    messageListRoot: ['[data-testid="message-list"]'],
    assistantMessage: ['[data-role="assistant"]'],
    userMessage: ['[data-role="user"]'],
    thinkingIndicator: ['[data-testid="thinking"]'],
    approvalAllowButton: ['[data-testid="approve-allow"]'],
    approvalDenyButton: ['[data-testid="approve-deny"]'],
}

class MockWebSocket extends EventEmitter implements CdpWebSocketLike {
    readyState = 1
    readonly sent: string[] = []
    closed = false

    send(data: string): void {
        this.sent.push(data)
    }

    close(): void {
        this.closed = true
        this.readyState = 3
        this.emit('close', 1000, Buffer.alloc(0))
    }
}

function createFakeFetch(routes: Record<string, { status?: number; body: unknown }>): typeof fetch {
    return (async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        const hit = routes[url]
        if (!hit) {
            throw new Error(`ECONNREFUSED ${url}`)
        }
        const status = hit.status ?? 200
        return {
            ok: status >= 200 && status < 300,
            status,
            statusText: status === 200 ? 'OK' : 'ERR',
            json: async () => hit.body,
        } as Response
    }) as typeof fetch
}

function createMockCdpClient(handlers: {
    evaluate: (expression: string) => unknown
    send?: (method: string, params?: Record<string, unknown>) => unknown
}) {
    const insertedTexts: string[] = []
    const sentCalls: Array<{ method: string; params?: Record<string, unknown> }> = []
    const evalCalls: string[] = []
    const eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()

    const client: CdpClientLike & {
        insertedTexts: string[]
        sentCalls: Array<{ method: string; params?: Record<string, unknown> }>
        evalCalls: string[]
        emitEvent: (method: string, params: Record<string, unknown>) => void
    } = {
        connected: true,
        insertedTexts,
        sentCalls,
        evalCalls,
        async send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T> {
            sentCalls.push({ method, params })
            return (handlers.send ? handlers.send(method, params) : {}) as T
        },
        async evaluate<T = unknown>(expression: string): Promise<T> {
            evalCalls.push(expression)
            return handlers.evaluate(expression) as T
        },
        async insertText(text: string): Promise<void> {
            insertedTexts.push(text)
            sentCalls.push({ method: 'Input.insertText', params: { text } })
        },
        onEvent(method: string, listener: (params: Record<string, unknown>) => void): () => void {
            let set = eventListeners.get(method)
            if (!set) {
                set = new Set()
                eventListeners.set(method, set)
            }
            set.add(listener)
            return () => set?.delete(listener)
        },
        emitEvent(method: string, params: Record<string, unknown>) {
            for (const fn of eventListeners.get(method) ?? []) fn(params)
        },
        close() {
            // no-op
        },
    }
    return client
}

describe('Stage 0: ElectronCdpTransport & CdpClient', () => {
    const tempDirs: string[] = []

    afterEach(() => {
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true })
        }
    })

    it('defaults to port 9333 (never 9222) and strictly rejects non-loopback hosts & URLs (RL-2)', async () => {
        expect(DEFAULT_ELECTRON_CDP_PORT).toBe(9333)
        expect(DEFAULT_ELECTRON_CDP_PORT).not.toBe(FORBIDDEN_DEFAULT_CHROME_PORT)

        expect(isStrictLoopbackHost('127.0.0.1')).toBe(true)
        expect(isStrictLoopbackHost('localhost')).toBe(true)
        expect(isStrictLoopbackHost('0.0.0.0')).toBe(false)
        expect(isStrictLoopbackHost('192.168.1.20')).toBe(false)
        expect(isStrictLoopbackHost('example.com')).toBe(false)

        expect(() => assertStrictLoopbackUrl('http://127.0.0.1:9333/json/version')).not.toThrow()
        expect(() => assertStrictLoopbackUrl('ws://127.0.0.1:9333/devtools/page/1')).not.toThrow()
        expect(() => assertStrictLoopbackUrl('http://0.0.0.0:9333/json/version')).toThrow(/CDP_NON_LOOPBACK_REJECTED/)
        expect(() => assertStrictLoopbackUrl('ws://10.0.0.5:9333/devtools/page/1')).toThrow(/CDP_NON_LOOPBACK_REJECTED/)
        expect(() => assertStrictLoopbackUrl('wss://127.0.0.1:9333/devtools/page/1')).toThrow(/CDP_NON_LOOPBACK_REJECTED/)

        const rejected = await discoverElectronTarget({ host: '0.0.0.0', port: 9333 })
        expect(rejected.ok).toBe(false)
        expect(rejected.errorCode).toBe('CDP_NON_LOOPBACK_REJECTED')

        const rejectedLan = await discoverElectronTarget({ host: '192.168.1.99', port: 9333 })
        expect(rejectedLan.ok).toBe(false)
        expect(rejectedLan.errorCode).toBe('CDP_NON_LOOPBACK_REJECTED')

        const client = new CdpClient()
        await expect(client.connect('ws://192.168.1.99:9333/devtools/page/1')).rejects.toThrow(/CDP_NON_LOOPBACK_REJECTED/)
    })

    it('rejects regular Chrome host and filters only verified Electron main renderer pages (RL-3)', async () => {
        expect(isElectronVersionInfo({ Browser: 'Chrome/134.0.6998.89' })).toBe(false)
        expect(isElectronVersionInfo({ Browser: 'Chrome/134.0.0.0', 'User-Agent': 'Mozilla/5.0 Electron/34.2.0' })).toBe(true)

        // Regular Chrome running on 9333 MUST be rejected
        const chromeFetch = createFakeFetch({
            'http://127.0.0.1:9333/json/version': {
                body: {
                    Browser: 'Chrome/134.0.6998.89',
                    'User-Agent': 'Mozilla/5.0 Chrome/134.0.6998.89 Safari/537.36',
                },
            },
        })
        const chromeRes = await discoverElectronTarget({ port: 9333, fetchImpl: chromeFetch })
        expect(chromeRes.ok).toBe(false)
        expect(chromeRes.errorCode).toBe('CDP_NON_ELECTRON_HOST')

        // Electron host running with devtools, extension, about:blank, non-loopback ws, and main renderer page
        const electronFetch = createFakeFetch({
            'http://127.0.0.1:9333/json/version': {
                body: {
                    Browser: 'Electron/35.0.0',
                    'User-Agent': 'Mozilla/5.0 Antigravity/2.0.0 Electron/35.0.0',
                },
            },
            'http://127.0.0.1:9333/json/list': {
                body: [
                    {
                        id: 'dt-1',
                        type: 'page',
                        title: 'DevTools',
                        url: 'devtools://devtools/bundled/inspector.html',
                        webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/dt-1',
                    },
                    {
                        id: 'ext-1',
                        type: 'page',
                        title: 'Extension',
                        url: 'chrome-extension://abc/bg.html',
                        webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/ext-1',
                    },
                    {
                        id: 'remote-ws',
                        type: 'page',
                        title: 'Antigravity Evil',
                        url: 'app://antigravity/index.html',
                        webSocketDebuggerUrl: 'ws://192.168.1.8:9333/devtools/page/evil',
                    },
                    {
                        id: 'main-1',
                        type: 'page',
                        title: 'Antigravity - AnyHarness',
                        url: 'vscode-file://vscode-app/antigravity/workbench.html',
                        webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/main-1',
                    },
                ],
            },
        })
        const okRes = await discoverElectronTarget({
            port: 9333,
            titlePattern: /antigravity/i,
            fetchImpl: electronFetch,
        })
        expect(okRes.ok).toBe(true)
        expect(okRes.target?.id).toBe('main-1')
        expect(okRes.candidates).toHaveLength(1)
    })

    it('aborts with BRIDGE_UI_MISMATCH and zero blind interaction on missing or ambiguous selectors (RL-4)', async () => {
        const receivedEvents: ElectronCdpStreamEvent[] = []

        // Case 1: selector not found (matchCount = 0)
        const missingClient = createMockCdpClient({
            evaluate: () => ({ ok: false, matchedSelector: null, matchCount: 0, interactive: false, editable: false, reason: 'not_found' }),
        })
        const transport1 = new ElectronCdpTransport({
            vendor: 'sample-electron',
            defaultSelectors: SAMPLE_SELECTORS,
        })
        transport1.attachClient(missingClient)
        transport1.subscribe((e) => receivedEvents.push(e))

        await expect(transport1.clickApproval('allow')).rejects.toSatisfy((err: unknown) => {
            return err instanceof BridgeUiMismatchError
                && err.code === BRIDGE_UI_MISMATCH_CODE
                && err.details.mismatchKind === 'selector_not_found'
                && err.details.selectorKey === 'approvalAllowButton'
                && err.details.matchCount === 0
        })
        expect(missingClient.insertedTexts).toHaveLength(0)
        expect(receivedEvents.some(e => e.type === 'ui_mismatch')).toBe(true)

        // Case 2: selector ambiguous (matchCount = 2) -> zero clicks / zero insertText
        const ambiguousClient = createMockCdpClient({
            evaluate: (expr) => {
                if (expr.includes('active-conv-title')) {
                    return { conversationId: 'conv-a', title: 'Project A', selectorMatched: '[data-testid="active-conv-title"]' }
                }
                return { ok: false, matchedSelector: '[data-testid="composer-input"]', matchCount: 2, interactive: false, editable: false, reason: 'ambiguous' }
            },
        })
        const transport2 = new ElectronCdpTransport({
            vendor: 'sample-electron',
            defaultSelectors: SAMPLE_SELECTORS,
        })
        transport2.attachClient(ambiguousClient)

        await expect(
            transport2.injectPrompt({
                text: 'hello',
                expectedConversation: { conversationId: 'conv-a', title: 'Project A' },
            })
        ).rejects.toSatisfy((err: unknown) => {
            return err instanceof BridgeUiMismatchError
                && err.code === BRIDGE_UI_MISMATCH_CODE
                && err.details.mismatchKind === 'selector_ambiguous'
                && err.details.matchCount === 2
        })
        expect(ambiguousClient.insertedTexts).toHaveLength(0)
    })

    it('blocks sending when desktop active conversation mismatches target and supports verified safe-switch (RL-5)', async () => {
        let activeConv = { conversationId: 'conv-b', title: 'Project B', selectorMatched: '[data-testid="active-conv-title"]' }

        const client = createMockCdpClient({
            evaluate: (expr) => {
                if (expr.includes('active-conv-title')) {
                    return activeConv
                }
                if (expr.includes('conv-item')) {
                    activeConv = { conversationId: 'conv-a', title: 'Project A', selectorMatched: '[data-testid="active-conv-title"]' }
                    return { switched: true, matchCount: 1 }
                }
                return { ok: true, matchedSelector: '[data-testid="composer-input"]', matchCount: 1, interactive: true, editable: true }
            },
        })

        const transport = new ElectronCdpTransport({
            vendor: 'sample-electron',
            defaultSelectors: SAMPLE_SELECTORS,
        })
        transport.attachClient(client)

        // Without allowSafeSwitch -> MUST reject sending Project A message into Project B window
        await expect(
            transport.injectPrompt({
                text: '只发给 Project A 的敏感指令',
                expectedConversation: { conversationId: 'conv-a', title: 'Project A' },
                allowSafeSwitch: false,
            })
        ).rejects.toSatisfy((err: unknown) => {
            return err instanceof BridgeUiMismatchError
                && err.code === BRIDGE_UI_MISMATCH_CODE
                && err.details.mismatchKind === 'conversation_mismatch'
                && err.details.actualConversation?.conversationId === 'conv-b'
        })
        expect(client.insertedTexts).toHaveLength(0)

        // With allowSafeSwitch -> switches uniquely, re-verifies active conversation, injects via Input.insertText
        const res = await transport.injectPrompt({
            text: '只发给 Project A 的敏感指令',
            expectedConversation: { conversationId: 'conv-a', title: 'Project A' },
            allowSafeSwitch: true,
            switchWaitMs: 0,
        })
        expect(res.activeConversation.conversationId).toBe('conv-a')
        expect(client.insertedTexts).toEqual(['只发给 Project A 的敏感指令'])
        expect(client.sentCalls.some(c => c.method === 'Input.insertText')).toBe(true)
    })

    it('loads hot-override selectors from ~/.anyharness/cdp-selectors/<vendor>.json and degrades safely on invalid JSON (FR-0.2)', () => {
        const fakeHome = mkdtempSync(join(tmpdir(), 'anyharness-cdp-sel-'))
        tempDirs.push(fakeHome)

        const overridePath = getSelectorOverridePath('sample-electron', fakeHome)
        expect(overridePath).toContain(join('.anyharness', 'cdp-selectors', 'sample-electron.json'))

        // 1. No override file -> uses built-in defaults
        const baseline = loadElectronSelectors(SAMPLE_SELECTORS, { homeDir: fakeHome })
        expect(baseline.source).toBe('default')
        expect(baseline.selectors.composerInput).toEqual(['[data-testid="composer-input"]', 'textarea[role="textbox"]'])

        // 2. Write partial hot-override file -> merges cleanly while keeping other default fields
        mkdirSync(join(fakeHome, '.anyharness', 'cdp-selectors'), { recursive: true })
        writeFileSync(
            overridePath,
            JSON.stringify({
                composerInput: '.new-v2-composer[contenteditable="true"]',
                sendButton: ['button[data-action="submit-v2"]'],
            }),
            'utf8'
        )
        const overridden = loadElectronSelectors(SAMPLE_SELECTORS, { homeDir: fakeHome })
        expect(overridden.source).toBe('override')
        expect(overridden.warning).toBeUndefined()
        expect(overridden.selectors.composerInput).toEqual(['.new-v2-composer[contenteditable="true"]'])
        expect(overridden.selectors.sendButton).toEqual(['button[data-action="submit-v2"]'])
        expect(overridden.selectors.stopButton).toEqual(['[data-testid="stop-btn"]'])

        // 3. Malformed override JSON -> never crashes, safely falls back to defaults with warning
        writeFileSync(overridePath, '{ invalid json', 'utf8')
        const broken = loadElectronSelectors(SAMPLE_SELECTORS, { homeDir: fakeHome })
        expect(broken.source).toBe('default')
        expect(broken.warning).toBeTruthy()
        expect(broken.selectors.composerInput).toEqual(['[data-testid="composer-input"]', 'textarea[role="textbox"]'])
    })

    it('computes incremental MutationObserver deltas and dispatches CdpClient JSON-RPC calls over ws', async () => {
        const transport = new ElectronCdpTransport({
            vendor: 'sample-electron',
            defaultSelectors: SAMPLE_SELECTORS,
        })
        const events: ElectronCdpStreamEvent[] = []
        transport.subscribe(e => events.push(e))

        // Seed baseline via startStreamObserver mock
        const mockClient = createMockCdpClient({
            evaluate: () => ({
                ok: true,
                rootMatchCount: 1,
                assistantMessages: ['历史回复'],
                userMessages: ['历史提问'],
                thinking: false,
                approvalVisible: false,
            }),
        })
        transport.attachClient(mockClient)
        await transport.startStreamObserver()
        expect(events).toHaveLength(0)

        // Emit throttled snapshot through Runtime.bindingCalled
        mockClient.emitEvent('Runtime.bindingCalled', {
            name: '__anyharnessCdpEmit',
            payload: JSON.stringify({
                ok: true,
                rootMatchCount: 1,
                assistantMessages: ['历史回复', '正在分析'],
                userMessages: ['历史提问', '桌面端新提问'],
                thinking: true,
                approvalVisible: true,
            }),
        })
        mockClient.emitEvent('Runtime.bindingCalled', {
            name: '__anyharnessCdpEmit',
            payload: JSON.stringify({
                ok: true,
                rootMatchCount: 1,
                assistantMessages: ['历史回复', '正在分析完成！'],
                userMessages: ['历史提问', '桌面端新提问'],
                thinking: false,
                approvalVisible: false,
            }),
        })

        expect(events.filter(e => e.type === 'user_message').map(e => e.text)).toEqual(['桌面端新提问'])
        expect(events.filter(e => e.type === 'assistant_delta').map(e => e.delta)).toEqual(['正在分析', '正在分析完成！'])
        expect(events.filter(e => e.type === 'thinking_state').map(e => e.thinking)).toEqual([true, false])
        expect(events.filter(e => e.type === 'approval_state').map(e => e.visible)).toEqual([true, false])

        // Verify real CdpClient JSON-RPC correlation over mock WebSocket
        const mockWs = new MockWebSocket()
        const cdp = new CdpClient({ wsFactory: () => mockWs, timeoutMs: 300 })
        const connectPromise = cdp.connect('ws://127.0.0.1:9333/devtools/page/main-1')
        mockWs.emit('open')
        await connectPromise
        expect(cdp.connected).toBe(true)

        const rpcPromise = cdp.insertText('测试输入')
        expect(mockWs.sent).toHaveLength(1)
        const parsedReq = JSON.parse(mockWs.sent[0]!)
        expect(parsedReq.method).toBe('Input.insertText')
        expect(parsedReq.params).toEqual({ text: '测试输入' })
        mockWs.emit('message', JSON.stringify({ id: parsedReq.id, result: {} }))
        await rpcPromise
        cdp.close()
        expect(cdp.connected).toBe(false)
    })
})

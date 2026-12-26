import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    AGY_DESKTOP_BRIDGE_OFFLINE_CODE,
    AgyHeadlessDriver,
    isDesktopPinnedSession,
    matchAgySoftDenyTool,
} from '@/agy/headless/agyHeadlessDriver'
import { AgyCdpBridge } from '@/connectors/agy/agyCdpBridge'
import { ElectronCdpTransport, type CdpClientLike } from '@/transports/cdp'
import { ANTIGRAVITY_DEFAULT_SELECTORS } from '@/connectors/agy/cdpSelectors'
import { matchUserMessageInThreadTurns } from '@/codex/codexAppServerClient'
import { SharedCodexQueue } from '@/codex/shared/queue'
import { resolveRunnerIdleSleepMs, startIdleSleepMonitor, DEFAULT_RUNNER_IDLE_SLEEP_MS } from '@/agent/runnerLifecycle'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import type { AgyMode } from '@/agy/types'
import { DshRemoteLauncher } from '@/dsh/dshRemoteLauncher'
import type { DshMode } from '@/dsh/types'
import { AcpStdioTransport } from '@/agent/backends/acp/AcpStdioTransport'

describe('Stage 1 · AGY desktop identity lock & soft-deny regex', () => {
    it('identifies desktop-pinned AGY sessions from sessionOrigin, bridgeTarget, mirror file, or brain dir', () => {
        const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-agy-pin-'))
        try {
            const convId = '11111111-2222-4333-8444-555555555555'
            expect(isDesktopPinnedSession({ sessionOrigin: 'local-gui' }, convId, tmpHome)).toBe(true)
            expect(isDesktopPinnedSession({ sessionOrigin: 'desktop' }, convId, tmpHome)).toBe(true)
            expect(isDesktopPinnedSession({ bridgeTarget: 'antigravity-desktop' }, convId, tmpHome)).toBe(true)
            expect(isDesktopPinnedSession({
                localSessionMirror: { file: 'C:\\Users\\x\\.gemini\\antigravity\\brain\\abc\\transcript.jsonl' },
            }, null, tmpHome)).toBe(true)
            expect(isDesktopPinnedSession({
                sessionOrigin: 'local-cli',
                localSessionMirror: { file: 'C:\\Users\\x\\.gemini\\antigravity-cli\\conversations\\abc.db' },
            }, convId, tmpHome)).toBe(false)

            fs.mkdirSync(path.join(tmpHome, '.gemini', 'antigravity', 'brain', convId), { recursive: true })
            expect(isDesktopPinnedSession({ sessionOrigin: 'remote' }, convId, tmpHome)).toBe(true)
        } finally {
            fs.rmSync(tmpHome, { recursive: true, force: true })
        }
    })

    it('matches only real tool names for soft-denial and never false-positives on "it"', () => {
        expect(matchAgySoftDenyTool('I tried to run it was auto-denied by policy')).toBeNull()
        expect(matchAgySoftDenyTool('it auto-denied quietly')).toBeNull()
        expect(matchAgySoftDenyTool('jetski: run_command auto-denied. Add permissions.allow')).toBe('run_command')
        expect(matchAgySoftDenyTool('edit_file was auto-denied by user rule')).toBe('edit_file')
        expect(matchAgySoftDenyTool('write_file auto-denied')).toBe('write_file')
        expect(matchAgySoftDenyTool('delete_file was auto-denied')).toBe('delete_file')
    })

    it('never overwrites agySessionId or spawns agy.exe when a desktop-pinned session loses CDP 9333', async () => {
        const desktopUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
        let spawnCalls = 0
        const foundIds: string[] = []
        const events: Array<{ type: string; message?: string; text?: string }> = []
        const consumed: string[][] = []
        let metadata: Record<string, unknown> = {
            flavor: 'agy',
            agySessionId: desktopUuid,
            sessionOrigin: 'local-gui',
        }
        const queue = new MessageQueue2<AgyMode>(() => 'default')
        const fakeSession = {
            sessionId: desktopUuid,
            path: process.cwd(),
            logPath: path.join(os.tmpdir(), 'agy-test.log'),
            startedBy: 'terminal' as const,
            thinking: false,
            queue,
            client: {
                sessionId: 'hub-sess-1',
                rpcHandlerManager: { registerHandler() {}, unregisterHandler() {} },
                getMetadata: () => metadata,
                updateMetadata: (updater: (m: Record<string, unknown>) => Record<string, unknown>) => {
                    metadata = updater(metadata)
                },
                emitMessagesConsumed: (ids: string[]) => consumed.push(ids),
                sendSessionEvent: (ev: { type: string; message?: string; text?: string }) => events.push(ev),
                emitSessionReady: () => {},
                sendAgySessionMessage: async () => {},
            },
            onThinkingChange: (t: boolean) => { fakeSession.thinking = t },
            onSessionFound: (id: string) => foundIds.push(id),
            setKillHandler: () => {},
            sendUserMessage: () => {},
            cancelRetryDelivery: null,
        }

        const offlineBridge = new AgyCdpBridge({
            port: 9333,
            fetchImpl: (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch,
        })

        const driver = new AgyHeadlessDriver({
            session: fakeSession as never,
            spawnAgy: () => {
                spawnCalls += 1
                throw new Error('RL-2 violation: agy.exe must never be spawned for desktop-pinned session')
            },
            cdpBridge: offlineBridge,
            checkDesktopProcessRunning: async () => true,
        })

        const outcome = await (driver as unknown as {
            runTurn: (p: string, ids: string[], mode: AgyMode, signal: AbortSignal) => Promise<boolean>
        }).runTurn('hello desktop', ['loc-1'], { permissionMode: 'request-review' }, new AbortController().signal)

        expect(outcome).toBe(true)
        expect(spawnCalls).toBe(0)
        expect(foundIds).toEqual([])
        expect(metadata.agySessionId).toBe(desktopUuid)
        expect(consumed).toEqual([['loc-1']])
        expect(events.some(e => e.type === 'error' && e.message?.includes(AGY_DESKTOP_BRIDGE_OFFLINE_CODE) && e.message?.includes('正在运行'))).toBe(true)
        expect(events.some(e => e.type === 'abort-restore' && e.text === 'hello desktop')).toBe(true)
    })
})

describe('Stage 1 · ElectronCdpTransport WS auto-reconnect & createConversation', () => {
    it('reconnects on unexpected close using backoff delays and rediscovers /json/list target', async () => {
        const delays: number[] = []
        let probeCalls = 0
        const closeBus = new EventEmitter()
        let activeConnected = true

        const makeClient = (): CdpClientLike => ({
            get connected() { return activeConnected },
            send: async () => ({} as never),
            evaluate: async () => null as never,
            insertText: async () => {},
            onEvent: () => () => {},
            onClose: (listener) => {
                closeBus.on('close', listener)
                return () => closeBus.off('close', listener)
            },
            close: () => { activeConnected = false },
        })

        const transport = new ElectronCdpTransport({
            vendor: 'antigravity',
            defaultSelectors: ANTIGRAVITY_DEFAULT_SELECTORS,
            port: 9333,
            reconnectDelaysMs: [300, 1000, 3000],
            sleepImpl: async (ms) => { delays.push(ms) },
            clientFactory: () => {
                activeConnected = true
                return makeClient()
            },
            fetchImpl: (async (url: string) => {
                probeCalls += 1
                if (probeCalls <= 2) throw new Error('ECONNREFUSED')
                if (url.endsWith('/json/version')) {
                    return { ok: true, status: 200, json: async () => ({ Browser: 'Electron/35.0.0' }) }
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => [{
                        id: 'page-2',
                        type: 'page',
                        title: 'Antigravity',
                        url: 'http://127.0.0.1:4000/c/11111111-2222-4333-8444-555555555555',
                        webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/page-2',
                    }],
                }
            }) as unknown as typeof fetch,
        })

        const reconnectedEvents: number[] = []
        transport.subscribe(ev => {
            if (ev.type === 'reconnected') reconnectedEvents.push(ev.attempt)
        })

        const res = await transport.reconnectWithBackoff()
        expect(res.ok).toBe(true)
        expect(res.target?.id).toBe('page-2')
        expect(delays).toEqual([300, 1000, 3000])
        expect(reconnectedEvents).toEqual([3])
    })

    it('creates a new desktop conversation via CDP, injects first message, and captures /c/<uuid>', async () => {
        const inserted: string[] = []
        const sentMethods: string[] = []
        let evalStep = 0
        const newUuid = '12345678-1234-4123-8123-123456789abc'
        const fakeClient: CdpClientLike = {
            connected: true,
            send: async (method) => {
                sentMethods.push(method)
                return {} as never
            },
            insertText: async (text) => { inserted.push(text) },
            evaluate: async () => {
                evalStep += 1
                const composer = { ok: true, matchedSelector: 'div[data-lexical-editor="true"]', matchCount: 1, interactive: true, editable: true }
                if (evalStep === 1) return { ok: true, selector: '[data-testid="new-conversation-button"]', matchCount: 1 } as never
                if (evalStep === 2 || evalStep === 4) return composer as never
                if (evalStep === 3) return { thinking: false, approvalVisible: false, composerReady: true, userMessageCount: 0 } as never
                if (evalStep === 5) return { found: true, text: '' } as never
                if (evalStep === 6) return { composerFound: true, composerText: '', hasAttachments: false, userMessageCount: 1 } as never
                if (evalStep === 7) return { pathname: '/', conversationId: null } as never
                return { pathname: `/c/${newUuid}`, conversationId: newUuid } as never
            },
            onEvent: () => () => {},
            close: () => {},
        }

        const transport = new ElectronCdpTransport({
            vendor: 'antigravity',
            defaultSelectors: ANTIGRAVITY_DEFAULT_SELECTORS,
            sleepImpl: async () => {},
        })
        transport.attachClient(fakeClient)

        const created = await transport.createConversation({
            prompt: 'Start fresh task',
            submitMode: 'enter',
            waitTimeoutMs: 500,
            pollIntervalMs: 20,
        })
        expect(created).toMatchObject({
            ok: true,
            conversationId: newUuid,
            pathname: `/c/${newUuid}`,
        })
        expect(inserted).toEqual(['Start fresh task'])
        expect(sentMethods.filter(m => m === 'Input.dispatchKeyEvent')).toHaveLength(2)
    })
})

describe('Stage 1 · DSH inter-turn auto-reconnect & Codex INDETERMINATE reconciliation', () => {
    // Windows verifies the real child process tree after the two protocol requests (up to 45s).
    it('AcpStdioTransport ignores pre-init non-JSON banners before initialize and rejects corrupt post-init lines', {
        timeout: process.platform === 'win32' ? 60_000 : 10_000
    }, async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-acp-banner-'))
        const scriptFile = path.join(tmpDir, 'mock-dsh.mjs')
        fs.writeFileSync(scriptFile, [
            'import readline from "node:readline";',
            'process.stdout.write("Checking for update...\\n");',
            'process.stdout.write("DSH banner v0.2\\n");',
            'const rl = readline.createInterface({ input: process.stdin });',
            'rl.on("line", (line) => {',
            '  if (!line.trim()) return;',
            '  const req = JSON.parse(line);',
            '  if (req.method === "initialize") {',
            '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } }) + "\\n");',
            '  } else if (req.method === "session/prompt") {',
            '    process.stdout.write("corrupt-post-init-line\\n");',
            '  }',
            '});',
        ].join('\n'))
        const transport = await AcpStdioTransport.create({
            command: process.execPath,
            args: [scriptFile],
        })
        try {
            const closeReasons: string[] = []
            transport.onClose(err => closeReasons.push(err.message))
            const initRes = await transport.sendRequest('initialize', {}, { timeoutMs: 4_000 })
            expect(initRes).toEqual({ protocolVersion: 1 })
            let promptError: Error | null = null
            try {
                await transport.sendRequest('session/prompt', {}, { timeoutMs: 2_000 })
            } catch (err) {
                promptError = err instanceof Error ? err : new Error(String(err))
            }
            expect(promptError?.message ?? `none (closes=${closeReasons.join(',')})`).toContain(
                'Failed to parse JSON-RPC from ACP agent'
            )
            expect(transport.isClosed()).toBe(true)
        } finally {
            await transport.close().catch(() => {})
            fs.rmSync(tmpDir, { recursive: true, force: true })
        }
    })

    it('auto-reconnects DSH ACP backend and resumes the same session id after inter-turn child exit', async () => {
        let createdCount = 0
        let closeCb: ((err: Error) => void) | null = null
        const resumedIds: string[] = []
        const prompts: Array<{ backend: number; sessionId: string; text: string }> = []

        const makeBackend = (index: number) => {
            let closed = false
            return {
                initialize: async () => {},
                supportsSessionResume: () => true,
                resumeSession: async (params: { sessionId: string }) => {
                    resumedIds.push(params.sessionId)
                    return params.sessionId
                },
                newSession: async () => 'dsh-sess-99',
                getSessionModelsMetadata: () => ({ availableModels: [], currentModelId: null }),
                getSessionConfigOptions: () => [],
                getConfigOptionByCategory: () => undefined,
                setSessionConfigOption: async () => {},
                setSessionModel: async () => {},
                onStderrError: () => {},
                onTransportClose: (cb: ((err: Error) => void) | null) => {
                    if (index === 1) closeCb = cb
                },
                isTransportClosed: () => closed,
                onPermissionRequest: () => {},
                cancelPrompt: async () => {},
                disconnect: async () => { closed = true },
                prompt: async (sessionId: string, content: Array<{ text?: string }>) => {
                    prompts.push({ backend: index, sessionId, text: content[0]?.text ?? '' })
                },
                _simulateExit: () => {
                    closed = true
                    closeCb?.(new Error('code=1, signal=null'))
                },
            }
        }

        const backends: Array<ReturnType<typeof makeBackend>> = []
        const queue = new MessageQueue2<DshMode>(() => 'default')
        const fakeSession = {
            sessionId: 'dsh-sess-99',
            path: process.cwd(),
            logPath: path.join(os.tmpdir(), 'dsh-test.log'),
            thinking: false,
            queue,
            client: {
                rpcHandlerManager: { registerHandler() {}, unregisterHandler() {} },
                updateMetadata: () => {},
                updateAgentState: () => {},
                sendAgentMessage: () => {},
            },
            onThinkingChange: (t: boolean) => { fakeSession.thinking = t },
            onSessionFound: () => {},
            sendSessionEvent: () => {},
            sendAgentMessage: () => {},
        }

        const launcher = new DshRemoteLauncher(fakeSession as never, {
            backendFactory: () => {
                createdCount += 1
                const b = makeBackend(createdCount)
                backends.push(b)
                return b as never
            },
        })

        // Seed state mimicking an initialized launcher whose first child exits between turns
        const b1 = makeBackend(1)
        backends.push(b1)
        createdCount = 1
        ;(launcher as unknown as Record<string, unknown>).backend = b1
        ;(launcher as unknown as Record<string, unknown>).activeAcpSessionId = 'dsh-sess-99'
        ;(launcher as unknown as Record<string, unknown>).transportState = 'ready'
        ;(launcher as unknown as { attachBackendListeners: (b: unknown) => void }).attachBackendListeners(b1)

        // Child exits between turns
        b1._simulateExit()
        expect((launcher as unknown as Record<string, unknown>).transportState).toBe('exited')

        // Next turn calls ensureBackendConnected() -> spawns backend #2 & resumes same sessionId
        const live = await (launcher as unknown as {
            ensureBackendConnected: () => Promise<{ backend: ReturnType<typeof makeBackend>; acpSessionId: string }>
        }).ensureBackendConnected()

        expect(createdCount).toBe(2)
        expect(live.acpSessionId).toBe('dsh-sess-99')
        expect(resumedIds).toEqual(['dsh-sess-99'])
        expect((launcher as unknown as Record<string, unknown>).transportState).toBe('ready')
    })

    it('reconciles Codex INDETERMINATE queue entries against thread/read turns without duplicate submit', async () => {
        const threadPayload = {
            id: 'thread-1',
            turns: [
                {
                    id: 'turn-1',
                    status: 'inProgress',
                    items: [
                        {
                            type: 'userMessage',
                            clientUserMessageId: 'loc-confirmed',
                            content: [{ type: 'text', text: 'deploy staging' }],
                        },
                    ],
                },
            ],
        }
        expect(matchUserMessageInThreadTurns(threadPayload, { clientUserMessageId: 'loc-confirmed' })).toEqual({
            found: true,
            turnId: 'turn-1',
            turnStatus: 'inProgress',
        })
        expect(matchUserMessageInThreadTurns(threadPayload, { text: 'deploy   staging' })).toEqual({
            found: true,
            turnId: 'turn-1',
            turnStatus: 'inProgress',
        })
        expect(matchUserMessageInThreadTurns(threadPayload, { clientUserMessageId: 'loc-missing', text: 'something else' })).toEqual({
            found: false,
            turnId: null,
            turnStatus: null,
        })

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-codex-q-'))
        try {
            const consumed: string[] = []
            const queueFile = path.join(tmpDir, 'queue.json')
            fs.writeFileSync(queueFile, JSON.stringify({
                'loc-confirmed': { state: 'unknown', input: [{ type: 'text', text: 'deploy staging' }] },
                'loc-missing': { state: 'unknown', input: [{ type: 'text', text: 'run tests' }] },
            }))
            const q = new SharedCodexQueue(
                { request: async () => ({}) } as never,
                'thread-1',
                queueFile,
                ids => consumed.push(...ids),
                () => {},
            )
            await q.load()
            const res = await q.reconcileUnknownAgainstThread(threadPayload)
            expect(res.confirmedIds).toEqual(['loc-confirmed'])
            expect(res.missingIds).toEqual(['loc-missing'])
            expect(q.state('loc-confirmed')).toBe('consumed')
            expect(q.state('loc-missing')).toBe('unknown')
            expect(consumed).toEqual(['loc-confirmed'])
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true })
        }
    })

    it('parses HAPI_RUNNER_IDLE_SLEEP_MS (default 30min, 0 disables) and triggers sleep when idle', async () => {
        expect(resolveRunnerIdleSleepMs({})).toBe(DEFAULT_RUNNER_IDLE_SLEEP_MS)
        expect(resolveRunnerIdleSleepMs({ HAPI_RUNNER_IDLE_SLEEP_MS: '0' })).toBe(0)
        expect(resolveRunnerIdleSleepMs({ HAPI_RUNNER_IDLE_SLEEP_MS: '120000' })).toBe(120_000)

        let fakeNow = 1_000
        let busy = true
        let slept = 0
        const monitor = startIdleSleepMonitor({
            idleMs: 50,
            checkIntervalMs: 10,
            isBusy: () => busy,
            now: () => fakeNow,
            onIdleSleep: () => { slept += 1 },
        })
        try {
            fakeNow = 2_000
            await new Promise(r => setTimeout(r, 25))
            expect(slept).toBe(0)
            busy = false
            fakeNow = 2_100
            await new Promise(r => setTimeout(r, 30))
            expect(slept).toBe(1)
        } finally {
            monitor.stop()
        }
    })
})

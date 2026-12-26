import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyAllowedHostEnvOverrides, parseHostArgs } from './commands/host'
import { isProcessAlive } from './utils/process'
import { ElectronCdpTransport, type ElectronCdpTransportOptions } from './transports/cdp/electronCdpTransport'
import { AcpSdkBackend } from './agent/backends/acp/AcpSdkBackend'
import { AcpStdioTransport } from './agent/backends/acp/AcpStdioTransport'
import { CodexAppServerClient } from './codex/codexAppServerClient'

type TestCdpClient = ReturnType<NonNullable<ElectronCdpTransportOptions['clientFactory']>>

const TEST_SELECTORS: ElectronCdpTransportOptions['defaultSelectors'] = {
    vendor: 'agy',
    composerInput: ['[contenteditable="true"]', 'textarea'],
    composerRoot: ['[data-testid="agent-input-box"]'],
    sendButton: ['button[type="submit"]'],
    stopButton: ['button[aria-label="Stop"]'],
    thinkingIndicator: ['.thinking'],
    assistantMessage: ['.assistant-message'],
    userMessage: ['.user-message'],
    activeConversationTitle: ['.title'],
    conversationListItem: ['.conversation-item'],
    newConversationButton: ['button.new-chat'],
    messageListRoot: ['.messages'],
    approvalAllowButton: ['button.approve'],
    approvalDenyButton: ['button.reject'],
    fileInput: ['input[type="file"]'],
}

describe('Stage 2B CLI stability regressions', () => {
    const savedEnv: Record<string, string | undefined> = {}
    const tempDirs: string[] = []

    afterEach(() => {
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        }
        for (const key of Object.keys(savedEnv)) delete savedEnv[key]
        while (tempDirs.length > 0) {
            const d = tempDirs.pop()!
            rmSync(d, { recursive: true, force: true })
        }
    })

    it('FR-2B.1: isRunnerCommand recognizes unified hapi host and legacy runner start-sync', async () => {
        const procMod = await import('./utils/process') as Record<string, unknown>
        expect(typeof procMod.isRunnerCommand).toBe('function')
        const isRunnerCommand = procMod.isRunnerCommand as (cmd: string) => boolean
        expect(isRunnerCommand('C:\\Tools\\hapi.exe host --port 3006')).toBe(true)
        expect(isRunnerCommand('hapi host --host 127.0.0.1')).toBe(true)
        expect(isRunnerCommand('bun cli/src/index.ts host')).toBe(true)
        expect(isRunnerCommand('hapi runner start-sync')).toBe(true)
        expect(isRunnerCommand('notepad.exe host.txt')).toBe(false)
    })

    it('FR-2B.1: applyAllowedHostEnvOverrides allows HAPI_DSH_ACP_ARGS_JSON, DSH_HOME, and HAPI_CODEX_APP_SERVER_BIN', () => {
        for (const k of ['HAPI_DSH_ACP_ARGS_JSON', 'DSH_HOME', 'HAPI_CODEX_APP_SERVER_BIN']) {
            savedEnv[k] = process.env[k]
            delete process.env[k]
        }
        applyAllowedHostEnvOverrides({
            HAPI_DSH_ACP_ARGS_JSON: '["--stdio"]',
            DSH_HOME: 'C:\\dsh',
            HAPI_CODEX_APP_SERVER_BIN: 'C:\\codex\\app-server.exe',
        })
        expect(process.env.HAPI_DSH_ACP_ARGS_JSON).toBe('["--stdio"]')
        expect(process.env.DSH_HOME).toBe('C:\\dsh')
        expect(process.env.HAPI_CODEX_APP_SERVER_BIN).toBe('C:\\codex\\app-server.exe')
    })

    it('FR-2B.1: parseHostArgs expands Windows ~\\ prefix', () => {
        const parsed = parseHostArgs(['--workspace-root', '~\\'])
        expect(parsed.workspaceRoots).toContain(homedir())
    })

    it('FR-2B.1: isProcessAlive returns true for current PID without spawn.sync', () => {
        expect(isProcessAlive(process.pid)).toBe(true)
        expect(isProcessAlive(-1)).toBe(false)
    })

    it('FR-2B.2 (F4): readAndClearComposerDraft does not swallow errors as cleared=true', async () => {
        const fakeClient: TestCdpClient = {
            connected: true,
            async send<T>(method: string): Promise<T> {
                if (method === 'Input.dispatchKeyEvent') {
                    throw new Error('CDP input failed')
                }
                return {} as T
            },
            async evaluate<T>() {
                return { found: true, text: 'unsent user draft' } as unknown as T
            },
            async insertText() {},
            onEvent: () => () => {},
            async close() {},
        }
        const transport = new ElectronCdpTransport({
            vendor: 'agy',
            defaultSelectors: TEST_SELECTORS,
            clientFactory: () => fakeClient,
            sleepImpl: async () => {},
        })
        ;(transport as unknown as { client: TestCdpClient }).client = fakeClient

        const result = await (transport as unknown as {
            readAndClearComposerDraft: (sel: string | null) => Promise<{ draft: string; cleared: boolean }>
        }).readAndClearComposerDraft('[contenteditable="true"]')

        expect(result.cleared).toBe(false)
    })

    it('FR-2B.2 (F5): readVisibleComposerText and verifySubmissionConfirmed support textarea.value and reject vis.length !== 1', async () => {
        let evaluatedReadScript = ''
        let evaluatedVerifyScript = ''
        const fakeClient: TestCdpClient = {
            connected: true,
            async send<T>(): Promise<T> { return {} as T },
            async evaluate<T>(expr: string) {
                if (expr.includes('found: true')) {
                    evaluatedReadScript = expr
                    return { found: true, text: 'hello' } as unknown as T
                }
                evaluatedVerifyScript = expr
                return {
                    composerText: '',
                    composerFound: false,
                    hasAttachments: false,
                    thinking: false,
                    userMessageCount: 0,
                } as unknown as T
            },
            async insertText() {},
            onEvent: () => () => {},
            async close() {},
        }
        const transport = new ElectronCdpTransport({
            vendor: 'agy',
            defaultSelectors: TEST_SELECTORS,
            clientFactory: () => fakeClient,
            sleepImpl: async () => {},
        })
        ;(transport as unknown as { client: TestCdpClient }).client = fakeClient

        await (transport as unknown as {
            readVisibleComposerText: (sel: string | null) => Promise<string | null>
        }).readVisibleComposerText('textarea')
        expect(evaluatedReadScript).toContain('.value')

        const confirmed = await (transport as unknown as {
            verifySubmissionConfirmed: (sel: string | null, prevCount: number, timeoutMs: number) => Promise<boolean>
        }).verifySubmissionConfirmed('textarea', 0, 50)
        expect(evaluatedVerifyScript).toContain('.value')
        expect(confirmed).toBe(false)
    })

    it('FR-2B.2: disconnect() during in-flight connect() closes the late client and leaves transport disconnected', async () => {
        let releaseProbe!: () => void
        const probeGate = new Promise<void>((resolve) => { releaseProbe = resolve })
        let closedCount = 0
        const fakeClient: TestCdpClient = {
            connected: true,
            async send<T>(): Promise<T> { return {} as T },
            async evaluate<T>() { return undefined as unknown as T },
            async insertText() {},
            onEvent: () => () => {},
            async close() { closedCount += 1 },
        }
        const transport = new ElectronCdpTransport({
            vendor: 'agy',
            defaultSelectors: TEST_SELECTORS,
            clientFactory: () => fakeClient,
            fetchImpl: (async (url: string | URL) => {
                const u = String(url)
                if (u.endsWith('/json/version')) {
                    return new Response(JSON.stringify({ Browser: 'Electron/30.0' }), { status: 200 })
                }
                await probeGate
                return new Response(JSON.stringify([{
                    id: 'p1',
                    type: 'page',
                    title: 'Antigravity',
                    url: 'vscode-file://vscode-app/index.html',
                    webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/p1',
                }]), { status: 200 })
            }) as unknown as typeof fetch,
            sleepImpl: async () => {},
        })

        const connectPromise = transport.connect(5_000)
        await transport.disconnect()
        releaseProbe()
        const res = await connectPromise
        expect(res.ok).toBe(false)
        expect(transport.isConnected).toBe(false)
        expect(closedCount).toBeLessThanOrEqual(1)
    })

    it('FR-2B.2: reconnectWithBackoff fails if startStreamObserver fails instead of emitting false reconnected', async () => {
        const events: string[] = []
        const fakeClient: TestCdpClient = {
            connected: true,
            async send<T>(method: string): Promise<T> {
                if (method === 'Runtime.addBinding') throw new Error('binding rejected')
                return {} as T
            },
            async evaluate<T>() { return undefined as unknown as T },
            async insertText() {},
            onEvent: () => () => {},
            async close() {},
        }
        const transport = new ElectronCdpTransport({
            vendor: 'agy',
            defaultSelectors: TEST_SELECTORS,
            clientFactory: () => fakeClient,
            reconnectDelaysMs: [0],
            sleepImpl: async () => {},
            fetchImpl: (async (url: string | URL) => {
                const u = String(url)
                if (u.endsWith('/json/version')) {
                    return new Response(JSON.stringify({ Browser: 'Electron/30.0' }), { status: 200 })
                }
                return new Response(JSON.stringify([{
                    id: 'p1',
                    type: 'page',
                    title: 'Antigravity',
                    url: 'vscode-file://vscode-app/index.html',
                    webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/p1',
                }]), { status: 200 })
            }) as unknown as typeof fetch,
        })
        ;(transport as unknown as { activeObserverBindingName: string | null }).activeObserverBindingName = '__obs'
        transport.subscribe((ev) => events.push(ev.type))

        const res = await transport.reconnectWithBackoff(2_000)
        expect(res.ok).toBe(false)
        expect(events).not.toContain('reconnected')
    })

    it('FR-2B.3: AcpStdioTransport.onClose replays closeError asynchronously to late subscribers', {
        timeout: process.platform === 'win32' ? 15_000 : 5_000
    }, async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'acp-close-'))
        tempDirs.push(cwd)
        const transport = await AcpStdioTransport.create({
            command: process.execPath,
            args: ['-e', 'process.exit(1)'],
            cwd,
        })
        await new Promise<void>((resolve) => {
            const unsub = transport.onClose(() => {
                unsub()
                resolve()
            })
        })
        expect(transport.isClosed()).toBe(true)

        const lateError = await new Promise<Error | null>((resolve) => {
            const timer = setTimeout(() => resolve(null), 300)
            transport.onClose((err) => {
                clearTimeout(timer)
                resolve(err)
            })
        })
        expect(lateError).toBeInstanceOf(Error)
    })

    // Each failed launch verifies its own process tree. On Windows a snapshot
    // plus fallback probe may take 20s, in addition to retry backoff.
    it('FR-2B.3: AcpSdkBackend.initialize clears dead transport on failure so next initialize retries cleanly', {
        timeout: process.platform === 'win32' ? 75_000 : 15_000
    }, async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'acp-retry-'))
        tempDirs.push(cwd)
        const attempts = join(cwd, 'attempts.log')
        const backend = new AcpSdkBackend({
            command: process.execPath,
            args: ['-e', "require('node:fs').appendFileSync(process.argv[1], 'started\\n'); process.exit(1)", attempts],
            spawnCwd: cwd,
        })
        await expect(backend.initialize()).rejects.toThrow()
        expect(readFileSync(attempts, 'utf8')).toBe('started\n'.repeat(3))
        expect((backend as unknown as { transport: unknown }).transport).toBeNull()
    })

    it('FR-2B.3: CodexAppServerClient uses bounded control-plane RPC timeout (not 14 days)', () => {
        expect(CodexAppServerClient.CONTROL_RPC_TIMEOUT_MS).toBeGreaterThan(0)
        expect(CodexAppServerClient.CONTROL_RPC_TIMEOUT_MS).toBeLessThanOrEqual(120_000)
    })
})

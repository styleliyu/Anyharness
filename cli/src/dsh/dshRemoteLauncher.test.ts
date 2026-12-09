import { afterEach, describe, expect, it, vi } from 'vitest'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import type { DshMode } from './types'

const FLASH = '["deepseek-official","deepseek-flash"]'
const PRO = '["deepseek-official","deepseek-v4-pro"]'

const harness = vi.hoisted(() => ({
    backend: null as Record<string, ReturnType<typeof vi.fn>> | null,
    newSessionConfig: null as unknown,
    prompts: [] as unknown[][],
    resumeError: null as Error | null,
    resumeSupported: true,
    modelOption: null as { id: string; category?: string; currentValue?: string } | null,
    thoughtOption: null as { id: string; category: string; currentValue: string; options: Array<{ value: string; name?: string }> } | null,
    missingReadback: false,
    modelsMetadata: null as {
        availableModels: Array<{ modelId: string; name?: string }>
        currentModelId: string | null
    } | null,
    setConfigOptionCalls: [] as Array<{ sessionId: string; configId: string; value: string }>,
    configOptionError: null as Error | null,
    // When set, newSession() parks on this promise — lets tests query the
    // catalog RPC while session/new is still pending.
    newSessionBlocker: null as null | Promise<void>,
    promptBlocker: null as null | Promise<void>,
    modelSwitchBlocker: null as null | Promise<void>
}))

vi.mock('./utils/dshBackend', () => ({
    createDshBackend: vi.fn(() => {
        const backend = {
            initialize: vi.fn(async () => {}),
            supportsSessionResume: vi.fn(() => harness.resumeSupported),
            newSession: vi.fn(async (config: unknown) => {
                harness.newSessionConfig = config
                if (harness.newSessionBlocker) {
                    await harness.newSessionBlocker
                }
                return 'dsh-session-1'
            }),
            resumeSession: vi.fn(async (config: { sessionId: string }) => {
                if (harness.resumeError) throw harness.resumeError
                return config.sessionId
            }),
            prompt: vi.fn(async (_sessionId: string, content: unknown[], onUpdate: (message: unknown) => void) => {
                harness.prompts.push(content)
                onUpdate({ type: 'text', text: 'answer', id: 'dsh-answer', streamSnapshot: true })
                if (harness.promptBlocker) await harness.promptBlocker
            }),
            cancelPrompt: vi.fn(async () => {}),
            getConfigOptionByCategory: vi.fn((_id: string, category: string) => category === 'thought_level' ? harness.thoughtOption : harness.modelOption && { ...harness.modelOption, options: [{ value: FLASH }, { value: PRO }] }),
            getSessionModelsMetadata: vi.fn(() => harness.modelsMetadata),
            setConfigOptionAndReadback: vi.fn(async (sessionId: string, configId: string, value: string) => {
                harness.setConfigOptionCalls.push({ sessionId, configId, value })
                if (harness.modelSwitchBlocker) await harness.modelSwitchBlocker
                if (harness.configOptionError) throw harness.configOptionError
                if (harness.missingReadback) return null
                if (configId === 'model' && harness.modelOption) harness.modelOption.currentValue = value
                if (configId === 'reasoning_effort' && harness.thoughtOption) harness.thoughtOption.currentValue = value
                return [
                    ...(harness.modelOption ? [{ ...harness.modelOption, options: [{ value: FLASH }, { value: PRO }] }] : []),
                    ...(harness.thoughtOption ? [harness.thoughtOption] : []),
                ]
            }),
            onStderrError: vi.fn(),
            onPermissionRequest: vi.fn(),
            disconnect: vi.fn(async () => {})
        }
        harness.backend = backend
        return backend
    })
}))

vi.mock('@/modules/common/permission/AcpPermissionHandler', () => ({
    AcpPermissionHandler: class {
        async cancelAll(): Promise<void> {}
    }
}))

vi.mock('@/ui/ink/RemoteModeDisplay', () => ({ RemoteModeDisplay: () => null }))
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }))

import { DshRemoteLauncher } from './dshRemoteLauncher'

function createSessionWithBatches(batches: Array<[string, DshMode]>, sessionId: string | null = null, close = true) {
    const queue = new MessageQueue2<DshMode>((m) => JSON.stringify(m))
    for (const [message, mode] of batches) {
        queue.push(message, mode)
    }
    if (close) queue.close()

    return {
        path: '/tmp/dsh-test',
        logPath: '/tmp/dsh-test/hapi.log',
        client: { rpcHandlerManager: { registerHandler: vi.fn() }, updateMetadata: vi.fn(), sendAgentMessage: vi.fn() },
        queue,
        sessionId,
        getPermissionMode: () => 'default' as const,
        getModel: () => null,
        onThinkingChange: vi.fn(),
        onSessionFound: vi.fn(),
        sendAgentMessage: vi.fn(),
        sendSessionEvent: vi.fn()
    }
}

function createSession(mode?: DshMode, sessionId: string | null = null) {
    return createSessionWithBatches([['first', mode ?? {}]], sessionId)
}

describe('DshRemoteLauncher', () => {
    afterEach(() => {
        harness.backend = null
        harness.newSessionConfig = null
        harness.prompts = []
        harness.resumeError = null
        harness.resumeSupported = true
        harness.modelOption = null
        harness.thoughtOption = null
        harness.missingReadback = false
        harness.modelsMetadata = null
        harness.setConfigOptionCalls = []
        harness.configOptionError = null
        harness.newSessionBlocker = null
        harness.promptBlocker = null
        harness.modelSwitchBlocker = null
    })

    it('stops through RPC without clearing pending input, then runs new input before explicit resume', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        const session = createSessionWithBatches([], 'dsh-existing', false)
        let finishPrompt!: () => void
        harness.promptBlocker = new Promise<void>(resolve => { finishPrompt = resolve })
        session.queue.pushIsolated('active', {}, 'active')
        session.queue.push('old', { model: null }, 'old')
        const launcher = new DshRemoteLauncher(session as never)
        const launch = launcher.launch()
        await vi.waitFor(() => expect(harness.prompts).toHaveLength(1))
        const rpc = session.client.rpcHandlerManager.registerHandler.mock.calls
            .find(([method]) => method === 'queue-control')![1] as (request: unknown) => Promise<{ status: string }>
        const state = launcher.queueControl.snapshot()
        const request = {
            action: 'stop', operationId: 'stop', revision: 1, expectedRevision: 0,
            expectedRuntimeId: state.runtimeId, expectedTurnId: state.turnId
        }
        const stopped = rpc(request)
        expect(harness.backend?.cancelPrompt).toHaveBeenCalledWith('dsh-existing')
        finishPrompt()
        expect((await stopped).status).toBe('synced')
        expect(session.queue.pendingLocalIds()).toEqual(['old'])
        harness.promptBlocker = null
        session.queue.push('new', {}, 'new')
        await vi.waitFor(() => expect(harness.prompts).toHaveLength(2))
        expect(session.queue.pendingLocalIds()).toEqual(['old'])
        await rpc({ ...request, action: 'resume', operationId: 'resume', revision: 3, expectedRevision: 2, expectedTurnId: null })
        session.queue.close()
        await launch
        expect(harness.prompts.map(content => content[0])).toEqual([
            { type: 'text', text: 'active' }, { type: 'text', text: 'new' }, { type: 'text', text: 'old' }
        ])
    })

    it('does not start a prompt when stopped while applying its model', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        let finishSwitch!: () => void
        harness.modelSwitchBlocker = new Promise<void>(resolve => { finishSwitch = resolve })
        const session = createSessionWithBatches([['selected', { model: PRO }]], 'dsh-existing', false)
        const launcher = new DshRemoteLauncher(session as never)
        const launch = launcher.launch()
        await vi.waitFor(() => expect(harness.setConfigOptionCalls).toHaveLength(1))
        const state = launcher.queueControl.snapshot()
        const stopped = launcher.queueControl.apply({
            action: 'stop', operationId: 'stop', revision: 1, expectedRevision: 0,
            expectedRuntimeId: state.runtimeId, expectedTurnId: state.turnId
        }, async () => {})
        finishSwitch()
        expect((await stopped).status).toBe('synced')
        expect(harness.prompts).toEqual([])
        session.queue.close()
        await launch
    })

    it('creates a fresh ACP session without MCP injection and forwards text prompts', async () => {
        const session = createSession()
        const launcher = new DshRemoteLauncher(session as never)

        await launcher.launch()

        expect(harness.backend?.newSession).toHaveBeenCalledWith({
            cwd: '/tmp/dsh-test',
            mcpServers: []
        })
        expect(session.onSessionFound).toHaveBeenCalledWith('dsh-session-1')
        expect(harness.prompts).toEqual([[{ type: 'text', text: 'first' }]])
        expect(session.client.sendAgentMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'message', message: 'answer' }),
            'dsh-answer',
            { replace: true }
        )
        expect(session.sendSessionEvent).toHaveBeenCalledWith({ type: 'ready' })
        expect(harness.backend?.disconnect).toHaveBeenCalled()
    })

    it('resumes an existing DSH ACP session instead of creating a new one', async () => {
        const session = createSession(undefined, 'dsh-existing-1')
        const launcher = new DshRemoteLauncher(session as never)

        await launcher.launch()

        expect(harness.backend?.resumeSession).toHaveBeenCalledWith({
            sessionId: 'dsh-existing-1',
            cwd: '/tmp/dsh-test',
            mcpServers: []
        })
        expect(harness.backend?.newSession).not.toHaveBeenCalled()
        expect(session.onSessionFound).toHaveBeenCalledWith('dsh-existing-1')
    })

    it('preserves the original DSH session when native resume fails', async () => {
        const session = createSession(undefined, 'dsh-existing-1')
        const launcher = new DshRemoteLauncher(session as never)
        harness.resumeError = new Error('method not found')

        await expect(launcher.launch()).rejects.toThrow('method not found')

        expect(harness.backend?.resumeSession).toHaveBeenCalled()
        expect(harness.backend?.newSession).not.toHaveBeenCalled()
        expect(session.onSessionFound).not.toHaveBeenCalled()
        expect(session.sendSessionEvent).toHaveBeenCalledWith({
            type: 'error',
            message: 'DeepSeek Harness 恢复会话失败：method not found'
        })
    })

    it('preserves the original context without probing unadvertised session/resume', async () => {
        const session = createSession(undefined, 'dsh-existing-1')
        const launcher = new DshRemoteLauncher(session as never)
        harness.resumeSupported = false

        await expect(launcher.launch()).rejects.toThrow('does not advertise session/resume')

        expect(harness.backend?.resumeSession).not.toHaveBeenCalled()
        expect(harness.backend?.newSession).not.toHaveBeenCalled()
        expect(session.onSessionFound).not.toHaveBeenCalled()
        expect(session.sendSessionEvent).toHaveBeenCalledWith({
            type: 'error',
            message: expect.stringContaining('does not advertise session/resume')
        })
    })

    it('discovers the current model from the model config option', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        const onConfigDiscovered = vi.fn()
        const session = createSession()
        const launcher = new DshRemoteLauncher(session as never, { onConfigDiscovered })

        await launcher.launch()

        // No override → no set_config_option call, only discovery.
        expect(harness.setConfigOptionCalls).toEqual([])
        expect(onConfigDiscovered).toHaveBeenCalledWith(FLASH, null)
    })

    it('applies a spawn model override through session/set_config_option', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        const onConfigDiscovered = vi.fn()
        const session = createSession({ model: PRO })
        const launcher = new DshRemoteLauncher(session as never, { model: PRO, onConfigDiscovered })

        await launcher.launch()

        expect(harness.setConfigOptionCalls).toEqual([{
            sessionId: 'dsh-session-1',
            configId: 'model',
            value: PRO
        }])
        expect(onConfigDiscovered).toHaveBeenCalledWith(PRO, null)
    })

    it('switches the model per-turn when the queued mode requests a different one', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        const session = createSession({ model: PRO })
        const launcher = new DshRemoteLauncher(session as never)

        await launcher.launch()

        expect(harness.setConfigOptionCalls).toEqual([{
            sessionId: 'dsh-session-1',
            configId: 'model',
            value: PRO
        }])
        // The prompt still ran after the switch.
        expect(harness.prompts).toEqual([[{ type: 'text', text: 'first' }]])
    })

    it('resets to the server default when Default is requested after a spawn-time override', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        const onConfigDiscovered = vi.fn()
        // Production sequence: spawn with an override, user later picks
        // "Default" in the picker, next message carries model: null.
        const session = createSessionWithBatches([['first', { model: null }]])
        const launcher = new DshRemoteLauncher(session as never, { model: PRO, onConfigDiscovered })

        await launcher.launch()

        expect(harness.setConfigOptionCalls.map((call) => call.value)).toEqual([PRO, FLASH])
        expect(onConfigDiscovered).toHaveBeenCalledWith(PRO, null)
        expect(harness.prompts).toEqual([[{ type: 'text', text: 'first' }]])
    })

    it('resets to the server default when Default is requested after a per-turn switch', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        const session = createSessionWithBatches([
            ['first', { model: PRO }],
            ['second', { model: null }]
        ])
        const launcher = new DshRemoteLauncher(session as never)

        await launcher.launch()

        expect(harness.setConfigOptionCalls.map((call) => call.value)).toEqual([PRO, FLASH])
        expect(harness.prompts).toEqual([
            [{ type: 'text', text: 'first' }],
            [{ type: 'text', text: 'second' }]
        ])
    })

    it('preserves input when the requested model cannot be applied', async () => {
        const session = createSession({ model: PRO })
        const launcher = new DshRemoteLauncher(session as never)
        await expect(launcher.launch()).rejects.toThrow('does not offer this model')
        expect(harness.prompts).toEqual([])
        expect(session.queue.queue).toHaveLength(1)
    })

    it('does not consume input after a setter loses its read-back reply', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        harness.missingReadback = true
        const session = createSession({ model: PRO })
        const launcher = new DshRemoteLauncher(session as never)
        await expect(launcher.launch()).rejects.toThrow('did not return its actual')
        expect(harness.prompts).toEqual([])
        expect(session.queue.queue).toHaveLength(1)
    })

    it('applies each input thought level and preserves the native empty default', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        harness.thoughtOption = { id: 'reasoning_effort', category: 'thought_level', currentValue: '',
            options: [{ value: '', name: 'Provider default' }, { value: '2', name: 'High' }] }
        const session = createSessionWithBatches([['first', { model: FLASH, effort: '2' }], ['second', { model: FLASH, effort: null }]])
        const launcher = new DshRemoteLauncher(session as never)
        await launcher.launch()
        expect(harness.setConfigOptionCalls.map(call => call.value)).toEqual(['2', ''])
        expect(harness.prompts).toHaveLength(2)
    })

    it('does not treat an ordinary turn without model metadata as a reset request', async () => {
        // No model option and no metadata: the server never reported a model,
        // so a preference-less turn (mode {}) must run as an ordinary prompt
        // without emitting the reset-failure event.
        harness.modelOption = null
        harness.modelsMetadata = null
        const session = createSession()
        const launcher = new DshRemoteLauncher(session as never)

        await launcher.launch()

        const events = (session.sendSessionEvent as ReturnType<typeof vi.fn>).mock.calls
        const resetFailures = events.filter((call) =>
            String((call[0] as { message?: string } | undefined)?.message ?? '').includes('Cannot reset'))
        expect(resetFailures).toEqual([])
        expect(harness.prompts).toEqual([[{ type: 'text', text: 'first' }]])
    })

    it('answers ListDshModels once a delayed session/new completes', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        harness.modelsMetadata = {
            availableModels: [{ modelId: FLASH, name: 'DeepSeek-V41-Flash' }],
            currentModelId: FLASH
        }
        // Park session/new: the picker's catalog query arrives while the ACP
        // session is still being created.
        let releaseNewSession!: () => void
        harness.newSessionBlocker = new Promise((resolve) => { releaseNewSession = resolve })
        const session = createSession()
        const launcher = new DshRemoteLauncher(session as never)

        const done = launcher.launch()
        const registered = await vi.waitFor(() => {
            const call = (session.client.rpcHandlerManager.registerHandler as ReturnType<typeof vi.fn>).mock.calls
                .find((c) => c[0] === 'listDshModels')
            expect(call).toBeTruthy()
            return call!
        })

        // The handler is registered before initialization; invoking it while
        // session/new is pending must park on readiness, not fail.
        const pending = (registered[1] as () => Promise<unknown>)()
        releaseNewSession()
        await done

        await expect(pending).resolves.toEqual({
            success: true,
            availableModels: [{ modelId: FLASH, name: 'DeepSeek-V41-Flash' }],
            currentModelId: FLASH,
            currentEffort: null,
            effortOptions: []
        })
    })

    it('serves ListDshModels with the live current model', async () => {
        harness.modelOption = { id: 'model', category: 'model', currentValue: FLASH }
        harness.modelsMetadata = {
            availableModels: [
                { modelId: FLASH, name: 'DeepSeek-V41-Flash' },
                { modelId: PRO, name: 'DeepSeek-V4-Pro' }
            ],
            currentModelId: FLASH
        }
        const session = createSession()
        const launcher = new DshRemoteLauncher(session as never)

        await launcher.launch()

        const registered = (session.client.rpcHandlerManager.registerHandler as ReturnType<typeof vi.fn>).mock.calls
            .find((call) => call[0] === 'listDshModels')
        expect(registered).toBeTruthy()
        const handler = registered![1] as () => Promise<unknown>
        await expect(handler()).resolves.toEqual({
            success: true,
            availableModels: [
                { modelId: FLASH, name: 'DeepSeek-V41-Flash' },
                { modelId: PRO, name: 'DeepSeek-V4-Pro' }
            ],
            currentModelId: FLASH,
            currentEffort: null,
            effortOptions: []
        })
    })
})

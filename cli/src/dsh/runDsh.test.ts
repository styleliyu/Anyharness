import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol'

const harness = vi.hoisted(() => {
    const session = {
        rpcHandlerManager: { registerHandler: vi.fn() },
        keepAlive: vi.fn(),
        emitMessagesConsumed: vi.fn(),
        updateMetadata: vi.fn(),
        flushMetadata: vi.fn(async () => true),
        onUserMessage: vi.fn(),
        onReconnect: vi.fn(),
        setQueueRuntime: vi.fn(),
        on: vi.fn(),
        onCancelQueuedMessage: vi.fn(),
        sendSessionEvent: vi.fn()
    }
    const lifecycleOptions: { stopKeepAlive?: () => void; onBeforeClose?: () => void | Promise<void> } = {}
    const lifecycle = {
        registerProcessHandlers: vi.fn(),
        cleanupAndExit: vi.fn(async () => {
            lifecycleOptions.stopKeepAlive?.()
        }),
        markCrash: vi.fn(),
        setSessionEndReason: vi.fn(),
        setArchiveReason: vi.fn()
    }

    return {
        session,
        lifecycle,
        lifecycleOptions,
        bootstrapExistingSession: vi.fn(),
        bootstrapSession: vi.fn(),
        setControlledByUser: vi.fn(),
        createRunnerLifecycle: vi.fn((options: typeof lifecycleOptions) => {
            lifecycleOptions.stopKeepAlive = options.stopKeepAlive
            lifecycleOptions.onBeforeClose = options.onBeforeClose
            return lifecycle
        }),
        registerKillSessionHandler: vi.fn(),
        registerSessionConfigRpc: vi.fn(),
        launcherLaunch: vi.fn(async () => {}),
        launcherConfigure: vi.fn(async (applied: unknown) => ({ status: 'applied', applied })),
        launcherConstructor: vi.fn()
    }
})

vi.mock('@/agent/sessionFactory', () => ({
    bootstrapExistingSession: harness.bootstrapExistingSession,
    bootstrapSession: harness.bootstrapSession
}))
vi.mock('@/agent/runnerLifecycle', () => ({
    createRunnerLifecycle: harness.createRunnerLifecycle,
    setControlledByUser: harness.setControlledByUser
}))
vi.mock('@/agent/registerKillSessionHandler', () => ({
    registerKillSessionHandler: harness.registerKillSessionHandler
}))
vi.mock('@/agent/sessionConfigRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/agent/sessionConfigRpc')>(),
    registerSessionConfigRpc: harness.registerSessionConfigRpc
}))
vi.mock('@/ui/logger', () => ({
    logger: {
        getLogPath: vi.fn(() => '/tmp/dsh-test/hapi.log'),
        debug: vi.fn()
    }
}))
vi.mock('./dshRemoteLauncher', () => ({
    DshRemoteLauncher: class {
        queueControl = { runtimeId: 'runtime', pause() {} }
        configure = harness.launcherConfigure
        constructor(...args: unknown[]) {
            harness.launcherConstructor(...args)
        }

        async launch(): Promise<void> {
            await harness.launcherLaunch()
        }

        async kill(): Promise<void> {}
    }
}))

import { runDsh } from './runDsh'

describe('runDsh', () => {
    beforeEach(() => {
        harness.session.rpcHandlerManager.registerHandler.mockClear()
        harness.session.onUserMessage.mockClear()
        harness.session.sendSessionEvent.mockClear()
        harness.session.updateMetadata.mockClear()
        harness.session.flushMetadata.mockClear()
        harness.lifecycle.markCrash.mockClear()
        harness.lifecycleOptions.stopKeepAlive = undefined
        harness.lifecycleOptions.onBeforeClose = undefined
        harness.bootstrapExistingSession.mockReset()
        harness.bootstrapSession.mockReset()
        harness.setControlledByUser.mockClear()
        harness.createRunnerLifecycle.mockClear()
        harness.registerKillSessionHandler.mockClear()
        harness.registerSessionConfigRpc.mockClear()
        harness.launcherLaunch.mockReset()
        harness.launcherConfigure.mockClear()
        harness.launcherConstructor.mockClear()
        harness.bootstrapExistingSession.mockResolvedValue({
            api: {},
            session: harness.session,
            sessionInfo: {
                id: 'hapi-session-dsh',
                metadata: { dshSessionId: 'dsh-session-1' }
            }
        })
    })

    async function getConfigHandler() {
        await runDsh({ existingSessionId: 'hapi-session-dsh', workingDirectory: '/tmp/project', model: 'initial', effort: '1' })
        expect(harness.lifecycle.markCrash).not.toHaveBeenCalled()
        const [, configure] = harness.session.rpcHandlerManager.registerHandler.mock.calls
            .find(([method]) => method === RPC_METHODS.SetSessionConfig)!
        harness.session.updateMetadata.mockClear()
        return configure as (request: unknown) => Promise<unknown>
    }

    it.each([
        { permissionMode: 'plan' },
        { permissionMode: 'auto' },
        { permissionMode: 'default' },
        { executionMode: 'plan' },
        { sandbox: true },
        { permissionMode: 'plan', model: 'other', effort: '2' }
    ])('rejects unsupported settings without changing the model or session metadata (%j)', async request => {
        const configure = await getConfigHandler()
        await expect(configure(request)).rejects.toThrow('DSH 暂不支持切换工具权限、执行模式或沙盒')
        expect(harness.launcherConfigure).not.toHaveBeenCalled()
        expect(harness.session.updateMetadata).not.toHaveBeenCalled()
        expect(harness.session.flushMetadata).not.toHaveBeenCalled()
    })

    it('still applies model and effort independently after an unsupported request', async () => {
        const configure = await getConfigHandler()
        await expect(configure({ permissionMode: 'plan' })).rejects.toThrow('逐次确认')
        await expect(configure({ model: 'other' })).resolves.toEqual({
            status: 'applied', applied: { model: 'other' }
        })
        await expect(configure({ effort: '2' })).resolves.toEqual({
            status: 'applied', applied: { model: 'other', effort: '2' }
        })
        expect(harness.session.flushMetadata).toHaveBeenCalledTimes(2)
        const [update] = harness.session.updateMetadata.mock.calls[1]
        expect(update({})).toEqual({ dshDesiredConfiguration: { model: 'other', effort: '2' } })
    })

    it('restores held input with its original three-state model instead of the current preference', async () => {
        harness.launcherLaunch.mockImplementationOnce(async () => {
            const onMessage = harness.session.onUserMessage.mock.calls[0][0]
            for (const [index, queueMode] of [{}, { model: null }, { model: 'saved' }].entries()) {
                onMessage({ content: { text: 'old' } }, `old-${index}`, { queueHeld: true, queueMode })
            }
            onMessage({ content: { text: 'new' } }, 'new')
            const session = harness.launcherConstructor.mock.calls[0][0]
            expect(session.queue.queue.map((item: { localId: string; held?: true; mode: unknown }) => ({
                localId: item.localId, held: item.held, mode: item.mode
            }))).toEqual([
                { localId: 'old-0', held: true, mode: {} },
                { localId: 'old-1', held: true, mode: { model: null } },
                { localId: 'old-2', held: true, mode: { model: 'saved' } },
                { localId: 'new', held: undefined, mode: { model: 'current' } }
            ])
        })
        await runDsh({ existingSessionId: 'hapi-session-dsh', workingDirectory: '/tmp/project', model: 'current' })
    })

    it('refuses to substitute a model for held input with no saved preference', async () => {
        harness.launcherLaunch.mockImplementationOnce(async () => {
            harness.session.onUserMessage.mock.calls[0][0]({ content: { text: 'old' } }, 'old', { queueHeld: true })
            expect(harness.launcherConstructor.mock.calls[0][0].queue.size()).toBe(0)
            expect(harness.session.sendSessionEvent).toHaveBeenCalledWith({
                type: 'message', message: expect.stringContaining('queue reconciliation is required')
            })
            expect(harness.session.emitMessagesConsumed).not.toHaveBeenCalled()
        })
        await runDsh({ existingSessionId: 'hapi-session-dsh', workingDirectory: '/tmp/project', model: 'current' })
    })

    it('registers the local handoff RPC for an active DSH resume', async () => {
        await runDsh({
            existingSessionId: 'hapi-session-dsh',
            resumeSessionId: 'dsh-session-1',
            startedBy: 'terminal',
            startingMode: 'remote',
            workingDirectory: '/tmp/project'
        })

        expect(harness.session.rpcHandlerManager.registerHandler).toHaveBeenCalledWith(
            RPC_METHODS.HandoffLocal,
            expect.any(Function)
        )
    })
})

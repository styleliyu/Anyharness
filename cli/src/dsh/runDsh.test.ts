import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol'

const harness = vi.hoisted(() => {
    const session = {
        rpcHandlerManager: { registerHandler: vi.fn() },
        keepAlive: vi.fn(),
        emitMessagesConsumed: vi.fn(),
        updateMetadata: vi.fn(),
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
vi.mock('@/claude/registerKillSessionHandler', () => ({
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
        harness.lifecycleOptions.stopKeepAlive = undefined
        harness.lifecycleOptions.onBeforeClose = undefined
        harness.bootstrapExistingSession.mockReset()
        harness.bootstrapSession.mockReset()
        harness.setControlledByUser.mockClear()
        harness.createRunnerLifecycle.mockClear()
        harness.registerKillSessionHandler.mockClear()
        harness.registerSessionConfigRpc.mockClear()
        harness.launcherLaunch.mockReset()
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

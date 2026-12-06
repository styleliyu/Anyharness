import { hashObject } from '@/utils/deterministicJson'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import { registerKillSessionHandler } from '@/agent/registerKillSessionHandler'
import { registerLocalHandoffHandler } from '@/agent/localHandoff'
import { createRunnerLifecycle, setControlledByUser } from '@/agent/runnerLifecycle'
import { bootstrapExistingSession, bootstrapSession } from '@/agent/sessionFactory'
import { resolveNullableSessionModel } from '@/agent/sessionConfigRpc'
import { RPC_METHODS } from '@hapi/protocol'
import { formatMessageWithAttachments } from '@/utils/attachmentFormatter'
import { getInvokedCwd } from '@/utils/invokedCwd'
import { logger } from '@/ui/logger'
import type { AgentState } from '@/api/types'
import { DshRemoteLauncher } from './dshRemoteLauncher'
import { DshSession } from './session'
import { dshModeForPreference, type DshMode } from './types'

export async function runDsh(opts: {
    startedBy?: 'runner' | 'terminal'
    startingMode?: 'remote'
    existingSessionId?: string
    resumeSessionId?: string
    /** Fresh machine-spawn stub (`--hapi-session-id`); adopt via bootstrapSession. */
    reservedSessionId?: string
    /** Spawn-time model override (opaque ACP config-option value). */
    model?: string
    effort?: string
    workingDirectory?: string
} = {}): Promise<void> {
    const workingDirectory = opts.workingDirectory ?? getInvokedCwd()
    const startedBy = opts.startedBy ?? 'terminal'
    const startingMode = 'remote' as const
    const initialState: AgentState = {
        controlledByUser: false,
        startingMode
    }

    const bootstrap = opts.existingSessionId
        ? await bootstrapExistingSession({
            sessionId: opts.existingSessionId,
            flavor: 'dsh',
            startedBy,
            workingDirectory
        })
        : await bootstrapSession({
            flavor: 'dsh',
            startedBy,
            workingDirectory,
            agentState: initialState,
            reservedSessionId: opts.reservedSessionId,
            model: opts.model,
            effort: opts.effort
        })
    const { api, session, sessionInfo } = bootstrap
    setControlledByUser(session, startingMode)

    const queue = new MessageQueue2<DshMode>((mode) => hashObject(mode))
    const sessionRef: { current: DshSession | null } = { current: null }
    const launcherRef: { current: DshRemoteLauncher | null } = { current: null }
    // Three-state preference: undefined = nothing requested yet (ordinary
    // turns carry no model field), null = the picker's explicit "Default"
    // reset, string = a concrete model. Only the config RPC ever sets null.
    let currentModel: string | null | undefined = opts.model
    let currentEffort: string | null | undefined = opts.effort

    const syncSessionMode = () => {
        const active = sessionRef.current
        if (!active) return
        active.setModel(currentModel ?? null)
        active.setEffort(currentEffort ?? null)
        session.updateMetadata(metadata => ({ ...metadata, dshDesiredConfiguration: dshModeForPreference(currentModel, currentEffort) }))
        active.pushKeepAlive()
    }

    session.onUserMessage((message, localId, delivery) => {
        if (delivery?.queueHeld && !delivery.queueMode) {
            // Keep the authoritative Hub row held; never substitute today's model.
            session.sendSessionEvent({ type: 'message', message: 'Cannot restore held DSH input without its saved model preference; queue reconciliation is required.' })
            return
        }
        queue.push(
            formatMessageWithAttachments(message.content.text, message.content.attachments),
            delivery?.queueMode ?? dshModeForPreference(currentModel, currentEffort),
            localId
        )
        if (delivery?.queueHeld) queue.queue[queue.queue.length - 1].held = true
    })
    session.onCancelQueuedMessage((localId) => queue.cancelByLocalId(localId))

    let configurationRequestPending = false
    session.rpcHandlerManager.registerHandler(RPC_METHODS.SetSessionConfig, async (payload: unknown) => {
        if (configurationRequestPending) throw new Error('DSH configuration is already changing')
        configurationRequestPending = true
        try {
            if (!payload || typeof payload !== 'object') throw new Error('Invalid DSH config')
            const config = payload as Record<string, unknown>
            if (Object.keys(config).some(key => key !== 'model' && key !== 'effort' && key !== 'permissionMode')) throw new Error('Unsupported DSH config field')
            if (config.permissionMode !== undefined && config.model === undefined && config.effort === undefined) {
                const nextPerm = typeof config.permissionMode === 'string' ? config.permissionMode : 'default'
                session.updateMetadata(metadata => ({ ...metadata, permissionMode: nextPerm }))
                await session.flushMetadata()
                return { status: 'applied', applied: { permissionMode: nextPerm } }
            }
            const desired = dshModeForPreference(currentModel, currentEffort)
            if (config.model !== undefined) desired.model = resolveNullableSessionModel(config.model)
            if (config.effort !== undefined) desired.effort = resolveNullableSessionModel(config.effort)
            // A model-only switch lets the native model resolve its own effort.
            // Never carry an old model's incompatible thought selector across it.
            if (config.model !== undefined && config.effort === undefined) delete desired.effort
            const result = await launcherRef.current?.configure(desired)
            if (!result) throw new Error('DSH configuration is not ready')
            if (result.status === 'applied') {
                currentModel = result.applied.model ?? undefined
                currentEffort = result.applied.effort
                syncSessionMode()
            }
            if (!await session.flushMetadata()) {
                launcherRef.current?.queueControl.markContextReset()
                await launcherRef.current?.kill()
                throw new Error('DSH configuration persistence is unconfirmed; input was preserved')
            }
            return result
        } finally {
            configurationRequestPending = false
        }
    })

    const lifecycle = createRunnerLifecycle({
        session,
        logTag: 'dsh',
        stopKeepAlive: () => sessionRef.current?.stopKeepAlive(),
        onBeforeClose: () => launcherRef.current?.kill()
    })
    lifecycle.registerProcessHandlers()
    registerKillSessionHandler(session.rpcHandlerManager, lifecycle, session)
    registerLocalHandoffHandler(session.rpcHandlerManager, lifecycle)

    const dshSession = new DshSession({
        api,
        client: session,
        path: workingDirectory,
        logPath: logger.getLogPath(),
        model: opts.model,
        effort: opts.effort,
        sessionId: opts.resumeSessionId ?? sessionInfo.metadata?.dshSessionId,
        messageQueue: queue,
        onModeChange: () => {},
        startedBy
    })
    const launcher = new DshRemoteLauncher(dshSession, {
        queueManaged: true,
        model: opts.model,
        effort: opts.effort,
        onConfigDiscovered: async (model, effort) => {
            // Discovery reporting no model leaves the preference unset — an
            // ordinary turn must not turn into a "Default" reset request.
            currentModel = model ?? undefined
            currentEffort = effort
            syncSessionMode()
            if (!await session.flushMetadata()) throw new Error('DSH startup configuration persistence is unconfirmed')
        }
    })
    sessionRef.current = dshSession
    launcherRef.current = launcher
    session.setQueueRuntime(launcher.queueControl.runtimeId)
    queue.onBatchConsumed = localIds => session.emitMessagesConsumed(localIds, { runtimeId: launcher.queueControl.runtimeId })
    session.onReconnect(() => launcher.queueControl.pause())
    session.on('connection-lost', () => launcher.queueControl.pause())
    session.updateMetadata(metadata => ({
        ...metadata,
        capabilities: { ...metadata.capabilities, queueControl: true }
    }))

    let crashed = false
    try {
        await launcher.launch()
    } catch (error) {
        crashed = true
        lifecycle.markCrash(error)
    } finally {
        if (!crashed) lifecycle.setSessionEndReason('completed')
        await lifecycle.cleanupAndExit()
    }
}

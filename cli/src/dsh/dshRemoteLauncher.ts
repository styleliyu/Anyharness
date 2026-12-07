import React from 'react'
import { RPC_METHODS } from '@hapi/protocol'
import { logger } from '@/ui/logger'
import { convertAgentMessage } from '@/agent/messageConverter'
import type { AgentMessage, PromptContent } from '@/agent/types'
import {
    RemoteLauncherBase,
    type RemoteLauncherDisplayContext,
    type RemoteLauncherExitReason
} from '@/modules/common/remote/RemoteLauncherBase'
import { RemoteModeDisplay } from '@/ui/ink/RemoteModeDisplay'
import { AcpPermissionHandler } from '@/modules/common/permission/AcpPermissionHandler'
import { registerAcpSessionTitleSync } from '@/agent/acpSessionTitle'
import { getDshCapabilities } from '@/modules/common/agentCapabilities'
import { startIdleSleepMonitor, type IdleSleepMonitor } from '@/agent/runnerLifecycle'
import { createDshBackend } from './utils/dshBackend'
import type { DshSession } from './session'
import { DshQueueControl } from './queueControl'
import { DshRuntimeConfiguration, type DshConfigurationResult } from './runtimeConfiguration'
import type { DshMode } from './types'

export class DshRemoteLauncher extends RemoteLauncherBase {
    private backend: ReturnType<typeof createDshBackend> | null = null
    private transportState: 'idle' | 'ready' | 'exited' | 'reconnecting' = 'idle'
    private activePromptInFlight = false
    private activeAcpSessionId: string | null = null
    private lastAppliedMode: DshMode = {}
    private idleSleepMonitor: IdleSleepMonitor | null = null
    private permissionHandler: AcpPermissionHandler | null = null
    private abortController = new AbortController()
    private currentBackendModel: string | null = null
    private configuration: DshRuntimeConfiguration | null = null
    private configurationWork: Promise<DshConfigurationResult> | null = null
    private configurationStatus: 'applied' | 'partial' | 'unknown' = 'applied'
    readonly queueControl: DshQueueControl

    constructor(
        private readonly session: DshSession,
        private readonly opts: {
            /** Spawn-time model override (opaque ACP config-option value). */
            model?: string
            effort?: string
            onConfigDiscovered?: (model: string | null, effort: string | null) => void | Promise<void>
            queueManaged?: boolean
            /** Injectable backend factory for unit testing inter-turn reconnect. */
            backendFactory?: (env: NodeJS.ProcessEnv, resumeSessionId?: string | null) => ReturnType<typeof createDshBackend>
        } = {}
    ) {
        super(process.env.DEBUG ? session.logPath : undefined)
        this.queueControl = new DshQueueControl(session.queue, opts.queueManaged)
        this.lastAppliedMode = { model: opts.model, effort: opts.effort }
    }

    async launch(): Promise<RemoteLauncherExitReason> {
        return this.start({ onExit: () => this.handleExitFromUi() })
    }

    async kill(): Promise<void> {
        if (!this.backend) return
        this.shouldExit = true
        await this.handleAbort()
    }

    protected createDisplay(context: RemoteLauncherDisplayContext): React.ReactElement {
        return React.createElement(RemoteModeDisplay, {
            ...context,
            agentLabel: 'DeepSeek Harness'
        })
    }

    private attachBackendListeners(backend: ReturnType<typeof createDshBackend>): void {
        if (typeof backend.setSessionInfoUpdateListener === 'function') {
            registerAcpSessionTitleSync(backend, this.session.client)
        }
        backend.onStderrError((error) => {
            logger.debug('[dsh-acp] stderr error', error)
            this.session.sendSessionEvent({ type: 'message', message: error.message })
            this.messageBuffer.addMessage(error.message, 'status')
        })
        if (typeof backend.onTransportClose === 'function') {
            backend.onTransportClose((error) => {
                if (this.backend !== backend || this.shouldExit) return
                this.transportState = 'exited'
                const detail = error?.message || 'DSH ACP 子进程意外退出'
                logger.warn('[dsh-acp] child transport closed', { detail, activePromptInFlight: this.activePromptInFlight })
                if (this.activePromptInFlight) {
                    this.session.sendSessionEvent({
                        type: 'error',
                        message: `DeepSeek Harness 子进程在回合中意外退出：${detail}`
                    })
                }
            })
        }
    }

    private isBackendTransportClosed(backend: ReturnType<typeof createDshBackend> | null): boolean {
        if (!backend) return true
        return typeof backend.isTransportClosed === 'function' ? backend.isTransportClosed() : false
    }

    private async restoreOrResumeAcpSession(
        backend: ReturnType<typeof createDshBackend>,
        resumeSessionId: string
    ): Promise<string> {
        if (backend.supportsSessionResume()) {
            return await backend.resumeSession({
                sessionId: resumeSessionId,
                cwd: this.session.path,
                mcpServers: []
            })
        }
        const maybeLoad = (backend as unknown as {
            loadSession?: (params: { sessionId: string; cwd: string; mcpServers: unknown[] }) => Promise<string>
        }).loadSession
        if (typeof maybeLoad === 'function') {
            const loaded = await maybeLoad.call(backend, {
                sessionId: resumeSessionId,
                cwd: this.session.path,
                mcpServers: []
            })
            return typeof loaded === 'string' && loaded ? loaded : resumeSessionId
        }
        throw new Error('DSH ACP server does not advertise session/resume or session/load')
    }

    private async ensureBackendConnected(): Promise<{ backend: ReturnType<typeof createDshBackend>; acpSessionId: string }> {
        if (
            this.backend
            && this.activeAcpSessionId
            && this.transportState === 'ready'
            && !this.isBackendTransportClosed(this.backend)
        ) {
            return { backend: this.backend, acpSessionId: this.activeAcpSessionId }
        }
        const targetSessionId = this.activeAcpSessionId ?? this.session.sessionId
        if (!targetSessionId) {
            throw new Error('DSH session id missing; cannot reconnect exited process')
        }
        this.transportState = 'reconnecting'
        const previous = this.backend
        if (previous) {
            try { await previous.disconnect() } catch { /* ignore stale child cleanup */ }
        }
        const factory = this.opts.backendFactory ?? createDshBackend
        const nextBackend = factory(process.env, targetSessionId)
        this.backend = nextBackend
        this.attachBackendListeners(nextBackend)
        try {
            await nextBackend.initialize()
            const resumedId = await this.restoreOrResumeAcpSession(nextBackend, targetSessionId)
            this.activeAcpSessionId = resumedId
            this.configuration = new DshRuntimeConfiguration(nextBackend, resumedId)
            if (this.lastAppliedMode.model !== undefined || this.lastAppliedMode.effort !== undefined) {
                const reapplied = await this.applyConfiguration(this.lastAppliedMode)
                if (reapplied.error) {
                    logger.warn('[dsh-acp] reconnect config reapply warning', { error: reapplied.error })
                }
            }
            await this.permissionHandler?.cancelAll('DSH reconnecting')
            this.permissionHandler = new AcpPermissionHandler(
                this.session.client,
                nextBackend,
                () => undefined,
                { oneShotOnly: true }
            )
            this.transportState = 'ready'
            logger.info('[dsh-acp] automatically reconnected DSH subprocess and resumed session', { sessionId: resumedId })
            return { backend: nextBackend, acpSessionId: resumedId }
        } catch (error) {
            this.transportState = 'exited'
            const detail = error instanceof Error ? error.message : String(error)
            this.session.sendSessionEvent({
                type: 'error',
                message: `DeepSeek Harness 自动重连续接失败：${detail}`
            })
            throw error
        }
    }

    protected async runMainLoop(): Promise<void> {
        const rpc = this.session.client.rpcHandlerManager
        const factory = this.opts.backendFactory ?? createDshBackend
        const backend = factory(process.env, this.session.sessionId)
        this.backend = backend
        this.attachBackendListeners(backend)

        // Register the catalog RPC before initialization: a client that opens
        // the model picker while initialize/session/new is still pending
        // would otherwise hit an unregistered-method rejection, and the
        // picker has no retry path — it would stay empty until remounted.
        // The handler parks on readiness and answers once the session exists
        // and model discovery has settled.
        let markReady!: (acpSessionId: string) => void
        let markFailed!: (error: unknown) => void
        const ready = new Promise<string>((resolve, reject) => {
            markReady = resolve
            markFailed = reject
        })
        // Startup can fail before a model-catalog caller is waiting. Preserve
        // that rejection for callers without creating an unhandled rejection.
        void ready.catch(() => {})
        this.session.client.rpcHandlerManager.registerHandler(RPC_METHODS.ListDshModels, async () => {
            let acpSessionId: string
            try {
                acpSessionId = await ready
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                return { success: false, error: `DSH session is not available: ${message}` }
            }
            const activeBackend = this.backend ?? backend
            const metadata = activeBackend.getSessionModelsMetadata(this.activeAcpSessionId ?? acpSessionId)
            if (!metadata) {
                return { success: false, error: 'DSH model metadata is not available' }
            }
            return {
                success: true,
                availableModels: metadata.availableModels,
                currentModelId: this.currentBackendModel ?? metadata.currentModelId,
                currentEffort: this.configuration?.actual.effort,
                effortOptions: this.configuration?.effortOptions
            }
        })
        this.session.client.rpcHandlerManager.registerHandler(RPC_METHODS.GetAgentCapabilities, async () => {
            let acpSessionId: string
            try {
                acpSessionId = await ready
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                return { success: false, error: `DSH session is not available: ${message}` }
            }
            const activeBackend = this.backend ?? backend
            const activeId = this.activeAcpSessionId ?? acpSessionId
            const metadata = activeBackend.getSessionModelsMetadata(activeId)
            return await getDshCapabilities({
                availableModels: metadata?.availableModels,
                currentModelId: this.currentBackendModel ?? metadata?.currentModelId ?? null,
                currentEffort: this.configuration?.actual.effort ?? null,
                effortOptions: this.configuration?.effortOptions,
                configOptions: activeBackend.getSessionConfigOptions(activeId)
            })
        })

        let acpSessionId: string
        try {
            await backend.initialize()

            const resumeSessionId = this.session.sessionId
            if (resumeSessionId) {
                try {
                    acpSessionId = await this.restoreOrResumeAcpSession(backend, resumeSessionId)
                } catch (error) {
                    this.queueControl.markContextReset()
                    logger.warn('[dsh-acp] resume failed; original session preserved', error)
                    const detail = error instanceof Error ? error.message : String(error)
                    this.session.sendSessionEvent({
                        type: 'error',
                        message: `DeepSeek Harness 恢复会话失败：${detail}`
                    })
                    throw error
                }
            } else {
                acpSessionId = await backend.newSession({
                    cwd: this.session.path,
                    // The official DSH ACP composition rejects non-empty MCP
                    // servers; its tools are configured by the DSH server.
                    mcpServers: []
                })
            }
            this.activeAcpSessionId = acpSessionId
            this.transportState = 'ready'
            this.session.onSessionFound(acpSessionId)
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            if (!this.session.sessionId) {
                this.session.sendSessionEvent({
                    type: 'error',
                    message: `DeepSeek Harness 启动失败：${detail}`
                })
            }
            markFailed(error)
            throw error
        }

        try {
            this.configuration = new DshRuntimeConfiguration(backend, acpSessionId)
            const initial = await this.configure({ model: this.opts.model, effort: this.opts.effort })
            if (initial.error) throw new Error(initial.error)
            await this.opts.onConfigDiscovered?.(initial.applied.model ?? null, initial.applied.effort ?? null)
            markReady(acpSessionId)
        } catch (error) {
            markFailed(error)
            throw error
        }

        this.permissionHandler = new AcpPermissionHandler(
            this.session.client,
            backend,
            () => undefined,
            { oneShotOnly: true }
        )
        rpc.registerHandler(RPC_METHODS.QueueSnapshot, input => this.queueControl.sync(input))
        rpc.registerHandler(RPC_METHODS.QueueControl, input => this.queueControl.apply(input, () => this.cancelActivePrompt()))
        this.setupAbortHandlers(this.session.client.rpcHandlerManager, {
            onAbort: () => this.handleAbort(),
            onSwitch: () => this.handleExitFromUi()
        })

        this.idleSleepMonitor = startIdleSleepMonitor({
            logTag: 'dsh-acp',
            isBusy: () => this.activePromptInFlight || this.session.thinking || this.session.queue.size() > 0,
            onIdleSleep: () => {
                this.shouldExit = true
                this.abortController.abort()
            }
        })

        while (!this.shouldExit) {
            const batch = await this.session.queue.waitForMessagesAndGetAsString(this.abortController.signal, async mode => {
                try {
                    const result = await this.configure(mode)
                    if (result.error) throw new Error(result.error)
                } catch (error) {
                    this.queueControl.markContextReset()
                    throw error
                }
            })
            if (!batch) {
                if (this.abortController.signal.aborted && !this.shouldExit) continue
                break
            }

            try {
                // A stop can arrive while a model switch is awaiting the server.
                // That batch already crossed dequeue, but must not start a prompt.
                if (this.queueControl.isTurnCancelled()) continue
                this.idleSleepMonitor?.touch()
                this.session.onThinkingChange(true)
                this.messageBuffer.addMessage(batch.message, 'user')
                const prompt: PromptContent[] = [{ type: 'text', text: batch.message }]
                this.activePromptInFlight = true
                try {
                    const live = await this.ensureBackendConnected()
                    await live.backend.prompt(live.acpSessionId, prompt, (message) => this.handleAgentMessage(message))
                } catch (error) {
                    const stderr = (error as { stderr?: string } | null)?.stderr
                    const baseMessage = error instanceof Error ? error.message : String(error)
                    const message = stderr && !baseMessage.includes(stderr)
                        ? `${baseMessage}\nstderr: ${stderr}`
                        : baseMessage
                    logger.warn('[dsh-acp] prompt failed', { message })
                    if (this.isBackendTransportClosed(this.backend)) {
                        this.transportState = 'exited'
                    }
                    this.session.sendSessionEvent({ type: 'error', message: `DSH prompt failed: ${message}` })
                    this.messageBuffer.addMessage(`DSH prompt failed: ${message}`, 'status')
                } finally {
                    this.activePromptInFlight = false
                    this.idleSleepMonitor?.touch()
                    this.session.onThinkingChange(false)
                    await this.permissionHandler?.cancelAll('Prompt finished')
                    if (this.session.queue.size() === 0 && !this.shouldExit) {
                        this.session.sendSessionEvent({ type: 'ready' })
                    }
                }
            } finally {
                this.queueControl.finishTurn()
            }
        }
    }

    protected async cleanup(): Promise<void> {
        this.idleSleepMonitor?.stop()
        this.idleSleepMonitor = null
        this.session.client.rpcHandlerManager.registerHandler(RPC_METHODS.QueueControl, () => { throw new Error('DSH runtime has ended') })
        this.session.client.rpcHandlerManager.registerHandler(RPC_METHODS.QueueSnapshot, () => { throw new Error('DSH runtime has ended') })
        this.session.queue.onBatchDequeued = null
        this.clearAbortHandlers(this.session.client.rpcHandlerManager)
        await this.permissionHandler?.cancelAll('Session ended')
        this.permissionHandler = null
        await this.backend?.disconnect()
        this.backend = null
    }

    private handleAgentMessage(message: AgentMessage): void {
        const activeModel = this.currentBackendModel ?? this.session.getModel() ?? null
        const converted = convertAgentMessage(message, activeModel)
        if (converted) {
            const streamId = (converted.type === 'message' && converted.streamSnapshot && converted.id)
                ? converted.id
                : (converted.type === 'reasoning' && converted.id ? converted.id : undefined)
            if (streamId) {
                this.session.client.sendAgentMessage(converted, streamId, { replace: true })
            } else {
                this.session.sendAgentMessage(converted)
            }
        }

        switch (message.type) {
            case 'text':
                // Interim idle snapshots; the settled text arrives at the
                // segment boundary, which is what belongs in the local log.
                if (message.live) break
                this.messageBuffer.addMessage(message.text, 'assistant')
                break
            case 'generated_image':
                this.messageBuffer.addMessage(`Generated image: ${message.fileName}`, 'assistant')
                break
            case 'error':
                this.messageBuffer.addMessage(message.message, 'status')
                break
            case 'turn_complete':
                this.messageBuffer.addMessage('Turn complete', 'status')
                break
            case 'usage':
            case 'reasoning':
            case 'tool_call':
            case 'tool_result':
            case 'plan':
                break
            default: {
                const _exhaustive: never = message
                return _exhaustive
            }
        }
    }

    /** A setting change and a queued turn share the same native boundary. */
    async configure(request: DshMode): Promise<DshConfigurationResult> {
        if (!this.configuration) throw new Error('DSH configuration is not ready')
        if (this.session.thinking) throw new Error('Wait for the active DSH turn to finish')
        const previous = this.configurationWork
        const work = (async () => {
            if (previous) await previous.catch(() => undefined)
            if (this.session.thinking) throw new Error('Wait for the active DSH turn to finish')
            return this.applyConfiguration(request)
        })()
        this.configurationWork = work
        try { return await work } finally {
            if (this.configurationWork === work) this.configurationWork = null
        }
    }

    private async applyConfiguration(request: DshMode): Promise<DshConfigurationResult> {
        this.idleSleepMonitor?.touch()
        if (this.transportState === 'exited' && this.activeAcpSessionId && !this.shouldExit) {
            await this.ensureBackendConnected()
        }
        this.session.client.updateMetadata(metadata => ({ ...metadata,
            runtimeConfiguration: { status: 'applying', observedAt: Date.now() },
        }))
        try {
            const result = await this.configuration!.apply(request)
            this.configurationStatus = result.status
            this.currentBackendModel = result.applied.model ?? null
            this.lastAppliedMode = {
                model: result.applied.model ?? request.model,
                effort: result.applied.effort ?? request.effort
            }
            const effortOptions = this.configuration!.effortOptions.map(option => ({ ...option }))
            this.session.client.updateMetadata(metadata => ({ ...metadata,
                dshSelectedModel: result.applied.model ?? undefined,
                dshSelectedEffort: result.applied.effort ?? null,
                dshEffortOptions: effortOptions,
                runtimeConfiguration: { status: result.status, observedAt: Date.now(), error: result.error },
            }))
            return result
        } catch (error) {
            if (this.configuration!.configurationUnknown) {
                this.configurationStatus = 'unknown'
                this.queueControl.markContextReset()
                this.shouldExit = true
                this.abortController.abort()
            }
            const status = this.configurationStatus
            this.session.client.updateMetadata(metadata => ({ ...metadata,
                runtimeConfiguration: { status, observedAt: Date.now(), error: error instanceof Error ? error.message : String(error) },
            }))
            throw error
        }
    }

    private async cancelActivePrompt(): Promise<void> {
        if (this.backend && this.session.sessionId) {
            await this.backend.cancelPrompt(this.session.sessionId)
        }
        await this.permissionHandler?.cancelAll('User aborted')
    }

    private async handleAbort(): Promise<void> {
        await this.queueControl.stop(() => this.cancelActivePrompt())
        this.session.sendSessionEvent({ type: 'message', message: 'Session aborted' })
        if (this.shouldExit) this.abortController.abort()
        this.messageBuffer.addMessage('Turn aborted', 'status')
    }

    private async handleExitFromUi(): Promise<void> {
        await this.requestExit('exit', () => this.handleAbort())
    }
}

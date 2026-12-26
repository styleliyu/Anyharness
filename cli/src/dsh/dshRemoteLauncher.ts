import React from 'react'
import { RPC_METHODS } from '@hapi/protocol'
import { logger } from '@/ui/logger'
import { convertAgentMessage } from '@/agent/messageConverter'
import type { AcpStderrErrorType } from '@/agent/backends/acp/AcpStdioTransport'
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

type FailureKind = AcpStderrErrorType | 'failed' | 'start' | 'resume' | 'unsupported' | 'configuration'

class MissingResumeCapabilityError extends Error {}

function failureMessage(kind: FailureKind): string {
    switch (kind) {
        case 'rate_limit': return '请求过于频繁，请稍后再试。'
        case 'model_not_found': return '模型当前不可用，请选择其他模型后重试。'
        case 'authentication': return '身份验证失败，请在电脑上重新登录。'
        case 'quota_exceeded': return '使用额度已用尽，请检查额度或稍后再试。'
        case 'start': return 'DeepSeek Harness 启动失败，请在电脑上检查安装和登录状态。'
        case 'resume': return '会话恢复失败，请在电脑上核对原会话状态。'
        case 'unsupported': return '当前版本不支持恢复会话，请在电脑上更新 DeepSeek Harness。'
        case 'configuration': return '模型或思考强度设置未能确认，请在电脑上核对当前设置。'
        case 'failed': return '操作未能完成，请在电脑上检查会话状态。'
        // The transport also reports retry backoff as unknown.
        default: return '执行遇到异常，请在电脑上检查进度。'
    }
}

export class DshRemoteLauncher extends RemoteLauncherBase {
    private backend: ReturnType<typeof createDshBackend> | null = null
    private transportState: 'idle' | 'ready' | 'exited' | 'reconnecting' = 'idle'
    private promptNotices: Set<FailureKind> | null = null
    private startupNotice?: AcpStderrErrorType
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

    private reportFailure(kind: FailureKind, channel: 'session' | 'agent' = 'session'): void {
        // One backend failure can appear on stderr, as an update, on transport
        // close and again as a rejected prompt. Keep the most useful cause.
        const notices = this.promptNotices
        if (notices?.has(kind)) return
        if (kind === 'failed' && notices && [...notices].some(previous => previous !== 'unknown')) return
        notices?.add(kind)
        const message = failureMessage(kind)
        if (channel === 'agent') this.session.sendAgentMessage({ type: 'error', message })
        else this.session.sendSessionEvent({ type: 'error', message })
        this.messageBuffer.addMessage(message, 'status')
    }

    private attachBackendListeners(backend: ReturnType<typeof createDshBackend>): void {
        if (typeof backend.setSessionInfoUpdateListener === 'function') {
            registerAcpSessionTitleSync(backend, this.session.client)
        }
        let lastUnknownAt: number | undefined
        backend.onStderrError((error) => {
            if (this.backend !== backend || this.shouldExit) return
            if (process.env.DEBUG) logger.debug('[dsh-acp] stderr error', error)
            if (error.type === 'unknown') {
                const now = Date.now()
                if (lastUnknownAt !== undefined && now >= lastUnknownAt && now - lastUnknownAt < 10_000) return
                lastUnknownAt = now
            } else if (this.activeAcpSessionId === null) {
                // During startup the process may close before its final stderr arrives.
                if (this.startupNotice === error.type) return
                this.startupNotice = error.type
            }
            this.reportFailure(error.type)
        })
        if (typeof backend.onTransportClose === 'function') {
            backend.onTransportClose((error) => {
                if (this.backend !== backend || this.shouldExit) return
                this.transportState = 'exited'
                logger.warn('[dsh-acp] child transport closed', { activePromptInFlight: this.promptNotices !== null })
                if (process.env.DEBUG) logger.debug('[dsh-acp] transport diagnosis', error?.message)
                if (this.promptNotices) this.reportFailure('failed')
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
        throw new MissingResumeCapabilityError('DSH ACP server does not advertise session/resume or session/load')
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
                    logger.warn('[dsh-acp] reconnect config reapply warning', { status: reapplied.status })
                    if (process.env.DEBUG) logger.debug('[dsh-acp] reconnect config diagnosis', reapplied.error)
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
            if (process.env.DEBUG) logger.debug('[dsh-acp] reconnect failed', error instanceof Error ? error.message : error)
            this.reportFailure('failed')
            throw error
        }
    }

    protected async runMainLoop(): Promise<void> {
        const rpc = this.session.client.rpcHandlerManager
        const factory = this.opts.backendFactory ?? createDshBackend
        this.startupNotice = undefined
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
        let failure: FailureKind = 'start'
        const unavailable = () => ({ success: false, error: failureMessage(failure) })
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
            } catch {
                return unavailable()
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
            } catch {
                return unavailable()
            }
            const activeBackend = this.backend ?? backend
            const activeId = this.activeAcpSessionId ?? acpSessionId
            const metadata = activeBackend.getSessionModelsMetadata(activeId)
            return await getDshCapabilities({
                availableModels: metadata?.availableModels,
                currentModelId: this.currentBackendModel ?? metadata?.currentModelId ?? null,
                currentEffort: this.configuration?.actual.effort ?? null,
                effortOptions: this.configuration?.effortOptions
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
                    failure = error instanceof MissingResumeCapabilityError ? 'unsupported' : 'resume'
                    logger.warn('[dsh-acp] resume failed', { reason: failure })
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
            if (process.env.DEBUG) logger.debug('[dsh-acp] startup diagnosis', error instanceof Error ? error.message : error)
            if (this.startupNotice) failure = this.startupNotice
            else if (failure !== 'start' || !this.session.sessionId) this.reportFailure(failure)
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
            failure = 'configuration'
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
            isBusy: () => this.promptNotices !== null || this.session.thinking || this.session.queue.size() > 0,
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
                const notices = new Set<FailureKind>()
                this.promptNotices = notices
                try {
                    const live = await this.ensureBackendConnected()
                    await live.backend.prompt(live.acpSessionId, prompt, (message) => {
                        if (message.type === 'error' && this.promptNotices !== notices) return
                        this.handleAgentMessage(message)
                    })
                } catch (error) {
                    logger.warn('[dsh-acp] prompt failed')
                    if (process.env.DEBUG) logger.debug('[dsh-acp] prompt diagnosis', {
                        message: error instanceof Error ? error.message : String(error),
                        stderr: (error as { stderr?: string } | null)?.stderr
                    })
                    if (this.isBackendTransportClosed(this.backend)) {
                        this.transportState = 'exited'
                    }
                    this.reportFailure('failed')
                } finally {
                    this.promptNotices = null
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
        if (message.type === 'error') {
            if (process.env.DEBUG) logger.debug('[dsh-acp] agent diagnosis', message.message)
            this.reportFailure('failed', 'agent')
            return
        }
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
                runtimeConfiguration: {
                    status: result.status,
                    observedAt: Date.now(),
                    error: result.status === 'partial' ? failureMessage('configuration') : undefined
                },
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
                runtimeConfiguration: { status, observedAt: Date.now(), error: failureMessage('configuration') },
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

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
import { createDshBackend } from './utils/dshBackend'
import type { DshSession } from './session'
import { DshQueueControl } from './queueControl'
import { DshRuntimeConfiguration, type DshConfigurationResult } from './runtimeConfiguration'
import type { DshMode } from './types'

export class DshRemoteLauncher extends RemoteLauncherBase {
    private backend: ReturnType<typeof createDshBackend> | null = null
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
        } = {}
    ) {
        super(process.env.DEBUG ? session.logPath : undefined)
        this.queueControl = new DshQueueControl(session.queue, opts.queueManaged)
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

    protected async runMainLoop(): Promise<void> {
        const rpc = this.session.client.rpcHandlerManager
        const backend = createDshBackend()
        this.backend = backend
        if (typeof backend.setSessionInfoUpdateListener === 'function') {
            registerAcpSessionTitleSync(backend, this.session.client)
        }
        backend.onStderrError((error) => {
            logger.debug('[dsh-acp] stderr error', error)
            this.session.sendSessionEvent({ type: 'message', message: error.message })
            this.messageBuffer.addMessage(error.message, 'status')
        })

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
            const metadata = backend.getSessionModelsMetadata(acpSessionId)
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
            const metadata = backend.getSessionModelsMetadata(acpSessionId)
            return await getDshCapabilities({
                availableModels: metadata?.availableModels,
                currentModelId: this.currentBackendModel ?? metadata?.currentModelId ?? null,
                currentEffort: this.configuration?.actual.effort ?? null,
                effortOptions: this.configuration?.effortOptions,
                configOptions: backend.getSessionConfigOptions(acpSessionId)
            })
        })

        let acpSessionId: string
        try {
            await backend.initialize()

            const resumeSessionId = this.session.sessionId
            if (resumeSessionId) {
                try {
                    // DSH's current ACP profile exposes the non-standard
                    // `session/resume` method rather than ACP's `session/load`.
                    // It restores model context but intentionally emits no history;
                    // HAPI's Hub remains the transcript source for the UI.
                    if (!backend.supportsSessionResume()) {
                        throw new Error('DSH ACP server does not advertise session/resume')
                    }
                    acpSessionId = await backend.resumeSession({
                        sessionId: resumeSessionId,
                        cwd: this.session.path,
                        mcpServers: []
                    })
                } catch (error) {
                    this.queueControl.markContextReset()
                    logger.warn('[dsh-acp] resume failed; original session preserved', error)
                    this.session.sendSessionEvent({
                        type: 'message',
                        message: 'DSH resume failed. The original session and queued input were preserved; no new context was created.'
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
            this.session.onSessionFound(acpSessionId)
        } catch (error) {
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
                this.session.onThinkingChange(true)
                this.messageBuffer.addMessage(batch.message, 'user')
                const prompt: PromptContent[] = [{ type: 'text', text: batch.message }]
                try {
                    await backend.prompt(acpSessionId, prompt, (message) => this.handleAgentMessage(message))
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error)
                    logger.warn('[dsh-acp] prompt failed', { message })
                    this.session.sendSessionEvent({ type: 'message', message: `DSH prompt failed: ${message}` })
                    this.messageBuffer.addMessage(`DSH prompt failed: ${message}`, 'status')
                } finally {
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
        const converted = convertAgentMessage(message)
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
        this.session.client.updateMetadata(metadata => ({ ...metadata,
            runtimeConfiguration: { status: 'applying', observedAt: Date.now() },
        }))
        try {
            const result = await this.configuration!.apply(request)
            this.configurationStatus = result.status
            this.currentBackendModel = result.applied.model ?? null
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

import { randomUUID } from 'node:crypto'
import { MACHINE_CAPABILITIES, type Metadata, type PermissionMode, type SessionEndReason } from '@hapi/protocol'
import type { ImplementCodexPlanResult, RewindConversationErrorCode } from '@hapi/protocol/apiTypes'
import type { AgentFlavor, CodexCollaborationMode, Session } from '@hapi/protocol/types'
import type { Store } from '../store'
import type { EventPublisher } from './eventPublisher'
import type { Machine } from './machineCache'
import type { MessageService } from './messageService'
import { RpcGateway, RpcTargetMissingError } from './rpcGateway'
import type { SessionCache } from './sessionCache'
import { selectForkTranscriptPrefix } from './forkTranscript'
import { buildForkSessionSummary } from './forkSessionSummary'

const HISTORY_LOCATOR_KEYS = [
    'conversationHistoryPoints',
    'conversationHistoryIndexes',
    'conversationHistoryTurns'
] as const

export interface ConversationHistoryHost {
    readonly store: Store
    readonly sessionCache: SessionCache
    readonly rpcGateway: RpcGateway
    readonly eventPublisher: EventPublisher
    readonly messageService: MessageService
    readonly sessionReadyIds: Set<string>
    resolveSessionAccess: (sessionId: string, namespace: string) => ReturnType<SessionCache['resolveSessionAccess']>
    getMachine: (machineId: string) => Machine | undefined
    getMachineByNamespace: (machineId: string, namespace: string) => Machine | undefined
    resolveFlavor: (session: Session) => AgentFlavor
    handleSessionEnd: (payload: { sid: string; time: number; reason?: SessionEndReason }) => void
    deleteSession: (sessionId: string) => Promise<void>
    getOrCreateSession: (
        tag: string,
        metadata: unknown,
        agentState: unknown,
        namespace: string,
        model?: string,
        effort?: string,
        modelReasoningEffort?: string,
        id?: string
    ) => Session
    spawnSession: (
        machineId: string,
        directory: string,
        agent?: AgentFlavor,
        model?: string,
        modelReasoningEffort?: string,
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        effort?: string,
        permissionMode?: PermissionMode,
        serviceTier?: string,
        existingSessionId?: string,
        collaborationMode?: CodexCollaborationMode,
        startingMode?: 'remote' | 'pty',
        namespace?: string
    ) => ReturnType<RpcGateway['spawnSession']>
    waitForExactNativeForkBound: (
        childId: string,
        expectedNativeSessionId: string,
        metadataKey: 'codexSessionId',
        requireSessionReady: boolean,
        timeoutMs?: number
    ) => Promise<boolean>
}

function buildFilteredHistoryLocators(
    metadata: Session['metadata'],
    allowedLocalIds: ReadonlySet<string>
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {}
    for (const key of HISTORY_LOCATOR_KEYS) {
        const current = metadata?.[key] as Record<string, unknown> | undefined
        out[key] = Object.fromEntries(
            Object.entries(current ?? {}).filter(([localId]) => allowedLocalIds.has(localId))
        )
    }
    return out
}

export class ConversationHistoryService {
    readonly historyActionsInFlight = new Set<string>()

    constructor(private readonly host: ConversationHistoryHost) {}

    isActionInFlight(sessionId: string): boolean {
        return this.historyActionsInFlight.has(sessionId)
    }

    archivedForkPending(sessionId: string, namespace?: string): boolean {
        const session = namespace
            ? this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
            : this.host.sessionCache.getSession(sessionId)
        if (!session) return false
        if (session.metadata?.codexArchivedFork) return true
        const parent = session.metadata?.forkedFrom
            ? this.host.sessionCache.getSessionByNamespace(session.metadata.forkedFrom, session.namespace)
            : undefined
        return parent?.metadata?.codexArchivedFork?.childSessionId === sessionId
    }

    private assertConversationHistoryIdle(session: Session, allowRunningHistoricalFork = false): void {
        if (!session.active) {
            throw new Error('Session must be active')
        }
        if (session.agentState?.controlledByUser === true && !session.metadata?.capabilities?.concurrentClients) {
            throw new Error('Conversation history actions require a remote session')
        }
        if (session.thinking && !allowRunningHistoricalFork) {
            throw new Error('Session is busy')
        }
        if (session.metadata?.conversationHistoryDiverged === true) {
            throw new Error('Conversation history is diverged; refuse further fork/rewind')
        }
        if (this.host.store.messages.getUninvokedLocalMessages(session.id).length > 0) {
            throw new Error('Session has queued messages')
        }
    }

    private assertInvokedHistoryBoundary(sessionId: string, messageLocalId: string): void {
        const boundary = this.host.store.messages.getAllMessages(sessionId).find(
            (message) => message.localId === messageLocalId && message.invokedAt != null
        )
        if (!boundary) {
            throw new Error('History boundary message not found or not yet invoked')
        }
    }

    private restoreForkSummaryMetadata(
        childId: string,
        namespace: string,
        summary: NonNullable<Session['metadata']>['summary']
    ): void {
        if (!summary) return
        for (let retry = 0; retry < 5; retry++) {
            const current = this.host.sessionCache.refreshSession(childId)
            if (!current?.metadata || current.metadata.name?.trim()) return
            const updated = this.host.store.sessions.updateSessionMetadata(
                childId,
                { ...current.metadata, summary },
                current.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (updated.result === 'success') {
                this.host.sessionCache.refreshSession(childId)
                return
            }
            if (updated.result === 'error') return
        }
    }

    async waitForExactNativeForkBound(
        childId: string,
        expectedNativeSessionId: string,
        metadataKey: 'codexSessionId',
        requireSessionReady: boolean,
        timeoutMs: number = 60_000
    ): Promise<boolean> {
        const startedAt = Date.now()
        while (Date.now() - startedAt < timeoutMs) {
            this.host.sessionCache.refreshSession(childId)
            const child = this.host.sessionCache.getSession(childId)
            const boundId = child?.metadata?.[metadataKey]
            if (typeof boundId === 'string' && boundId.length > 0) {
                if (boundId !== expectedNativeSessionId) return false
                if (!requireSessionReady || this.host.sessionReadyIds.has(childId)) return true
            }
            if (child && !child.active && Date.now() - startedAt > 5_000) {
                return false
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    scrubHistoryLocators(sessionId: string, namespace: string): void {
        const remainingLocalIds = new Set(
            this.host.store.messages.getAllMessages(sessionId)
                .flatMap((message) => (message.localId ? [message.localId] : []))
        )
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const session = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!session?.metadata) return

            const nextMetadata: Record<string, unknown> = { ...session.metadata }
            let changed = false

            for (const key of HISTORY_LOCATOR_KEYS) {
                const current = session.metadata[key] as Record<string, unknown> | undefined
                if (!current) continue
                const filtered = Object.fromEntries(
                    Object.entries(current).filter(([localId]) => remainingLocalIds.has(localId))
                )
                if (Object.keys(filtered).length === Object.keys(current).length) continue
                changed = true
                if (Object.keys(filtered).length > 0) {
                    nextMetadata[key] = filtered
                } else {
                    delete nextMetadata[key]
                }
            }

            if (!changed) return

            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                nextMetadata,
                session.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') return
            this.host.sessionCache.refreshSession(sessionId)
        }
    }

    private markConversationHistoryDiverged(sessionId: string, namespace: string): void {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const session = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!session?.metadata || session.metadata.conversationHistoryDiverged === true) return

            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                { ...session.metadata, conversationHistoryDiverged: true },
                session.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') return
            this.host.sessionCache.refreshSession(sessionId)
        }
    }

    private setArchivedForkAttempt(
        sessionId: string,
        namespace: string,
        attempt: NonNullable<Session['metadata']>['codexArchivedFork'],
        allowActiveClear = false
    ): Session {
        for (let retry = 0; retry < 5; retry++) {
            const source = this.host.sessionCache.refreshSession(sessionId)
            if (!source || source.namespace !== namespace || (source.active && !(allowActiveClear && !attempt)) || !source.metadata) {
                throw new Error('Archived source changed during fork')
            }
            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                { ...source.metadata, codexArchivedFork: attempt ?? null },
                source.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') return this.host.sessionCache.refreshSession(sessionId)!
            if (result.result === 'error') break
        }
        throw new Error('Failed to persist archived fork reservation')
    }

    private async forkArchivedCodexSession(
        source: Session,
        namespace: string,
        messageLocalId?: string
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        try {
            const metadata = source.metadata
            if (metadata?.flavor !== 'codex' || !metadata.codexSessionId || !metadata.machineId || !metadata.path) {
                throw new Error('Inactive fork requires a Codex session with native history and a machine binding')
            }
            if (metadata.conversationHistoryDiverged) {
                throw new Error('Conversation history is diverged; refuse further fork/rewind')
            }
            if (this.host.store.messages.getUninvokedLocalMessages(source.id).length) {
                throw new Error('Session has queued messages')
            }
            const machine = this.host.getMachine(metadata.machineId)
            if (!machine?.active || machine.namespace !== namespace) {
                throw new Error('Source machine is offline')
            }
            if (!machine.metadata?.capabilities?.includes(MACHINE_CAPABILITIES.ForkArchivedCodex)) {
                throw new Error('Upgrade the source Runner to fork archived Codex sessions')
            }

            let attempt = metadata.codexArchivedFork
            if (attempt && attempt.boundaryLocalId !== messageLocalId) {
                throw new Error('A previous archived fork is pending at another boundary; retry that fork first')
            }
            const turnId = attempt
                ? attempt.boundaryTurnId
                : messageLocalId ? metadata.conversationHistoryTurns?.[messageLocalId] : undefined
            if (messageLocalId) {
                if (!attempt) this.assertInvokedHistoryBoundary(source.id, messageLocalId)
                if (!turnId) throw new Error('No native history point for this message')
            }
            if (!attempt) {
                attempt = {
                    operationId: randomUUID(),
                    childSessionId: randomUUID(),
                    ...(messageLocalId ? { boundaryLocalId: messageLocalId, boundaryTurnId: turnId! } : {})
                }
                this.setArchivedForkAttempt(source.id, namespace, attempt)
            }

            const childId = attempt.childSessionId
            let child = this.host.sessionCache.refreshSession(childId)
            if (child?.active) {
                if (!attempt.nativeSessionId || child.metadata?.codexSessionId !== attempt.nativeSessionId
                    || child.namespace !== namespace || child.metadata?.forkedFrom !== source.id) {
                    throw new Error('Archived fork child binding is unconfirmed')
                }
                const ready = await this.host.waitForExactNativeForkBound(childId, attempt.nativeSessionId, 'codexSessionId', true, 90_000)
                if (!ready || !this.host.sessionCache.getSession(childId)?.active) {
                    throw new Error('Archived fork child native startup is not confirmed')
                }
                this.setArchivedForkAttempt(source.id, namespace, undefined)
                return { type: 'success', sessionId: childId }
            }

            if (!child) {
                child = this.host.sessionCache.getOrCreateSession(
                    `archived-fork:${attempt.operationId}`,
                    {
                        path: metadata.path,
                        host: metadata.host,
                        machineId: metadata.machineId,
                        flavor: 'codex',
                        forkedFrom: source.id,
                        startedBy: 'runner',
                        summary: buildForkSessionSummary(metadata)
                    },
                    null,
                    namespace,
                    source.model ?? undefined,
                    source.effort ?? undefined,
                    source.modelReasoningEffort ?? undefined,
                    childId
                )
            } else if (child.namespace !== namespace || child.metadata?.forkedFrom !== source.id) {
                throw new Error('Invalid archived fork reservation')
            }

            if (attempt.spawnAttempted) {
                const stopped = await this.host.rpcGateway.stopRunnerSession(metadata.machineId, childId)
                if (stopped !== 'stopped' && stopped !== 'already_gone') {
                    throw new Error('Previous fork launcher outcome is unconfirmed; retry after cleanup')
                }
            }

            if (!attempt.nativeSessionId) {
                const result = await this.host.rpcGateway.forkArchivedCodex(metadata.machineId, {
                    operationId: attempt.operationId,
                    sourceSessionId: source.id,
                    sourceThreadId: metadata.codexSessionId,
                    directory: metadata.path,
                    ...(messageLocalId ? { boundary: { localId: messageLocalId, turnId: turnId! } } : {})
                })
                if ('error' in result) {
                    if (result.rollbackSafe) {
                        this.setArchivedForkAttempt(source.id, namespace, undefined, true)
                        await this.host.sessionCache.deleteSession(childId)
                    }
                    throw new Error(result.error)
                }
                if (result.nativeSessionId === metadata.codexSessionId) {
                    throw new Error('Native fork reused the source identity')
                }
                attempt = { ...attempt, nativeSessionId: result.nativeSessionId }
                this.setArchivedForkAttempt(source.id, namespace, attempt)
            }

            child = this.host.sessionCache.refreshSession(childId)!
            const updated = this.host.store.sessions.updateSessionMetadata(
                childId,
                { ...child.metadata!, codexSessionId: attempt.nativeSessionId },
                child.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (updated.result !== 'success') throw new Error('Failed to bind native fork to its child')
            this.host.sessionCache.refreshSession(childId)

            attempt = { ...attempt, spawnAttempted: true }
            this.setArchivedForkAttempt(source.id, namespace, attempt)
            const spawn = await this.host.rpcGateway.spawnSession(
                metadata.machineId,
                metadata.path,
                'codex',
                source.model ?? undefined,
                source.modelReasoningEffort ?? undefined,
                undefined,
                'simple',
                undefined,
                attempt.nativeSessionId,
                source.effort ?? undefined,
                source.permissionMode,
                source.serviceTier ?? undefined,
                childId,
                source.collaborationMode
            )
            if (spawn.type === 'success' && spawn.sessionId !== childId) {
                throw new Error('Fork launcher returned a different session')
            }
            if (spawn.type === 'error' && spawn.childStarted === false) {
                throw new Error(spawn.message)
            }

            const deadline = Date.now() + 90_000
            let bound = false
            do {
                const ready = this.host.sessionCache.refreshSession(childId)
                if (!ready || ready.metadata?.codexSessionId !== attempt.nativeSessionId) {
                    throw new Error('Fork child native binding changed')
                }
                bound = ready.active && this.host.sessionReadyIds.has(childId)
                if (!bound) await new Promise((resolve) => setTimeout(resolve, 250))
            } while (!bound && Date.now() < deadline)
            if (!bound) {
                throw new Error(spawn.type === 'error' ? spawn.message : 'Archived fork child did not become ready')
            }

            this.setArchivedForkAttempt(source.id, namespace, undefined)
            return { type: 'success', sessionId: childId }
        } catch (error) {
            return {
                type: 'error',
                message: `${error instanceof Error ? error.message : String(error)}. The source was not reopened; retry the same fork to reconcile a pending operation.`
            }
        }
    }

    async forkConversation(
        sessionId: string,
        namespace: string,
        messageLocalId?: string
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const candidate = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
        if (candidate?.metadata?.codexResumePending) {
            return {
                type: 'error',
                message: 'Codex resume startup is unconfirmed; retry resume or archive to confirm its process stopped before forking'
            }
        }
        if (this.archivedForkPending(sessionId, namespace) && (!candidate?.metadata?.codexArchivedFork || candidate.active)) {
            return {
                type: 'error',
                message: 'Archived fork is pending; wait for its child binding before creating another branch'
            }
        }
        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Conversation history action already in progress' }
        }
        this.historyActionsInFlight.add(sessionId)
        try {
            return await this.forkConversationUnlocked(sessionId, namespace, messageLocalId)
        } finally {
            this.historyActionsInFlight.delete(sessionId)
        }
    }

    private async forkConversationUnlocked(
        sessionId: string,
        namespace: string,
        messageLocalId?: string
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const access = this.host.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return { type: 'error', message: access.reason === 'not-found' ? 'Session not found' : 'Access denied' }
        }
        let source = access.session
        if (!source.active) return this.forkArchivedCodexSession(source, namespace, messageLocalId)

        try {
            this.assertConversationHistoryIdle(source, Boolean(messageLocalId) && this.host.resolveFlavor(source) === 'codex')
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        const history = source.metadata?.capabilities?.conversationHistory
        if (messageLocalId) {
            if (history?.forkAtMessage !== true) {
                return { type: 'error', message: 'Historical fork is not supported for this session' }
            }
            try {
                this.assertInvokedHistoryBoundary(sessionId, messageLocalId)
            } catch (error) {
                return { type: 'error', message: error instanceof Error ? error.message : String(error) }
            }
        } else if (history?.forkCurrent !== true) {
            return { type: 'error', message: 'Fork current is not supported for this session' }
        }

        const machineId = source.metadata?.machineId
        const directory = source.metadata?.path
        if (!machineId || !directory) {
            return { type: 'error', message: 'Session is missing machine or path metadata' }
        }

        let rpcResult: Awaited<ReturnType<RpcGateway['forkConversation']>>
        try {
            rpcResult = await this.host.rpcGateway.forkConversation(
                sessionId,
                messageLocalId ? { messageLocalId } : {}
            )
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        if (rpcResult && typeof rpcResult === 'object' && 'error' in rpcResult && typeof rpcResult.error === 'string' && rpcResult.error.trim()) {
            return { type: 'error', message: rpcResult.error }
        }
        if (!rpcResult || typeof rpcResult !== 'object' || !('nativeSessionId' in rpcResult) || !rpcResult.nativeSessionId) {
            return { type: 'error', message: 'Native fork did not return a session id' }
        }

        if (rpcResult.sessionId) {
            const child = await this.validateSharedChild(source, rpcResult.sessionId, rpcResult.nativeSessionId)
            if (!child || child.metadata?.forkedFrom !== sessionId) {
                return { type: 'error', message: 'Invalid shared-runtime fork binding' }
            }
            this.restoreForkSummaryMetadata(child.id, namespace, buildForkSessionSummary(source.metadata))
            return { type: 'success', sessionId: child.id }
        }

        const refreshedSource = this.host.sessionCache.refreshSession(sessionId)
        if (!refreshedSource || refreshedSource.namespace !== namespace) {
            return { type: 'error', message: 'Source session disappeared after native fork' }
        }
        source = refreshedSource

        const flavor = this.host.resolveFlavor(source)
        const childId = randomUUID()
        let prefix
        try {
            prefix = selectForkTranscriptPrefix(this.host.store.messages.getAllMessages(sessionId), messageLocalId)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        const copiedLocalIds = new Set(prefix.flatMap((message) => (message.localId ? [message.localId] : [])))
        const forkSummary = buildForkSessionSummary(source.metadata)
        const childMetadata: Record<string, unknown> = {
            path: directory,
            host: source.metadata?.host ?? 'unknown',
            machineId,
            flavor,
            ...(forkSummary ? { summary: forkSummary } : {}),
            forkedFrom: sessionId,
            startedBy: 'runner',
            capabilities: source.metadata?.capabilities,
            ...buildFilteredHistoryLocators(source.metadata, copiedLocalIds)
        }
        if (flavor === 'codex') {
            childMetadata.codexSessionId = rpcResult.nativeSessionId
        }

        const forkModel = source.model ?? undefined
        const forkEffort = source.effort ?? undefined

        let childCreated = false
        let spawnAttempted = false
        try {
            this.host.sessionCache.getOrCreateSession(
                `fork:${childId}`,
                childMetadata,
                null,
                namespace,
                forkModel,
                forkEffort,
                source.modelReasoningEffort ?? undefined,
                childId
            )
            childCreated = true

            this.host.store.messages.copyMessagesToSession(
                childId,
                prefix.map((message) => ({
                    content: message.content,
                    createdAt: message.createdAt,
                    localId: message.localId,
                    invokedAt: message.invokedAt,
                    scheduledAt: message.scheduledAt
                }))
            )
            this.host.sessionCache.rebuildTodosFromTranscript(childId)
            this.host.sessionCache.refreshSession(childId)

            spawnAttempted = true
            const spawn = await this.host.rpcGateway.spawnSession(
                machineId,
                directory,
                flavor,
                forkModel,
                source.modelReasoningEffort ?? undefined,
                undefined,
                'simple',
                undefined,
                rpcResult.nativeSessionId,
                forkEffort,
                source.permissionMode,
                source.serviceTier ?? undefined,
                childId,
                source.collaborationMode,
                undefined,
                rpcResult.forkSession === true
            )
            if (spawn.type !== 'success') throw new Error(spawn.message)

            this.restoreForkSummaryMetadata(childId, namespace, forkSummary)

            return { type: 'success', sessionId: childId }
        } catch (error) {
            if (childCreated) {
                try {
                    await this.cleanupFailedForkChild(childId, machineId, spawnAttempted)
                } catch (cleanupError) {
                    const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                    return { type: 'error', message: `Fork failed; child cleanup was not confirmed: ${message}` }
                }
            }
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
    }

    private async cleanupFailedForkChild(
        childId: string,
        machineId: string,
        spawnAttempted: boolean
    ): Promise<void> {
        if (spawnAttempted) {
            const status = await this.host.rpcGateway.stopRunnerSession(machineId, childId)
            if (status === 'still_alive' || status === 'unknown') {
                throw new Error('Fork child termination was not confirmed')
            }
        }
        const child = this.host.sessionCache.refreshSession(childId)
        if (child?.active) {
            this.host.handleSessionEnd({ sid: childId, time: Date.now(), reason: 'error' })
        }
        await this.host.deleteSession(childId)
    }

    async rewindConversation(
        sessionId: string,
        namespace: string,
        messageLocalId: string
    ): Promise<{ type: 'success' } | { type: 'error'; message: string; code?: RewindConversationErrorCode; hydrateFailed?: boolean }> {
        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Conversation history action already in progress' }
        }
        this.historyActionsInFlight.add(sessionId)
        try {
            return await this.rewindConversationUnlocked(sessionId, namespace, messageLocalId)
        } finally {
            this.historyActionsInFlight.delete(sessionId)
        }
    }

    private async rewindConversationUnlocked(
        sessionId: string,
        namespace: string,
        messageLocalId: string
    ): Promise<{ type: 'success' } | { type: 'error'; message: string; code?: RewindConversationErrorCode; hydrateFailed?: boolean }> {
        const access = this.host.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return { type: 'error', message: access.reason === 'not-found' ? 'Session not found' : 'Access denied' }
        }
        const session = access.session
        try {
            this.assertConversationHistoryIdle(session)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
        if (session.metadata?.capabilities?.conversationHistory?.rewindToMessage !== true) {
            return { type: 'error', message: 'Rewind is not supported for this session' }
        }
        try {
            this.assertInvokedHistoryBoundary(sessionId, messageLocalId)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        let rpcResult: Awaited<ReturnType<RpcGateway['rewindConversation']>>
        try {
            rpcResult = await this.host.rpcGateway.rewindConversation(sessionId, { messageLocalId })
        } catch (error) {
            if (!(error instanceof RpcTargetMissingError)) {
                this.markConversationHistoryDiverged(sessionId, namespace)
                return {
                    type: 'error',
                    hydrateFailed: true,
                    message: 'Rewind outcome is unknown; session history requires reconciliation'
                }
            }
            return { type: 'error', message: error.message }
        }

        if (rpcResult?.success !== true) {
            return {
                type: 'error',
                message: rpcResult?.error ?? 'Native rewind failed',
                ...(rpcResult?.success === false && rpcResult.code ? { code: rpcResult.code } : {})
            }
        }

        try {
            this.host.store.messages.truncateMessagesFromLocalId(
                sessionId,
                rpcResult.truncateFromLocalId ?? messageLocalId,
                rpcResult.messages ?? []
            )
            this.scrubHistoryLocators(sessionId, namespace)
            this.host.sessionCache.rebuildTodosFromTranscript(sessionId)
            this.host.eventPublisher.emit({
                type: 'messages-invalidated',
                sessionId,
                namespace,
                reason: 'rewind',
                truncateFromLocalId: rpcResult.truncateFromLocalId ?? messageLocalId
            })
            this.host.sessionCache.refreshSession(sessionId)
            return { type: 'success' }
        } catch (error) {
            this.markConversationHistoryDiverged(sessionId, namespace)
            return {
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
                hydrateFailed: true
            }
        }
    }

    private async validateSharedChild(source: Session, id: string, nativeId?: string): Promise<Session | null> {
        if (!source.metadata?.capabilities?.concurrentClients || id === source.id) return null
        const deadline = Date.now() + 5_000
        do {
            const child = this.host.sessionCache.refreshSession(id)
            if (child && child.namespace === source.namespace
                && child.metadata?.machineId === source.metadata.machineId
                && child.metadata?.hostPid === source.metadata.hostPid
                && child.metadata?.capabilities?.concurrentClients
                && child.metadata.codexSessionId && (!nativeId || child.metadata.codexSessionId === nativeId)) {
                return child
            }
            await new Promise((resolve) => setTimeout(resolve, 50))
        } while (Date.now() < deadline)
        return null
    }

    async clearConversation(sessionId: string, namespace: string): Promise<{ sessionId: string }> {
        const access = this.host.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok || !access.session.active || !access.session.metadata?.capabilities?.concurrentClients) {
            throw new Error('Clear requires an active shared session')
        }
        const result = await this.host.rpcGateway.clearConversation(access.sessionId)
        const child = await this.validateSharedChild(access.session, result.sessionId)
        if (!child) throw new Error('Invalid shared-runtime clear binding')
        return { sessionId: child.id }
    }

    async implementCodexPlan(sessionId: string, namespace: string, planId: string): Promise<ImplementCodexPlanResult> {
        const access = this.host.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok || !access.session.active || access.session.metadata?.flavor !== 'codex'
            || !access.session.metadata.capabilities?.concurrentClients) {
            return { ok: false, code: 'unavailable', error: 'Plan implementation requires an active shared Codex session' }
        }
        return await this.host.rpcGateway.implementCodexPlan(access.sessionId, planId)
    }

}

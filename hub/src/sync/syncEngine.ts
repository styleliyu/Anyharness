/**
 * Sync Engine for HAPI Telegram Bot (Direct Connect)
 *
 * In the direct-connect architecture:
 * - hapi-hub is the hub (Socket.IO + REST)
 * - hapi CLI connects directly to the hub (no relay)
 * - No E2E encryption; data is stored as JSON in SQLite
 */

import { type SessionReadStateRequest, isSteeringSupportedForSession, type LocalAgentSessionFlavor, type Metadata, type ResumableSession, type SessionEndReason } from '@hapi/protocol'
import {
    cliBinaryUpdatedOnDisk,
    isMachineCapabilitySkewed,
    MACHINE_CAPABILITIES,
} from '@hapi/protocol/runnerCapabilities'
import type { CursorChatStoreStatus, CursorMigrateOutcome, CursorMigrateToAcpRequest, MessageContextResponse, MessageDeliveryMode, MessagesResponse, QueuedStateResponse, RewindConversationErrorCode, SlashCommandsResponse } from '@hapi/protocol/apiTypes'
import type { SteerQueuedMessageResponse } from '@hapi/protocol/schemas'
import type { ImplementCodexPlanResult } from '@hapi/protocol/apiTypes'
import type { AgentFlavor, BackgroundTask, CodexCollaborationMode, CopilotAgentMode, DecryptedMessage, PermissionMode, Session, SyncEvent } from '@hapi/protocol/types'
import { hasConversationMessageContent } from '@hapi/protocol/messages'
import type { Server } from 'socket.io'
import { randomUUID } from 'node:crypto'
import { SessionConfigurationError } from './sessionConfigurationError'
import { LocalSessionSynchronizer, type LocalSessionSyncResult } from './localSessionSync'
import type { Store, CancelQueuedMessageResult } from '../store'
import type {
    MessageContentSearchMatch,
    SessionMessageContentSearchResult
} from '../store/messageContentSearch'
import type { HapiSessionExportResult } from '@hapi/protocol/sessionExport'
import type { RpcRegistry } from '../socket/rpcRegistry'
import { clearAgentTerminalBuffer } from '../socket/agentTerminalBuffer'
import type { SSEManager } from '../sse/sseManager'

import { isUserInputMessage } from '../store/sessionUserActivity'
import { EventPublisher, type SyncEventListener } from './eventPublisher'
import { MachineCache, type Machine } from './machineCache'
import { MessageService, type RetryIndeterminateMessageResult } from './messageService'
import { createTitleSuggestionService, type TitleSuggestionService } from './titleSuggestion'
import { createPromptTitle } from './promptTitle'
import {
    RpcGateway,
    RpcTargetMissingError,
    type FileSearchOptions,
    type RpcCodexModel,
    type RpcCommandResponse,
    type RpcDeleteUploadResponse,
    type RpcGeneratedImageResponse,
    type RpcListDirectoryResponse,
    type RpcStatFilesResponse,
    type RpcListAgyModelsResponse,
    type RpcListPiModelsResponse,
    type RpcListClaudeModelsResponse,
    type RpcListCodexModelsResponse,
    type RpcListPiSessionsResponse,
    type RpcListOpencodeSessionsResponse,
    type RpcArchiveCodexSessionResponse,
    type RpcListCursorModelsResponse,
    type RpcListOpencodeModelsResponse,
    type RpcListOpencodeModelVariantsResponse,
    type RpcListGrokModelsResponse,
    type RpcListDshModelsResponse,
    type RpcListCopilotModelsResponse,
    type RpcListKimiModelsResponse,
    type RpcListGrokReasoningEffortOptionsResponse,
    type RpcListOpencodeReasoningEffortOptionsResponse,
    type RpcCursorModel,
    type RpcCursorChatStoreStatus,
    type RpcOpencodeModel,
    type RpcPathExistsResponse,
    type RpcReadFileResponse,
    type RpcUploadFileResponse
} from './rpcGateway'
import { SessionCache } from './sessionCache'
import { QueueControlService, QueueControlError, hasControlledQueue } from './queueControlService'
import { HarnessTaskControlService } from './harnessTaskControl'
import { HarnessRestoreService } from './harnessRestore'
import { HarnessStoreError } from '../store/harnessStore'
import { isMachineSpawnPreallocatedStub } from '../store/sessions'
import type { QueueControlRequest } from '@hapi/protocol'
import { AutomaticTitleSuggestionService } from './automaticTitleSuggestion'
import { extractMessageEventType } from '../notifications/eventParsing'
import { SessionEnumerationCache } from './sessionEnumerationCache'
import { ConversationHistoryService, type ClearOpencodeSessionResult } from './conversationHistoryService'
import {
    SessionLifecycleService,
    hasSameAgentSessionIds,
    resolveSessionFlavor,
    type LocalHandoffResult,
    type LocalResumeTargetResult,
    type ReopenSessionResult,
    type ResumeSessionResult
} from './sessionLifecycleService'

export type { Session, SyncEvent } from '@hapi/protocol/types'
export type { Machine } from './machineCache'
export type { SyncEventListener } from './eventPublisher'
export type {
    RpcCodexModel,
    RpcCommandResponse,
    RpcDeleteUploadResponse,
    RpcGeneratedImageResponse,
    RpcListDirectoryResponse,
    RpcStatFilesResponse,
    RpcListAgyModelsResponse,
    RpcListPiModelsResponse,
    RpcListClaudeModelsResponse,
    RpcListCodexModelsResponse,
    RpcListPiSessionsResponse,
    RpcListCursorModelsResponse,
    RpcListOpencodeModelsResponse,
    RpcListOpencodeModelVariantsResponse,
    RpcListGrokModelsResponse,
    RpcListDshModelsResponse,
    RpcListCopilotModelsResponse,
    RpcListKimiModelsResponse,
    RpcListGrokReasoningEffortOptionsResponse,
    RpcListOpencodeReasoningEffortOptionsResponse,
    RpcCursorModel,
    RpcCursorChatStoreStatus,
    RpcOpencodeModel,
    RpcPathExistsResponse,
    RpcReadFileResponse,
    RpcUploadFileResponse
} from './rpcGateway'

export type { ClearOpencodeSessionResult } from './conversationHistoryService'
export type {
    ResumeSessionResult,
    ReopenSessionResult,
    LocalResumeTargetResult,
    LocalHandoffResult
} from './sessionLifecycleService'

export type CursorChatStoreStatusResult =
    | { type: 'success'; status: CursorChatStoreStatus }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'resume_unavailable' | 'no_machine_online' | 'probe_failed' }

export class SyncEngine {
    private readonly localSessionSynchronizer = new LocalSessionSynchronizer()
    private readonly localSessionLastSyncAt = new Map<string, number>()
    private readonly eventPublisher: EventPublisher
    private readonly sessionCache: SessionCache
    private readonly machineCache: MachineCache
    private readonly messageService: MessageService
    private readonly queueControlService: QueueControlService
    private readonly harnessTaskControlService: HarnessTaskControlService
    private readonly harnessRestoreService: HarnessRestoreService
    private readonly titleSuggestionService: TitleSuggestionService
    private readonly automaticTitleSuggestionService: AutomaticTitleSuggestionService
    private readonly conversationHistoryService: ConversationHistoryService
    private readonly sessionLifecycleService: SessionLifecycleService
    /** Completed turns whose final chat message may still be in transit. */
    private readonly titleTurnCompletedIds = new Set<string>()
    private readonly rpcGateway: RpcGateway
    private inactivityTimer: NodeJS.Timeout | null = null
    /** Sessions that emitted `session-ready` (Cursor ACP or validated Pi get_state). */
    private readonly sessionReadyIds = new Set<string>()
    /**
     * Single-flight + last-good caches for session enumerations. The backing
     * RPCs can queue for tens of seconds behind a busy engine (mid-turn or
     * reconnecting socket) while clients re-fetch on every session open;
     * enumerations change rarely, so serve cached values and revalidate.
     */
    private readonly slashCommandsEnumeration = new SessionEnumerationCache({
        ttlMs: 30_000,
        fetchTimeoutMs: 8_000
    })
    private readonly skillsEnumeration = new SessionEnumerationCache({
        ttlMs: 30_000,
        fetchTimeoutMs: 8_000
    })

    /** Drop cached enumeration RPCs for a session leaving the active set
     *  (deleted or archived). The keys are never queried again; without this
     *  the per-session entries would accumulate for the hub's lifetime. */
    private releaseSessionEnumerations(sessionId: string): void {
        this.slashCommandsEnumeration.releaseSession(sessionId)
        this.skillsEnumeration.releaseSession(sessionId)
    }

    constructor(
        private readonly store: Store,
        private readonly io: Server,
        rpcRegistry: RpcRegistry,
        sseManager: SSEManager,
    ) {
        this.eventPublisher = new EventPublisher(sseManager, (event) => this.resolveNamespace(event))
        this.sessionCache = new SessionCache(store, this.eventPublisher, {
            // mergeSessionData is the single choke point that deletes rows for
            // merges — resume-id rotation here and sessionCache's internal
            // dedup alike — so enumeration cleanup rides on one hook.
            onSessionMergedAway: (oldSessionId) => this.releaseSessionEnumerations(oldSessionId)
        })
        this.eventPublisher.subscribe((event) => {
            if (event.type === 'message-received') {
                if (isUserInputMessage(event.message.content)) {
                    this.sessionCache.refreshLastUserMessageAt(event.sessionId)
                    this.recordPromptTitle(event.sessionId, event.message.content)
                }
                if (!this.sessionCache.getSession(event.sessionId)?.hasConversationContent
                    && hasConversationMessageContent(event.message.content)) {
                    this.sessionCache.refreshConversationContent(event.sessionId)
                }
            } else if (event.type === 'message-cancelled' || event.type === 'messages-invalidated') {
                this.sessionCache.refreshConversationContent(event.sessionId)
            }
        })
        this.machineCache = new MachineCache(store, this.eventPublisher)
        this.messageService = new MessageService(
            store,
            io,
            this.eventPublisher,
            (sessionId, updatedAt) => this.recordSessionActivity(sessionId, updatedAt),
            sessionId => this.queueControlService?.isReady(sessionId) ?? false,
            sessionId => this.queueControlService?.deliveryTarget(sessionId)
        )
        this.titleSuggestionService = createTitleSuggestionService(store)
        this.automaticTitleSuggestionService = new AutomaticTitleSuggestionService(
            this.sessionCache,
            this.titleSuggestionService
        )
        this.rpcGateway = new RpcGateway(io, rpcRegistry)
        this.queueControlService = new QueueControlService(store, this.rpcGateway, this.messageService,
            sessionId => { this.sessionCache.refreshSession(sessionId) })
        this.harnessTaskControlService = new HarnessTaskControlService(store, this.queueControlService, (namespace, taskId, operationId) => {
            const task = store.harness.task(namespace, taskId)
            const project = task ? store.harness.project(namespace, task.projectId) : null
            if (!task || !project) return
            this.handleRealtimeEvent({ type: 'task-updated', namespace, machineId: project.machineId, resourceId: taskId, revision: task.revision, observedAt: Date.now() })
            const operation = store.harness.operation(namespace, operationId)
            if (operation) this.handleRealtimeEvent({ type: 'operation-updated', namespace, machineId: project.machineId, resourceId: operationId, revision: operation.revision, observedAt: Date.now() })
            if (task.control?.phase === 'synced') for (const member of store.harness.members(namespace, taskId)) {
                if (member.sessionId) this.messageService.replayImmediateQueuedMessages(member.sessionId)
            }
        })
        this.harnessRestoreService = new HarnessRestoreService(store, {
            session: (id, namespace) => this.getSessionByNamespace(id, namespace),
            stop: (machineId, id) => this.rpcGateway.stopRunnerSession(machineId, id),
            ready: id => this.queueControlService.isReady(id),
            spawn: (id, machineId, path, namespace, launch) => this.spawnHarnessTask(id, machineId, path, namespace, launch),
            prepareSession: async (id, namespace) => {
                const cached = this.getSessionByNamespace(id, namespace)
                if (cached?.active) this.handleSessionEnd({ sid: id, time: Date.now(), reason: 'terminated' })
                await this.sessionCache.clearSessionArchiveMetadata(id)
                const session = store.sessions.getSessionByNamespace(id, namespace)!
                const task = store.harness.taskForSession(namespace, id)!
                const member = store.harness.members(namespace, task.taskId).find(item => item.sessionId === id)!
                const metadata = session.metadata as import('@hapi/protocol').Metadata
                const queue = session.queueControl
                if (queue) store.queueControls.compareAndSet(id, namespace, queue.revision, { ...queue, revision: queue.revision + 1,
                    phase: 'unknown', policy: 'held', operationId: null, action: null })
                const updated = store.sessions.updateSessionMetadata(id, { ...metadata, harnessTask: {
                    ...metadata.harnessTask!, runtimeId: member.runtimeId!, ready: false,
                } }, session.metadataVersion, namespace)
                if (updated.result !== 'success') throw new Error('Restore binding could not be saved')
                store.sessions.updateSessionAgentState(id, { controlledByUser: false, requests: {}, completedRequests: {} }, session.agentStateVersion, namespace)
                this.sessionCache.refreshSession(id)
            },
            publish: (namespace, taskId, operationId) => {
                const task = store.harness.task(namespace, taskId)!
                const project = store.harness.project(namespace, task.projectId)!
                this.handleRealtimeEvent({ type: 'task-updated', namespace, machineId: project.machineId, resourceId: taskId, revision: task.revision, observedAt: Date.now() })
                const operation = store.harness.operation(namespace, operationId)!
                this.handleRealtimeEvent({ type: 'operation-updated', namespace, machineId: project.machineId, resourceId: operationId, revision: operation.revision, observedAt: Date.now() })
            },
        })
        const engine = this
        this.conversationHistoryService = new ConversationHistoryService({
            get store() { return engine.store },
            get sessionCache() { return engine.sessionCache },
            get rpcGateway() { return engine.rpcGateway },
            get eventPublisher() { return engine.eventPublisher },
            get messageService() { return engine.messageService },
            get sessionReadyIds() { return engine.sessionReadyIds },
            resolveSessionAccess: (sid, ns) => engine.resolveSessionAccess(sid, ns),
            getMachine: (mid) => engine.getMachine(mid),
            getMachineByNamespace: (mid, ns) => engine.getMachineByNamespace(mid, ns),
            resolveFlavor: (s) => resolveSessionFlavor(s),
            handleSessionEnd: (p) => engine.handleSessionEnd(p),
            deleteSession: (sid) => engine.deleteSession(sid),
            getOrCreateSession: (...args) => engine.getOrCreateSession(...args),
            spawnSession: (...args) => engine.spawnSession(...args),
            waitForExactNativeForkBound: (...args) => engine.waitForExactNativeForkBound(...args)
        })
        this.sessionLifecycleService = new SessionLifecycleService({
            get store() { return engine.store },
            get sessionCache() { return engine.sessionCache },
            get rpcGateway() { return engine.rpcGateway },
            get messageService() { return engine.messageService },
            get queueControlService() { return engine.queueControlService },
            get sessionReadyIds() { return engine.sessionReadyIds },
            get historyActionsInFlight() { return engine.conversationHistoryService.historyActionsInFlight },
            getSessionsByNamespace: (ns) => engine.getSessionsByNamespace(ns),
            getSessionByNamespace: (sid, ns) => engine.getSessionByNamespace(sid, ns),
            resolveOnlineMachineForSession: (s, ns, opts) => engine.resolveOnlineMachineForSession(s, ns, opts),
            buildMigratorForRequest: (req) => engine.buildMigratorForRequest(req),
            archivedForkPending: (sid, ns) => engine.conversationHistoryService.archivedForkPending(sid, ns),
            isOpenCodeClearSource: (s) => engine.conversationHistoryService.isOpenCodeClearSource(s),
            recoverInactiveReservedClear: (s, ns) => engine.conversationHistoryService.recoverInactiveReservedClear(s, ns),
            hydrateLocalSessionMessagesIfNeeded: (sid, ns) => engine.hydrateLocalSessionMessagesIfNeeded(sid, ns),
            inspectHarnessRestore: (ns, opId) => engine.inspectHarnessRestore(ns, opId),
            restoreHarnessTask: (ns, taskId, opId, rev) => engine.restoreHarnessTask(ns, taskId, opId, rev),
            emitCliSessionMetadataUpdate: (sid) => engine.emitCliSessionMetadataUpdate(sid),
            releaseSessionEnumerations: (sid) => engine.releaseSessionEnumerations(sid),
            handleSessionEnd: (p) => engine.handleSessionEnd(p),
            triggerDedupIfNeeded: (sid) => engine.triggerDedupIfNeeded(sid),
            waitForSessionActive: (sid, ms) => engine.waitForSessionActive(sid, ms),
            waitForSessionReady: (sid, ms) => engine.waitForSessionReady(sid, ms),
            waitForSessionInactive: (sid, ms) => engine.waitForSessionInactive(sid, ms)
        })
        this.sessionCache.closeTurnsLeftOpen()
        this.reloadAll()
        this.inactivityTimer = setInterval(() => this.expireInactive(), 5_000)
    }

    stop(): void {
        this.automaticTitleSuggestionService.stop()
        this.titleTurnCompletedIds.clear()
        if (this.inactivityTimer) {
            clearInterval(this.inactivityTimer)
            this.inactivityTimer = null
        }
    }

    subscribe(listener: SyncEventListener): () => void {
        return this.eventPublisher.subscribe(listener)
    }

    private resolveNamespace(event: SyncEvent): string | undefined {
        if (event.namespace) {
            return event.namespace
        }
        if ('sessionId' in event) {
            return this.getSession(event.sessionId)?.namespace
        }
        if ('machineId' in event) {
            return this.machineCache.getMachine(event.machineId)?.namespace
        }
        return undefined
    }

    getSessions(): Session[] {
        return this.sessionCache.getSessions()
    }

    private resolveOnlineMachineForSession(
        session: Session,
        namespace: string,
        options?: { strictMachineId?: boolean }
    ): Machine | null {
        const onlineMachines = this.machineCache.getOnlineMachinesByNamespace(namespace)
        if (session.metadata?.machineId) {
            const exact = onlineMachines.find((machine) => machine.id === session.metadata?.machineId)
            if (exact) return exact
            if (options?.strictMachineId) return null
        }
        if (session.metadata?.host) {
            const hostMatch = onlineMachines.find((machine) => machine.metadata?.host === session.metadata?.host)
            if (hostMatch) return hostMatch
        }
        return null
    }

    /**
     * Inactive sessions no longer have a session-scoped CLI socket, but their
     * recorded machine may still have the long-lived runner online. In that
     * case the runner can serve the current workspace without reviving the
     * agent or taking a snapshot. Keep this gate strict: only an inactive row
     * with matching machine metadata and the new read-only capability may use
     * the fallback.
     */
    private getInactiveWorkspaceFallback(sessionId: string): { machineId: string; cwd: string } | null {
        const session = this.sessionCache.getSession(sessionId)
        const machineId = session?.metadata?.machineId
        const cwd = session?.metadata?.path
        if (!session || session.active || !machineId || !cwd) {
            return null
        }

        const machine = this.resolveOnlineMachineForSession(session, session.namespace, { strictMachineId: true })
        if (!machine?.metadata?.capabilities?.includes(MACHINE_CAPABILITIES.WorkspaceFileAccess)) {
            return null
        }

        return { machineId: machine.id, cwd }
    }

    private async withInactiveWorkspaceFallback<T>(
        sessionId: string,
        originalError: unknown,
        action: (fallback: { machineId: string; cwd: string }) => Promise<T>
    ): Promise<T> {
        if (!(originalError instanceof RpcTargetMissingError)) {
            throw originalError
        }

        const fallback = this.getInactiveWorkspaceFallback(sessionId)
        if (!fallback) {
            throw originalError
        }

        try {
            return await action(fallback)
        } catch (fallbackError) {
            // An older runner may be online but not implement this capability
            // yet. Preserve the original session-RPC diagnostic in that case;
            // real fallback errors still propagate normally.
            if (fallbackError instanceof RpcTargetMissingError) {
                throw originalError
            }
            throw fallbackError
        }
    }

    async getCursorChatStoreStatus(sessionId: string, namespace: string): Promise<CursorChatStoreStatusResult> {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        const metadata = access.session.metadata
        if (metadata?.flavor !== 'cursor' || !metadata.path || !metadata.cursorSessionId) {
            return {
                type: 'error',
                message: 'Cursor resume metadata is unavailable',
                code: 'resume_unavailable'
            }
        }

        const targetMachine = this.resolveOnlineMachineForSession(
            access.session,
            namespace,
            { strictMachineId: true }
        )
        if (!targetMachine) {
            return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        }

        try {
            const status = await this.rpcGateway.getCursorChatStoreStatus(
                targetMachine.id,
                metadata.path,
                metadata.cursorSessionId,
                metadata.homeDir
            )
            return { type: 'success', status }
        } catch (error) {
            return {
                type: 'error',
                message: error instanceof Error ? error.message : 'Failed to inspect Cursor chat store',
                code: 'probe_failed'
            }
        }
    }

    getSessionsByNamespace(namespace: string): Session[] {
        return this.sessionCache.getSessionsByNamespace(namespace)
    }

    searchSessionContent(
        query: string,
        namespace: string,
        limit: number = 50,
        sessionIds?: readonly string[]
    ): MessageContentSearchMatch[] {
        return this.store.messages.searchContent(query, namespace, limit, sessionIds)
    }

    searchSessionContentMatches(
        query: string,
        namespace: string,
        sessionId: string,
        limit: number = 500
    ): SessionMessageContentSearchResult {
        return this.store.messages.searchContentInSession(query, namespace, sessionId, limit)
    }

    hasPotentiallyIncompleteSessionContent(
        namespace: string,
        query: string,
        sessionIds?: readonly string[]
    ): boolean {
        return this.store.messages.hasPotentiallyIncompleteContent(namespace, query, sessionIds)
    }

    setSessionPinned(sessionId: string, pinned: boolean): void {
        this.sessionCache.setSessionPinned(sessionId, pinned)
    }

    setSessionPinMode(sessionId: string, mode: 'none' | 'project' | 'global'): void {
        this.sessionCache.setSessionPinMode(sessionId, mode)
    }

    getFutureScheduledMessageCounts(sessionIds: string[], now: number = Date.now()): Map<string, number> {
        return this.store.messages.countFutureScheduledBySessionIds(sessionIds, now)
    }

    getNextScheduledAtBySessionIds(sessionIds: string[], now: number = Date.now()): Map<string, number> {
        return this.store.messages.minFutureScheduledAtBySessionIds(sessionIds, now)
    }

    getSession(sessionId: string): Session | undefined {
        return this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId) ?? undefined
    }

    getSessionByNamespace(sessionId: string, namespace: string): Session | undefined {
        const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
            ?? this.sessionCache.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) {
            return undefined
        }
        return session
    }

    resolveSessionAccess(
        sessionId: string,
        namespace: string
    ): { ok: true; sessionId: string; session: Session } | { ok: false; reason: 'not-found' | 'access-denied' } {
        return this.sessionCache.resolveSessionAccess(sessionId, namespace)
    }

    getActiveSessions(): Session[] {
        return this.sessionCache.getActiveSessions()
    }

    getMachines(): Machine[] {
        return this.machineCache.getMachines()
    }

    getMachinesByNamespace(namespace: string): Machine[] {
        return this.machineCache.getMachinesByNamespace(namespace)
    }

    getMachine(machineId: string): Machine | undefined {
        return this.machineCache.getMachine(machineId)
    }

    getMachineByNamespace(machineId: string, namespace: string): Machine | undefined {
        return this.machineCache.getMachineByNamespace(machineId, namespace)
    }

    getOnlineMachines(): Machine[] {
        return this.machineCache.getOnlineMachines()
    }

    getOnlineMachinesByNamespace(namespace: string): Machine[] {
        return this.machineCache.getOnlineMachinesByNamespace(namespace)
    }

    async renameMachine(machineId: string, displayName: string): Promise<void> {
        return this.machineCache.renameMachine(machineId, displayName)
    }

    getMessagesPage(
        sessionId: string,
        options: {
            limit: number
            before?: { at: number; seq: number } | null
            after?: { at: number; seq: number } | null
            until?: { at: number; seq: number } | null
            epoch?: number | null
        }
    ): MessagesResponse {
        return this.messageService.getMessagesPage(sessionId, options)
    }

    getMessageContext(sessionId: string, messageId: string): MessageContextResponse | null {
        return this.messageService.getMessageContext(sessionId, messageId)
    }

    getQueuedState(sessionId: string, localIds: string[]): QueuedStateResponse {
        return this.messageService.getQueuedState(sessionId, localIds)
    }

    getSessionExport(sessionId: string, session: Session, options?: { force?: boolean }): HapiSessionExportResult {
        return this.messageService.getSessionExport(sessionId, session, options)
    }

    getDeliverableMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number; now: number; runtimeId?: string }): DecryptedMessage[] {
        return this.messageService.getDeliverableMessagesAfter(sessionId, options)
    }

    handleRealtimeEvent(event: SyncEvent): void {
        if (event.type === 'session-updated' && event.sessionId) {
            // Closes the second half of #884: when a CLI handler emits a
            // structured patch (todos / teamState / metadata / agentState),
            // apply it in place and forward the patch as-is. This skips both
            // the DB re-read AND the full-Session SSE broadcast that the
            // legacy no-data path went through. Web clients hit
            // getSessionPatch's truthy path and patch the cache instead of
            // falling through to the per-session REST invalidation that drove
            // the refetch storm.
            //
            // `applySessionPatch` MUTATES the cached Session in place (it
            // reassigns `session.metadata = patch.metadata.value`), so we
            // MUST snapshot the metadata reference BEFORE calling it.
            // Reading `before?.metadata` after the mutation would see the
            // new value and `hasSameAgentSessionIds` would always return
            // true — breaking the dedup-on-metadata-id-change trigger that
            // the legacy `refreshSession` path got for free (refresh
            // REPLACES the cache entry, leaving the old object reference
            // intact for the caller). Use the snapshot for BOTH branches
            // so the comparison contract is identical.
            const before = this.sessionCache.getSession(event.sessionId)
            const beforeMetadata = before?.metadata ?? null
            const patchApplied = event.data
                ? this.sessionCache.applySessionPatch(event.sessionId, event.data, event.namespace)
                : false

            if (patchApplied) {
                this.eventPublisher.emit(event)
                const after = this.sessionCache.getSession(event.sessionId)
                this.reconcileSteerDeliveryOwner(beforeMetadata, after)
                if (after?.metadata && !hasSameAgentSessionIds(beforeMetadata, after.metadata)) {
                    if (!this.sessionLifecycleService.canRunCursorDedup(after)) {
                        return
                    }
                    void this.sessionCache.deduplicateByAgentSessionId(event.sessionId).catch(() => {})
                }
                return
            }

            this.sessionCache.refreshSession(event.sessionId)
            const after = this.sessionCache.getSession(event.sessionId)
            this.reconcileSteerDeliveryOwner(beforeMetadata, after)
            if (after?.metadata && !hasSameAgentSessionIds(beforeMetadata, after.metadata)) {
                if (!this.sessionLifecycleService.canRunCursorDedup(after)) {
                    return
                }
                void this.sessionCache.deduplicateByAgentSessionId(event.sessionId).catch(() => {})
            }
            return
        }

        if (event.type === 'machine-updated' && event.machineId) {
            this.machineCache.refreshMachine(event.machineId)
            return
        }

        if (event.type === 'message-received' && event.sessionId) {
            if (!this.getSession(event.sessionId)) {
                this.sessionCache.refreshSession(event.sessionId)
            }
            this.sessionCache.syncReadState(event.sessionId)
        }

        // Emit chat updates before ledger capture so SSE is not blocked on
        // synchronous SQLite ingest (cold review m5).
        this.eventPublisher.emit(event)

        if (event.type === 'message-received' && event.sessionId && 'message' in event && event.message) {
            if (extractMessageEventType(event) === 'ready') {
                this.titleTurnCompletedIds.add(event.sessionId)
                void this.automaticTitleSuggestionService.onTurnCompleted(event.sessionId)
            } else if (this.titleTurnCompletedIds.has(event.sessionId) && !this.getSession(event.sessionId)?.thinking) {
                void this.automaticTitleSuggestionService.onTurnCompleted(event.sessionId)
            }
        }
    }

    handleSessionAlive(payload: {
        sid: string
        time: number
        thinking?: boolean
        mode?: 'local' | 'remote'
        permissionMode?: PermissionMode
        model?: string | null
        modelReasoningEffort?: string | null
        effort?: string | null
        serviceTier?: string | null
        collaborationMode?: CodexCollaborationMode
    }): void {
        const wasThinking = this.sessionCache.getSession(payload.sid)?.thinking === true
        if (!wasThinking && payload.thinking === true) {
            this.automaticTitleSuggestionService.onTurnStarted(payload.sid)
        }
        this.sessionCache.handleSessionAlive(payload)
        if (wasThinking && !this.sessionCache.getSession(payload.sid)?.thinking) {
            this.titleTurnCompletedIds.add(payload.sid)
            void this.automaticTitleSuggestionService.onTurnCompleted(payload.sid)
        }
        if (hasControlledQueue(this.store.sessions.getSession(payload.sid))) {
            void this.queueControlService.reconcile(payload.sid)
        } else {
            this.messageService.replayImmediateQueuedMessages(payload.sid)
        }
        this.triggerDedupIfNeeded(payload.sid)
    }

    handleSessionReady(payload: { sid: string; time: number }): void {
        this.sessionReadyIds.add(payload.sid)
        this.sessionLifecycleService.onSessionReady(payload.sid, this.sessionCache.getSession(payload.sid))
        this.triggerDedupIfNeeded(payload.sid)
    }

    clearQueuedThinkingGrace(sessionId: string): void {
        this.sessionCache.clearQueuedThinkingGrace(sessionId)
    }

    private reconcileSteerDeliveryOwner(before: Session['metadata'], after: Session | undefined): void {
        const current = after?.metadata
        if ((before?.flavor !== 'opencode' && before?.flavor !== 'claude')
            || current?.flavor !== before.flavor) return
        // Steer admission closes before an existing request finishes draining.
        // Only replacement of the owning worker ends its confirmation lease.
        if (before.machineId !== current.machineId || before.hostPid !== current.hostPid
            || before.hostStartMarker !== current.hostStartMarker) {
            this.markSteerDispatchesUncertain(after)
        }
    }

    private markSteerDispatchesUncertain(session: Session | undefined): void {
        // These launchers own confirmation through a single worker. Shared-client
        // runtimes have separate delivery ownership and are not fenced here.
        if (session?.metadata?.flavor !== 'opencode' && session?.metadata?.flavor !== 'claude') return
        const localIds = this.store.messages.markDispatchingMessagesIndeterminate(session.id)
        if (localIds.length > 0) {
            this.eventPublisher.emit({ type: 'messages-indeterminate', sessionId: session.id, localIds })
        }
    }

    handleSessionEnd(payload: { sid: string; time: number; reason?: SessionEndReason }): void {
        const before = this.sessionCache.getSession(payload.sid)
        if (before?.metadata?.opencodeClearOperation?.state === 'reserved' && payload.reason !== 'cleared') {
            const operation = before.metadata.opencodeClearOperation
            if (this.conversationHistoryService.transitionClearOperation(payload.sid, before.namespace, operation, 'abort-needed')) {
                this.conversationHistoryService.abortOpenCodeClearSession(payload.sid, before.namespace, operation.replacementSessionId, 'abort-needed')
            }
        }
        const ownsPiAttempt = before?.metadata?.piResumeAttempt !== undefined
        const ownsPtyAttempt = before?.metadata?.ptyResumeAttempt !== undefined
        const isPiAttemptChild = this.sessionCache.getSessions().some(
            (session) => session.metadata?.piResumeAttempt?.childSessionId === payload.sid
        )
        const restorePiArchive = ownsPiAttempt && !this.sessionReadyIds.has(payload.sid)
        const restorePtyArchive = ownsPtyAttempt && !this.sessionReadyIds.has(payload.sid)
        const isCursorAcp = before?.metadata?.flavor === 'cursor'
            && before.metadata.cursorSessionProtocol === 'acp'
        const shouldRetryDedup = !ownsPiAttempt && !isPiAttemptChild && (!isCursorAcp || this.sessionReadyIds.has(payload.sid))

        this.sessionCache.handleSessionEnd(payload)
        this.markSteerDispatchesUncertain(this.sessionCache.getSession(payload.sid))
        if (payload.reason === 'completed') {
            this.titleTurnCompletedIds.add(payload.sid)
            void this.automaticTitleSuggestionService.onTurnCompleted(payload.sid)
        }
        this.eventPublisher.emit({
            type: 'session-ended',
            sessionId: payload.sid,
            reason: payload.reason
        })
        if (shouldRetryDedup) {
            this.triggerDedupIfNeeded(payload.sid)
        }
        this.sessionReadyIds.delete(payload.sid)
        this.sessionLifecycleService.onSessionEndedCleanup(
            payload.sid, before, restorePiArchive, restorePtyArchive, ownsPiAttempt, isPiAttemptChild, ownsPtyAttempt
        )

        // Notify agent-terminal subscribers so the web UI shows a clear
        // termination message instead of staying connected with stale output.
        if (typeof this.io.of === 'function') {
            this.io.of('/terminal').to(`agent-session:${payload.sid}`).emit('agent-terminal:output', {
                sessionId: payload.sid,
                terminalId: 'agent',
                data: '\r\n[Session terminated]\r\n'
            })
        }
        clearAgentTerminalBuffer(payload.sid)
    }

    handleBackgroundTasks(sessionId: string, tasks: BackgroundTask[]): void {
        this.sessionCache.setBackgroundTasks(sessionId, tasks)
    }

    updateReadState(sessionId: string, namespace: string, request: SessionReadStateRequest) {
        const result = this.store.sessions.updateReadState(sessionId, namespace, request)
        if (result?.status === 'ok') this.sessionCache.syncReadState(sessionId)
        return result
    }

    recordSessionActivity(sessionId: string, updatedAt: number): void {
        this.sessionCache.recordSessionActivity(sessionId, updatedAt)
    }

    /**
     * tiann/hapi#1820: any message on the wire is agent progress, whichever
     * side authored it. Separate from `recordSessionActivity`, which also
     * bumps `updatedAt` and is deliberately restricted to human turns so the
     * session list keeps ordering by human interaction.
     */
    recordAgentProgress(sessionId: string, at: number): void {
        this.sessionCache.recordAgentProgress(sessionId, at)
    }

    handleMachineAlive(payload: { machineId: string; time: number; health?: unknown }): void {
        this.machineCache.handleMachineAlive(payload)
        const machine = this.machineCache.getMachine(payload.machineId)
        if (!machine || !machine.active) return
        const key = `${machine.namespace}:${machine.id}`
        const lastSync = this.localSessionLastSyncAt.get(key) ?? 0
        if (Date.now() - lastSync >= 30_000) {
            this.localSessionLastSyncAt.set(key, Date.now())
            void this.syncLocalAgentSessionsForMachine(machine.id, machine.namespace).catch(() => {})
        }
    }

    /**
     * Manual stop-runner for supervised hosts only (banner Restart).
     * Detached `hapi runner start` has no supervisor — stop would leave the
     * host offline. Require `metadata.supervisedRestart` (HAPI_RUNNER_SUPERVISED=1).
     */
    async restartMachineRunner(machineId: string, namespace: string): Promise<
        | { type: 'success'; message: string }
        | { type: 'error'; message: string; code: 'machine_not_found' | 'machine_offline' | 'restart_unsupported' | 'restart_failed' }
    > {
        const machine = this.machineCache.getMachineByNamespace(machineId, namespace)
            ?? this.machineCache.refreshMachine(machineId)
        if (!machine || machine.namespace !== namespace) {
            return { type: 'error', message: 'Machine not found', code: 'machine_not_found' }
        }
        if (!machine.active) {
            return { type: 'error', message: 'Machine is offline', code: 'machine_offline' }
        }
        if (machine.metadata?.supervisedRestart !== true) {
            return {
                type: 'error',
                message: 'Restart requires a supervised runner (HAPI_RUNNER_SUPERVISED=1); unsupervised stop would leave the host offline',
                code: 'restart_unsupported',
            }
        }
        try {
            await this.rpcGateway.stopRunner(machineId)
            return { type: 'success', message: 'Runner stop requested; supervisor will relaunch' }
        } catch (error) {
            return {
                type: 'error',
                message: error instanceof Error ? error.message : 'Failed to restart runner',
                code: 'restart_failed',
            }
        }
    }

    private expireInactive(): void {
        const expired = this.sessionCache.expireInactive()
        // Sort by most recent first so dedup keeps the newest session when multiple
        // duplicates for the same agent thread expire in the same sweep.
        const sorted = expired
            .map((id) => this.sessionCache.getSession(id))
            .filter((s): s is NonNullable<typeof s> => s != null)
            .sort((a, b) => (b.activeAt - a.activeAt) || (b.updatedAt - a.updatedAt))
        for (const session of sorted) {
            this.markSteerDispatchesUncertain(session)
            this.triggerDedupIfNeeded(session.id)
        }
        this.machineCache.expireInactive?.()
        // tiann/hapi#1820: `activeAt` expiry above only catches sessions whose
        // socket went quiet. Keepalive-only zombies keep `activeAt` fresh
        // forever, so reconcile their agent-health signal separately.
        this.sessionCache.reconcileKeepaliveIdle()
        // Piggybacked on the inactivity tick; not a logical part of expireInactive
        // but shares its 5s cadence (avoids a second timer).
        this.messageService.releaseMatureScheduledMessages(Date.now(), this.conversationHistoryService.historyActionsInFlight)
        void this.conversationHistoryService.reconcileOpenCodeClears()
    }

    private reloadAll(): void {
        this.sessionCache.reloadAll()
        this.machineCache.reloadAll()
    }

    getOrCreateSession(
        tag: string,
        metadata: unknown,
        agentState: unknown,
        namespace: string,
        model?: string,
        effort?: string,
        modelReasoningEffort?: string,
        requestedId?: string
    ): Session {
        return this.sessionCache.getOrCreateSession(
            tag,
            metadata,
            agentState,
            namespace,
            model,
            effort,
            modelReasoningEffort,
            requestedId
        )
    }

    adoptPreallocatedSession(
        id: string,
        tag: string,
        metadata: unknown,
        agentState: unknown,
        namespace: string,
        model?: string,
        effort?: string,
        modelReasoningEffort?: string
    ): Session {
        return this.sessionCache.adoptPreallocatedSession(
            id,
            tag,
            metadata,
            agentState,
            namespace,
            model,
            effort,
            modelReasoningEffort
        )
    }

    getOrCreateMachine(id: string, metadata: unknown, runnerState: unknown, namespace: string): Machine {
        return this.machineCache.getOrCreateMachine(id, metadata, runnerState, namespace)
    }

    async sendMessage(
        sessionId: string,
        payload: {
            text: string
            localId?: string | null
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
            sentFrom?: 'telegram-bot' | 'webapp'
            scheduledAt?: number | null
            deliveryMode?: MessageDeliveryMode
        },
        onAccepted?: (sessionId: string) => void
    ): Promise<void> {
        if (this.conversationHistoryService.isActionInFlight(sessionId)) {
            throw new Error('Conversation history action already in progress')
        }
        if (!this.sessionCache.getSession(sessionId)?.thinking) {
            this.automaticTitleSuggestionService.onTurnStarted(sessionId)
        }
        const { actualSessionId, createdAt: activeTurnStartedAt } = await this.messageService.sendMessage(sessionId, payload, onAccepted)
        this.sessionCache.markMessageQueued(actualSessionId, Date.now(), activeTurnStartedAt)
        this.sessionCache.recordSessionActivity(actualSessionId, Date.now())
    }

    async cancelQueuedMessage(
        sessionId: string,
        messageId: string
    ): Promise<CancelQueuedMessageResult> {
        return this.messageService.cancelQueuedMessage(sessionId, messageId)
    }

    async retryIndeterminateMessage(
        sessionId: string,
        messageId: string
    ): Promise<RetryIndeterminateMessageResult> {
        return this.messageService.retryIndeterminateMessage(sessionId, messageId)
    }

    /**
     * Ask the CLI to deliver one waiting-queue message into the active turn
     * (native steer). Supported for Claude, Pi, Codex, OpenCode, and Cursor
     * ACP sessions; the CLI's handler is registered per flavor. Legacy
     * stream-json Cursor sessions and other flavors are rejected by the
     * capability gate.
     */
    async steerQueuedMessage(
        sessionId: string,
        messageId: string
    ): Promise<SteerQueuedMessageResponse> {
        const session = this.getSession(sessionId)
        if (!session) {
            return { status: 'failed', error: 'Session not found', localId: null }
        }
        if (!isSteeringSupportedForSession(session.metadata)) {
            return { status: 'failed', error: 'Steering is only supported for Claude, Pi, Codex, OpenCode, and Cursor ACP sessions', localId: null }
        }
        if (session.agentState?.controlledByUser === true && !session.metadata?.capabilities?.concurrentClients) {
            return { status: 'failed', error: 'Steering is only available for remote sessions', localId: null }
        }

        const invokedResponse = (message: DecryptedMessage): SteerQueuedMessageResponse => ({
            status: 'invoked',
            message: {
                id: message.id,
                seq: message.seq,
                localId: message.localId,
                content: message.content,
                createdAt: message.createdAt,
                invokedAt: message.invokedAt,
                scheduledAt: message.scheduledAt
            }
        })
        const lookup = this.store.messages.lookupQueuedMessage(sessionId, messageId)
        if (lookup.status === 'absent') {
            return { status: 'failed', error: 'Message not found', localId: null }
        }
        if (lookup.status === 'invoked') {
            return invokedResponse(lookup.message)
        }
        const { localId, scheduledAt } = lookup
        if (!localId) {
            return { status: 'failed', error: 'Message has no localId', localId: null }
        }
        // Reject every scheduled row — mature ones included. A matured row is
        // released by the scheduled-FIFO path moments later anyway, and the web
        // never offers Steer on scheduled rows.
        if (scheduledAt != null) {
            return { status: 'failed', error: 'Scheduled messages cannot be steered', localId }
        }

        let failure: string
        try {
            const result = await this.rpcGateway.steerQueuedMessage(sessionId, localId)
            const settled = this.store.messages.lookupQueuedMessage(sessionId, messageId)
            if (settled.status === 'invoked') return { status: 'invoked', message: settled.message }
            if (result.steered) {
                return { status: 'steered', localId }
            }
            failure = result.error ?? 'Steer failed'
        } catch (error) {
            failure = error instanceof Error ? error.message : 'Steer failed'
        }
        // The consumed event can win the race against an RPC error or stale
        // negative reply. Persisted invocation is authoritative in either case.
        const current = this.store.messages.lookupQueuedMessage(sessionId, messageId)
        if (current.status === 'invoked') return invokedResponse(current.message)
        return { status: 'failed', error: failure, localId }
    }

    sweepImmediateQueuedOnSessionEnd(sessionId: string, invokedAt: number): void {
        this.messageService.sweepImmediateQueuedOnSessionEnd(sessionId, invokedAt)
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        mode?: PermissionMode,
        allowTools?: string[],
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    ): Promise<void> {
        await this.rpcGateway.approvePermission(sessionId, requestId, mode, allowTools, decision, answers)
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    ): Promise<void> {
        await this.rpcGateway.denyPermission(sessionId, requestId, decision)
    }

    async abortSession(sessionId: string): Promise<void> {
        const session = this.store.sessions.getSession(sessionId)
        const task = session ? this.store.harness.taskForSession(session.namespace, sessionId) : null
        const member = task && session ? this.store.harness.members(session.namespace, task.taskId).find(item => item.sessionId === sessionId) : null
        if (task?.creationOperationId && member?.role === 'main' && member.runtimeId && session) {
            const control = await this.inspectHarnessTaskControl(session.namespace, task.taskId)
            const previous = control.operationId ? this.store.harness.operation(session.namespace, control.operationId)?.result as { request?: import('@hapi/protocol').HarnessTaskControlRequest } : null
            const request = control.phase !== 'synced' && previous?.request?.action === 'stop' ? previous.request : {
                action: 'stop' as const, operationId: randomUUID(), expectedRevision: control.revision,
                expectedExecutionId: task.executionId ?? null, expectedRuntimeId: member.runtimeId, bindingRevision: member.bindingRevision,
            }
            const result = await this.controlHarnessTask(session.namespace, task.taskId, request)
            if (result.control.phase !== 'synced') throw new QueueControlError('task_control_unsettled')
            return
        }
        if (hasControlledQueue(session)) {
            const state = session?.queueControl
            if (!state) throw new QueueControlError('control_unsettled')
            await this.controlQueue(sessionId, session!.namespace, {
                action: 'stop', operationId: state.phase !== 'synced' && state.action === 'stop' && state.operationId
                    ? state.operationId : randomUUID(), expectedRevision: state.revision,
                expectedRuntimeId: state.runtimeId, expectedTurnId: state.turnId
            })
            return
        }
        await this.rpcGateway.abortSession(sessionId)
    }

    async controlQueue(sessionId: string, namespace: string, request: QueueControlRequest) {
        const task = this.store.harness.taskForSession(namespace, sessionId)
        if (task?.control && task.control.phase !== 'synced') throw new QueueControlError('task_control_unsettled')
        const main = task?.creationOperationId ? this.store.harness.members(namespace, task.taskId).find(item => item.sessionId === sessionId && item.role === 'main') : null
        if (task && main && request.action === 'stop') {
            const state = this.store.sessions.getSessionByNamespace(sessionId, namespace)?.queueControl
            if (!state || state.runtimeId !== request.expectedRuntimeId || state.revision !== request.expectedRevision || state.turnId !== request.expectedTurnId) throw new QueueControlError('stale_queue_control', state)
            const control = await this.inspectHarnessTaskControl(namespace, task.taskId)
            const result = await this.controlHarnessTask(namespace, task.taskId, { action: 'stop', operationId: request.operationId,
                expectedRevision: control.revision, expectedRuntimeId: request.expectedRuntimeId, expectedExecutionId: control.executionId,
                expectedMainTurnId: request.expectedTurnId, bindingRevision: main.bindingRevision })
            if (result.control.phase !== 'synced') throw new QueueControlError('task_control_unsettled')
            return this.store.sessions.getSessionByNamespace(sessionId, namespace)!.queueControl!
        }
        if (task?.control?.policy === 'held' && request.action === 'resume') throw new QueueControlError('use_task_control')
        const result = await this.queueControlService.control(sessionId, namespace, request)
        if (task && request.action === 'stop' && result.phase === 'synced' && result.policy === 'held') {
            const member = this.store.harness.members(namespace, task.taskId).find(item => item.sessionId === sessionId)
            if (member?.role === 'worker' && member.runtimeId === result.runtimeId && member.executionState !== 'settled') {
                const updated = this.store.harness.updateMember(namespace, { ...member, executionState: 'settled', outcome: 'cancelled' })
                const project = this.store.harness.project(namespace, task.projectId)!
                this.handleRealtimeEvent({ type: 'task-member-updated', namespace, machineId: project.machineId, resourceId: member.memberId, revision: updated.revision, observedAt: Date.now() })
            }
        }
        return result
    }

    controlHarnessTask(namespace: string, taskId: string, request: import('@hapi/protocol').HarnessTaskControlRequest) {
        const task = this.store.harness.task(namespace, taskId)
        if (task?.restoreOperationId && ['running', 'waiting_confirmation'].includes(this.store.harness.operation(namespace, task.restoreOperationId)?.state ?? '')) {
            throw new QueueControlError('task_control_unsettled')
        }
        return this.harnessTaskControlService.control(namespace, taskId, request)
    }

    inspectHarnessTaskControl(namespace: string, taskId: string) {
        return this.harnessTaskControlService.inspect(namespace, taskId)
    }

    restoreHarnessTask(namespace: string, taskId: string, operationId: string, expectedRevision: number) {
        return this.harnessRestoreService.start(namespace, taskId, operationId, expectedRevision)
    }

    inspectHarnessRestore(namespace: string, operationId: string) {
        return this.harnessRestoreService.inspect(namespace, operationId)
    }
    cancelHarnessRestore(namespace: string, taskId: string, operationId: string) {
        return this.harnessRestoreService.cancel(namespace, taskId, operationId)
    }

    async harnessRuntime(sessionId: string, namespace: string, request: import('@hapi/protocol').HarnessRuntimeRequest): Promise<import('@hapi/protocol').HarnessRuntimeResponse> {
        const session = this.getSessionByNamespace(sessionId, namespace)
        const identity = session?.metadata?.harnessTask
        const needsReady = request.action === 'begin' || request.action === 'permit' || request.action === 'create'
        if (!session || !identity || (needsReady && (!session.active || !identity.ready)) || identity.taskId !== request.taskId || identity.memberId !== request.memberId
            || identity.runtimeId !== request.runtimeId) throw new HarnessStoreError('binding_changed')
        const parent = this.store.harness.runtimeMember(namespace, sessionId, request)
        const task = this.store.harness.task(namespace, request.taskId)!
        const project = this.store.harness.project(namespace, task.projectId)!
        const publish = (memberId: string, revision: number) => this.handleRealtimeEvent({ type: 'task-member-updated',
            namespace, machineId: project.machineId, resourceId: memberId, revision, observedAt: Date.now() })
        if (request.action === 'permit') {
            if (task.control && task.control.phase !== 'synced') throw new HarnessStoreError('control_unsettled')
            const row = this.store.messages.getUninvokedLocalMessages(sessionId).find(item => item.localId === request.localId)
            if (!row || row.queueMode?.executionId !== request.executionId || row.queueHeld
                || (row.deliveryState === 'indeterminate' && !row.deliveryPending)) throw new HarnessStoreError('binding_changed')
        }
        if (request.action === 'begin') {
            if (task.control && task.control.phase !== 'synced') throw new HarnessStoreError('control_unsettled')
            const row = this.store.messages.getUninvokedLocalMessages(sessionId).find(item => item.localId === request.localId)
            if (parent.executionId !== request.executionId || parent.executionState !== 'running' || parent.activeLocalId !== request.localId) {
                if (!row?.queueMode?.pi || row.queueMode.executionId !== request.executionId || row.queueHeld
                    || (row.deliveryState === 'indeterminate' && !row.deliveryPending)) throw new HarnessStoreError('binding_changed')
                const member = this.store.harness.beginExecution(namespace, sessionId, request, row.queueMode.pi.configSnapshotId)
                publish(member.memberId, member.revision)
                const updated = this.store.harness.task(namespace, task.taskId)!
                this.handleRealtimeEvent({ type: 'task-updated', namespace, machineId: project.machineId, resourceId: task.taskId, revision: updated.revision, observedAt: Date.now() })
            }
        } else if (request.action === 'settled') {
            const member = this.store.harness.settleExecution(namespace, sessionId, request)
            publish(member.memberId, member.revision)
        }
        let operation: import('@hapi/protocol').HarnessOperation | undefined
        if (request.action === 'create') {
            if (!request.operationId || !request.assignment) throw new Error('Missing member assignment identity')
            if (session.metadata?.path !== project.path) throw new HarnessStoreError('binding_changed')
            if (request.targetMemberId) {
                const target = this.store.harness.members(namespace, task.taskId).find(item => item.memberId === request.targetMemberId)
                const current = target?.sessionId ? this.getSessionByNamespace(target.sessionId, namespace) : null
                if (!current?.active || current.metadata?.harnessTask?.runtimeId !== target?.runtimeId) throw new HarnessStoreError('binding_changed')
            }
            const accepted = this.store.harness.reserveWorker(namespace, sessionId, request)
            if (accepted.created) {
                operation = this.store.harness.operation(namespace, request.operationId)!
                const result = operation.result as { memberId: string; reused?: boolean }
                const worker = this.store.harness.members(namespace, task.taskId).find(item => item.memberId === result.memberId)!
                publish(worker.memberId, worker.revision)
                // Reservation precedes the RPC. If stop wins after reservation,
                // this starting member remains in its cancellation/unknown set.
                const current = this.store.harness.task(namespace, task.taskId)!
                if ((!current.control || current.control.phase === 'synced') && !result.reused) {
                    try {
                        const snapshot = this.store.harness.snapshot(namespace, worker.configSnapshotId!)!
                        const spawned = await this.spawnHarnessTask(worker.sessionId!, project.machineId, project.path, namespace, {
                            taskId: task.taskId, memberId: worker.memberId, runtimeId: worker.runtimeId!, role: 'worker', snapshot,
                        })
                        if (spawned.type === 'error') {
                            operation = this.store.harness.finishOperation(namespace, request.operationId, 'waiting_confirmation', operation.result, 'member_start_unconfirmed')
                        }
                    } catch {
                        operation = this.store.harness.finishOperation(namespace, request.operationId, 'waiting_confirmation', operation.result, 'member_start_unconfirmed')
                    }
                } else if (current.control && current.control.phase !== 'synced') operation = this.store.harness.finishOperation(namespace, request.operationId, 'waiting_confirmation', operation.result, 'task_control_unsettled')
            }
        }
        const lookupOperationId = request.operationId ?? (request.targetMemberId
            ? this.store.harness.members(namespace, task.taskId).find(item => item.memberId === request.targetMemberId)?.creationOperationId : undefined)
        if (lookupOperationId) {
            operation = this.store.harness.operation(namespace, lookupOperationId) ?? undefined
            if (!operation || operation.kind !== 'member-create') throw new HarnessStoreError('not_found')
            const result = operation.result as { memberId: string; localId: string; assignment: string; dispatch: string }
            const worker = this.store.harness.members(namespace, task.taskId).find(item => item.memberId === result.memberId)
            if (!worker || worker.parentMemberId !== parent.memberId) throw new HarnessStoreError('binding_changed')
            const child = worker.sessionId ? this.getSessionByNamespace(worker.sessionId, namespace) : undefined
            const binding = child?.metadata?.harnessTask
            const currentTask = this.store.harness.task(namespace, task.taskId)!
            const currentParent = this.getSessionByNamespace(sessionId, namespace)
            if (result.dispatch === 'reserved' && child?.active && binding?.ready && binding.runtimeId === worker.runtimeId && this.queueControlService.isReady(worker.sessionId!)
                && child.metadata?.runtimeConfiguration?.status === 'applied' && !child.metadata.piCatalogRefreshPending
                && binding.memberId === worker.memberId && binding.taskId === worker.taskId
                && (!currentTask.control || currentTask.control.phase === 'synced') && currentTask.executionId === request.executionId && worker.executionId === request.executionId
                && currentParent?.active && currentParent.metadata?.harnessTask?.runtimeId === request.runtimeId && this.queueControlService.isReady(sessionId)
                && this.store.harness.members(namespace, task.taskId).some(item => item.memberId === parent.memberId && item.executionState === 'running' && item.activeLocalId === request.localId)) {
                // Claim synchronously before awaiting delivery. A lost response
                // is queried under the same localId, never another assignment.
                this.store.harness.finishOperation(namespace, operation.operationId, 'running', { ...result, dispatch: 'dispatching' })
                try {
                    await this.sendMessage(worker.sessionId!, { text: result.assignment, localId: result.localId })
                    operation = this.store.harness.finishOperation(namespace, operation.operationId, 'succeeded', { ...result, dispatch: 'accepted' })
                } catch {
                    operation = this.store.harness.finishOperation(namespace, operation.operationId, 'waiting_confirmation', { ...result, dispatch: 'dispatching' }, 'assignment_delivery_unconfirmed')
                }
            } else if (result.dispatch === 'dispatching' && worker.sessionId) {
                const states = this.store.messages.getLocalMessageStates(worker.sessionId, [result.localId])
                if (states.length) operation = this.store.harness.finishOperation(namespace, operation.operationId, 'succeeded', { ...result, dispatch: 'accepted' })
            }
        }
        const selectedMemberId = request.targetMemberId ?? (operation?.result as { memberId?: string } | null)?.memberId
        const members = this.store.harness.members(namespace, task.taskId).filter(member => member.memberId === parent.memberId
            || (parent.role === 'main' && member.parentMemberId === parent.memberId && (!selectedMemberId || member.memberId === selectedMemberId)))
        return { members, ...(operation ? { operation } : {}) }
    }

    async forkConversation(
        sessionId: string,
        namespace: string,
        messageLocalId?: string
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        return await this.conversationHistoryService.forkConversation(sessionId, namespace, messageLocalId)
    }

    async rewindConversation(
        sessionId: string,
        namespace: string,
        messageLocalId: string
    ): Promise<{ type: 'success' } | { type: 'error'; message: string; code?: RewindConversationErrorCode; hydrateFailed?: boolean }> {
        return await this.conversationHistoryService.rewindConversation(sessionId, namespace, messageLocalId)
    }

    async archiveSession(sessionId: string): Promise<void> {
        return await this.sessionLifecycleService.archiveSession(sessionId)
    }

    async unarchiveSession(sessionId: string): Promise<void> {
        const updated = this.sessionCache.markSessionUnarchivedFromHub(sessionId)
        if (updated) {
            this.handleRealtimeEvent({
                type: 'session-updated',
                sessionId: updated.id,
                data: updated,
                namespace: updated.namespace
            })
        }
    }

    /**
     * Broadcast versioned session metadata to CLI sockets in `session:<id>`.
     * Mirrors the shape used by update-metadata handlers so ApiSessionClient
     * applies the same hub-archived detection path.
     */
    private emitCliSessionMetadataUpdate(sessionId: string): void {
        const session = this.sessionCache.getSession(sessionId)
        if (!session?.metadata) return
        if (typeof this.io.of !== 'function') return
        const update = {
            id: randomUUID(),
            seq: Date.now(),
            createdAt: Date.now(),
            body: {
                t: 'update-session' as const,
                sid: sessionId,
                metadata: { version: session.metadataVersion, value: session.metadata },
                agentState: null as null
            }
        }
        this.io.of('/cli').to(`session:${sessionId}`).emit('update', update)
    }

    flipCursorSessionProtocolToAcp(
        sessionId: string,
        namespace: string,
        lastUsedModel: string | null
    ): { result: 'success' | 'version-mismatch' | 'not-found' | 'session-active' } {
        return this.sessionLifecycleService.flipCursorSessionProtocolToAcp(sessionId, namespace, lastUsedModel)
    }

    async migrateLegacyCursorSession(
        sessionId: string,
        namespace: string,
        request: CursorMigrateToAcpRequest
    ): Promise<CursorMigrateOutcome> {
        return await this.sessionLifecycleService.migrateLegacyCursorSession(sessionId, namespace, request)
    }

    async clearConversation(sessionId: string, namespace: string): Promise<{ sessionId: string }> {
        return await this.conversationHistoryService.clearConversation(sessionId, namespace)
    }

    async implementCodexPlan(sessionId: string, namespace: string, planId: string): Promise<ImplementCodexPlanResult> {
        return await this.conversationHistoryService.implementCodexPlan(sessionId, namespace, planId)
    }

    async switchSession(sessionId: string, to: 'remote' | 'local'): Promise<void> {
        if (this.getSession(sessionId)?.metadata?.capabilities?.concurrentClients) throw new Error('control_mode_not_applicable')
        if (this.conversationHistoryService.isActionInFlight(sessionId)) {
            throw new Error('Conversation history action already in progress')
        }
        await this.rpcGateway.switchSession(sessionId, to)
    }

    async renameSession(sessionId: string, name: string | undefined, titleLocked?: boolean): Promise<void> {
        await this.sessionCache.renameSession(sessionId, name, titleLocked)
    }

    async suggestSessionTitle(sessionId: string): Promise<string> {
        return await this.titleSuggestionService.suggestTitle(sessionId)
    }

    async updateSessionSummary(sessionId: string, text: string, titleLocked?: boolean): Promise<void> {
        await this.sessionCache.updateSessionSummary(sessionId, text, titleLocked)
    }

    async deleteSession(sessionId: string): Promise<void> {
        if (this.sessionCache.getSession(sessionId)?.metadata?.codexResumePending) throw new Error('Codex resume startup is unconfirmed; archive to confirm termination before deleting')
        if (this.conversationHistoryService.isActionInFlight(sessionId) || this.conversationHistoryService.archivedForkPending(sessionId)) {
            throw new Error('Archived fork is pending; reconcile it before deleting the source')
        }
        await this.sessionCache.deleteSession(sessionId)
        this.titleTurnCompletedIds.delete(sessionId)
        this.automaticTitleSuggestionService.forgetSession(sessionId)
        this.releaseSessionEnumerations(sessionId)
    }

    async confirmPiConfiguration(sessionId: string, request: { operationId: string; runtimeId: string; observedAt: number; action: 'observe' | 'accept' }) {
        const session = this.sessionCache.getSession(sessionId)
        if (!session?.active || session.metadata?.harnessTask?.runtimeId !== request.runtimeId) throw new Error('运行绑定已变化，请重新打开任务')
        const accepted = this.store.harness.acceptOperation(session.namespace, request.operationId, 'configuration-confirm', { sessionId, ...request })
        if (accepted.operation.state === 'succeeded') return accepted.operation
        try {
            const result = await this.rpcGateway.confirmPiConfiguration(sessionId, request)
            this.rememberWorkerConfiguration(sessionId, { model: session.model, effort: session.effort })
            return this.store.harness.finishOperation(session.namespace, request.operationId, 'succeeded', result)
        } catch (error) {
            const rejected = error instanceof Error && /Configuration observation changed|Configuration is busy/.test(error.message)
            return this.store.harness.finishOperation(session.namespace, request.operationId, rejected ? 'failed' : 'waiting_confirmation', null, rejected ? 'configuration_observation_changed' : 'configuration_confirmation_pending')
        }
    }
    async refreshPiConfigurationCatalog(sessionId: string) {
        const session = this.sessionCache.getSession(sessionId)
        const identity = session?.metadata?.harnessTask
        if (!identity) throw new Error('该任务未接入受管目录刷新，请由电脑刷新模型服务')
        const snapshot = this.store.harness.snapshot(session!.namespace, identity.configSnapshotId)
        if (!snapshot) throw new Error('运行配置尚未确认')
        return this.rpcGateway.refreshPiModelCatalog(sessionId, snapshot.main.model.connectionId)
    }

    private rememberWorkerConfiguration(sessionId: string, applied: { model?: Session['model']; effort?: Session['effort'] }) {
        const session = this.sessionCache.getSession(sessionId)
        const identity = session?.metadata?.harnessTask
        if (!session || identity?.role !== 'worker' || !applied.model || !session.metadata?.harnessDesiredConfiguration) return
        const member = this.store.harness.members(session.namespace, identity.taskId).find(item => item.memberId === identity.memberId)
        if (!member || member.runtimeId !== identity.runtimeId || !member.configSnapshotId) return
        const baseline = this.store.harness.snapshot(session.namespace, member.configSnapshotId)!
        const desired = session.metadata.harnessDesiredConfiguration
        const snapshot = this.store.harness.saveSnapshot(session.namespace, { ...baseline, configSnapshotId: randomUUID(), createdAt: Date.now(),
            main: { ...baseline.main, model: { ...baseline.main.model, providerId: desired.model.provider, modelId: desired.model.modelId }, thinking: { mode: 'value', value: desired.effort } } })
        this.store.harness.updateMember(session.namespace, { ...member, configSnapshotId: snapshot.configSnapshotId })
    }

    async applySessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: { provider: string; modelId: string } | string | null
            modelReasoningEffort?: string | null
            effort?: string | null
            serviceTier?: string | null
            collaborationMode?: CodexCollaborationMode
            copilotAgentMode?: CopilotAgentMode
            executionMode?: string | null
            sandbox?: boolean
        }
    ): Promise<void> {
        const session = this.sessionCache.getSession(sessionId)
        if (!session?.active) {
            // For inactive sessions, update the in-memory cache directly without
            // an RPC call — the CLI is not running yet. The updated value will be
            // passed to the spawned process when the session is resumed.
            this.sessionCache.applySessionConfig(sessionId, config)
            return
        }

        const result = await this.rpcGateway.requestSessionConfig(sessionId, config) as Record<string, unknown>
        if (!result || typeof result !== 'object') {
            throw new Error('Invalid response from session config RPC')
        }
        const obj = result as {
            error?: string
            applied?: {
                permissionMode?: Session['permissionMode']
                model?: Session['model']
                modelReasoningEffort?: Session['modelReasoningEffort']
                effort?: Session['effort']
                serviceTier?: Session['serviceTier']
                collaborationMode?: Session['collaborationMode']
                copilotAgentMode?: Session['copilotAgentMode']
                executionMode?: string | null
                sandbox?: boolean
            }
        }
        const applied = obj.applied
        if (!applied || typeof applied !== 'object') {
            if (typeof obj.error === 'string') throw new Error(obj.error)
            throw new Error(`Missing applied session config, got: ${JSON.stringify(result)}`)
        }

        // Pi can apply a model before thinking fails or is adjusted. Persist
        // the read-back state before reporting failure to the caller.
        if (typeof obj.error === 'string' && obj.error.trim().length > 0) {
            this.sessionCache.applySessionConfig(sessionId, applied)
            throw new SessionConfigurationError(obj.error, applied)
        }

        const requestedKeys = Object.keys(config) as Array<keyof typeof config>
        for (const key of requestedKeys) {
            if (!(key in applied)) {
                throw new Error(`Session did not apply ${key}`)
            }
        }

        this.sessionCache.applySessionConfig(sessionId, applied)
        this.rememberWorkerConfiguration(sessionId, applied)
    }

    async spawnSession(
        machineId: string,
        directory: string,
        agent: AgentFlavor = 'claude',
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
        copilotAgentMode?: CopilotAgentMode,
        startingMode?: 'remote' | 'pty',
        // Required for fresh machine spawns so the runner stamps the HAPI id on
        // argv before the first webhook (#1911 Major: unreapable window).
        namespace?: string
    ): ReturnType<RpcGateway['spawnSession']> {
        // Fresh machine spawns historically omitted existingSessionId, so
        // buildCliArgs could not stamp --hapi-session-id / --existing-session-id.
        // A runner restart before the first webhook then left no persisted PID
        // map and no argv id — StopSession returned unknown. Preallocate the
        // hub row (same pattern as fork / OpenCode clear) and pass that id.
        let allocatedSessionId = existingSessionId
        let preallocated = false
        if (!allocatedSessionId && namespace) {
            const machine = this.getMachineByNamespace(machineId, namespace)
                ?? this.getMachine(machineId)
            allocatedSessionId = randomUUID()
            this.sessionCache.getOrCreateSession(
                `machine-spawn:${allocatedSessionId}`,
                {
                    path: directory,
                    host: machine?.metadata?.host ?? 'unknown',
                    flavor: agent,
                    machineId,
                    startedBy: 'runner',
                    startedFromRunner: true,
                },
                null,
                namespace,
                model,
                effort,
                modelReasoningEffort,
                allocatedSessionId
            )
            preallocated = true
        }

        let result: Awaited<ReturnType<RpcGateway['spawnSession']>>
        try {
            result = await this.rpcGateway.spawnSession(
                machineId,
                directory,
                agent,
                model,
                modelReasoningEffort,
                yolo,
                sessionType,
                worktreeName,
                resumeSessionId,
                effort,
                permissionMode,
                serviceTier,
                // Fresh prealloc stubs must not go down reopen (--existing-session-id):
                // Codex would demand a thread binding that does not exist yet (#1911).
                preallocated ? undefined : allocatedSessionId,
                collaborationMode,
                copilotAgentMode,
                startingMode,
                undefined,
                preallocated ? allocatedSessionId : undefined
            )
        } catch (error) {
            // Ambiguous post-dispatch failure — keep the stub (child may exist).
            if (preallocated && allocatedSessionId) {
                return {
                    type: 'error',
                    message: error instanceof Error ? error.message : String(error),
                }
            }
            throw error
        }

        if (result.type !== 'success' && preallocated && allocatedSessionId) {
            const deleteStubIfStillPrealloc = async (): Promise<void> => {
                try {
                    // Session wire type has no tag — read the store row for stub check.
                    const stored = this.store.sessions.getSession(allocatedSessionId!)
                    if (!stored || !isMachineSpawnPreallocatedStub(stored)) return
                    const row = this.sessionCache.refreshSession(allocatedSessionId!)
                    if (!row) return
                    if (row.active) {
                        this.handleSessionEnd({ sid: allocatedSessionId!, time: Date.now(), reason: 'error' })
                    }
                    await this.deleteSession(allocatedSessionId!)
                } catch {
                    // Leave the stub visible rather than claiming cleanup succeeded.
                }
            }

            // Pre-exec rejection: runner never started an OS child — safe to delete.
            if (result.childStarted === false) {
                await deleteStubIfStillPrealloc()
                return result
            }

            // Ambiguous (RPC timeout, post-exec failure, etc.): keep the stub.
            // Do NOT call stopRunnerSession — that would kill a healthy late-booting
            // CLI — and do NOT deleteSession (ON DELETE CASCADE wipes transcript).
            // Matches the throw-path keep-stub policy above (#1911 Critical).
            // Archive of these stubs is allowed via isMachineSpawnPreallocatedStub
            // hatch in archiveSession (no hostPid → no process to confirm).
            return result
        }

        // Runner must bind the preallocated id — a divergent success id leaves
        // the stub as a silent ghost (#1911 Opus robustness note).
        if (
            result.type === 'success'
            && preallocated
            && allocatedSessionId
            && result.sessionId !== allocatedSessionId
        ) {
            console.warn(
                `[spawn] runner reported sessionId ${result.sessionId} but prealloc was ${allocatedSessionId}; treating as error and keeping stub`
            )
            return {
                type: 'error',
                message: `Runner reported unexpected session id ${result.sessionId} (expected ${allocatedSessionId})`,
            }
        }

        return result
    }

    async spawnHarnessTask(sessionId: string, machineId: string, directory: string, namespace: string, managedTask: import('@hapi/protocol').HarnessManagedLaunch) {
        const machine = this.getMachineByNamespace(machineId, namespace)
        if (!machine?.active) throw new Error('Machine offline')
        // Adopt the identity already persisted in the task operation. An unknown
        // outcome must keep this row and may never mint another task/session.
        if (!managedTask.resume) this.getOrCreateSession(`machine-spawn:${sessionId}`, {
            path: directory, host: machine.metadata?.host ?? 'unknown', flavor: 'pi', machineId,
            startedBy: 'runner', startedFromRunner: true,
        }, null, namespace, undefined, undefined, undefined, sessionId)
        return this.rpcGateway.spawnSession(machineId, directory, 'pi', undefined, undefined, false,
            'simple', undefined, managedTask.resume?.nativeSessionId, undefined, undefined, undefined, managedTask.resume ? sessionId : undefined,
            undefined, undefined, 'remote', undefined, managedTask.resume ? undefined : sessionId, managedTask)
    }

    async refreshModelConnectionRuntimes(namespace: string, connectionId: string) {
        const sessions = this.getSessionsByNamespace(namespace).filter(session => {
            const identity = session.metadata?.harnessTask
            return session.active && identity && this.store.harness.snapshot(namespace, identity.configSnapshotId)?.main.model.connectionId === connectionId
        })
        return Promise.all(sessions.map(async session => {
            try {
                const response = await this.rpcGateway.refreshPiModelCatalog(session.id, connectionId) as { status?: unknown }
                const status = response?.status === 'refreshed' ? 'refreshed' : response?.status === 'pending_until_readback' ? 'pending_until_readback' : 'failed'
                return { sessionId: session.id, status }
            } catch { return { sessionId: session.id, status: 'unknown' } }
        }))
    }

    async clearOpenCodeSession(sessionId: string, namespace: string): Promise<ClearOpencodeSessionResult> {
        return await this.conversationHistoryService.clearOpenCodeSession(sessionId, namespace)
    }

    reserveOpenCodeClearSession(sessionId: string, namespace: string): ClearOpencodeSessionResult {
        return this.conversationHistoryService.reserveOpenCodeClearSession(sessionId, namespace)
    }

    abortOpenCodeClearSession(
        sessionId: string,
        namespace: string,
        replacementSessionId: string,
        expectedState: 'reserved' | 'abort-needed' = 'reserved',
        requireInactive: boolean = false
    ): ClearOpencodeSessionResult {
        return this.conversationHistoryService.abortOpenCodeClearSession(
            sessionId,
            namespace,
            replacementSessionId,
            expectedState,
            requireInactive
        )
    }

    confirmOpenCodeClearCleanup(sessionId: string, namespace: string, replacementSessionId: string): ClearOpencodeSessionResult {
        return this.conversationHistoryService.confirmOpenCodeClearCleanup(sessionId, namespace, replacementSessionId)
    }

    resolveLocalResumeTarget(sessionId: string, namespace: string): LocalResumeTargetResult {
        return this.sessionLifecycleService.resolveLocalResumeTarget(sessionId, namespace)
    }

    listLocalResumableSessions(namespace: string, opts?: { machineId?: string }): ResumableSession[] {
        return this.sessionLifecycleService.listLocalResumableSessions(namespace, opts)
    }

    async resumeSession(sessionId: string, namespace: string, opts?: { permissionMode?: PermissionMode }): Promise<ResumeSessionResult> {
        return await this.sessionLifecycleService.resumeSession(sessionId, namespace, opts)
    }

    async reopenSession(sessionId: string, namespace: string): Promise<ReopenSessionResult> {
        return await this.sessionLifecycleService.reopenSession(sessionId, namespace)
    }

    async handoffSessionToLocal(sessionId: string, namespace: string): Promise<LocalHandoffResult> {
        return await this.sessionLifecycleService.handoffSessionToLocal(sessionId, namespace)
    }

    private get piResumeQuarantinedIds(): Set<string> {
        return this.sessionLifecycleService.piResumeQuarantinedIds
    }

    private async waitForExactNativeForkBound(
        childId: string,
        expectedNativeSessionId: string,
        metadataKey: 'grokSessionId' | 'piSessionId' | 'codexSessionId',
        requireSessionReady: boolean,
        timeoutMs?: number
    ): Promise<boolean> {
        return await this.conversationHistoryService.waitForExactNativeForkBound(
            childId,
            expectedNativeSessionId,
            metadataKey,
            requireSessionReady,
            timeoutMs
        )
    }

    private scrubHistoryLocators(sessionId: string, namespace: string): void {
        this.conversationHistoryService.scrubHistoryLocators(sessionId, namespace)
    }

    private async reconcileOpenCodeClears(): Promise<void> {
        await this.conversationHistoryService.reconcileOpenCodeClears()
    }

    private isOpenCodeClearSource(session: Session): boolean {
        return this.conversationHistoryService.isOpenCodeClearSource(session)
    }

    private async recoverInactiveReservedClear(session: Session, namespace: string): Promise<boolean> {
        return await this.conversationHistoryService.recoverInactiveReservedClear(session, namespace)
    }

    private buildMigratorForRequest(request: CursorMigrateToAcpRequest) {
        return this.sessionLifecycleService.buildMigratorForRequest(request)
    }

    private async maybeAutoMigrateLegacyCursorSession(session: Session, namespace: string): Promise<Session> {
        return await this.sessionLifecycleService.maybeAutoMigrateLegacyCursorSession(session, namespace)
    }

    private async terminateInPlacePiResume(machineId: string, sessionId: string, namespace: string): Promise<boolean> {
        return await this.sessionLifecycleService.terminateInPlacePiResume(machineId, sessionId, namespace)
    }

    private async terminateUnexpectedPiTemp(
        machineId: string,
        sessionId: string,
        originalSessionId: string,
        namespace: string
    ): Promise<boolean> {
        return await this.sessionLifecycleService.terminateUnexpectedPiTemp(machineId, sessionId, originalSessionId, namespace)
    }

    private recordPromptTitle(sessionId: string, content: unknown): void {
        const metadata = this.sessionCache.getSession(sessionId)?.metadata
        if (!metadata || metadata.name?.trim() || metadata.summary?.text?.trim() || metadata.promptTitle) return
        const title = createPromptTitle(content)
        if (!title) return
        try {
            this.sessionCache.updatePromptTitle(sessionId, title)
        } catch {
            // A display-only title must never interrupt message delivery.
        }
    }

    private triggerDedupIfNeeded(sessionId: string): void {
        const session = this.sessionCache.getSession(sessionId)
        if (session?.metadata) {
            if (!this.sessionLifecycleService.canRunCursorDedup(session)) {
                return
            }
            void this.sessionCache.deduplicateByAgentSessionId(sessionId).catch(() => {
                // best-effort: web-side safety net hides remaining duplicates
            })
        }
    }

    async waitForSessionActive(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (session?.active) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    async waitForSessionReady(sessionId: string, timeoutMs: number = 60_000): Promise<'ready' | 'ended' | 'timeout'> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            if (this.sessionReadyIds.has(sessionId)) {
                return 'ready'
            }
            const session = this.getSession(sessionId)
            if (!session?.active) {
                return 'ended'
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return 'timeout'
    }

    async waitForSessionInactive(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (!session?.active) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    async checkPathsExist(machineId: string, paths: string[]): ReturnType<RpcGateway['checkPathsExist']> {
        return await this.rpcGateway.checkPathsExist(machineId, paths)
    }

    async getAgentAvailability(machineId: string): ReturnType<RpcGateway['getAgentAvailability']> {
        return await this.rpcGateway.getAgentAvailability(machineId)
    }

    async listMachineDirectory(machineId: string, path: string, includeHidden?: boolean): Promise<RpcListDirectoryResponse> {
        return await this.rpcGateway.listMachineDirectory(machineId, path, includeHidden)
    }

    async resolveProjectDirectory(machineId: string, path: string): Promise<unknown> {
        return await this.rpcGateway.resolveProjectDirectory(machineId, path)
    }

    async modelConnectionControl(machineId: string, action: string, input: Record<string, unknown>): Promise<unknown> {
        return await this.rpcGateway.modelConnectionControl(machineId, action, input)
    }

    async getGitStatus(sessionId: string, cwd?: string): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.getGitStatus(sessionId, cwd)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.getWorkspaceGitStatus(machineId, { cwd: fallbackCwd })
            )
        }
    }

    async getGitDiffNumstat(sessionId: string, options: { cwd?: string; staged?: boolean }): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.getGitDiffNumstat(sessionId, options)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.getWorkspaceGitDiffNumstat(machineId, {
                    ...options,
                    cwd: fallbackCwd,
                })
            )
        }
    }

    async getGitDiffFile(sessionId: string, options: { cwd?: string; filePath: string; staged?: boolean }): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.getGitDiffFile(sessionId, options)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.getWorkspaceGitDiffFile(machineId, {
                    ...options,
                    cwd: fallbackCwd,
                })
            )
        }
    }

    async readSessionFile(sessionId: string, path: string, options?: { maxBytes?: number }): Promise<RpcReadFileResponse> {
        try {
            return options === undefined
                ? await this.rpcGateway.readSessionFile(sessionId, path)
                : await this.rpcGateway.readSessionFile(sessionId, path, options)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd }) =>
                this.rpcGateway.readWorkspaceFile(machineId, { cwd, path, ...options })
            )
        }
    }

    async readGeneratedImage(sessionId: string, imageId: string): Promise<RpcGeneratedImageResponse> {
        return await this.rpcGateway.readGeneratedImage(sessionId, imageId)
    }

    async listDirectory(sessionId: string, path: string): Promise<RpcListDirectoryResponse> {
        try {
            return await this.rpcGateway.listDirectory(sessionId, path)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd }) =>
                this.rpcGateway.listWorkspaceDirectory(machineId, { cwd, path })
            )
        }
    }

    async statFiles(sessionId: string, paths: string[]): Promise<RpcStatFilesResponse> {
        try {
            return await this.rpcGateway.statFiles(sessionId, paths)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd }) =>
                this.rpcGateway.statWorkspaceFiles(machineId, { cwd, paths })
            )
        }
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<RpcUploadFileResponse> {
        return await this.rpcGateway.uploadFile(sessionId, filename, content, mimeType)
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<RpcDeleteUploadResponse> {
        return await this.rpcGateway.deleteUploadFile(sessionId, path)
    }

    async runRipgrep(sessionId: string, args: string[], cwd?: string, fileSearch?: FileSearchOptions): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.runRipgrep(sessionId, args, cwd, fileSearch)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.runWorkspaceRipgrep(machineId, { args, cwd: fallbackCwd, fileSearch })
            )
        }
    }

    async listSlashCommands(sessionId: string, agent: string): Promise<SlashCommandsResponse> {
        return await this.slashCommandsEnumeration.get(
            `${sessionId}|${agent}`,
            () => this.rpcGateway.listSlashCommands(sessionId, agent),
            (result) => result.success === true && Array.isArray(result.commands)
        )
    }

    async listSkills(sessionId: string, flavor?: string): Promise<{
        success: boolean
        skills?: Array<{ name: string; description?: string }>
        error?: string
    }> {
        return await this.skillsEnumeration.get(
            `${sessionId}|${flavor ?? ''}`,
            () => this.rpcGateway.listSkills(sessionId, flavor),
            (result) => result.success === true && Array.isArray(result.skills)
        )
    }

    async listAgyModelsForMachine(
        machineId: string,
        options?: { refresh?: boolean }
    ): Promise<RpcListAgyModelsResponse> {
        return await this.rpcGateway.listAgyModelsForMachine(machineId, options)
    }

    private readonly capabilitiesCache = new Map<string, { response: import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse; fetchedAt: number }>()

    async getSessionCapabilities(
        sessionId: string,
        options?: { refresh?: boolean }
    ): Promise<import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse> {
        const session = this.sessionCache.getSession(sessionId)
        const flavor = session?.metadata?.flavor ?? 'claude'
        const cacheKey = `${sessionId}|${flavor}`
        const cached = this.capabilitiesCache.get(cacheKey)
        if (!options?.refresh && cached && Date.now() - cached.fetchedAt < 30_000) {
            return cached.response
        }

        const hydrateCurrent = (res: import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse) => {
            if (!res.capabilities || !session) return res
            return {
                ...res,
                capabilities: {
                    ...res.capabilities,
                    currentModel: res.capabilities.currentModel ?? session.model ?? null,
                    currentEffort: res.capabilities.currentEffort ?? (flavor === 'codex' ? session.modelReasoningEffort : session.effort) ?? null,
                    currentExecutionMode: res.capabilities.currentExecutionMode
                        ?? (flavor === 'agy' ? session.metadata?.agyExecutionMode : session.collaborationMode)
                        ?? null,
                    sandboxEnabled: res.capabilities.sandboxEnabled ?? session.metadata?.agySandbox ?? false
                }
            }
        }

        if (session?.active) {
            try {
                const res = hydrateCurrent(await this.rpcGateway.getAgentCapabilitiesForSession(sessionId, options))
                if (res.success && res.capabilities) {
                    this.capabilitiesCache.set(cacheKey, { response: res, fetchedAt: Date.now() })
                }
                return res
            } catch (error) {
                if (!(error instanceof RpcTargetMissingError)) {
                    throw error
                }
            }
        }

        const machineId = session?.metadata?.machineId
        if (machineId) {
            try {
                const res = hydrateCurrent(await this.rpcGateway.getAgentCapabilitiesForMachine(machineId, flavor, options))
                if (res.success && res.capabilities) {
                    this.capabilitiesCache.set(cacheKey, { response: res, fetchedAt: Date.now() })
                }
                return res
            } catch (error) {
                if (!(error instanceof RpcTargetMissingError)) {
                    throw error
                }
            }
        }

        const { getPermissionModeOptionsForFlavor, isSteeringSupportedForSession } = await import('@hapi/protocol')
        return {
            success: true,
            capabilities: {
                flavor,
                models: [],
                effortLevels: [],
                executionModes: [],
                permissionModes: getPermissionModeOptionsForFlavor(flavor),
                sandboxSupported: flavor === 'agy',
                supportsSteer: isSteeringSupportedForSession(session?.metadata ?? { flavor }),
                supportsFileMentions: true,
                currentModel: session?.model ?? null,
                currentEffort: (flavor === 'codex' ? session?.modelReasoningEffort : session?.effort) ?? null,
                currentExecutionMode: (flavor === 'agy' ? session?.metadata?.agyExecutionMode : session?.collaborationMode) ?? null,
                sandboxEnabled: session?.metadata?.agySandbox ?? false,
                fetchedAt: Date.now()
            }
        }
    }

    async startCodexDeviceAuthForSession(
        sessionId: string
    ): Promise<import('@hapi/protocol/apiTypes').CodexDeviceAuthResponse> {
        const session = this.sessionCache.getSession(sessionId)
        if (session?.active) {
            try {
                return await this.rpcGateway.startCodexDeviceAuthForSession(sessionId)
            } catch (error) {
                if (!(error instanceof RpcTargetMissingError)) {
                    throw error
                }
            }
        }
        const machineId = session?.metadata?.machineId
        if (machineId) {
            return await this.rpcGateway.startCodexDeviceAuthForMachine(machineId)
        }
        return { success: false, error: 'No online machine available to start Codex device auth' }
    }

    async listPiModelsForMachine(machineId: string): Promise<RpcListPiModelsResponse> {
        return await this.rpcGateway.listPiModelsForMachine(machineId)
    }

    async listClaudeModelsForMachine(machineId: string): Promise<RpcListClaudeModelsResponse> {
        return await this.rpcGateway.listClaudeModelsForMachine(machineId)
    }

    async listCodexModelsForMachine(machineId: string): Promise<RpcListCodexModelsResponse> {
        return await this.rpcGateway.listCodexModelsForMachine(machineId)
    }

    async listOpencodeModelVariantsForMachine(machineId: string, cwd?: string | null): Promise<RpcListOpencodeModelVariantsResponse> {
        return await this.rpcGateway.listOpencodeModelVariantsForMachine(machineId, cwd)
    }

    async listCodexModelsForSession(sessionId: string): Promise<RpcListCodexModelsResponse> {
        return await this.rpcGateway.listCodexModelsForSession(sessionId)
    }

    async listCodexSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]) {
        return await this.rpcGateway.listCodexSessionsForMachine(machineId, cwd, sessionIds)
    }

    async listPiSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListPiSessionsResponse> {
        return await this.rpcGateway.listPiSessionsForMachine(machineId, cwd, sessionIds)
    }

    async listOpencodeSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListOpencodeSessionsResponse> {
        return await this.rpcGateway.listOpencodeSessionsForMachine(machineId, cwd, sessionIds)
    }

    async listLocalAgentSessionsForMachine(
        machineId: string,
        options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }
    ) {
        return await this.rpcGateway.listLocalAgentSessionsForMachine(machineId, options)
    }

    async loadLocalAgentSessionMessagesForMachine(
        machineId: string,
        flavor: LocalAgentSessionFlavor,
        nativeSessionId: string
    ) {
        return await this.rpcGateway.loadLocalAgentSessionMessagesForMachine(machineId, flavor, nativeSessionId)
    }

    private localSessionSyncHost() {
        return {
            store: this.store,
            getMachineByNamespace: (machineId: string, namespace: string) => this.getMachineByNamespace(machineId, namespace),
            getSessionsByNamespace: (namespace: string) => this.getSessionsByNamespace(namespace),
            getSessionByNamespace: (sessionId: string, namespace: string) => this.getSessionByNamespace(sessionId, namespace),
            getOrCreateSession: (tag: string, metadata: unknown, agentState: unknown, namespace: string) =>
                this.getOrCreateSession(tag, metadata, agentState, namespace),
            updateSessionMetadata: (sessionId: string, metadata: Metadata, expectedVersion: number, namespace: string) => {
                const res = this.store.sessions.updateSessionMetadata(sessionId, metadata, expectedVersion, namespace, { touchUpdatedAt: false })
                return res.result === 'success'
            },
            refreshSessionInCache: (sessionId: string) => {
                this.sessionCache.refreshSession(sessionId)
            },
            listLocalAgentSessionsForMachine: (machineId: string, options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }) =>
                this.listLocalAgentSessionsForMachine(machineId, options),
            loadLocalAgentSessionMessagesForMachine: (machineId: string, flavor: LocalAgentSessionFlavor, nativeSessionId: string) =>
                this.loadLocalAgentSessionMessagesForMachine(machineId, flavor, nativeSessionId)
        }
    }

    async syncLocalAgentSessionsForMachine(
        machineId: string,
        namespace: string,
        options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }
    ): Promise<LocalSessionSyncResult> {
        return await this.localSessionSynchronizer.syncMachine(this.localSessionSyncHost(), machineId, namespace, options)
    }

    async hydrateLocalSessionMessagesIfNeeded(sessionId: string, namespace: string): Promise<void> {
        await this.localSessionSynchronizer.hydrateMessagesIfNeeded(this.localSessionSyncHost(), sessionId, namespace)
    }

    async archiveCodexSessionForMachine(machineId: string, sessionId: string): Promise<RpcArchiveCodexSessionResponse> {
        return await this.rpcGateway.archiveCodexSessionForMachine(machineId, sessionId)
    }

    async listCursorModelsForSession(sessionId: string): Promise<RpcListCursorModelsResponse> {
        return await this.rpcGateway.listCursorModelsForSession(sessionId)
    }

    async listCursorModelsForMachine(machineId: string): Promise<RpcListCursorModelsResponse> {
        return await this.rpcGateway.listCursorModelsForMachine(machineId)
    }

    async listOpencodeModelsForSession(sessionId: string): Promise<RpcListOpencodeModelsResponse> {
        return await this.rpcGateway.listOpencodeModelsForSession(sessionId)
    }

    async listOpencodeModelsForCwd(machineId: string, cwd: string): Promise<RpcListOpencodeModelsResponse> {
        return await this.rpcGateway.listOpencodeModelsForCwd(machineId, cwd)
    }

    async listGrokModelsForCwd(machineId: string, cwd: string): Promise<RpcListGrokModelsResponse> {
        return await this.rpcGateway.listGrokModelsForCwd(machineId, cwd)
    }

    async listGrokModelsForSession(sessionId: string): Promise<RpcListGrokModelsResponse> {
        return await this.rpcGateway.listGrokModelsForSession(sessionId)
    }

    async listDshModelsForMachine(machineId: string): Promise<RpcListDshModelsResponse> {
        return await this.rpcGateway.listDshModelsForMachine(machineId)
    }

    async listDshModelsForSession(sessionId: string): Promise<RpcListDshModelsResponse> {
        return await this.rpcGateway.listDshModelsForSession(sessionId)
    }

    async listGrokReasoningEffortOptionsForSession(sessionId: string): Promise<RpcListGrokReasoningEffortOptionsResponse> {
        return await this.rpcGateway.listGrokReasoningEffortOptionsForSession(sessionId)
    }

    async listCopilotModelsForCwd(machineId: string, cwd: string): Promise<RpcListCopilotModelsResponse> {
        return await this.rpcGateway.listCopilotModelsForCwd(machineId, cwd)
    }

    async listCopilotModelsForSession(sessionId: string): Promise<RpcListCopilotModelsResponse> {
        return await this.rpcGateway.listCopilotModelsForSession(sessionId)
    }

    async listKimiModelsForCwd(machineId: string, cwd: string): Promise<RpcListKimiModelsResponse> {
        return await this.rpcGateway.listKimiModelsForCwd(machineId, cwd)
    }

    async listKimiModelsForSession(sessionId: string): Promise<RpcListKimiModelsResponse> {
        return await this.rpcGateway.listKimiModelsForSession(sessionId)
    }

    /** Generic Pi RPC — delegates to rpcGateway.callPiRpc. */
    async callPiRpc<T = unknown>(sessionId: string, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
        return await this.rpcGateway.callPiRpc<T>(sessionId, method, params, timeoutMs)
    }

    async listOpencodeReasoningEffortOptionsForSession(sessionId: string): Promise<RpcListOpencodeReasoningEffortOptionsResponse> {
        return await this.rpcGateway.listOpencodeReasoningEffortOptionsForSession(sessionId)
    }
}

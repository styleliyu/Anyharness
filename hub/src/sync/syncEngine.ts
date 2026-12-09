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
import { LiveStreamBuffer, isNativeFirstFlavor } from './liveStreamBuffer'
import { NativeTranscriptReader, type NativeFullOutputResult, type NativeTranscriptSearchResult } from './nativeTranscriptReader'
import { QueueControlService, QueueControlError, hasControlledQueue } from './queueControlService'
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
    readonly liveStreamBuffer: LiveStreamBuffer
    readonly nativeTranscriptReader: NativeTranscriptReader
    private readonly machineCapabilitiesCatalog = new Map<string, {
        fetchedAt: number
        catalog: Record<string, import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse>
    }>()
    private readonly localSessionSynchronizer = new LocalSessionSynchronizer()
    private readonly localSessionLastSyncAt = new Map<string, number>()
    private readonly eventPublisher: EventPublisher
    private readonly sessionCache: SessionCache
    private readonly machineCache: MachineCache
    private readonly messageService: MessageService
    private readonly queueControlService: QueueControlService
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
        options?: {
            liveStreamBuffer?: LiveStreamBuffer
            nativeTranscriptReader?: NativeTranscriptReader
        }
    ) {
        this.liveStreamBuffer = options?.liveStreamBuffer ?? new LiveStreamBuffer()
        this.nativeTranscriptReader = options?.nativeTranscriptReader ?? new NativeTranscriptReader()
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
        this.rpcGateway = new RpcGateway(io, rpcRegistry, undefined, (staleSessionId, _socketId, reason) => {
            const existing = this.sessionCache.getSession(staleSessionId)
            if (existing?.active) {
                console.warn(`[Hub] Marking stale zombie session inactive: ${staleSessionId} (${reason})`)
                this.handleSessionEnd({ sid: staleSessionId, time: Date.now(), reason: 'error' })
            }
        }, {
            resolveSessionNamespace: (sid) =>
                this.sessionCache.getSession(sid)?.namespace ?? this.store.sessions.getSession(sid)?.namespace ?? null,
            resolveMachineNamespace: (mid) =>
                this.store.machines.getMachine(mid)?.namespace ?? null
        })
        this.queueControlService = new QueueControlService(store, this.rpcGateway, this.messageService,
            sessionId => { this.sessionCache.refreshSession(sessionId) })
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
            archivedForkPending: (sid, ns) => engine.conversationHistoryService.archivedForkPending(sid, ns),
            isOpenCodeClearSource: (s) => engine.conversationHistoryService.isOpenCodeClearSource(s),
            recoverInactiveReservedClear: (s, ns) => engine.conversationHistoryService.recoverInactiveReservedClear(s, ns),
            hydrateLocalSessionMessagesIfNeeded: (sid, ns) => engine.hydrateLocalSessionMessagesIfNeeded(sid, ns),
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
        this.capabilitiesCache.clear()
        this.capabilitiesSwrInFlight.clear()
        this.machineCapabilitiesCatalog.clear()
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

    async getMessagesPageAsync(
        sessionId: string,
        options: {
            limit: number
            before?: { at: number; seq: number } | null
            after?: { at: number; seq: number } | null
            until?: { at: number; seq: number } | null
            epoch?: number | null
        }
    ): Promise<MessagesResponse> {
        const session = this.sessionCache.getSession(sessionId)
        if (!session || !isNativeFirstFlavor(session.metadata?.flavor)) {
            return this.messageService.getMessagesPage(sessionId, options)
        }

        const controlPlanePending = this.store.messages.getUninvokedLocalMessages(sessionId)
        const nativePage = await this.nativeTranscriptReader.getMessagesPage(session, options, {
            liveStreamBuffer: this.liveStreamBuffer,
            controlPlanePending,
            sqliteFallback: () => {
                const legacy = this.messageService.getMessagesPage(sessionId, options)
                return {
                    messages: legacy.messages.map((m, idx) => ({
                        id: m.id,
                        seq: m.seq ?? idx + 1,
                        localId: m.localId ?? null,
                        content: m.content,
                        createdAt: m.createdAt,
                        invokedAt: m.invokedAt ?? null
                    })),
                    hasMore: legacy.page.hasMore,
                    nextBefore: legacy.page.nextBeforeAt !== null && legacy.page.nextBeforeSeq !== null
                        ? { at: legacy.page.nextBeforeAt, seq: legacy.page.nextBeforeSeq }
                        : null,
                    nextAfter: legacy.page.nextAfterAt !== null && legacy.page.nextAfterSeq !== null
                        ? { at: legacy.page.nextAfterAt, seq: legacy.page.nextAfterSeq }
                        : null,
                    epoch: legacy.page.epoch ?? 0,
                    source: 'sqlite-fallback'
                }
            }
        })

        if (!nativePage) {
            return this.messageService.getMessagesPage(sessionId, options)
        }

        const newest = nativePage.messages.at(-1)
        const direction: 'latest' | 'before' | 'after' = options.after ? 'after' : options.before ? 'before' : 'latest'
        return {
            messages: nativePage.messages.map((m) => ({
                id: m.id,
                seq: m.seq,
                localId: m.localId,
                content: m.content,
                createdAt: m.createdAt,
                ...(m.invokedAt !== null && m.invokedAt !== undefined ? { invokedAt: m.invokedAt } : {}),
                ...(m.scheduledAt !== null && m.scheduledAt !== undefined ? { scheduledAt: m.scheduledAt } : {}),
                ...(m.deliveryState === 'indeterminate' ? { deliveryState: 'indeterminate' as const } : {}),
                ...(m.queueHeld ? { queueHeld: m.queueHeld } : {})
            })),
            page: {
                direction,
                limit: options.limit,
                epoch: nativePage.epoch,
                reset: false,
                nextBeforeAt: nativePage.nextBefore?.at ?? null,
                nextBeforeSeq: nativePage.nextBefore?.seq ?? null,
                nextAfterAt: nativePage.nextAfter?.at ?? null,
                nextAfterSeq: nativePage.nextAfter?.seq ?? null,
                snapshotHeadAt: newest?.createdAt ?? null,
                snapshotHeadSeq: newest?.seq ?? null,
                hasMore: nativePage.hasMore
            }
        }
    }

    async searchRecentNativeTranscripts(
        sessions: Session[],
        query: string,
        options?: { budgetMs?: number; maxFiles?: number; maxHits?: number }
    ) {
        return await this.nativeTranscriptReader.searchRecentNativeTranscripts(sessions, query, options)
    }

    async readMessageFullOutput(
        sessionId: string,
        target: { stepIndex?: number; localId?: string }
    ): Promise<NativeFullOutputResult> {
        const session = this.sessionCache.getSession(sessionId)
        if (!session) return { found: false, content: null }
        return await this.nativeTranscriptReader.readAgyFullOutput(session, target)
    }

    async searchNativeTranscripts(
        sessions: Session[],
        query: string,
        options?: { budgetMs?: number; maxFiles?: number; maxHits?: number }
    ): Promise<NativeTranscriptSearchResult> {
        return await this.nativeTranscriptReader.searchRecentNativeTranscripts(sessions, query, options)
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
        // Pre-warm machine capabilities catalog (AGY/Codex/DSH) on first connect so mobile model sheets open in 1-2ms (#13, #37).
        if (!process.env.VITEST && process.env.NODE_ENV !== 'test' && !this.machineCapabilitiesCatalog.has(machine.id)) {
            this.machineCapabilitiesCatalog.set(machine.id, { fetchedAt: 0, catalog: {} })
            const timer = setTimeout(() => {
                void this.getCapabilitiesCatalog(machine.namespace, { machineId: machine.id, refresh: true }).catch(() => {})
            }, 1200)
            timer.unref?.()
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

    async checkAgyDesktopBridge(): Promise<{
        ready: boolean
        port: number
        processRunning: boolean
        reason?: string
    } | null> {
        const bridgeUrl = process.env.HAPI_DESKTOP_BRIDGE_URL?.trim()
        const managerToken = process.env.HAPI_MANAGER_TOKEN?.trim()
        if (!bridgeUrl || !managerToken) return null
        let parsed: URL
        try {
            parsed = new URL(bridgeUrl)
            if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
                return null
            }
        } catch {
            return null
        }
        try {
            const res = await fetch(`${parsed.origin}/internal/agy-bridge/status`, {
                method: 'GET',
                headers: { Authorization: `Bearer ${managerToken}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(700)
            })
            if (!res.ok) return null
            const data = await res.json() as {
                ready?: boolean
                port?: number
                processRunning?: boolean
                message?: string
            }
            return {
                ready: Boolean(data.ready),
                port: typeof data.port === 'number' ? data.port : 9333,
                processRunning: Boolean(data.processRunning),
                reason: typeof data.message === 'string' ? data.message : undefined
            }
        } catch {
            return null
        }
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
    ): Promise<{ sessionId: string; messageId: string; localId: string | null; deduplicated: boolean }> {
        if (this.conversationHistoryService.isActionInFlight(sessionId)) {
            throw new Error('Conversation history action already in progress')
        }
        if (!this.sessionCache.getSession(sessionId)?.thinking) {
            this.automaticTitleSuggestionService.onTurnStarted(sessionId)
        }
        const { actualSessionId, messageId, localId, createdAt: activeTurnStartedAt, deduplicated } = await this.messageService.sendMessage(sessionId, payload, onAccepted)
        // Mirror immediate user messages for native-first sessions into liveStreamBuffer so
        // GET /messages never loses user turns after CLI stamps invokedAt (#35).
        const activeSession = this.sessionCache.getSession(actualSessionId)
        if (!deduplicated && !payload.scheduledAt && isNativeFirstFlavor(activeSession?.metadata?.flavor)) {
            this.liveStreamBuffer.append(actualSessionId, {
                role: 'user',
                content: {
                    type: 'text',
                    text: payload.text,
                    ...(payload.attachments?.length ? { attachments: payload.attachments } : {})
                },
                meta: { sentFrom: payload.sentFrom ?? 'webapp' }
            }, {
                localId: localId ?? messageId,
                createdAt: activeTurnStartedAt
            })
        }
        this.sessionCache.markMessageQueued(actualSessionId, Date.now(), activeTurnStartedAt)
        this.sessionCache.recordSessionActivity(actualSessionId, Date.now())
        return { sessionId: actualSessionId, messageId, localId, deduplicated }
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
        return this.queueControlService.control(sessionId, namespace, request)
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
        // Validate explicit string models against the machine catalog for BOTH active and inactive
        // sessions so bogus IDs (e.g. fake-model-999) always return 400 invalid_model (#38).
        if (typeof config.model === 'string' && config.model.trim()) {
            const flavor = session?.metadata?.flavor
            const machineId = session?.metadata?.machineId
            if (machineId && (flavor === 'agy' || flavor === 'codex' || flavor === 'dsh')) {
                try {
                    const catalog = flavor === 'codex'
                        ? await this.listCodexModelsForMachine(machineId)
                        : flavor === 'agy'
                            ? await this.listAgyModelsForMachine(machineId)
                            : await this.listDshModelsForMachine(machineId)
                    const rawModels: Array<{ id?: string; modelId?: string }> =
                        (catalog as { models?: Array<{ id?: string; modelId?: string }> })?.models
                        ?? (catalog as { availableModels?: Array<{ id?: string; modelId?: string }> })?.availableModels
                        ?? []
                    const metaDshModels = (session?.metadata as { dshAvailableModels?: Array<{ modelId?: string; id?: string }> } | undefined)?.dshAvailableModels ?? []
                    const combined = [...rawModels, ...metaDshModels]
                    if (combined.length > 0) {
                        const allowed = new Set(combined.map((m) => (m.id ?? m.modelId ?? '').trim()).filter(Boolean))
                        if (!allowed.has(config.model.trim())) {
                            throw new Error(`Invalid model '${config.model}' for ${flavor}`)
                        }
                    }
                } catch (err) {
                    if (err instanceof Error && err.message.startsWith('Invalid model ')) {
                        throw err
                    }
                    // Ignore transient catalog lookup errors when machine is offline
                }
            }
        }
        if (!session?.active) {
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
    private readonly capabilitiesSwrInFlight = new Map<string, Promise<void>>()

    private setCapabilitiesCache(key: string, response: import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse): void {
        if (this.capabilitiesCache.has(key)) {
            this.capabilitiesCache.delete(key)
        }
        this.capabilitiesCache.set(key, { response, fetchedAt: Date.now() })
        while (this.capabilitiesCache.size > 256) {
            const oldest = this.capabilitiesCache.keys().next().value
            if (oldest === undefined) break
            this.capabilitiesCache.delete(oldest)
        }
    }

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
                    this.setCapabilitiesCache(cacheKey, res)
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
            // Serve warm machine-level catalog snapshot in 1ms (SWR) instead of blocking 3.4s on live CLI probe (#13, #37).
            const existingSlot = this.machineCapabilitiesCatalog.get(machineId)
            const cachedFlavor = existingSlot?.catalog[flavor]
            if (!options?.refresh && cachedFlavor?.success && cachedFlavor.capabilities) {
                if (existingSlot && Date.now() - existingSlot.fetchedAt > 60_000) {
                    const swrKey = `${machineId}|${flavor}`
                    if (!this.capabilitiesSwrInFlight.has(swrKey)) {
                        const refreshPromise = this.rpcGateway.getAgentCapabilitiesForMachine(machineId, flavor, { refresh: true })
                            .then((fresh) => {
                                if (fresh.success && fresh.capabilities) {
                                    const slot = this.machineCapabilitiesCatalog.get(machineId) ?? { fetchedAt: Date.now(), catalog: {} }
                                    slot.catalog[flavor] = fresh
                                    slot.fetchedAt = Date.now()
                                    this.machineCapabilitiesCatalog.set(machineId, slot)
                                }
                            })
                            .catch(() => {})
                            .finally(() => {
                                this.capabilitiesSwrInFlight.delete(swrKey)
                            })
                        this.capabilitiesSwrInFlight.set(swrKey, refreshPromise)
                    }
                }
                const hydrated = hydrateCurrent(cachedFlavor)
                this.setCapabilitiesCache(cacheKey, hydrated)
                return hydrated
            }
            try {
                const res = hydrateCurrent(await this.rpcGateway.getAgentCapabilitiesForMachine(machineId, flavor, options))
                if (res.success && res.capabilities) {
                    this.setCapabilitiesCache(cacheKey, res)
                    // Refresh machine-level catalog slot so dormant sessions reuse it immediately.
                    const slot = this.machineCapabilitiesCatalog.get(machineId) ?? { fetchedAt: Date.now(), catalog: {} }
                    slot.catalog[flavor] = res
                    slot.fetchedAt = Date.now()
                    this.machineCapabilitiesCatalog.set(machineId, slot)
                }
                return res
            } catch (error) {
                if (!(error instanceof RpcTargetMissingError)) {
                    throw error
                }
            }
        }

        // Dormant / offline machine fallback: serve the most recent machine-level capabilities catalog snapshot.
        const catalogFallback = await this.getCapabilitiesCatalog(session?.namespace ?? 'default', { refresh: false })
        const cachedFlavor = catalogFallback.agents[flavor]
        if (cachedFlavor?.success && cachedFlavor.capabilities) {
            return hydrateCurrent(cachedFlavor)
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

    /**
     * Machine-level real-time capabilities catalog for primary agents (`agy`, `codex`, `dsh`)
     * with 5-minute TTL cache (v0.11.0 FR-1.3). Guarantees frame-0 real model & effort options
     * for new, dormant, imported, and active windows alike.
     */
    async getCapabilitiesCatalog(
        namespace: string,
        options?: { machineId?: string; refresh?: boolean }
    ): Promise<{
        machineId: string | null
        fetchedAt: number
        agents: Record<string, import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse>
    }> {
        const CATALOG_TTL_MS = 5 * 60_000
        const PRIMARY_FLAVORS = ['agy', 'codex', 'dsh'] as const
        const machines = this.getMachinesByNamespace(namespace)
        const targetMachine = options?.machineId
            ? machines.find(m => m.id === options.machineId) ?? null
            : machines.find(m => m.active) ?? machines[0] ?? null

        if (!targetMachine) {
            return { machineId: null, fetchedAt: Date.now(), agents: {} }
        }

        const existing = this.machineCapabilitiesCatalog.get(targetMachine.id)
        if (
            !options?.refresh
            && existing
            && (Date.now() - existing.fetchedAt) < CATALOG_TTL_MS
            && PRIMARY_FLAVORS.every(f => Boolean(existing.catalog[f]?.capabilities))
        ) {
            return {
                machineId: targetMachine.id,
                fetchedAt: existing.fetchedAt,
                agents: { ...existing.catalog }
            }
        }

        const agents: Record<string, import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse> = {
            ...(existing?.catalog ?? {})
        }

        if (targetMachine.active) {
            await Promise.all(PRIMARY_FLAVORS.map(async (flavor) => {
                try {
                    const res = await this.rpcGateway.getAgentCapabilitiesForMachine(targetMachine.id, flavor, { refresh: options?.refresh })
                    if (res.success && res.capabilities) {
                        agents[flavor] = res
                    }
                } catch {
                    // Keep last-good cached snapshot if probe fails
                }
            }))
        }

        const fetchedAt = Date.now()
        this.machineCapabilitiesCatalog.set(targetMachine.id, { fetchedAt, catalog: agents })
        return { machineId: targetMachine.id, fetchedAt, agents }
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

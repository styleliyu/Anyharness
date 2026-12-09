import { randomUUID } from 'node:crypto'
import {
    isKnownFlavor,
    isLiveLifecycleState,
    type LocalResumeTarget,
    type PermissionMode,
    type ResumableSession,
    type SessionEndReason
} from '@hapi/protocol'
import type { AgentFlavor, Session } from '@hapi/protocol/types'
import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { Store } from '../store'
import { isMachineSpawnPreallocatedStub } from '../store/sessions'
import { ArchiveCleanupError } from './archiveCleanupError'
import type { Machine } from './machineCache'
import type { MessageService } from './messageService'
import type { QueueControlService } from './queueControlService'
import { RpcGateway, RpcTargetMissingError, RunnerStopRpcError } from './rpcGateway'
import type { SessionCache } from './sessionCache'

type PtyResumeAttempt = NonNullable<NonNullable<Session['metadata']>['ptyResumeAttempt']>
type ArchiveSnapshot = NonNullable<PtyResumeAttempt['archiveSnapshot']>

export type ResumeSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'resume_unavailable' | 'resume_failed'; rollbackSafe?: boolean }

export type ReopenSessionResult =
    | { type: 'success'; sessionId: string; resumed: boolean }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'resume_unavailable' | 'resume_failed' | 'metadata_conflict' }
    | { type: 'incomplete'; message: string; missing: [string, ...string[]] }

export type LocalResumeTargetResult =
    | { type: 'success'; target: LocalResumeTarget }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'resume_unavailable' }

export type LocalHandoffResult =
    | { type: 'success' }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'already_local' | 'handoff_failed' | 'control_mode_not_applicable' }

export interface SessionLifecycleHost {
    readonly store: Store
    readonly sessionCache: SessionCache
    readonly rpcGateway: RpcGateway
    readonly messageService: MessageService
    readonly queueControlService: QueueControlService
    readonly sessionReadyIds: Set<string>
    readonly historyActionsInFlight: Set<string>
    getSessionsByNamespace: (namespace: string) => Session[]
    getSessionByNamespace: (sessionId: string, namespace: string) => Session | undefined
    resolveOnlineMachineForSession: (
        session: Session,
        namespace: string,
        opts?: { strictMachineId?: boolean }
    ) => Machine | null
    archivedForkPending: (sessionId: string, namespace?: string) => boolean
    hydrateLocalSessionMessagesIfNeeded: (sessionId: string, namespace: string) => Promise<void>
    emitCliSessionMetadataUpdate: (sessionId: string) => void
    releaseSessionEnumerations: (sessionId: string) => void
    handleSessionEnd: (payload: { sid: string; time: number; reason?: SessionEndReason }) => void
    triggerDedupIfNeeded: (sessionId: string) => void
    waitForSessionActive: (sessionId: string, timeoutMs?: number) => Promise<boolean>
    waitForSessionReady: (sessionId: string, timeoutMs?: number) => Promise<'ready' | 'ended' | 'timeout'>
    waitForSessionInactive: (sessionId: string, timeoutMs?: number) => Promise<boolean>
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function normalizeUserMessageText(value: string): string | undefined {
    const text = value.trim().replace(/\s+/g, ' ')
    return text.length > 0 ? text : undefined
}

function extractUserMessageText(content: unknown): string | undefined {
    if (typeof content === 'string') return normalizeUserMessageText(content)
    if (Array.isArray(content)) {
        const parts = content
            .map((block) => {
                const record = asRecord(block)
                return record?.type === 'text' && typeof record.text === 'string' ? record.text : null
            })
            .filter((text): text is string => text !== null)
        return normalizeUserMessageText(parts.join(' '))
    }
    const record = asRecord(content)
    return record?.type === 'text' && typeof record.text === 'string'
        ? normalizeUserMessageText(record.text)
        : undefined
}

function extractClaudeUserMessageTextFromAgentOutput(content: unknown): string | undefined {
    const record = asRecord(content)
    if (record?.type !== 'output') return undefined
    const data = asRecord(record.data)
    if (data?.type !== 'user') return undefined
    const message = asRecord(data.message)
    if (message?.role !== 'user') return undefined
    return extractUserMessageText(message.content)
}

function normalizeAgentSessionId(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
        ? trimmed
        : null
}

function isCodexContextResetMessage(value: unknown): boolean {
    const message = asRecord(value)
    const content = asRecord(message?.content)
    const event = asRecord(content?.data)
    return message?.role === 'agent'
        && content?.type === 'event'
        && event?.type === 'message'
        && event.message === 'Context was reset'
}

function extractCodexParentThreadId(value: unknown): string | null {
    const message = asRecord(value)
    const content = asRecord(message?.content)
    const event = asRecord(content?.data)
    if (message?.role !== 'agent' || content?.type !== 'codex' || !event) return null

    const scope = asRecord(event.scope)
    const roles = [event.scope_role, event.scopeRole, scope?.role].filter((role) => role !== undefined)
    if (roles.length === 0 || roles.some((role) => role !== 'parent')) return null

    const threadIds: string[] = []
    for (const threadId of [event.thread_id, event.threadId, scope?.thread_id, scope?.threadId]) {
        if (threadId === undefined) continue
        const normalized = normalizeAgentSessionId(threadId)
        if (!normalized) return null
        threadIds.push(normalized)
    }
    const uniqueThreadIds = [...new Set(threadIds)]
    return uniqueThreadIds.length === 1 ? uniqueThreadIds[0] : null
}

function extractClaudeSessionId(value: unknown): string | null {
    if (!value || typeof value !== 'object') return null
    const obj = value as Record<string, unknown>
    const direct = normalizeAgentSessionId(obj.session_id) ?? normalizeAgentSessionId(obj.sessionId)
    if (direct) return direct

    if (obj.content && typeof obj.content === 'object') {
        const found = extractClaudeSessionId(obj.content)
        if (found) return found
    }
    if (obj.data && typeof obj.data === 'object') {
        const found = extractClaudeSessionId(obj.data)
        if (found) return found
    }
    return null
}

function restoreArchiveSnapshotFields(next: NonNullable<Session['metadata']>, snapshot?: ArchiveSnapshot): void {
    if (!snapshot) return
    if (snapshot.lifecycleState === undefined) delete next.lifecycleState
    else next.lifecycleState = snapshot.lifecycleState
    if (snapshot.lifecycleStateSince === undefined) delete next.lifecycleStateSince
    else next.lifecycleStateSince = snapshot.lifecycleStateSince
    if (snapshot.archivedBy === undefined) delete next.archivedBy
    else next.archivedBy = snapshot.archivedBy
    if (snapshot.archiveReason === undefined) delete next.archiveReason
    else next.archiveReason = snapshot.archiveReason
}

function buildArchiveSnapshot(metadata: NonNullable<Session['metadata']>): ArchiveSnapshot {
    return {
        lifecycleState: metadata.lifecycleState,
        lifecycleStateSince: metadata.lifecycleStateSince,
        archivedBy: metadata.archivedBy,
        archiveReason: metadata.archiveReason
    }
}

export function resolveSessionFlavor(session: Session): AgentFlavor {
    const flavor = session.metadata?.flavor
    return isKnownFlavor(flavor) ? flavor : 'codex'
}

export function hasSameAgentSessionIds(
    prev: Session['metadata'] | null,
    next: NonNullable<Session['metadata']>
): boolean {
    return (prev?.codexSessionId ?? null) === (next.codexSessionId ?? null)
        && (prev?.agySessionId ?? null) === (next.agySessionId ?? null)
        && (prev?.dshSessionId ?? null) === (next.dshSessionId ?? null)
}

export class SessionLifecycleService {
    private readonly archiveRequests = new Map<string, Promise<void>>()
    private readonly resumeTails = new Map<string, Promise<ResumeSessionResult>>()
    private readonly reopenTails = new Map<string, Promise<ReopenSessionResult>>()
    private readonly ptyResumeInFlightIds = new Set<string>()
    private readonly ptyResumeQuarantinedIds = new Set<string>()

    constructor(private readonly host: SessionLifecycleHost) {}

    onSessionReady(sessionId: string, session: Session | undefined): void {
        if (session?.active && session.metadata?.codexResumePending
            && session.metadata.codexResumePending.nativeSessionId === session.metadata.codexSessionId) {
            this.writeCodexResumePending(session.id, session.namespace, undefined)
        }
    }

    onSessionEndedCleanup(
        sessionId: string,
        before: Session | undefined,
        restorePtyArchive: boolean,
        ownsPtyAttempt: boolean
    ): void {
        if (ownsPtyAttempt && before) {
            void this.writePtyResumeAttempt(sessionId, before.namespace, null, restorePtyArchive).catch(() => {})
        }
    }

    canRunCursorDedup(_session: Session): boolean {
        return true
    }

    isPtySession(sessionId: string, namespace: string): boolean {
        const session = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
        return (session?.agentState as { startingMode?: string } | null)?.startingMode === 'pty'
    }

    // ---------------------------------------------------------------- archive

    async archiveSession(sessionId: string): Promise<void> {
        const existing = this.archiveRequests.get(sessionId)
        if (existing) return existing
        const operation = this.archiveSessionOnce(sessionId)
        this.archiveRequests.set(sessionId, operation)
        try {
            await operation
        } finally {
            if (this.archiveRequests.get(sessionId) === operation) {
                this.archiveRequests.delete(sessionId)
            }
        }
    }

    private async archiveSessionOnce(sessionId: string): Promise<void> {
        if (this.host.historyActionsInFlight.has(sessionId) || this.host.archivedForkPending(sessionId)) {
            throw new Error('Archived fork is in progress; retry the fork to reconcile it before archiving')
        }
        this.host.historyActionsInFlight.add(sessionId)
        try {
            await this.archiveSessionUnlocked(sessionId)
        } finally {
            this.host.historyActionsInFlight.delete(sessionId)
        }
    }

    private async archiveSessionUnlocked(sessionId: string): Promise<void> {
        const deadline = performance.now() + 90_000
        const stopRunner = async (machineId: string, id: string, processStartMarker?: string) => {
            const timeoutMs = Math.ceil(deadline - performance.now())
            if (timeoutMs <= 0) throw new ArchiveCleanupError('timeout')
            try {
                return await this.host.rpcGateway.stopRunnerSession(machineId, id, {
                    timeoutMs,
                    ...(processStartMarker ? { processStartMarker } : {})
                })
            } catch (error) {
                throw new ArchiveCleanupError(
                    error instanceof RunnerStopRpcError && error.timedOut ? 'timeout' : 'unavailable',
                    error
                )
            }
        }

        let cliUnreachable = false
        let killPid: number | undefined
        let killProcessStartMarker: string | undefined
        try {
            const killResult = (await this.host.rpcGateway.killSession(sessionId)) ?? {}
            killPid = killResult.pid
            killProcessStartMarker = killResult.processStartMarker
        } catch (error) {
            if (error instanceof RpcTargetMissingError) cliUnreachable = true
            else throw error
        }

        const sessionMeta = this.host.sessionCache.getSession(sessionId)?.metadata
        const machineId = sessionMeta?.codexResumePending?.machineId ?? sessionMeta?.machineId
        const runnerSpawned = Boolean(sessionMeta?.codexResumePending)
            || sessionMeta?.startedBy === 'runner'
            || sessionMeta?.startedFromRunner === true

        if (machineId && runnerSpawned) {
            await this.confirmRunnerSessionStopped(sessionId, machineId, sessionMeta, killPid, killProcessStartMarker, stopRunner)
        } else if (machineId) {
            try {
                await this.host.rpcGateway.stopRunnerSession(machineId, sessionId)
            } catch {
                // Best-effort for terminal / non-runner sessions.
            }
        }

        const lifecycleState = this.host.sessionCache.getSession(sessionId)?.metadata?.lifecycleState
        if (lifecycleState !== 'archived') {
            this.host.sessionCache.markSessionArchivedFromHub(
                sessionId,
                cliUnreachable
                    ? 'Archived from hub (CLI unreachable)'
                    : 'Archived from hub (CLI stopped before archive metadata)'
            )
            this.host.emitCliSessionMetadataUpdate(sessionId)
        }
        this.host.releaseSessionEnumerations(sessionId)
        this.host.handleSessionEnd({ sid: sessionId, time: Date.now() })
        const archivedSession = this.host.sessionCache.getSession(sessionId)
        if (archivedSession?.metadata?.codexResumePending) {
            this.writeCodexResumePending(sessionId, archivedSession.namespace, undefined)
        }
    }

    private async confirmRunnerSessionStopped(
        sessionId: string,
        machineId: string,
        sessionMeta: Session['metadata'] | undefined,
        killPid: number | undefined,
        killProcessStartMarker: string | undefined,
        stopRunner: (machineId: string, id: string, marker?: string) => Promise<'stopped' | 'already_gone' | 'still_alive' | 'unknown'>
    ): Promise<void> {
        let status = await stopRunner(machineId, sessionId)
        const killPidConfirmable = typeof killPid === 'number' && killPid > 0
            && typeof killProcessStartMarker === 'string' && killProcessStartMarker.length > 0

        if (status === 'unknown' && killPidConfirmable) {
            status = await stopRunner(machineId, `PID-${killPid}`, killProcessStartMarker)
        }
        if (status === 'unknown' && !killPidConfirmable && typeof sessionMeta?.hostPid === 'number' && sessionMeta.hostPid > 0) {
            status = await stopRunner(machineId, `PID-${sessionMeta.hostPid}`)
        }
        if (status === 'unknown') {
            const stored = this.host.store.sessions.getSession(sessionId)
            if (stored && isMachineSpawnPreallocatedStub(stored) && !sessionMeta?.codexResumePending
                && !(typeof sessionMeta?.hostPid === 'number' && sessionMeta.hostPid > 0)) {
                status = 'already_gone'
            }
        }
        if (status === 'still_alive' || status === 'unknown') {
            throw new ArchiveCleanupError('unconfirmed')
        }
    }

    // --------------------------------------------------- local resume targets

    private resolveAgentResumeId(session: Session, namespace: string): string | null {
        const metadata = session.metadata
        if (!metadata) return null

        const flavor = resolveSessionFlavor(session)
        switch (flavor) {
            case 'codex': return metadata.codexSessionId ?? this.recoverCodexSessionIdFromMessages(session.id, namespace)
            case 'agy': return metadata.agySessionId ?? null
            case 'dsh': return metadata.dshSessionId ?? null
        }
    }

    resolveLocalResumeTarget(sessionId: string, namespace: string): LocalResumeTargetResult {
        const access = this.host.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }
        if (this.host.archivedForkPending(access.sessionId, namespace)) {
            return { type: 'error', message: 'Archived fork is pending; retry that fork before resuming', code: 'resume_unavailable' }
        }
        const session = access.session
        const metadata = session.metadata
        if (!metadata || typeof metadata.path !== 'string' || metadata.path.length === 0) {
            return { type: 'error', message: 'Session metadata missing path', code: 'resume_unavailable' }
        }
        const agentSessionId = this.resolveAgentResumeId(session, namespace)
        if (!agentSessionId) {
            return {
                type: 'error',
                message: 'Resume session ID unavailable. Start a new session in this directory, or retry after the agent has initialized.',
                code: 'resume_unavailable'
            }
        }
        return {
            type: 'success',
            target: {
                sessionId: access.sessionId,
                flavor: resolveSessionFlavor(session),
                directory: metadata.path,
                machineId: metadata.machineId,
                host: metadata.host,
                active: session.active,
                thinking: session.thinking,
                controlledByUser: session.agentState?.controlledByUser === true,
                agentSessionId,
                model: session.model ?? null,
                effort: session.effort ?? null,
                modelReasoningEffort: session.modelReasoningEffort ?? null,
                permissionMode: session.permissionMode,
                collaborationMode: session.collaborationMode
            }
        }
    }

    listLocalResumableSessions(namespace: string, opts?: { machineId?: string }): ResumableSession[] {
        return this.host.getSessionsByNamespace(namespace)
            .map((session) => this.resolveLocalResumeTarget(session.id, namespace))
            .filter((result): result is { type: 'success'; target: LocalResumeTarget } => result.type === 'success')
            .map(({ target }) => {
                const session = this.host.getSessionByNamespace(target.sessionId, namespace)
                return {
                    ...target,
                    updatedAt: session?.updatedAt ?? 0,
                    name: session?.metadata?.name,
                    summary: session?.metadata?.summary?.text,
                    firstUserMessage: this.resolveFirstUserMessage(target.sessionId)
                }
            })
            .filter((session) => !opts?.machineId || session.machineId === opts.machineId)
            .sort((a, b) => b.updatedAt - a.updatedAt)
    }

    private resolveFirstUserMessage(sessionId: string): string | undefined {
        for (const message of this.host.store.messages.getFirstMessages(sessionId, 50)) {
            const roleWrapped = unwrapRoleWrappedRecordEnvelope(message.content)
            const text = roleWrapped?.role === 'user'
                ? extractUserMessageText(roleWrapped.content)
                : roleWrapped?.role === 'agent'
                    ? extractClaudeUserMessageTextFromAgentOutput(roleWrapped.content)
                    : undefined
            if (text) return text
        }
        return undefined
    }

    private canFreshSpawnNeverStartedSession(session: Session, sessionId: string, namespace: string): boolean {
        const metadata = session.metadata
        if (!metadata || typeof metadata.path !== 'string' || metadata.path.length === 0) return false
        if (this.resolveAgentResumeId(session, namespace)) return false
        return this.host.store.messages.getFirstMessages(sessionId, 1).length === 0
    }

    // --------------------------------------------------- resume / reopen / handoff

    async resumeSession(sessionId: string, namespace: string, opts?: { permissionMode?: PermissionMode }): Promise<ResumeSessionResult> {
        if (this.host.archivedForkPending(sessionId, namespace)) {
            return { type: 'error', message: 'Archived fork is in progress; retry the fork before reopening', code: 'resume_failed' }
        }
        const resumeKey = `${namespace}:${sessionId}`
        const isPty = this.isPtySession(sessionId, namespace)
        if (!isPty) {
            const existing = this.resumeTails.get(resumeKey)
            if (existing) return await existing
        }
        if (this.host.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Archived fork is in progress; retry the fork before reopening', code: 'resume_failed' }
        }

        this.host.historyActionsInFlight.add(sessionId)
        const promise = (async () => {
            try {
                return await this.resumeSessionUnlocked(sessionId, namespace, opts)
            } finally {
                this.host.historyActionsInFlight.delete(sessionId)
                this.resumeTails.delete(resumeKey)
            }
        })()
        if (!isPty) this.resumeTails.set(resumeKey, promise)
        return await promise
    }

    private async resumeSessionUnlocked(sessionId: string, namespace: string, opts?: { permissionMode?: PermissionMode }): Promise<ResumeSessionResult> {
        const access = this.host.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        let initialSession = access.session
        if (initialSession.metadata?.codexResumePending) {
            if (!await this.reconcileCodexResume(initialSession)) {
                return { type: 'error', message: 'Codex resume startup is still unconfirmed', code: 'resume_failed', rollbackSafe: false }
            }
            initialSession = this.host.sessionCache.getSessionByNamespace(sessionId, namespace) ?? initialSession
        }

        const initialPtyMode = (initialSession.agentState as { startingMode?: 'local' | 'remote' | 'pty' } | null)?.startingMode === 'pty'
        if (initialPtyMode && this.ptyResumeInFlightIds.has(access.sessionId)) {
            return { type: 'error', message: 'PTY resume is already in progress', code: 'resume_failed' }
        }
        if (initialPtyMode && this.ptyResumeQuarantinedIds.has(access.sessionId) && !initialSession.metadata?.ptyResumeAttempt) {
            return { type: 'error', message: 'PTY resume cleanup is incomplete', code: 'resume_failed', rollbackSafe: false }
        }
        if (initialSession.metadata?.ptyResumeAttempt) {
            if (!await this.reconcilePersistedPtyResumeAttempt(initialSession)) {
                return { type: 'error', message: 'PTY resume timed out and the child is still active', code: 'resume_failed', rollbackSafe: false }
            }
            this.ptyResumeQuarantinedIds.delete(access.sessionId)
            initialSession = this.host.sessionCache.getSessionByNamespace(access.sessionId, namespace) ?? initialSession
        }
        if (initialSession.active) {
            return { type: 'success', sessionId: access.sessionId }
        }

        await this.host.hydrateLocalSessionMessagesIfNeeded(access.sessionId, namespace)
        const session = initialSession

        const targetResult = this.resolveLocalResumeTarget(access.sessionId, namespace)
        let flavor: AgentFlavor
        let resumeToken: string | undefined
        let directory: string
        if (targetResult.type === 'success') {
            flavor = targetResult.target.flavor
            resumeToken = targetResult.target.agentSessionId
            directory = targetResult.target.directory
        } else if (targetResult.code === 'resume_unavailable' && this.canFreshSpawnNeverStartedSession(session, access.sessionId, namespace)) {
            flavor = resolveSessionFlavor(session)
            resumeToken = undefined
            directory = session.metadata!.path
        } else {
            return targetResult
        }

        const metadata = session.metadata!
        const targetMachine = this.host.resolveOnlineMachineForSession(session, namespace, {
            strictMachineId: flavor === 'dsh' && resumeToken !== undefined
        })
        if (!targetMachine) return { type: 'error', message: 'No machine online', code: 'no_machine_online' }

        const metadataPermissionMode = session.metadata?.preferredPermissionMode
        const preferredPermissionMode = metadataPermissionMode === 'yolo' && opts?.permissionMode === 'default'
            ? metadataPermissionMode
            : opts?.permissionMode ?? session.permissionMode ?? metadataPermissionMode
        const resumedStartingMode = (session.agentState as { startingMode?: 'local' | 'remote' | 'pty' } | null)?.startingMode === 'pty'
            ? 'pty'
            : undefined

        if (resumedStartingMode === 'pty') {
            if (this.ptyResumeInFlightIds.has(access.sessionId)) {
                return { type: 'error', message: 'PTY resume is already in progress', code: 'resume_failed' }
            }
            this.ptyResumeInFlightIds.add(access.sessionId)
            try {
                await this.writePtyResumeAttempt(access.sessionId, namespace, {
                    state: 'resuming',
                    machineId: targetMachine.id,
                    startedAt: Date.now(),
                    archiveSnapshot: buildArchiveSnapshot(metadata)
                })
            } catch {
                this.ptyResumeInFlightIds.delete(access.sessionId)
                return { type: 'error', message: 'Failed to record PTY resume attempt', code: 'resume_failed' }
            }
            this.host.sessionReadyIds.delete(access.sessionId)
        }

        let ptyResumeSucceeded = false
        try {
            const liveBeforeSpawn = this.host.sessionCache.getSessionByNamespace(access.sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(access.sessionId)
            if (liveBeforeSpawn?.metadata?.lifecycleState === 'archived') {
                try {
                    await this.host.sessionCache.clearSessionArchiveMetadata(access.sessionId)
                } catch (error) {
                    return { type: 'error', message: error instanceof Error ? error.message : 'Failed to clear archive metadata', code: 'resume_failed' }
                }
            }

            if (flavor === 'codex' && resumeToken) {
                this.host.sessionReadyIds.delete(access.sessionId)
                this.writeCodexResumePending(access.sessionId, namespace, { machineId: targetMachine.id, nativeSessionId: resumeToken })
            }

            const spawnResult = await this.host.rpcGateway.spawnSession(
                targetMachine.id, directory, flavor,
                session.model ?? undefined, session.modelReasoningEffort ?? undefined,
                undefined, undefined, undefined, resumeToken,
                session.effort ?? undefined, preferredPermissionMode,
                session.serviceTier ?? undefined, access.sessionId,
                session.collaborationMode ?? undefined,
                resumedStartingMode
            )

            if (spawnResult.type !== 'success') {
                return await this.handleResumeSpawnFailure(
                    access.sessionId, namespace, flavor, resumeToken, spawnResult
                )
            }

            const becameActive = await this.host.waitForSessionActive(spawnResult.sessionId)
            if (!becameActive) {
                return await this.handleResumeNotActive(access.sessionId, namespace, resumedStartingMode)
            }

            if (resumedStartingMode === 'pty') {
                const readyFailure = await this.awaitResumeReadyBarrier(
                    access.sessionId, spawnResult.sessionId, namespace, targetMachine.id, resumedStartingMode
                )
                if (readyFailure) return readyFailure
            }

            if (spawnResult.sessionId !== access.sessionId) {
                const oldSession = this.host.sessionCache.getSessionByNamespace(access.sessionId, namespace)
                if (oldSession) {
                    try {
                        await this.host.sessionCache.mergeSessions(access.sessionId, spawnResult.sessionId, namespace)
                    } catch (error) {
                        return { type: 'error', message: error instanceof Error ? error.message : 'Failed to merge resumed session', code: 'resume_failed' }
                    }
                }
            }

            this.host.sessionCache.markSessionActive(spawnResult.sessionId)
            if (resumedStartingMode === 'pty') {
                try {
                    await this.writePtyResumeAttempt(access.sessionId, namespace, null)
                    this.ptyResumeQuarantinedIds.delete(access.sessionId)
                    ptyResumeSucceeded = true
                } catch {
                    this.ptyResumeQuarantinedIds.add(access.sessionId)
                    return { type: 'error', message: 'PTY resumed but cleanup metadata could not be cleared', code: 'resume_failed', rollbackSafe: false }
                }
            }
            return { type: 'success', sessionId: spawnResult.sessionId }
        } finally {
            await this.cleanupResumeAttemptsAfterExit(
                access.sessionId, namespace, resumedStartingMode, ptyResumeSucceeded
            )
        }
    }

    private async handleResumeSpawnFailure(
        sessionId: string,
        namespace: string,
        flavor: AgentFlavor,
        resumeToken: string | undefined,
        spawnResult: { type: 'error'; message: string; childStarted?: boolean }
    ): Promise<ResumeSessionResult> {
        if (flavor === 'codex' && resumeToken) {
            if (spawnResult.childStarted === false) this.writeCodexResumePending(sessionId, namespace, undefined)
            else return { type: 'error', message: spawnResult.message, code: 'resume_failed', rollbackSafe: false }
        }
        return { type: 'error', message: spawnResult.message, code: 'resume_failed' }
    }

    private async handleResumeNotActive(
        sessionId: string,
        namespace: string,
        resumedStartingMode: 'pty' | undefined
    ): Promise<ResumeSessionResult> {
        if (resumedStartingMode === 'pty') {
            const current = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
            const stopped = current ? await this.reconcilePersistedPtyResumeAttempt(current) : false
            if (!stopped) {
                this.ptyResumeQuarantinedIds.add(sessionId)
                return { type: 'error', message: 'PTY resume failed and the child is still active', code: 'resume_failed', rollbackSafe: false }
            }
        }
        return { type: 'error', message: 'Session failed to become active', code: 'resume_failed' }
    }

    private async awaitResumeReadyBarrier(
        sessionId: string,
        spawnedSessionId: string,
        namespace: string,
        machineId: string,
        resumedStartingMode: 'pty' | undefined
    ): Promise<ResumeSessionResult | null> {
        const readyResult = await this.host.waitForSessionReady(spawnedSessionId)
        if (readyResult === 'ready') return null

        if (resumedStartingMode === 'pty' && readyResult === 'timeout') {
            const stopFailure = await this.stopTimedOutPtyChild(sessionId, spawnedSessionId, namespace, machineId)
            if (stopFailure) return stopFailure
        }
        if (resumedStartingMode === 'pty') {
            try {
                await this.writePtyResumeAttempt(sessionId, namespace, null, true)
            } catch {
                this.ptyResumeQuarantinedIds.add(sessionId)
                return { type: 'error', message: 'PTY resume failed and cleanup metadata could not be cleared', code: 'resume_failed', rollbackSafe: false }
            }
        }

        const message = readyResult === 'ended'
            ? 'Session ended before the agent PTY became ready'
            : 'Session failed to become ready'
        return { type: 'error', message, code: 'resume_failed' }
    }

    private async stopTimedOutPtyChild(
        sessionId: string,
        spawnedSessionId: string,
        namespace: string,
        machineId: string
    ): Promise<ResumeSessionResult | null> {
        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
        try {
            status = await this.host.rpcGateway.stopRunnerSession(machineId, spawnedSessionId)
        } catch {
            status = 'still_alive'
        }
        let inactive = false
        if (status === 'already_gone') {
            const current = this.host.sessionCache.getSession(spawnedSessionId)
            if (current?.active) this.host.handleSessionEnd({ sid: spawnedSessionId, time: Date.now(), reason: 'error' })
            inactive = true
        } else if (status === 'stopped') {
            inactive = await this.host.waitForSessionInactive(spawnedSessionId)
        }
        if (inactive) return null

        this.ptyResumeQuarantinedIds.add(sessionId)
        try {
            const existingAttempt = this.host.sessionCache.getSession(sessionId)?.metadata?.ptyResumeAttempt
            await this.writePtyResumeAttempt(sessionId, namespace, {
                ...existingAttempt,
                state: 'quarantined',
                machineId,
                startedAt: Date.now()
            })
        } catch {
            // Keep durable pre-spawn resuming marker as restart-safe source of truth.
        }
        return { type: 'error', message: 'PTY resume timed out and the child is still active', code: 'resume_failed', rollbackSafe: false }
    }

    private async cleanupResumeAttemptsAfterExit(
        sessionId: string,
        namespace: string,
        resumedStartingMode: 'pty' | undefined,
        ptyResumeSucceeded: boolean
    ): Promise<void> {
        if (resumedStartingMode === 'pty') {
            this.ptyResumeInFlightIds.delete(sessionId)
            if (!ptyResumeSucceeded && !this.ptyResumeQuarantinedIds.has(sessionId)
                && this.host.sessionCache.getSession(sessionId)?.metadata?.ptyResumeAttempt?.state === 'resuming') {
                await this.writePtyResumeAttempt(sessionId, namespace, null, true).catch(() => {})
            }
        }
    }

    async reopenSession(sessionId: string, namespace: string): Promise<ReopenSessionResult> {
        if (this.host.archivedForkPending(sessionId, namespace)) {
            return { type: 'error', message: 'Archived fork is in progress; retry the fork before reopening', code: 'resume_failed' }
        }
        const isPty = this.isPtySession(sessionId, namespace)
        if (!isPty) {
            const existing = this.reopenTails.get(sessionId)
            if (existing) return await existing
            const existingResume = this.resumeTails.get(`${namespace}:${sessionId}`)
            if (existingResume) {
                const result = await existingResume
                return result.type === 'error'
                    ? { type: 'error', message: result.message, code: result.code }
                    : { type: 'success', sessionId: result.sessionId, resumed: true }
            }
        }
        if (this.host.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Archived fork is in progress; retry the fork before reopening', code: 'resume_failed' }
        }

        this.host.historyActionsInFlight.add(sessionId)
        const promise = (async () => {
            try {
                return await this.reopenSessionUnlocked(sessionId, namespace)
            } finally {
                this.host.historyActionsInFlight.delete(sessionId)
                this.reopenTails.delete(sessionId)
            }
        })()
        if (!isPty) this.reopenTails.set(sessionId, promise)
        return await promise
    }

    private async reopenSessionUnlocked(sessionId: string, namespace: string): Promise<ReopenSessionResult> {
        const access = this.host.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        let session = access.session
        if (session.metadata?.codexResumePending) {
            const result = await this.resumeSessionUnlocked(sessionId, namespace)
            return result.type === 'error' ? result : { type: 'success', sessionId: result.sessionId, resumed: true }
        }

        let metadata = session.metadata
        const isPtyResume = (session.agentState as { startingMode?: 'local' | 'remote' | 'pty' } | null)?.startingMode === 'pty'
        if (isPtyResume && this.ptyResumeInFlightIds.has(access.sessionId)) {
            return { type: 'error', message: 'PTY resume is already in progress', code: 'resume_failed' }
        }
        if (this.ptyResumeQuarantinedIds.has(access.sessionId) && !metadata?.ptyResumeAttempt) {
            return { type: 'error', message: 'PTY resume cleanup is incomplete', code: 'resume_failed' }
        }
        if (metadata?.ptyResumeAttempt) {
            if (!await this.reconcilePersistedPtyResumeAttempt(session)) {
                return { type: 'error', message: 'PTY resume timed out and the child is still active', code: 'resume_failed' }
            }
            this.ptyResumeQuarantinedIds.delete(access.sessionId)
            session = this.host.sessionCache.getSessionByNamespace(access.sessionId, namespace) ?? session
            metadata = session.metadata
        }
        if (session.active) {
            return { type: 'success', sessionId: access.sessionId, resumed: false }
        }

        const isArchived = metadata?.lifecycleState === 'archived'
        if (!isArchived || !metadata) {
            const resumeResult = await this.resumeSessionUnlocked(access.sessionId, namespace)
            return resumeResult.type === 'error'
                ? resumeResult
                : { type: 'success', sessionId: resumeResult.sessionId, resumed: true }
        }

        const archiveSnapshot = buildArchiveSnapshot(metadata)
        const resumeResult = await this.resumeSessionUnlocked(access.sessionId, namespace)
        if (resumeResult.type === 'error') {
            const current = this.host.sessionCache.getSessionByNamespace(access.sessionId, namespace)
            if (resumeResult.rollbackSafe !== false && !current?.active) {
                await this.host.sessionCache.restoreSessionArchiveMetadata(access.sessionId, archiveSnapshot).catch(() => {})
            }
            return resumeResult
        }

        return {
            type: 'success',
            sessionId: resumeResult.sessionId,
            resumed: true
        }
    }

    async handoffSessionToLocal(sessionId: string, namespace: string): Promise<LocalHandoffResult> {
        const access = this.host.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }
        if (access.session.metadata?.capabilities?.concurrentClients) {
            return { type: 'error', message: 'Shared sessions attach without handoff', code: 'control_mode_not_applicable' }
        }
        if (!access.session.active) return { type: 'success' }
        if (access.session.agentState?.controlledByUser === true) {
            return { type: 'error', message: 'Session is already controlled by a local terminal', code: 'already_local' }
        }

        try {
            await this.host.rpcGateway.handoffSessionToLocal(access.sessionId)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error), code: 'handoff_failed' }
        }

        const inactive = await this.host.waitForSessionInactive(access.sessionId)
        if (!inactive) {
            return { type: 'error', message: 'Timed out waiting for remote session to hand off', code: 'handoff_failed' }
        }
        return { type: 'success' }
    }

    // --------------------------------------------------- Codex / Pi / PTY attempt state

    private writeCodexResumePending(
        sessionId: string,
        namespace: string,
        pending: NonNullable<Session['metadata']>['codexResumePending']
    ): void {
        for (let retry = 0; retry < 5; retry++) {
            const current = this.host.sessionCache.refreshSession(sessionId)
            if (!current?.metadata || current.namespace !== namespace) throw new Error('Codex resume source changed')
            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                { ...current.metadata, codexResumePending: pending ?? null },
                current.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result === 'error') break
        }
        throw new Error('Failed to persist Codex resume state')
    }

    private async reconcileCodexResume(session: Session): Promise<boolean> {
        const pending = session.metadata?.codexResumePending
        if (!pending) return true
        if (session.active && this.host.sessionReadyIds.has(session.id) && session.metadata?.codexSessionId === pending.nativeSessionId) {
            this.writeCodexResumePending(session.id, session.namespace, undefined)
            return true
        }
        const stopped = await this.host.rpcGateway.stopRunnerSession(pending.machineId, session.id)
        if (stopped !== 'stopped' && stopped !== 'already_gone') return false
        if (this.host.sessionCache.getSession(session.id)?.active) {
            this.host.handleSessionEnd({ sid: session.id, time: Date.now(), reason: 'error' })
        }
        this.writeCodexResumePending(session.id, session.namespace, undefined)
        return true
    }

    private recoverCodexSessionIdFromMessages(sessionId: string, namespace: string): string | null {
        const messages = this.host.messageService.getMessages(sessionId, 200)
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            const content = messages[i].content
            if (isCodexContextResetMessage(content)) return null
            const found = extractCodexParentThreadId(content)
            if (found) return this.persistRecoveredAgentSessionId(sessionId, namespace, 'codexSessionId', found)
        }
        return null
    }

    private persistRecoveredAgentSessionId(
        sessionId: string,
        namespace: string,
        field: 'codexSessionId',
        agentSessionId: string
    ): string {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const latest = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!latest?.metadata) return agentSessionId
            if (typeof latest.metadata[field] === 'string') return latest.metadata[field] as string

            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                { ...latest.metadata, [field]: agentSessionId },
                latest.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return agentSessionId
            }
            if (result.result !== 'version-mismatch') return agentSessionId

            this.host.sessionCache.refreshSession(sessionId)
            const refreshed = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
            if (typeof refreshed?.metadata?.[field] === 'string') return refreshed.metadata[field] as string
        }
        return agentSessionId
    }

    private async writePtyResumeAttempt(
        sessionId: string,
        namespace: string,
        attempt: PtyResumeAttempt | null,
        restoreArchive = false
    ): Promise<void> {
        for (let i = 0; i < 5; i += 1) {
            const current = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!current?.metadata) throw new Error('PTY resume attempt session metadata is unavailable')
            const next = { ...current.metadata }
            if (attempt) {
                next.ptyResumeAttempt = attempt
            } else {
                const snapshot = current.metadata.ptyResumeAttempt?.archiveSnapshot
                delete next.ptyResumeAttempt
                if (restoreArchive) restoreArchiveSnapshotFields(next, snapshot)
            }
            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId, next, current.metadataVersion, namespace, { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') throw new Error('Failed to update PTY resume attempt')
            this.host.sessionCache.refreshSession(sessionId)
        }
        throw new Error('PTY resume attempt metadata was modified concurrently')
    }

    private async reconcilePersistedPtyResumeAttempt(session: Session): Promise<boolean> {
        const attempt = session.metadata?.ptyResumeAttempt
        if (!attempt) return true
        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
        try {
            status = await this.host.rpcGateway.stopRunnerSession(attempt.machineId, session.id)
        } catch {
            return false
        }
        if (status === 'still_alive' || status === 'unknown') return false
        const current = this.host.sessionCache.getSession(session.id)
        if (current?.active) this.host.handleSessionEnd({ sid: session.id, time: Date.now(), reason: 'error' })
        try {
            await this.writePtyResumeAttempt(session.id, session.namespace, null, true)
            this.ptyResumeQuarantinedIds.delete(session.id)
            return true
        } catch {
            this.ptyResumeQuarantinedIds.add(session.id)
            return false
        }
    }
}

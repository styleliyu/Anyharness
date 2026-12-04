import { randomUUID } from 'node:crypto'
import {
    isKnownFlavor,
    isLiveLifecycleState,
    type LocalResumeTarget,
    type PermissionMode,
    type ResumableSession,
    type SessionEndReason
} from '@hapi/protocol'
import type { CursorMigrateOutcome, CursorMigrateToAcpRequest } from '@hapi/protocol/apiTypes'
import type { AgentFlavor, Session } from '@hapi/protocol/types'
import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { Store } from '../store'
import { isMachineSpawnPreallocatedStub } from '../store/sessions'
import { HarnessStoreError } from '../store/harnessStore'
import { CursorLegacyMigrator, type CursorLegacyMigratorOptions } from '../cursor/cursorLegacyMigrator'
import { ArchiveCleanupError } from './archiveCleanupError'
import type { Machine } from './machineCache'
import type { MessageService } from './messageService'
import type { QueueControlService } from './queueControlService'
import { RpcGateway, RpcTargetMissingError, RunnerStopRpcError } from './rpcGateway'
import type { SessionCache } from './sessionCache'

type PiResumeAttempt = NonNullable<NonNullable<Session['metadata']>['piResumeAttempt']>
type PtyResumeAttempt = NonNullable<NonNullable<Session['metadata']>['ptyResumeAttempt']>
type ArchiveSnapshot = NonNullable<PiResumeAttempt['archiveSnapshot']>

export type ResumeSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'resume_unavailable' | 'resume_failed'; rollbackSafe?: boolean }

export type ReopenSessionResult =
    | { type: 'success'; sessionId: string; resumed: boolean; cursorSessionProtocol?: 'acp' | 'stream-json' }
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
    buildMigratorForRequest: (request: CursorMigrateToAcpRequest) => CursorLegacyMigrator
    archivedForkPending: (sessionId: string, namespace?: string) => boolean
    isOpenCodeClearSource: (session: Session) => boolean
    recoverInactiveReservedClear: (session: Session, namespace: string) => Promise<boolean>
    hydrateLocalSessionMessagesIfNeeded: (sessionId: string, namespace: string) => Promise<void>
    inspectHarnessRestore: (namespace: string, operationId: string) => Promise<{ operationId: string; state: string }>
    restoreHarnessTask: (namespace: string, taskId: string, operationId: string, expectedRevision: number) => Promise<{ operationId: string; state: string }>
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
    return isKnownFlavor(flavor) ? flavor : 'claude'
}

export function hasSameAgentSessionIds(
    prev: Session['metadata'] | null,
    next: NonNullable<Session['metadata']>
): boolean {
    return (prev?.codexSessionId ?? null) === (next.codexSessionId ?? null)
        && (prev?.claudeSessionId ?? null) === (next.claudeSessionId ?? null)
        && (prev?.geminiSessionId ?? null) === (next.geminiSessionId ?? null)
        && (prev?.opencodeSessionId ?? null) === (next.opencodeSessionId ?? null)
        && (prev?.grokSessionId ?? null) === (next.grokSessionId ?? null)
        && (prev?.cursorSessionId ?? null) === (next.cursorSessionId ?? null)
        && (prev?.piSessionId ?? null) === (next.piSessionId ?? null)
        && (prev?.kimiSessionId ?? null) === (next.kimiSessionId ?? null)
        && (prev?.agySessionId ?? null) === (next.agySessionId ?? null)
        && (prev?.copilotSessionId ?? null) === (next.copilotSessionId ?? null)
}

export class SessionLifecycleService {
    private readonly archiveRequests = new Map<string, Promise<void>>()
    private readonly resumeTails = new Map<string, Promise<ResumeSessionResult>>()
    private readonly reopenTails = new Map<string, Promise<ReopenSessionResult>>()
    private readonly ptyResumeInFlightIds = new Set<string>()
    private readonly ptyResumeQuarantinedIds = new Set<string>()
    private readonly piResumeInFlightIds = new Set<string>()
    readonly piResumeQuarantinedIds = new Set<string>()
    private readonly piUnexpectedTempOriginalIds = new Map<string, string>()

    constructor(private readonly host: SessionLifecycleHost) {}

    onSessionReady(sessionId: string, session: Session | undefined): void {
        if (session?.active && session.metadata?.codexResumePending
            && session.metadata.codexResumePending.nativeSessionId === session.metadata.codexSessionId) {
            this.writeCodexResumePending(session.id, session.namespace, undefined)
        }
        if (session?.metadata?.piResumeAttempt) {
            void this.writePiResumeAttempt(sessionId, session.namespace, null)
                .then(() => {
                    this.piResumeQuarantinedIds.delete(sessionId)
                    this.host.triggerDedupIfNeeded(sessionId)
                })
                .catch(() => {})
        }
    }

    onSessionEndedCleanup(
        sessionId: string,
        before: Session | undefined,
        restorePiArchive: boolean,
        restorePtyArchive: boolean,
        ownsPiAttempt: boolean,
        isPiAttemptChild: boolean,
        ownsPtyAttempt: boolean
    ): void {
        this.piResumeQuarantinedIds.delete(sessionId)
        this.piUnexpectedTempOriginalIds.delete(sessionId)
        if (ownsPiAttempt || isPiAttemptChild) {
            void this.clearPiAttemptForEndedSession(sessionId, restorePiArchive)
        }
        if (ownsPtyAttempt && before) {
            void this.writePtyResumeAttempt(sessionId, before.namespace, null, restorePtyArchive).catch(() => {})
        }
    }

    canRunCursorDedup(session: Session): boolean {
        if (this.piResumeInFlightIds.has(session.id) || this.piResumeQuarantinedIds.has(session.id)) return false
        if (session.metadata?.piResumeAttempt) return false
        if (this.host.sessionCache.getSessions().some((c) => c.metadata?.piResumeAttempt?.childSessionId === session.id)) return false
        const piSessionId = session.metadata?.piSessionId
        if (piSessionId && this.host.sessionCache.getSessions().some((c) =>
            c.id !== session.id
            && c.namespace === session.namespace
            && c.metadata?.piResumeAttempt !== undefined
            && c.metadata.piSessionId === piSessionId
        )) return false
        if (session.metadata?.flavor !== 'cursor' || session.metadata?.cursorSessionProtocol !== 'acp') return true
        return this.host.sessionReadyIds.has(session.id)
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

    // --------------------------------------------------------- cursor migrate

    flipCursorSessionProtocolToAcp(
        sessionId: string,
        namespace: string,
        lastUsedModel: string | null
    ): { result: 'success' | 'version-mismatch' | 'not-found' | 'session-active' } {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const latest = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!latest?.metadata) return { result: 'not-found' }
            if (latest.active === true) return { result: 'session-active' }

            const oldLifecycle = typeof latest.metadata.lifecycleState === 'string' ? latest.metadata.lifecycleState : undefined
            const nextMetadata: typeof latest.metadata = {
                ...latest.metadata,
                cursorSessionProtocol: 'acp' as const,
                ...(isLiveLifecycleState(oldLifecycle) ? { lifecycleState: 'archived' as const } : {})
            }
            if (latest.metadata.cursorMigrationState !== undefined) {
                delete nextMetadata.cursorMigrationState
            }
            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                nextMetadata,
                latest.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'version-mismatch') {
                this.host.sessionCache.refreshSession(sessionId)
                continue
            }
            if (result.result !== 'success') return { result: 'not-found' }
            this.host.sessionCache.refreshSession(sessionId)
            if (lastUsedModel && lastUsedModel.trim().length > 0) {
                this.host.store.sessions.setSessionModel(sessionId, lastUsedModel.trim(), namespace, { touchUpdatedAt: false })
                this.host.sessionCache.refreshSession(sessionId)
            }
            return { result: 'success' }
        }
        return { result: 'version-mismatch' }
    }

    async migrateLegacyCursorSession(
        sessionId: string,
        namespace: string,
        request: CursorMigrateToAcpRequest
    ): Promise<CursorMigrateOutcome> {
        const session = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
            ?? this.host.sessionCache.refreshSession(sessionId)
        if (!session) {
            return { ok: false, sessionId, reason: 'internal_error', message: 'session not found in namespace', durationMs: 0 }
        }
        return this.host.buildMigratorForRequest(request).migrateOne(session, {
            keepSource: request.keepSource,
            forceArchiveRunning: request.forceArchiveRunning,
            skipVerify: request.skipVerify
        })
    }

    buildMigratorForRequest(_request?: CursorMigrateToAcpRequest): CursorLegacyMigrator {
        const migratorOpts: CursorLegacyMigratorOptions = {}
        return new CursorLegacyMigrator(migratorOpts, {
            archiveSession: async (sessionId) => { await this.archiveSession(sessionId) },
            getCurrentSession: (sessionId, namespace) => {
                const s = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                if (!s) return null
                return {
                    active: s.active === true,
                    lifecycleState: typeof s.metadata?.lifecycleState === 'string' ? s.metadata.lifecycleState : undefined,
                    cursorSessionProtocol: typeof s.metadata?.cursorSessionProtocol === 'string' ? s.metadata.cursorSessionProtocol : undefined
                }
            },
            updateSessionAfterMigrate: (sessionId, namespace, lastUsedModel) => {
                const result = this.flipCursorSessionProtocolToAcp(sessionId, namespace, lastUsedModel)
                if (result.result === 'success') return { ok: true }
                if (result.result === 'session-active') return { ok: false, reason: 'session_active' as const }
                return { ok: false, reason: 'version_mismatch_or_missing' as const }
            },
            getHapiMessageCount: (sessionId) => {
                try {
                    return this.host.store.messages.countMessages(sessionId)
                } catch (err) {
                    console.warn('[auto-migrate] countMessages threw; size sanity skipped', {
                        sessionId,
                        err: err instanceof Error ? err.message : String(err)
                    })
                    return 0
                }
            }
        })
    }

    private updateCursorMigrationState(
        sessionId: string,
        namespace: string,
        state: 'in_progress' | 'ambiguous' | undefined
    ): boolean {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const latest = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!latest?.metadata) return false
            if (latest.metadata.cursorMigrationState === state) return true
            const nextMetadata = { ...latest.metadata }
            if (state === undefined) delete nextMetadata.cursorMigrationState
            else nextMetadata.cursorMigrationState = state

            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId,
                nextMetadata,
                latest.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return true
            }
            if (result.result !== 'version-mismatch') return false
            this.host.sessionCache.refreshSession(sessionId)
        }
        return false
    }

    async maybeAutoMigrateLegacyCursorSession(session: Session, namespace: string): Promise<Session> {
        const md = session.metadata
        const flagRaw = process.env.HAPI_CURSOR_LEGACY_AUTO_MIGRATE?.trim().toLowerCase() ?? ''
        if (['0', 'false', 'no', 'off'].includes(flagRaw)) return session
        if (!md || md.flavor !== 'cursor' || md.cursorSessionProtocol === 'acp') return session
        if (typeof md.cursorSessionId !== 'string' || md.cursorSessionId.length === 0) return session

        const flagSet = this.updateCursorMigrationState(session.id, namespace, 'in_progress')
        let bannerCleanupNeeded = flagSet
        try {
            const outcome = await this.host.buildMigratorForRequest({}).migrateOne(session, { forceArchiveRunning: true })
            if (outcome.ok) {
                bannerCleanupNeeded = false
                return this.host.sessionCache.getSessionByNamespace(session.id, namespace) ?? session
            }
            if (outcome.reason === 'ambiguous_legacy_store' || outcome.reason === 'size_mismatch') {
                if (this.updateCursorMigrationState(session.id, namespace, 'ambiguous')) {
                    bannerCleanupNeeded = false
                }
                return session
            }
        } catch (err) {
            console.warn('[auto-migrate] unexpected error; falling back to legacy launcher', {
                sessionId: session.id,
                err: err instanceof Error ? err.message : String(err)
            })
        } finally {
            if (bannerCleanupNeeded) {
                this.updateCursorMigrationState(session.id, namespace, undefined)
            }
        }
        return session
    }

    // --------------------------------------------------- local resume targets

    private resolveAgentResumeId(session: Session, namespace: string): string | null {
        const metadata = session.metadata
        if (!metadata) return null

        const flavor = resolveSessionFlavor(session)
        switch (flavor) {
            case 'codex': return metadata.codexSessionId ?? this.recoverCodexSessionIdFromMessages(session.id, namespace)
            case 'gemini': return metadata.geminiSessionId ?? null
            case 'opencode': return metadata.opencodeSessionId ?? null
            case 'grok': return metadata.grokSessionId ?? null
            case 'agy': return metadata.agySessionId ?? null
            case 'cursor': return metadata.cursorSessionId ?? null
            case 'kimi': return metadata.kimiSessionId ?? null
            case 'copilot': return metadata.copilotSessionId ?? null
            case 'pi': return metadata.piSessionId ?? null
            case 'dsh': return metadata.dshSessionId ?? null
            default: return metadata.claudeSessionId ?? this.recoverClaudeSessionIdFromMessages(session.id, namespace)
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
                collaborationMode: session.collaborationMode,
                copilotAgentMode: session.copilotAgentMode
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

    private async resumeManagedHarnessSession(sessionId: string, namespace: string): Promise<ResumeSessionResult | undefined> {
        const task = this.host.store.harness.taskForSession(namespace, sessionId)
        const session = this.host.getSessionByNamespace(sessionId, namespace)
        if (!task?.creationOperationId || !session?.metadata?.harnessTask) return undefined
        if (session.active && session.metadata.harnessTask.ready && task.control?.phase !== 'unknown'
            && this.host.queueControlService.isReady(sessionId)) {
            return { type: 'success', sessionId }
        }
        try {
            const previous = task.restoreOperationId ? this.host.store.harness.operation(namespace, task.restoreOperationId) : null
            let operation = previous && ['running', 'waiting_confirmation'].includes(previous.state)
                ? await this.host.inspectHarnessRestore(namespace, previous.operationId)
                : await this.host.restoreHarnessTask(namespace, task.taskId, randomUUID(), task.revision)
            for (let attempt = 0; attempt < 20 && operation.state !== 'succeeded'; attempt++) {
                await new Promise((resolve) => setTimeout(resolve, 500))
                operation = await this.host.inspectHarnessRestore(namespace, operation.operationId)
            }
            return operation.state === 'succeeded'
                ? { type: 'success', sessionId }
                : { type: 'error', code: 'resume_failed', message: '原任务恢复结果待确认；再次点击核对原操作，旧队列不会自动执行' }
        } catch (error) {
            return {
                type: 'error',
                code: 'resume_failed',
                message: error instanceof HarnessStoreError && error.code === 'execution_busy'
                    ? '原成员仍在执行或已有恢复操作，请先核对原任务'
                    : '无法确认原运行或原生历史，原任务和队列已保留'
            }
        }
    }

    async resumeSession(sessionId: string, namespace: string, opts?: { permissionMode?: PermissionMode }): Promise<ResumeSessionResult> {
        const managed = await this.resumeManagedHarnessSession(sessionId, namespace)
        if (managed) return managed
        if (this.host.archivedForkPending(sessionId, namespace)) {
            return { type: 'error', message: 'Archived fork is in progress; retry the fork before reopening', code: 'resume_failed' }
        }
        const isPty = this.isPtySession(sessionId, namespace)
        if (!isPty) {
            const existing = this.resumeTails.get(sessionId)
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
                this.resumeTails.delete(sessionId)
            }
        })()
        if (!isPty) this.resumeTails.set(sessionId, promise)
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
        if (await this.host.recoverInactiveReservedClear(initialSession, namespace)) {
            initialSession = this.host.sessionCache.getSessionByNamespace(sessionId, namespace) ?? initialSession
        }
        if (this.host.isOpenCodeClearSource(initialSession)) {
            return { type: 'error', message: 'This OpenCode session was replaced by /clear', code: 'resume_unavailable' }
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
        const session = await this.maybeAutoMigrateLegacyCursorSession(initialSession, namespace)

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
            strictMachineId: flavor === 'cursor'
                || ((flavor === 'pi' || flavor === 'opencode' || flavor === 'dsh') && resumeToken !== undefined)
        })
        if (!targetMachine) return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        if (flavor === 'pi' && resumeToken && targetMachine.runnerState?.capabilities?.piExistingSessionResume !== true) {
            return { type: 'error', message: 'Pi resume requires an upgraded runner', code: 'resume_failed' }
        }

        const requiresPiNativeReady = flavor === 'pi' && resumeToken !== undefined
        if (requiresPiNativeReady) {
            if (this.isPiResumeBlocked(access.sessionId)) {
                return { type: 'error', message: 'Pi resume is already in progress', code: 'resume_failed' }
            }
            this.piResumeInFlightIds.add(access.sessionId)
            this.host.sessionReadyIds.delete(access.sessionId)
            try {
                await this.writePiResumeAttempt(access.sessionId, namespace, {
                    state: 'resuming',
                    machineId: targetMachine.id,
                    startedAt: Date.now(),
                    archiveSnapshot: buildArchiveSnapshot(metadata)
                })
            } catch {
                this.piResumeInFlightIds.delete(access.sessionId)
                return { type: 'error', message: 'Failed to record Pi resume attempt', code: 'resume_failed' }
            }
        }

        if (flavor === 'cursor' && resumeToken) {
            const probeError = await this.probeCursorChatStoreBeforeResume(access.sessionId, targetMachine.id, directory, resumeToken, metadata.homeDir)
            if (probeError) return probeError
        }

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

        let piResumeSucceeded = false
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
                session.collaborationMode ?? undefined, session.copilotAgentMode ?? undefined,
                resumedStartingMode
            )

            if (spawnResult.type !== 'success') {
                return await this.handleResumeSpawnFailure(
                    access.sessionId, namespace, targetMachine.id, flavor, resumeToken, requiresPiNativeReady, spawnResult
                )
            }
            if (requiresPiNativeReady && spawnResult.sessionId !== access.sessionId) {
                const removed = await this.terminateUnexpectedPiTemp(targetMachine.id, spawnResult.sessionId, access.sessionId, namespace)
                return {
                    type: 'error',
                    message: removed
                        ? 'Pi runner created an unexpected session; upgrade the runner and retry'
                        : 'Pi runner created an unexpected live session; upgrade the runner and retry',
                    code: 'resume_failed'
                }
            }

            const becameActive = await this.host.waitForSessionActive(spawnResult.sessionId)
            if (!becameActive) {
                return await this.handleResumeNotActive(access.sessionId, namespace, targetMachine.id, resumedStartingMode, requiresPiNativeReady)
            }

            const needsReadyBeforeSuccess = resumedStartingMode === 'pty'
                || requiresPiNativeReady
                || (spawnResult.sessionId !== access.sessionId && flavor === 'cursor' && metadata.cursorSessionProtocol === 'acp')
            if (needsReadyBeforeSuccess) {
                const readyFailure = await this.awaitResumeReadyBarrier(
                    access.sessionId, spawnResult.sessionId, namespace, targetMachine.id, flavor, resumedStartingMode, requiresPiNativeReady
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
            piResumeSucceeded = true
            if (requiresPiNativeReady) await this.writePiResumeAttempt(access.sessionId, namespace, null)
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
                access.sessionId, namespace, resumedStartingMode, requiresPiNativeReady, ptyResumeSucceeded, piResumeSucceeded
            )
        }
    }

    private async probeCursorChatStoreBeforeResume(
        sessionId: string,
        machineId: string,
        directory: string,
        resumeToken: string,
        homeDir?: string
    ): Promise<ResumeSessionResult | null> {
        try {
            const chatStatus = await this.host.rpcGateway.getCursorChatStoreStatus(machineId, directory, resumeToken, homeDir)
            if (!chatStatus.onDisk) {
                return {
                    type: 'error',
                    message: 'Cursor chat data is no longer available on the recorded machine',
                    code: 'resume_unavailable'
                }
            }
        } catch (error) {
            console.warn('[resume] Cursor chat-store probe failed; proceeding with reopen attempt', {
                sessionId,
                machineId,
                message: error instanceof Error ? error.message : 'Failed to inspect Cursor chat store'
            })
        }
        return null
    }

    private async handleResumeSpawnFailure(
        sessionId: string,
        namespace: string,
        machineId: string,
        flavor: AgentFlavor,
        resumeToken: string | undefined,
        requiresPiNativeReady: boolean,
        spawnResult: { type: 'error'; message: string; childStarted?: boolean }
    ): Promise<ResumeSessionResult> {
        if (flavor === 'codex' && resumeToken) {
            if (spawnResult.childStarted === false) this.writeCodexResumePending(sessionId, namespace, undefined)
            else return { type: 'error', message: spawnResult.message, code: 'resume_failed', rollbackSafe: false }
        }
        if (requiresPiNativeReady) {
            const stopped = await this.terminateInPlacePiResume(machineId, sessionId, namespace)
            if (!stopped) {
                await this.quarantinePiResume(sessionId, namespace, machineId)
                return { type: 'error', message: spawnResult.message, code: 'resume_failed', rollbackSafe: false }
            }
        }
        return { type: 'error', message: spawnResult.message, code: 'resume_failed' }
    }

    private async handleResumeNotActive(
        sessionId: string,
        namespace: string,
        machineId: string,
        resumedStartingMode: 'pty' | undefined,
        requiresPiNativeReady: boolean
    ): Promise<ResumeSessionResult> {
        if (resumedStartingMode === 'pty') {
            const current = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
            const stopped = current ? await this.reconcilePersistedPtyResumeAttempt(current) : false
            if (!stopped) {
                this.ptyResumeQuarantinedIds.add(sessionId)
                return { type: 'error', message: 'PTY resume failed and the child is still active', code: 'resume_failed', rollbackSafe: false }
            }
        }
        if (requiresPiNativeReady) {
            const inactive = await this.terminateInPlacePiResume(machineId, sessionId, namespace)
            if (!inactive) {
                await this.quarantinePiResume(sessionId, namespace, machineId)
                return { type: 'error', message: 'Pi resume failed and the child is still active', code: 'resume_failed', rollbackSafe: false }
            }
        }
        return { type: 'error', message: 'Session failed to become active', code: 'resume_failed' }
    }

    private async awaitResumeReadyBarrier(
        sessionId: string,
        spawnedSessionId: string,
        namespace: string,
        machineId: string,
        flavor: AgentFlavor,
        resumedStartingMode: 'pty' | undefined,
        requiresPiNativeReady: boolean
    ): Promise<ResumeSessionResult | null> {
        const readyResult = await this.host.waitForSessionReady(spawnedSessionId)
        if (readyResult === 'ready') return null

        if (resumedStartingMode === 'pty' && readyResult === 'timeout') {
            const stopFailure = await this.stopTimedOutPtyChild(sessionId, spawnedSessionId, namespace, machineId)
            if (stopFailure) return stopFailure
        }
        if (requiresPiNativeReady && readyResult !== 'ended') {
            const inactive = await this.terminateInPlacePiResume(machineId, sessionId, namespace)
            if (!inactive) {
                await this.quarantinePiResume(sessionId, namespace, machineId)
                return { type: 'error', message: 'Pi native resume timed out and the child is still active', code: 'resume_failed', rollbackSafe: false }
            }
        }
        if (resumedStartingMode === 'pty') {
            try {
                await this.writePtyResumeAttempt(sessionId, namespace, null, true)
            } catch {
                this.ptyResumeQuarantinedIds.add(sessionId)
                return { type: 'error', message: 'PTY resume failed and cleanup metadata could not be cleared', code: 'resume_failed', rollbackSafe: false }
            }
        }

        const message = flavor === 'pi'
            ? (readyResult === 'ended' ? 'Pi session ended before native resume completed' : 'Pi session failed to become native-ready')
            : resumedStartingMode === 'pty'
                ? (readyResult === 'ended' ? 'Session ended before the agent PTY became ready' : 'Session failed to become ready')
                : (readyResult === 'ended' ? 'Session ended before Cursor ACP load completed' : 'Session failed to become ready')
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
        requiresPiNativeReady: boolean,
        ptyResumeSucceeded: boolean,
        piResumeSucceeded: boolean
    ): Promise<void> {
        if (resumedStartingMode === 'pty') {
            this.ptyResumeInFlightIds.delete(sessionId)
            if (!ptyResumeSucceeded && !this.ptyResumeQuarantinedIds.has(sessionId)
                && this.host.sessionCache.getSession(sessionId)?.metadata?.ptyResumeAttempt?.state === 'resuming') {
                await this.writePtyResumeAttempt(sessionId, namespace, null, true).catch(() => {})
            }
        }
        if (requiresPiNativeReady) {
            this.piResumeInFlightIds.delete(sessionId)
            if (!piResumeSucceeded && this.host.sessionCache.getSession(sessionId)?.metadata?.piResumeAttempt?.state === 'resuming') {
                await this.writePiResumeAttempt(sessionId, namespace, null, true).catch(() => {})
            }
            if (piResumeSucceeded) {
                this.host.triggerDedupIfNeeded(sessionId)
            }
        }
    }

    async reopenSession(sessionId: string, namespace: string): Promise<ReopenSessionResult> {
        const managed = await this.resumeManagedHarnessSession(sessionId, namespace)
        if (managed) {
            return managed.type === 'success'
                ? { type: 'success', sessionId: managed.sessionId, resumed: true }
                : { type: 'error', message: managed.message, code: 'resume_failed' }
        }
        if (this.host.archivedForkPending(sessionId, namespace)) {
            return { type: 'error', message: 'Archived fork is in progress; retry the fork before reopening', code: 'resume_failed' }
        }
        const isPty = this.isPtySession(sessionId, namespace)
        if (!isPty) {
            const existing = this.reopenTails.get(sessionId)
            if (existing) return await existing
            const existingResume = this.resumeTails.get(sessionId)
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
        if (await this.host.recoverInactiveReservedClear(session, namespace)) {
            session = this.host.sessionCache.getSessionByNamespace(sessionId, namespace) ?? session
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
        if (this.host.isOpenCodeClearSource(session)) {
            return { type: 'error', message: 'This OpenCode session was replaced by /clear', code: 'resume_unavailable' }
        }
        if (metadata?.flavor === 'pi' && this.isPiResumeBlocked(access.sessionId)) {
            if (!session.active && metadata.piResumeAttempt && !this.piResumeInFlightIds.has(access.sessionId)) {
                const reconciled = await this.reconcilePersistedPiResumeAttempt(session)
                return {
                    type: 'error',
                    message: reconciled ? 'Previous Pi resume attempt was cleaned up; retry' : 'Pi resume is already in progress',
                    code: 'resume_failed'
                }
            }
            return { type: 'error', message: 'Pi resume is already in progress', code: 'resume_failed' }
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

        if (metadata.flavor === 'cursor' && !metadata.cursorSessionId
            && this.host.store.messages.getFirstMessages(access.sessionId, 1).length > 0) {
            return {
                type: 'incomplete',
                message: 'Cursor session id is missing from metadata; reopen requires the original cursor chat id',
                missing: ['cursorSessionId']
            }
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

        const after = this.host.sessionCache.getSessionByNamespace(access.sessionId, namespace)?.metadata
        const cursorSessionProtocol = after?.flavor === 'cursor'
            && (after.cursorSessionProtocol === 'acp' || after.cursorSessionProtocol === 'stream-json')
            ? after.cursorSessionProtocol
            : undefined
        return {
            type: 'success',
            sessionId: resumeResult.sessionId,
            resumed: true,
            ...(cursorSessionProtocol ? { cursorSessionProtocol } : {})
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

    private recoverClaudeSessionIdFromMessages(sessionId: string, namespace: string): string | null {
        const messages = this.host.messageService.getMessages(sessionId, 200)
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            const found = extractClaudeSessionId(messages[i].content)
            if (found) return this.persistRecoveredAgentSessionId(sessionId, namespace, 'claudeSessionId', found)
        }
        return null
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
        field: 'claudeSessionId' | 'codexSessionId',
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

    async terminateInPlacePiResume(machineId: string, sessionId: string, namespace: string): Promise<boolean> {
        const existingAttempt = this.host.sessionCache.getSession(sessionId)?.metadata?.piResumeAttempt
        await this.writePiResumeAttempt(sessionId, namespace, {
            ...existingAttempt,
            state: 'terminating',
            machineId,
            startedAt: Date.now()
        })
        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
        try {
            status = await this.host.rpcGateway.stopRunnerSession(machineId, sessionId)
        } catch {
            status = 'still_alive'
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
        const session = this.host.sessionCache.refreshSession(sessionId) ?? this.host.sessionCache.getSession(sessionId)
        if (status === 'still_alive' || status === 'unknown') {
            return session?.metadata?.piResumeAttempt === undefined
        }
        if (session?.active) this.host.handleSessionEnd({ sid: sessionId, time: Date.now(), reason: 'error' })
        await this.writePiResumeAttempt(sessionId, namespace, null, true).catch(() => {})
        return true
    }

    async terminateUnexpectedPiTemp(
        machineId: string,
        sessionId: string,
        originalSessionId: string,
        namespace: string
    ): Promise<boolean> {
        this.piUnexpectedTempOriginalIds.set(sessionId, originalSessionId)
        const existingAttempt = this.host.sessionCache.getSession(originalSessionId)?.metadata?.piResumeAttempt
        await this.writePiResumeAttempt(originalSessionId, namespace, {
            ...existingAttempt,
            state: 'terminating',
            machineId,
            startedAt: Date.now(),
            childSessionId: sessionId
        })
        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
        try {
            status = await this.host.rpcGateway.stopRunnerSession(machineId, sessionId)
        } catch {
            status = 'still_alive'
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
        const session = this.host.sessionCache.refreshSession(sessionId) ?? this.host.sessionCache.getSession(sessionId)
        const original = this.host.sessionCache.refreshSession(originalSessionId) ?? this.host.sessionCache.getSession(originalSessionId)
        if ((status === 'still_alive' || status === 'unknown') && original?.metadata?.piResumeAttempt !== undefined) {
            await this.writePiResumeAttempt(originalSessionId, namespace, {
                ...existingAttempt,
                state: 'quarantined',
                machineId,
                startedAt: Date.now(),
                childSessionId: sessionId
            })
            return false
        }
        if (session?.active) this.host.handleSessionEnd({ sid: sessionId, time: Date.now(), reason: 'error' })
        const remaining = this.host.sessionCache.getSession(sessionId)
        if (remaining && !remaining.active) {
            await this.host.sessionCache.deleteSession(sessionId)
            this.host.releaseSessionEnumerations(sessionId)
        }
        this.piUnexpectedTempOriginalIds.delete(sessionId)
        await this.writePiResumeAttempt(originalSessionId, namespace, null, true).catch(() => {})
        return true
    }

    private async quarantinePiResume(sessionId: string, namespace: string, machineId: string): Promise<void> {
        this.piResumeQuarantinedIds.add(sessionId)
        const existingAttempt = this.host.sessionCache.getSession(sessionId)?.metadata?.piResumeAttempt
        await this.writePiResumeAttempt(sessionId, namespace, {
            ...existingAttempt,
            state: 'quarantined',
            machineId,
            startedAt: Date.now()
        })
    }

    private isPiResumeBlocked(sessionId: string): boolean {
        const metadataAttempt = this.host.sessionCache.getSession(sessionId)?.metadata?.piResumeAttempt
        return this.piResumeInFlightIds.has(sessionId)
            || this.piResumeQuarantinedIds.has(sessionId)
            || metadataAttempt !== undefined
            || [...this.piUnexpectedTempOriginalIds.values()].includes(sessionId)
    }

    private async writePiResumeAttempt(
        sessionId: string,
        namespace: string,
        attempt: PiResumeAttempt | null,
        restoreArchive = false
    ): Promise<void> {
        for (let i = 0; i < 5; i += 1) {
            const current = this.host.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.host.sessionCache.refreshSession(sessionId)
            if (!current?.metadata) return
            const next = { ...current.metadata }
            if (attempt) {
                next.piResumeAttempt = attempt
            } else {
                const snapshot = current.metadata.piResumeAttempt?.archiveSnapshot
                delete next.piResumeAttempt
                if (restoreArchive) restoreArchiveSnapshotFields(next, snapshot)
            }
            const result = this.host.store.sessions.updateSessionMetadata(
                sessionId, next, current.metadataVersion, namespace, { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.host.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') throw new Error('Failed to update Pi resume attempt')
            this.host.sessionCache.refreshSession(sessionId)
        }
        throw new Error('Pi resume attempt metadata was modified concurrently')
    }

    private async clearPiAttemptForEndedSession(endedSessionId: string, restoreArchive: boolean): Promise<void> {
        const ended = this.host.sessionCache.getSession(endedSessionId)
        if (ended?.metadata?.piResumeAttempt) {
            await this.writePiResumeAttempt(endedSessionId, ended.namespace, null, restoreArchive).catch(() => {})
            return
        }
        for (const session of this.host.sessionCache.getSessions()) {
            if (session.metadata?.piResumeAttempt?.childSessionId === endedSessionId) {
                await this.writePiResumeAttempt(session.id, session.namespace, null, true).catch(() => {})
            }
        }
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

    private async reconcilePersistedPiResumeAttempt(session: Session): Promise<boolean> {
        const attempt = session.metadata?.piResumeAttempt
        if (!attempt) return true
        const childSessionId = attempt.childSessionId ?? session.id
        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
        try {
            status = await this.host.rpcGateway.stopRunnerSession(attempt.machineId, childSessionId)
        } catch {
            return false
        }
        if (status === 'still_alive' || status === 'unknown') return false
        const child = this.host.sessionCache.getSession(childSessionId)
        if (child?.active) this.host.handleSessionEnd({ sid: childSessionId, time: Date.now(), reason: 'error' })
        if (childSessionId !== session.id) {
            const remaining = this.host.sessionCache.getSession(childSessionId)
            if (remaining && !remaining.active) {
                await this.host.sessionCache.deleteSession(childSessionId)
                this.host.releaseSessionEnumerations(childSessionId)
            }
        }
        await this.writePiResumeAttempt(session.id, session.namespace, null, true)
        this.piResumeQuarantinedIds.delete(session.id)
        this.piUnexpectedTempOriginalIds.delete(childSessionId)
        return true
    }
}

import { dirname } from 'node:path'
import {
    sanitizeAgyUserText,
    sanitizeDshUserText,
    sanitizeSessionTitle,
    type ListLocalAgentSessionsRpcResponse,
    type LoadLocalAgentSessionMessagesRpcResponse,
    type LocalAgentSessionFlavor,
    type LocalAgentSessionSummary,
    type Metadata
} from '@hapi/protocol'
import type { Store } from '../store'
import { hashLocalUserMessage } from '../store/sessions'
import type { Machine, Session } from './syncEngine'

export const TOMBSTONE_REVIVE_MTIME_SKEW_MS = 60_000

export type LocalSessionSyncResult = {
    synced: number
    created: number
    updated: number
    skipped: number
}

export type LocalSessionSyncHost = {
    store: Store
    getMachineByNamespace: (machineId: string, namespace: string) => Machine | undefined
    getSessionsByNamespace: (namespace: string) => Session[]
    getSessionByNamespace: (sessionId: string, namespace: string) => Session | undefined
    getOrCreateSession: (tag: string, metadata: unknown, agentState: unknown, namespace: string) => Session
    updateSessionMetadata: (sessionId: string, metadata: Metadata, expectedVersion: number, namespace: string) => boolean
    refreshSessionInCache: (sessionId: string) => void
    listLocalAgentSessionsForMachine: (
        machineId: string,
        options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }
    ) => Promise<ListLocalAgentSessionsRpcResponse>
    loadLocalAgentSessionMessagesForMachine: (
        machineId: string,
        flavor: LocalAgentSessionFlavor,
        nativeSessionId: string
    ) => Promise<LoadLocalAgentSessionMessagesRpcResponse>
}

const nativeIdFieldByFlavor: Record<LocalAgentSessionFlavor, 'agySessionId' | 'codexSessionId' | 'dshSessionId'> = {
    agy: 'agySessionId',
    codex: 'codexSessionId',
    dsh: 'dshSessionId'
}

function getNativeSessionId(metadata: Metadata | null | undefined, flavor: LocalAgentSessionFlavor): string | null {
    if (!metadata) return null
    const field = nativeIdFieldByFlavor[flavor]
    const value = metadata[field]
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

function sessionLookupKey(flavor: LocalAgentSessionFlavor, nativeSessionId: string): string {
    return `${flavor}:${nativeSessionId}`
}

function sanitizeLocalSummaryText(flavor: LocalAgentSessionFlavor, text: string | null | undefined): string {
    if (!text) return ''
    if (flavor === 'agy') return sanitizeAgyUserText(text)
    if (flavor === 'dsh') return sanitizeDshUserText(text)
    return text.trim()
}

function buildMirrorMetadata(
    local: LocalAgentSessionSummary,
    machine: Machine,
    existing: Metadata | null
): Metadata {
    const field = nativeIdFieldByFlavor[local.flavor]
    const cleanTitle = sanitizeSessionTitle(sanitizeLocalSummaryText(local.flavor, local.title))
        ?? sanitizeSessionTitle(local.title)
    const cleanLastUser = sanitizeLocalSummaryText(local.flavor, local.lastUserMessage)
    const summaryText = cleanLastUser || cleanTitle || ''
    const existingMirror = existing?.localSessionMirror
    const resolvedName = existing?.titleLocked && existing.name
        ? existing.name
        : (cleanTitle || sanitizeSessionTitle(existing?.name) || undefined)
    const trimmedCwd = local.cwd?.trim() || ''
    const isScratch = local.workspaceKind === 'scratch' || !trimmedCwd
    const resolvedPath = isScratch
        ? (trimmedCwd || existing?.path || '')
        : (trimmedCwd || existing?.path || dirname(local.file))
    const resolvedOrigin = existing?.sessionOrigin === 'remote'
        ? 'remote'
        : local.origin
    const preserveBridgeTarget = resolvedOrigin !== 'local-cli'
    const nextMirrorMessageCount = existingMirror?.messageCount && existingMirror.messageCount > 0
        ? existingMirror.messageCount
        : undefined
    return {
        ...(existing ?? {}),
        path: resolvedPath,
        host: existing?.host || machine.metadata?.host || machine.id,
        os: existing?.os || machine.metadata?.platform || process.platform,
        name: resolvedName,
        summary: summaryText ? { text: summaryText, updatedAt: local.modifiedAt } : existing?.summary,
        machineId: existing?.machineId || machine.id,
        flavor: local.flavor,
        [field]: local.nativeSessionId,
        sessionOrigin: resolvedOrigin,
        ...(preserveBridgeTarget ? {} : { bridgeTarget: undefined, bridgeChannel: undefined }),
        workspaceKind: existing?.workspaceKind ?? (isScratch ? 'scratch' : 'project'),
        localSessionMirror: {
            file: local.file,
            modifiedAt: local.modifiedAt,
            hydratedModifiedAt: existingMirror?.hydratedModifiedAt ?? 0,
            resumable: local.resumable,
            ...(nextMirrorMessageCount !== undefined ? { messageCount: nextMirrorMessageCount } : {})
        }
    } as Metadata
}

export class LocalSessionSynchronizer {
    private readonly syncLocks = new Map<string, Promise<LocalSessionSyncResult>>()
    private readonly hydrateLocks = new Map<string, Promise<void>>()

    async syncMachine(
        host: LocalSessionSyncHost,
        machineId: string,
        namespace: string,
        options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }
    ): Promise<LocalSessionSyncResult> {
        const flavorsKey = options?.flavors && options.flavors.length > 0
            ? [...options.flavors].sort().join(',')
            : 'all'
        const limitKey = options?.limit ?? 'default'
        const lockKey = `${namespace}:${machineId}:${flavorsKey}:${limitKey}`
        const inflight = this.syncLocks.get(lockKey)
        if (inflight) return inflight

        const work = this.syncMachineUnlocked(host, machineId, namespace, options)
            .finally(() => {
                if (this.syncLocks.get(lockKey) === work) {
                    this.syncLocks.delete(lockKey)
                }
            })
        this.syncLocks.set(lockKey, work)
        return work
    }

    private async syncMachineUnlocked(
        host: LocalSessionSyncHost,
        machineId: string,
        namespace: string,
        options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }
    ): Promise<LocalSessionSyncResult> {
        const machine = host.getMachineByNamespace(machineId, namespace)
        if (!machine || !machine.active) {
            return { synced: 0, created: 0, updated: 0, skipped: 0 }
        }

        let response: ListLocalAgentSessionsRpcResponse
        try {
            response = await host.listLocalAgentSessionsForMachine(machineId, options)
        } catch (err) {
            console.warn('[LocalSessionSync] listLocalAgentSessionsForMachine RPC failed:', err instanceof Error ? err.message : String(err))
            return { synced: 0, created: 0, updated: 0, skipped: 0 }
        }
        if (!response.success) {
            return { synced: 0, created: 0, updated: 0, skipped: 0 }
        }

        const existingByKey = new Map<string, Session>()
        for (const session of host.getSessionsByNamespace(namespace)) {
            const flavor = session.metadata?.flavor
            if (flavor !== 'agy' && flavor !== 'codex' && flavor !== 'dsh') continue
            const nativeId = getNativeSessionId(session.metadata, flavor)
            if (!nativeId) continue
            const key = sessionLookupKey(flavor, nativeId)
            const prev = existingByKey.get(key)
            // Prefer active or most recently updated session if duplicates exist
            if (!prev || (session.active && !prev.active) || (!prev.active && session.updatedAt > prev.updatedAt)) {
                existingByKey.set(key, session)
            }
        }

        const tombstones = typeof host.store?.sessions?.getDeletedLocalSessionTombstones === 'function'
            ? host.store.sessions.getDeletedLocalSessionTombstones(namespace)
            : null

        let created = 0
        let updated = 0
        let skipped = 0
        const seenKeys = new Set<string>()

        for (const local of response.sessions) {
            const isScratch = local.workspaceKind === 'scratch' || (!local.cwd?.trim() && local.flavor === 'agy')
            if (!local.cwd?.trim() && !isScratch) {
                skipped += 1
                continue
            }
            const key = sessionLookupKey(local.flavor, local.nativeSessionId)
            seenKeys.add(key)
            const existing = existingByKey.get(key)

            if (existing) {
                const prevMirror = existing.metadata?.localSessionMirror
                const cleanTitle = sanitizeLocalSummaryText(local.flavor, local.title) || local.title
                const originDrifted = existing.metadata?.sessionOrigin !== 'remote'
                    && existing.metadata?.sessionOrigin !== local.origin
                const needsMetaRefresh = !existing.active && (
                    !prevMirror
                    || prevMirror.messageCount === 0
                    || prevMirror.file !== local.file
                    || originDrifted
                    || prevMirror.modifiedAt < local.modifiedAt
                    || (!existing.metadata?.titleLocked && existing.metadata?.name !== cleanTitle)
                )
                if (needsMetaRefresh) {
                    const nextMetadata = buildMirrorMetadata(local, machine, existing.metadata)
                    const ok = host.updateSessionMetadata(existing.id, nextMetadata, existing.metadataVersion, namespace)
                    if (ok) {
                        host.refreshSessionInCache(existing.id)
                        updated += 1
                    } else {
                        skipped += 1
                    }
                } else {
                    skipped += 1
                }
                continue
            }

            const tombstone = tombstones?.get(key)
            if (tombstone) {
                const cleanLastUser = sanitizeLocalSummaryText(local.flavor, local.lastUserMessage)
                const hasGenuineNewUserMessage = Boolean(cleanLastUser)
                    && local.modifiedAt > tombstone.nativeModifiedAt + TOMBSTONE_REVIVE_MTIME_SKEW_MS
                    && hashLocalUserMessage(cleanLastUser) !== tombstone.lastUserMessageHash
                if (!hasGenuineNewUserMessage) {
                    skipped += 1
                    continue
                }
                host.store.sessions.removeDeletedLocalSessionTombstone(namespace, local.flavor, local.nativeSessionId)
                tombstones?.delete(key)
            }

            const metadata = buildMirrorMetadata(local, machine, null)
            const tag = `local:${local.flavor}:${machine.id}:${local.nativeSessionId}`
            const session = host.getOrCreateSession(tag, metadata, {}, namespace)
            host.refreshSessionInCache(session.id)
            existingByKey.set(key, session)
            created += 1
        }

        // Demote stale inactive mirror rows that the native scanner dropped (e.g. 0-message empty shells) (#4).
        if (response.sessions.length > 0) {
            for (const [key, existing] of existingByKey.entries()) {
                if (seenKeys.has(key) || existing.active) continue
                const prevMirror = existing.metadata?.localSessionMirror
                if (!prevMirror || prevMirror.messageCount === 0) continue
                const belongsToMachine = existing.metadata?.machineId === machine.id
                const flavor = existing.metadata?.flavor
                if (!belongsToMachine || (flavor !== 'dsh' && flavor !== 'codex' && flavor !== 'agy')) continue
                const nextMetadata: Metadata = {
                    ...existing.metadata!,
                    localSessionMirror: {
                        ...prevMirror,
                        messageCount: 0,
                    },
                }
                if (host.updateSessionMetadata(existing.id, nextMetadata, existing.metadataVersion, namespace)) {
                    host.refreshSessionInCache(existing.id)
                    updated += 1
                }
            }
        }

        return {
            synced: response.sessions.length,
            created,
            updated,
            skipped
        }
    }

    async hydrateMessagesIfNeeded(
        _host: LocalSessionSyncHost,
        _sessionId: string,
        _namespace: string
    ): Promise<void> {
        // v0.11.0 native-first: history is read asynchronously from native files
        // by NativeTranscriptReader instead of bulk-hydrating Hub SQLite messages.
    }
}

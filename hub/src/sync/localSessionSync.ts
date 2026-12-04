import { dirname } from 'node:path'
import type {
    ListLocalAgentSessionsRpcResponse,
    LoadLocalAgentSessionMessagesRpcResponse,
    LocalAgentSessionFlavor,
    LocalAgentSessionSummary,
    Metadata
} from '@hapi/protocol'
import type { Store } from '../store'
import { truncateOversizedMessageContent } from '../store/contentCodec'
import type { Machine, Session } from './syncEngine'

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

function buildMirrorMetadata(
    local: LocalAgentSessionSummary,
    machine: Machine,
    existing: Metadata | null
): Metadata {
    const field = nativeIdFieldByFlavor[local.flavor]
    const summaryText = local.lastUserMessage?.trim() || local.title
    const existingMirror = existing?.localSessionMirror
    const resolvedName = existing?.titleLocked && existing.name
        ? existing.name
        : (local.title || existing?.name)
    const trimmedCwd = local.cwd?.trim() || ''
    const isScratch = local.workspaceKind === 'scratch' || !trimmedCwd
    const resolvedPath = isScratch
        ? (trimmedCwd || existing?.path || '')
        : (trimmedCwd || existing?.path || dirname(local.file))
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
        sessionOrigin: existing?.sessionOrigin ?? local.origin,
        workspaceKind: existing?.workspaceKind ?? (isScratch ? 'scratch' : 'project'),
        localSessionMirror: {
            file: local.file,
            modifiedAt: local.modifiedAt,
            hydratedModifiedAt: existingMirror?.hydratedModifiedAt ?? 0,
            resumable: local.resumable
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
        const lockKey = `${namespace}:${machineId}`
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
        } catch {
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

        let created = 0
        let updated = 0
        let skipped = 0

        for (const local of response.sessions) {
            const isScratch = local.workspaceKind === 'scratch' || (!local.cwd?.trim() && local.flavor === 'agy')
            if (!local.cwd?.trim() && !isScratch) {
                skipped += 1
                continue
            }
            const key = sessionLookupKey(local.flavor, local.nativeSessionId)
            const existing = existingByKey.get(key)

            if (existing) {
                const prevMirror = existing.metadata?.localSessionMirror
                const needsMetaRefresh = !existing.active && (
                    !prevMirror
                    || prevMirror.modifiedAt < local.modifiedAt
                    || (!existing.metadata?.titleLocked && existing.metadata?.name !== local.title)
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

            const metadata = buildMirrorMetadata(local, machine, null)
            const tag = `local:${local.flavor}:${machine.id}:${local.nativeSessionId}`
            const session = host.getOrCreateSession(tag, metadata, {}, namespace)
            host.refreshSessionInCache(session.id)
            existingByKey.set(key, session)
            created += 1
        }

        return {
            synced: response.sessions.length,
            created,
            updated,
            skipped
        }
    }

    async hydrateMessagesIfNeeded(
        host: LocalSessionSyncHost,
        sessionId: string,
        namespace: string
    ): Promise<void> {
        const session = host.getSessionByNamespace(sessionId, namespace)
        if (!session?.metadata?.localSessionMirror) return
        const flavor = session.metadata.flavor
        if (flavor !== 'agy' && flavor !== 'codex' && flavor !== 'dsh') return
        const nativeSessionId = getNativeSessionId(session.metadata, flavor)
        const machineId = session.metadata.machineId
        if (!nativeSessionId || !machineId) return

        const mirror = session.metadata.localSessionMirror
        const hasMessages = host.store.messages.getMessages(sessionId, 1).length > 0
        if (hasMessages && (mirror.hydratedModifiedAt ?? 0) >= mirror.modifiedAt) {
            return
        }

        const inflight = this.hydrateLocks.get(sessionId)
        if (inflight) return inflight

        const work = (async () => {
            const machine = host.getMachineByNamespace(machineId, namespace)
            if (!machine || !machine.active) return

            let loaded: LoadLocalAgentSessionMessagesRpcResponse
            try {
                loaded = await host.loadLocalAgentSessionMessagesForMachine(machineId, flavor, nativeSessionId)
            } catch {
                return
            }
            if (!loaded.success) return

            for (const item of loaded.messages) {
                try {
                    host.store.messages.addImportedMessage(
                        sessionId,
                        truncateOversizedMessageContent(item.content),
                        item.localId,
                        item.createdAt
                    )
                } catch {
                    // Ignore duplicate localId conflicts cleanly
                }
            }

            const latest = host.getSessionByNamespace(sessionId, namespace)
            if (latest?.metadata) {
                const nextMetadata: Metadata = {
                    ...latest.metadata,
                    localSessionMirror: {
                        file: loaded.session.file,
                        modifiedAt: loaded.session.modifiedAt,
                        hydratedModifiedAt: loaded.session.modifiedAt,
                        resumable: loaded.session.resumable
                    }
                }
                host.updateSessionMetadata(sessionId, nextMetadata, latest.metadataVersion, namespace)
                host.refreshSessionInCache(sessionId)
            }
        })().finally(() => {
            if (this.hydrateLocks.get(sessionId) === work) {
                this.hydrateLocks.delete(sessionId)
            }
        })

        this.hydrateLocks.set(sessionId, work)
        return work
    }
}

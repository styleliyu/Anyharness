import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from './index'
import { LocalSessionSynchronizer, TOMBSTONE_REVIVE_MTIME_SKEW_MS, type LocalSessionSyncHost } from '../sync/localSessionSync'
import type { LocalAgentSessionSummary, Metadata } from '@hapi/protocol'
import type { Machine, Session } from '../sync/syncEngine'

describe('Schema migration v39 -> v40 & deleted_local_sessions tombstones', () => {
    it('migrates an existing v39 database to v40 and creates deleted_local_sessions table', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-mig-v40-'))
        const dbPath = path.join(tmpDir, 'hapi.db')
        try {
            // Seed a baseline DB, then roll it back to v39 without deleted_local_sessions
            const seed = new Store(dbPath)
            seed.close()

            const raw = new Database(dbPath)
            raw.exec('DROP TABLE IF EXISTS deleted_local_sessions;')
            raw.exec('PRAGMA user_version = 39;')
            raw.close()

            const upgraded = new Store(dbPath)
            try {
                const check = new Database(dbPath, { readonly: true })
                const ver = (check.query('PRAGMA user_version').get() as { user_version: number }).user_version
                const table = check.query(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'deleted_local_sessions'"
                ).get() as { name?: string } | null
                check.close()
                expect(ver).toBe(40)
                expect(table?.name).toBe('deleted_local_sessions')
            } finally {
                upgraded.close()
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true })
        }
    })

    it('records namespace-scoped tombstone on deleteSession, blocks resurrection on mtime jitter, and revives only on genuine new user message', async () => {
        const store = new Store(':memory:')
        try {
            const baseTime = 1_700_000_000_000
            const machine: Machine = {
                id: 'm1',
                seq: 1,
                metadata: { host: 'win-host', platform: 'win32' },
                metadataVersion: 1,
                runnerState: null,
                runnerStateVersion: 0,
                active: true,
                activeAt: baseTime,
                namespace: 'ns-a'
            } as unknown as Machine

            let scanned: LocalAgentSessionSummary[] = [{
                flavor: 'agy',
                nativeSessionId: '11111111-2222-4333-8444-555555555555',
                title: 'First chat',
                lastUserMessage: 'Initial question',
                cwd: 'D:\\Work\\Proj',
                file: 'C:\\Users\\x\\.gemini\\antigravity\\brain\\11111111\\transcript.jsonl',
                modifiedAt: baseTime,
                origin: 'local-gui',
                resumable: true,
                workspaceKind: 'project'
            }]

            const makeHost = (ns: string): LocalSessionSyncHost => ({
                store,
                getMachineByNamespace: (id, namespace) => id === 'm1' && namespace === ns ? { ...machine, namespace: ns } : undefined,
                getSessionsByNamespace: (namespace) => store.sessions.getSessionsByNamespace(namespace) as unknown as Session[],
                getSessionByNamespace: (id, namespace) => (store.sessions.getSessionByNamespace(id, namespace) ?? undefined) as unknown as Session | undefined,
                getOrCreateSession: (tag, metadata, agentState, namespace) =>
                    store.sessions.getOrCreateSession(tag, metadata, agentState, namespace) as unknown as Session,
                updateSessionMetadata: (id, metadata, expectedVersion, namespace) =>
                    store.sessions.updateSessionMetadata(id, metadata, expectedVersion, namespace).result === 'success',
                refreshSessionInCache: () => {},
                listLocalAgentSessionsForMachine: async () => ({ success: true, sessions: scanned }),
                loadLocalAgentSessionMessagesForMachine: async () => ({ success: false, error: 'unused' })
            })

            const sync = new LocalSessionSynchronizer()
            const r1 = await sync.syncMachine(makeHost('ns-a'), 'm1', 'ns-a')
            expect(r1.created).toBe(1)
            const created = store.sessions.getSessionsByNamespace('ns-a')[0]!
            expect((created.metadata as Metadata).agySessionId).toBe('11111111-2222-4333-8444-555555555555')

            // Delete in ns-a -> atomically writes tombstone
            expect(store.sessions.deleteSession(created.id, 'ns-a')).toBe(true)
            const tombstonesA = store.sessions.getDeletedLocalSessionTombstones('ns-a')
            expect(tombstonesA.size).toBe(1)

            // Namespace isolation (RL-6): ns-b is unaffected
            expect(store.sessions.getDeletedLocalSessionTombstones('ns-b').size).toBe(0)
            const rOtherNs = await sync.syncMachine(makeHost('ns-b'), 'm1', 'ns-b')
            expect(rOtherNs.created).toBe(1)

            // Re-sync with identical file -> stays deleted (skipped)
            const r2 = await sync.syncMachine(makeHost('ns-a'), 'm1', 'ns-a')
            expect(r2.created).toBe(0)
            expect(r2.skipped).toBe(1)
            expect(store.sessions.getSessionsByNamespace('ns-a')).toHaveLength(0)

            // Small mtime jitter (+30s) or big mtime bump (+120s) with SAME user message -> stays deleted
            scanned = [{ ...scanned[0]!, modifiedAt: baseTime + 30_000, lastUserMessage: 'New text too soon' }]
            expect((await sync.syncMachine(makeHost('ns-a'), 'm1', 'ns-a')).created).toBe(0)

            scanned = [{ ...scanned[0]!, modifiedAt: baseTime + TOMBSTONE_REVIVE_MTIME_SKEW_MS + 10_000, lastUserMessage: 'Initial question' }]
            expect((await sync.syncMachine(makeHost('ns-a'), 'm1', 'ns-a')).created).toBe(0)

            // Big mtime bump (>60s) AND genuinely new user message -> revives cleanly and clears tombstone
            scanned = [{
                ...scanned[0]!,
                modifiedAt: baseTime + TOMBSTONE_REVIVE_MTIME_SKEW_MS + 20_000,
                lastUserMessage: 'Follow-up prompt on desktop'
            }]
            const rRevived = await sync.syncMachine(makeHost('ns-a'), 'm1', 'ns-a')
            expect(rRevived.created).toBe(1)
            expect(store.sessions.getSessionsByNamespace('ns-a')).toHaveLength(1)
            expect(store.sessions.getDeletedLocalSessionTombstones('ns-a').size).toBe(0)
        } finally {
            store.close()
        }
    })
})

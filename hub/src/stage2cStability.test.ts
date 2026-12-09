import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store'
import { LiveStreamBuffer } from './sync/liveStreamBuffer'
import { SSEManager } from './sse/sseManager'
import { VisibilityTracker } from './visibility/visibilityTracker'
import { LocalSessionSynchronizer, type LocalSessionSyncHost } from './sync/localSessionSync'

describe('Stage 2C Hub storage v41, memory leaks & concurrency regressions', () => {
    it('FR-2C.1: SQLite schema is v41 with <= 13 logical tables, queue_operations present, and dead tables absent', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-v41-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const store = new Store(dbPath)
            store.close()

            const db = new Database(dbPath, { readonly: true })
            try {
                const version = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version
                expect(version).toBe(41)

                const tables = (db.query(
                    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'message_content_search%'`
                ).all() as Array<{ name: string }>).map((r) => r.name)
                expect(tables).toContain('queue_operations')
                expect(tables).not.toContain('events')
                expect(tables).not.toContain('event_links')
                expect(tables).not.toContain('users')
                expect(tables.length).toBeLessThanOrEqual(13)
            } finally {
                db.close()
            }
        } finally {
            if (process.platform === 'win32') Bun.gc(true)
            try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows WAL handle */ }
        }
    })

    it('FR-2C.1: addMessage skips FTS5 indexing for native-first sessions (codex/agy/dsh)', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-fts-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const store = new Store(dbPath)
            const session = store.sessions.getOrCreateSession(
                'tag-codex',
                { path: '/tmp/ws', host: 'win', flavor: 'codex' },
                null,
                'default'
            )
            store.messages.addMessage(
                session.id,
                { role: 'user', content: { type: 'text', text: 'unique-native-first-token-xyz' } },
                'local-1'
            )
            store.close()

            const db = new Database(dbPath, { readonly: true })
            try {
                const lookup = db.query('SELECT COUNT(*) AS cnt FROM message_content_search_lookup').get() as { cnt: number }
                expect(lookup.cnt).toBe(0)
            } finally {
                db.close()
            }
        } finally {
            if (process.platform === 'win32') Bun.gc(true)
            try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows WAL handle */ }
        }
    })

    it('FR-2C.2: isOpenCodeClearDeliveryGated full-table scan method is removed from Store', () => {
        const store = new Store(':memory:')
        try {
            expect('isOpenCodeClearDeliveryGated' in store).toBe(false)
        } finally {
            store.close()
        }
    })

    it('FR-2C.2: LiveStreamBuffer bounds active sessions via LRU cap and clears cleanly over 200 lifecycles', () => {
        const buf = new LiveStreamBuffer(50, 15_000, 30_000)
        for (let i = 0; i < 200; i += 1) {
            const sid = `sess-${i}`
            buf.append(sid, { role: 'agent', content: { type: 'text', text: `msg ${i}` } })
            buf.clearSession(sid)
        }
        expect(buf.getStats().activeSessions).toBe(0)

        // Even without explicit clearSession, LRU cap prevents unbounded growth
        for (let i = 0; i < 300; i += 1) {
            buf.append(`leaked-${i}`, { role: 'agent', content: { type: 'text', text: `msg ${i}` } })
        }
        expect(buf.getStats().activeSessions).toBeLessThanOrEqual(128)
    })

    it('FR-2C.3: SSEManager queues live broadcasts until drainPending even on fresh connections with empty replay', async () => {
        const manager = new SSEManager(60_000, new VisibilityTracker())
        const delivered: string[] = []
        try {
            const sub = manager.subscribe({
                id: 'sub-fresh-1',
                namespace: 'default',
                all: true,
                queueUntilDrain: true,
                send: async (event) => {
                    delivered.push(event.type)
                },
                sendHeartbeat: async () => {},
                close: () => {},
            })
            expect(sub.replay.length).toBe(0)

            // Live broadcast arrives BEFORE route finishes writing connection-changed
            manager.broadcast({
                type: 'session-updated',
                sessionId: 's-1',
                namespace: 'default',
                data: { active: true },
            })
            // Must NOT have been delivered yet before connection-changed + drainPending
            expect(delivered).toEqual([])

            delivered.push('connection-changed')
            await manager.drainPending(sub.id)
            expect(delivered).toEqual(['connection-changed', 'session-updated'])
        } finally {
            manager.stop()
        }
    })

    it('FR-2C.3: LocalSessionSynchronizer syncLocks differentiates options.flavors', async () => {
        const synchronizer = new LocalSessionSynchronizer()
        const requestedFlavors: string[] = []
        let releaseFirst!: () => void
        const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })

        const host = {
            getMachineByNamespace: () => ({ id: 'm1', active: true } as any),
            getSessionsByNamespace: () => [],
            getSessionByNamespace: () => undefined,
            getOrCreateSession: () => ({ id: 's1' } as any),
            listLocalAgentSessionsForMachine: async (_machineId: string, options?: { flavors?: string[] }) => {
                const key = (options?.flavors ?? []).join(',')
                requestedFlavors.push(key)
                if (key === 'codex') {
                    await firstGate
                }
                return { success: true, sessions: [] }
            },
        } as unknown as LocalSessionSyncHost

        const p1 = synchronizer.syncMachine(host, 'm1', 'default', { flavors: ['codex'] })
        const p2 = synchronizer.syncMachine(host, 'm1', 'default', { flavors: ['agy'] })
        await p2
        releaseFirst()
        await p1

        expect(requestedFlavors).toContain('codex')
        expect(requestedFlavors).toContain('agy')
    })
})

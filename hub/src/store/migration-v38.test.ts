import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './index'

const DROPPED_V38_TABLES = [
    'session_scratchlist',
    'push_subscriptions',
    'fcm_devices',
    'harness_tasks',
    'harness_members',
    'harness_configuration',
    'harness_operations',
    'harness_connections',
    'harness_auth_sessions',
    'harness_config_snapshots'
] as const

function listTables(db: Database): Set<string> {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>
    return new Set(rows.map(r => r.name))
}

describe('Store V37→V38 migration: drop 10 dead tables with zero active data loss', () => {
    it('fresh DB does not create any of the 10 dropped tables', () => {
        const store = new Store(':memory:')
        try {
            const db = (store as unknown as { db: Database }).db
            const tables = listTables(db)
            for (const dead of DROPPED_V38_TABLES) {
                expect(tables.has(dead)).toBe(false)
            }
            expect(tables.has('harness_projects')).toBe(true)
            expect(tables.has('access_devices')).toBe(true)
            expect(tables.has('pairing_grants')).toBe(true)
            expect(tables.has('sessions')).toBe(true)
            expect(tables.has('messages')).toBe(true)
        } finally {
            store.close()
        }
    })

    it('upgrades an existing v37 database with all 10 dead tables and preserves active rows', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-v38-mig-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            // Seed a valid current DB, then downgrade PRAGMA user_version to 37 and recreate the 10 legacy tables with FK rows.
            const seeded = new Store(dbPath)
            const project = seeded.harness.importProject('default', 'm-1', 'D:\\work\\keep', 'KeepMe').project
            const session = seeded.sessions.getOrCreateSession('keep-tag', { path: 'D:\\work\\keep', flavor: 'codex' }, null, 'default')
            seeded.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'preserve me' } }, 'local-keep-1')
            seeded.close()

            const raw = new Database(dbPath)
            raw.exec(`
                CREATE TABLE push_subscriptions (id INTEGER PRIMARY KEY, namespace TEXT, endpoint TEXT, p256dh TEXT, auth TEXT, created_at INTEGER);
                CREATE TABLE fcm_devices (id INTEGER PRIMARY KEY, namespace TEXT, token TEXT, platform TEXT, device_id TEXT, push_key TEXT, created_at INTEGER, updated_at INTEGER);
                CREATE TABLE session_scratchlist (session_id TEXT, entry_id TEXT, text TEXT, created_at INTEGER, updated_at INTEGER, PRIMARY KEY (session_id, entry_id));
                CREATE TABLE harness_tasks (id TEXT PRIMARY KEY, namespace TEXT, project_id TEXT, data TEXT, FOREIGN KEY(project_id) REFERENCES harness_projects(id));
                CREATE TABLE harness_members (id TEXT PRIMARY KEY, namespace TEXT, task_id TEXT, session_id TEXT, data TEXT, FOREIGN KEY(task_id) REFERENCES harness_tasks(id));
                CREATE TABLE harness_configuration (namespace TEXT, scope TEXT, target_id TEXT, revision INTEGER, data TEXT, PRIMARY KEY(namespace, scope, target_id));
                CREATE TABLE harness_operations (namespace TEXT, id TEXT, request TEXT, data TEXT, PRIMARY KEY(namespace, id));
                CREATE TABLE harness_connections (id TEXT PRIMARY KEY, namespace TEXT, machine_id TEXT, data TEXT, configuration TEXT);
                CREATE TABLE harness_auth_sessions (id TEXT PRIMARY KEY, namespace TEXT, connection_id TEXT, owner_id TEXT, data TEXT, FOREIGN KEY(connection_id) REFERENCES harness_connections(id));
                CREATE TABLE harness_config_snapshots (id TEXT PRIMARY KEY, namespace TEXT, project_id TEXT, data TEXT, FOREIGN KEY(project_id) REFERENCES harness_projects(id));

                INSERT INTO harness_tasks VALUES ('t1', 'default', '${project.projectId}', '{}');
                INSERT INTO harness_members VALUES ('m1', 'default', 't1', '${session.id}', '{}');
                INSERT INTO harness_connections VALUES ('c1', 'default', 'm-1', '{}', NULL);
                INSERT INTO harness_auth_sessions VALUES ('a1', 'default', 'c1', 'owner', '{}');
                INSERT INTO harness_config_snapshots VALUES ('s1', 'default', '${project.projectId}', '{}');
                INSERT INTO fcm_devices VALUES (1, 'default', 'tok', 'phone', 'dev1', NULL, 1, 1);

                PRAGMA user_version = 37;
            `)
            raw.close()

            // Re-open with Store: should cleanly migrate v37 → v38 (or latest).
            const upgraded = new Store(dbPath)
            try {
                const db = (upgraded as unknown as { db: Database }).db
                const tables = listTables(db)
                for (const dead of DROPPED_V38_TABLES) {
                    expect(tables.has(dead)).toBe(false)
                }
                expect(upgraded.harness.project('default', project.projectId)?.displayName).toBe('KeepMe')
                expect(upgraded.sessions.getSession(session.id)?.id).toBe(session.id)
                expect(upgraded.messages.getMessages(session.id, 10)).toHaveLength(1)
            } finally {
                upgraded.close()
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

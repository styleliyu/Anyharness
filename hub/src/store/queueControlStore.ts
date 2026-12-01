import type { Database } from 'bun:sqlite'
import {
    QueueControlSchema,
    QueueControlRequestSchema,
    QueueMessageSnapshotSchema,
    type QueueControl,
    type QueueControlRequest,
    type QueueMessageSnapshot
} from '@hapi/protocol'
import { prepareCached } from './statementCache'

/** Hub-owned state; CLI metadata and agent-state replacements cannot overwrite it. */
export class QueueControlStore {
    constructor(private readonly db: Database) {}

    getOperation(sessionId: string, namespace: string, operationId: string): QueueControlRequest | undefined {
        const row = prepareCached(this.db, `SELECT request FROM queue_operations
            WHERE session_id = ? AND operation_id = ?
              AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)`
        ).get(sessionId, operationId, sessionId, namespace) as { request: string } | undefined
        return row ? QueueControlRequestSchema.parse(JSON.parse(row.request)) : undefined
    }

    rememberOperation(sessionId: string, namespace: string, request: QueueControlRequest): void {
        const parsed = QueueControlRequestSchema.parse(request)
        const result = prepareCached(this.db, `INSERT INTO queue_operations (session_id, operation_id, request)
            SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)`
        ).run(sessionId, parsed.operationId, JSON.stringify(parsed), sessionId, namespace)
        if (result.changes !== 1) throw new Error('Queue operation session not found')
    }

    /** undefined means no session in this namespace; null means not initialized. */
    get(sessionId: string, namespace: string): QueueControl | null | undefined {
        const row = prepareCached(this.db,
            'SELECT queue_control FROM sessions WHERE id = ? AND namespace = ?'
        ).get(sessionId, namespace) as { queue_control: string | null } | undefined
        if (!row) return undefined
        return row.queue_control === null ? null : QueueControlSchema.parse(JSON.parse(row.queue_control))
    }

    compareAndSet(
        sessionId: string,
        namespace: string,
        expectedRevision: number | null,
        next: QueueControl
    ): boolean {
        const state = QueueControlSchema.parse(next)
        if (state.revision !== (expectedRevision === null ? 0 : expectedRevision + 1)) {
            throw new Error('Queue-control revision must advance exactly once')
        }
        const predicate = expectedRevision === null
            ? 'queue_control IS NULL'
            : "json_extract(queue_control, '$.revision') = ?"
        const statement = prepareCached(this.db, `
            UPDATE sessions SET queue_control = ?, updated_at = ?
            WHERE id = ? AND namespace = ? AND ${predicate}
        `)
        const values: Array<string | number> = [JSON.stringify(state), Date.now(), sessionId, namespace]
        if (expectedRevision !== null) values.push(expectedRevision)
        return statement.run(...values).changes === 1
    }

    /** Snapshot writes and control transitions are composed in Store.runInTransaction. */
    saveMessageSnapshots(sessionId: string, namespace: string, snapshots: QueueMessageSnapshot[]): void {
        const parsed = snapshots.map(snapshot => QueueMessageSnapshotSchema.parse(snapshot))
        this.db.transaction(() => {
            const statement = prepareCached(this.db, `
                UPDATE messages SET queue_mode = COALESCE(queue_mode, ?), queue_held = ?
                WHERE session_id = ? AND local_id = ? AND invoked_at IS NULL
                  AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)
            `)
            for (const snapshot of parsed) {
                statement.run(
                    JSON.stringify(snapshot.mode), snapshot.held ? 1 : 0,
                    sessionId, snapshot.localId, sessionId, namespace
                )
            }
        })()
    }

    holdPendingMessages(sessionId: string, namespace: string): number {
        return prepareCached(this.db, `
            UPDATE messages SET queue_held = 1
            WHERE session_id = ? AND invoked_at IS NULL AND local_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)
        `).run(sessionId, sessionId, namespace).changes
    }

    /** Missing modes must be reconciled, never replaced with today's model preference. */
    releaseHeldMessages(sessionId: string, namespace: string): number {
        return this.db.transaction(() => {
            const missing = prepareCached(this.db, `
                SELECT 1 FROM messages
                WHERE session_id = ? AND queue_held = 1 AND invoked_at IS NULL AND queue_mode IS NULL
                  AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)
                LIMIT 1
            `).get(sessionId, sessionId, namespace)
            if (missing) throw new Error('Cannot resume queued messages before their modes are reconciled')
            return prepareCached(this.db, `
                UPDATE messages SET queue_held = 0
                WHERE session_id = ? AND queue_held = 1 AND invoked_at IS NULL
                  AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)
            `).run(sessionId, sessionId, namespace).changes
        })()
    }
}

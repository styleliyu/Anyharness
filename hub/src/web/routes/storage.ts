import { stat } from 'node:fs/promises'
import type { SqliteStorageUsageResponse } from '@hapi/protocol/apiTypes'
import { Hono } from 'hono'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'

async function fileSize(path: string, required = false): Promise<number> {
    try {
        return (await stat(path)).size
    } catch (error) {
        if (!required && error instanceof Error && 'code' in error && error.code === 'ENOENT') return 0
        throw error
    }
}

export function createStorageRoutes(dbPath: string, store?: Store): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/storage/sqlite', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Storage usage is only available to the hub owner' }, 403)
        }
        c.header('Cache-Control', 'no-store')
        try {
            const isMemory = dbPath === ':memory:' || dbPath.startsWith('file::memory:')
            const [databaseBytes, walBytes, shmBytes] = isMemory
                ? [0, 0, 0]
                : await Promise.all([
                    fileSize(dbPath, true),
                    fileSize(`${dbPath}-wal`),
                    fileSize(`${dbPath}-shm`),
                ])
            const legacyMessageCount = store ? store.messages.countLegacyNonQueuedMessages() : 0
            const response: SqliteStorageUsageResponse & { legacyMessageCount: number; storageMode: 'native-first' } = {
                path: dbPath,
                databaseBytes,
                walBytes,
                shmBytes,
                totalBytes: databaseBytes + walBytes + shmBytes,
                legacyMessageCount,
                storageMode: 'native-first'
            }
            return c.json(response)
        } catch (error) {
            return c.json({
                error: error instanceof Error ? error.message : 'Failed to read SQLite storage usage'
            }, 500)
        }
    })

    app.post('/storage/purge-legacy-messages', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Storage maintenance is only available to the hub owner' }, 403)
        }
        if (!store) {
            return c.json({ error: 'Store not available' }, 503)
        }
        c.header('Cache-Control', 'no-store')
        try {
            const isMemory = dbPath === ':memory:' || dbPath.startsWith('file::memory:')
            const beforeBytes = isMemory
                ? 0
                : (await fileSize(dbPath)) + (await fileSize(`${dbPath}-wal`)) + (await fileSize(`${dbPath}-shm`))
            const purged = store.messages.purgeLegacyNonQueuedMessages()
            const afterBytes = isMemory
                ? 0
                : (await fileSize(dbPath)) + (await fileSize(`${dbPath}-wal`)) + (await fileSize(`${dbPath}-shm`))
            return c.json({
                ok: true,
                deletedMessages: purged.deletedMessages,
                remainingMessages: purged.remainingMessages,
                freedBytes: Math.max(0, beforeBytes - afterBytes),
                totalBytes: afterBytes
            })
        } catch (error) {
            return c.json({
                error: error instanceof Error ? error.message : 'Failed to purge legacy messages'
            }, 500)
        }
    })

    return app
}

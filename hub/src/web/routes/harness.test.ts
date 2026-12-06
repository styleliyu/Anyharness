import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { Store } from '../../store'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createHarnessRoutes } from './harness'

function createHarnessTestApp(store: Store, engine: Partial<SyncEngine> | null = null) {
    const app = new Hono<WebAppEnv>()
    app.use('/api/*', async (c, next) => {
        c.set('namespace', 'default')
        c.set('manager', true)
        await next()
    })
    app.route('/api', createHarnessRoutes(store, () => engine as SyncEngine | null))
    return app
}

describe('Harness projects routes', () => {
    it('imports, lists with summary, patches, and relinks projects', async () => {
        const store = new Store(':memory:')
        try {
            const machine = { id: 'machine-1', active: true, namespace: 'default' }
            const sessions = [
                {
                    id: 'sess-1',
                    active: true,
                    thinking: true,
                    updatedAt: 200,
                    agentState: { requests: {} },
                    metadata: { machineId: 'machine-1', path: 'D:\\work\\app', flavor: 'codex' }
                }
            ]
            const engine = {
                getMachineByNamespace: (id: string) => (id === 'machine-1' ? machine : undefined),
                getSessionsByNamespace: () => sessions,
                resolveProjectDirectory: async (_machineId: string, path: string) => ({
                    success: true,
                    path,
                    name: path.split(/[\\/]/).pop() ?? path
                }),
                handleRealtimeEvent: () => {}
            }
            const app = createHarnessTestApp(store, engine as unknown as Partial<SyncEngine>)

            const importRes = await app.request('/api/projects/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    operationId: randomUUID(),
                    machineId: 'machine-1',
                    entries: [{ clientEntryId: 'e1', path: 'D:\\work\\app', displayName: 'App' }]
                })
            })
            expect(importRes.status).toBe(200)
            const imported = await importRes.json() as { items: Array<{ status: string; project: { projectId: string; revision: number } }> }
            expect(imported.items[0]?.status).toBe('created')
            const projectId = imported.items[0]!.project.projectId

            const listRes = await app.request('/api/projects?includeSummary=true')
            expect(listRes.status).toBe(200)
            const listed = await listRes.json() as { items: Array<{ projectId: string; summary: { activeCount: number; runningCount: number; activeFlavors: string[] } }> }
            expect(listed.items).toHaveLength(1)
            expect(listed.items[0]?.summary).toMatchObject({
                activeCount: 1,
                runningCount: 1,
                activeFlavors: ['codex']
            })

            const patchRes = await app.request(`/api/projects/${projectId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expectedRevision: 0, displayName: 'Renamed App' })
            })
            expect(patchRes.status).toBe(200)
            const patched = await patchRes.json() as { project: { displayName: string; revision: number } }
            expect(patched.project.displayName).toBe('Renamed App')
            expect(patched.project.revision).toBe(1)

            const relinkRes = await app.request(`/api/projects/${projectId}/relink`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    operationId: randomUUID(),
                    expectedRevision: 1,
                    path: 'D:\\work\\app-v2'
                })
            })
            expect(relinkRes.status).toBe(200)
            const relinked = await relinkRes.json() as { project: { path: string; revision: number } }
            expect(relinked.project.path).toBe('D:\\work\\app-v2')
            expect(relinked.project.revision).toBe(2)
        } finally {
            store.close()
        }
    })
})

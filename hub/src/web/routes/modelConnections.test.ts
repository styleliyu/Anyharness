import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import type { Database } from 'bun:sqlite'
import { Store } from '../../store'
import type { SyncEngine } from '../../sync/syncEngine'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createModelConnectionsRoutes } from './modelConnections'

describe('model connection credential boundary', () => {
    async function setup(manager: boolean, namespace = 'default') {
        const store = new Store(':memory:')
        const key = new TextEncoder().encode('model-connection-test-signing-material')
        const token = await new SignJWT({ uid: 1, ns: namespace, ...(manager ? { mgr: true } : {}) })
            .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(key)
        const received: unknown[] = []
        let overrideBridge: ((action: string, input: Record<string, unknown>) => unknown) | undefined
        const engine = {
            getMachineByNamespace: (id: string, ns: string) => id === 'computer' && ns === 'default' ? { id, namespace: ns, active: true } : undefined,
            modelConnectionControl: async (_id: string, action: string, input: unknown) => {
                received.push({ action, input })
                const overridden = overrideBridge?.(action, input as Record<string, unknown>)
                if (overridden !== undefined) return overridden
                return action === 'providers' ? { success: true, providers: [{ providerId: 'openai', name: 'OpenAI', authMethods: ['api_key', 'oauth'] }] }
                    : { success: true, credentialsSaved: true, credentialStatus: 'configured', models: [], observedAt: Date.now() }
            },
            handleRealtimeEvent: () => {},
            refreshModelConnectionRuntimes: async () => []
        } as unknown as SyncEngine
        const app = new Hono<WebAppEnv>()
        app.use('/api/*', createAuthMiddleware(key))
        app.route('/api', createModelConnectionsRoutes(store, () => engine))
        const request = (path: string, body?: unknown) => app.request('/api' + path, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
        return { store, request, received, setBridge: (value: typeof overrideBridge) => { overrideBridge = value } }
    }

    it('does not let an ordinary signed task token create connections', async () => {
        const { store, request, received } = await setup(false)
        try {
            const response = await request('/model-connections', { operationId: 'create', machineId: 'computer', providerId: 'openai', displayName: 'Private' })
            expect(response.status).toBe(403)
            expect(received).toHaveLength(0)
            expect(store.harness.connections('default', 'computer')).toHaveLength(0)
        } finally { store.close() }
    })

    it('cannot use a manager token from another namespace against this machine', async () => {
        const { store, request, received } = await setup(true, 'other')
        try {
            const response = await request('/model-connections', { operationId: 'create', machineId: 'computer', providerId: 'openai', displayName: 'Private' })
            expect(response.status).toBe(404)
            expect(received).toHaveLength(0)
        } finally { store.close() }
    })

    it('passes a key only to the credential bridge, never storing it in operations or public metadata', async () => {
        const { store, request, received } = await setup(true)
        try {
            const created = await (await request('/model-connections', { operationId: 'create', machineId: 'computer', providerId: 'openai', displayName: 'Private' })).json() as { connection: { connectionId: string; revision: number } }
            const secret = 'test-key-that-must-never-be-durable-in-hub'
            const body = { operationId: 'key-save', expectedRevision: 0, kind: 'api-key', secret }
            const path = `/model-connections/${created.connection.connectionId}/credential`
            const response = await request(path, body)
            expect(response.status).toBe(200)
            expect(await response.text()).not.toContain(secret)
            expect(received).toHaveLength(2)
            expect(JSON.stringify(received.at(-1))).toContain(secret)
            await request(path, body)
            expect(received).toHaveLength(2)
            const db = (store as unknown as { db: Database }).db
            expect(JSON.stringify(db.query('SELECT request,data FROM harness_operations').all())).not.toContain(secret)
            expect(JSON.stringify(store.harness.connections('default', 'computer'))).not.toContain(secret)
        } finally { store.close() }
    })

    it('applies fast OAuth completion once even when the first status already says credentials were saved', async () => {
        const { store, request, setBridge } = await setup(true)
        try {
            const created = await (await request('/model-connections', { operationId: 'create-oauth', machineId: 'computer', providerId: 'openai', displayName: 'OAuth' })).json() as { connection: { connectionId: string } }
            let authSessionId = ''
            const status = () => ({ authSessionId, connectionId: created.connection.connectionId, state: 'completed',
                revision: 5, expiresAt: Date.now() + 600_000, credentialsSaved: true, interaction: null, error: null })
            setBridge((action, input) => {
                if (action === 'auth-begin') {
                    authSessionId = input.authSessionId as string
                    const record = store.harness.authSession('default', authSessionId)!
                    store.harness.saveAuthSession('default', authSessionId, record.connectionId, record.ownerId,
                        { ...(record.metadata as object), notifiedRevision: 5 })
                    return { success: true, ...status() }
                }
                if (action === 'auth-status') return { success: true, ...status() }
                return undefined
            })
            expect((await request(`/model-connections/${created.connection.connectionId}/auth-sessions`, {
                operationId: 'fast-auth', expectedRevision: 0, method: 'oauth'
            })).status).toBe(202)
            expect((store.harness.authSession('default', authSessionId)!.metadata as { notifiedRevision: number }).notifiedRevision).toBe(5)
            expect((await request(`/auth-sessions/${authSessionId}`)).status).toBe(200)
            const after = store.harness.connection('default', created.connection.connectionId)!
            expect(after.credentialStatus).toBe('configured')
            expect(after.credentialRevision).toBe(1)
            expect(after.catalogStatus).toBe('available')
            expect(store.harness.operation('default', 'fast-auth')?.state).toBe('succeeded')
            await request(`/auth-sessions/${authSessionId}`)
            expect(store.harness.connection('default', created.connection.connectionId)?.revision).toBe(after.revision)
            expect(store.harness.connection('default', created.connection.connectionId)?.credentialRevision).toBe(1)
        } finally { store.close() }
    })
})

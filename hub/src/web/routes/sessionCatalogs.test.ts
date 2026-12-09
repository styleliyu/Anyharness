import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import type { DshModelsResponse } from '@hapi/protocol/apiTypes'
import { RpcTargetMissingError } from '../../sync/rpcGateway'
import type { Session, SyncEngine } from '../../sync/syncEngine'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createSessionsRoutes } from './sessions'

const jwtSecret = new Uint8Array(32).fill(7)
const namespace = 'team-a'
const capabilityCatalog = { machineId: 'machine-a', fetchedAt: 1234, agents: {} }
const dshModels: DshModelsResponse = {
    success: true,
    availableModels: [{ modelId: 'deepseek-v4', name: 'DeepSeek V4' }]
}

function createCatalogEngine() {
    const modelRequests: string[] = []
    const catalogRequests: Array<[string, { machineId?: string; refresh?: boolean } | undefined]> = []
    const session = {
        id: 'session-canonical',
        namespace,
        active: true,
        metadata: { flavor: 'dsh' }
    } as Session
    const engine = {
        resolveSessionAccess(sessionId, requestNamespace) {
            if (sessionId !== 'session' && sessionId !== 'inactive') return { ok: false, reason: 'not-found' }
            if (requestNamespace !== namespace) return { ok: false, reason: 'access-denied' }
            return {
                ok: true,
                sessionId: session.id,
                session: { ...session, active: sessionId === 'session' }
            }
        },
        async getCapabilitiesCatalog(requestNamespace, options) {
            catalogRequests.push([requestNamespace, options])
            return capabilityCatalog
        },
        async listDshModelsForSession(sessionId) {
            modelRequests.push(sessionId)
            return dshModels
        }
    } satisfies Partial<SyncEngine>
    return { engine, modelRequests, catalogRequests }
}

function mountAuthenticated(routes: Hono<WebAppEnv>) {
    const app = new Hono<WebAppEnv>()
    app.use('/api/*', createAuthMiddleware(jwtSecret))
    return app.route('/api', routes)
}

async function authorization(ns = namespace) {
    const jwt = await new SignJWT({ uid: 42, ns }).setProtectedHeader({ alg: 'HS256' }).sign(jwtSecret)
    return { Authorization: 'Bearer ' + jwt }
}

describe('session catalog routes', () => {
    it('serves the extracted catalog at the authenticated capabilities URL', async () => {
        const { createSessionCatalogsRoutes } = await import('./sessionCatalogs')
        const { engine, catalogRequests } = createCatalogEngine()
        const app = mountAuthenticated(createSessionCatalogsRoutes(() => engine as SyncEngine))
        const response = await app.request('/api/capabilities/catalog?machineId=%20machine-a%20&refresh=true', {
            headers: await authorization()
        })

        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({ success: true, ...capabilityCatalog })
        expect(catalogRequests).toEqual([[namespace, { machineId: 'machine-a', refresh: true }]])
    })

    it('looks up the capabilities catalog in the authorized namespace only', async () => {
        const { engine, catalogRequests } = createCatalogEngine()
        const app = mountAuthenticated(createSessionsRoutes(() => engine as SyncEngine))
        const url = '/api/capabilities/catalog?machineId=%20%20&refresh=1'

        expect((await app.request(url)).status).toBe(401)
        expect(catalogRequests).toEqual([])
        const response = await app.request(url, { headers: await authorization('team-b') })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({ success: true, ...capabilityCatalog })
        expect(catalogRequests).toEqual([['team-b', { machineId: undefined, refresh: true }]])
    })

    it('requires an authenticated, active session of the requested flavor before model discovery', async () => {
        const { engine, modelRequests } = createCatalogEngine()
        const app = mountAuthenticated(createSessionsRoutes(() => engine as SyncEngine))
        const route = '/api/sessions/session/dsh-models'
        const headers = await authorization()

        expect((await app.request(route)).status).toBe(401)
        const denied = await app.request(route, { headers: await authorization('team-b') })
        expect(denied.status).toBe(403)
        expect(await denied.json()).toMatchObject({ code: 'session_access_denied' })
        const missing = await app.request('/api/sessions/missing/dsh-models', { headers })
        expect(missing.status).toBe(404)
        expect(await missing.json()).toMatchObject({ code: 'session_not_found' })
        const inactive = await app.request('/api/sessions/inactive/dsh-models', { headers })
        expect(inactive.status).toBe(409)
        expect(await inactive.json()).toMatchObject({ code: 'session_inactive' })
        const wrongFlavor = await app.request('/api/sessions/session/codex-models', { headers })
        expect(wrongFlavor.status).toBe(400)
        expect(await wrongFlavor.json()).toEqual({ success: false, error: 'Codex models are only available for Codex sessions' })
        expect(modelRequests).toEqual([])

        const response = await app.request(route, { headers })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual(dshModels)
        expect(modelRequests).toEqual(['session-canonical'])
    })

    it('keeps the DSH model endpoint error response when its RPC target is absent', async () => {
        const { engine } = createCatalogEngine()
        engine.listDshModelsForSession = async () => {
            throw new RpcTargetMissingError('session-canonical:listDshModels', 'handler-not-registered')
        }
        const app = mountAuthenticated(createSessionsRoutes(() => engine as SyncEngine))
        const response = await app.request('/api/sessions/session/dsh-models', { headers: await authorization() })

        expect(response.status).toBe(500)
        expect(await response.json()).toEqual({
            success: false,
            error: 'RPC handler not registered: session-canonical:listDshModels'
        })
    })
})

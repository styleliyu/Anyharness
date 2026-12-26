import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import type { Session, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { PermissionRequestNotFoundError } from '../../sync/rpcGateway'
import { createPermissionsRoutes } from './permissions'

function createSession(flavor = 'claude'): Session {
    return {
        id: 'session-1',
        namespace: 'default',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: { path: '/tmp/project', host: 'localhost', flavor },
        metadataVersion: 1,
        agentState: {
            controlledByUser: false,
            requests: {
                'request-1': { tool: flavor === 'dsh' ? 'Bash' : 'AskUserQuestion', arguments: {}, createdAt: 1 }
            },
            completedRequests: {}
        },
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 1,
        model: null,
        modelReasoningEffort: null,
        effort: null,
        serviceTier: null,
        permissionMode: 'default',
        collaborationMode: 'default'
    } as Session
}

function createApp(opts?: {
    flavor?: string
    approvePermission?: SyncEngine['approvePermission']
    denyPermission?: SyncEngine['denyPermission']
}) {
    const session = createSession(opts?.flavor)
    const engine = {
        resolveSessionAccess: () => ({ ok: true, sessionId: session.id, session }),
        approvePermission: opts?.approvePermission ?? (async () => {}),
        denyPermission: opts?.denyPermission ?? (async () => {})
    } as Partial<SyncEngine>

    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', 'default')
        await next()
    })
    app.route('/api', createPermissionsRoutes(() => engine as SyncEngine))
    return app
}

function permissionClient(flavor: string) {
    const calls: unknown[][] = []
    const app = createApp({
        flavor,
        approvePermission: async (...args) => { calls.push(['approve', ...args]) },
        denyPermission: async (...args) => { calls.push(['deny', ...args]) }
    })
    const post = (action: 'approve' | 'deny', body: unknown) =>
        app.request(`/api/sessions/session-1/permissions/request-1/${action}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: typeof body === 'string' ? body : JSON.stringify(body)
        })
    return { calls, post }
}

describe('DSH single-request decisions', () => {
    it('keeps an unsupported approval pending until the user explicitly allows it once', async () => {
        const { calls, post } = permissionClient('dsh')
        for (const body of [
            { decision: 'approved_for_session' }, { decision: 'denied' }, { decision: 'abort' },
            { mode: 'default' }, { mode: 'auto' }, { mode: 'plan' }, { mode: 'acceptEdits' },
            { allowTools: ['Bash'] }, { answers: { '0': ['yes'] } },
            { decision: 'approved', permissionMode: 'auto' }, null, '{"decision":'
        ]) {
            expect((await post('approve', body)).status).toBe(400)
        }
        expect(calls).toEqual([])
        expect((await post('approve', {})).status).toBe(200)
        expect(calls).toEqual([['approve', 'session-1', 'request-1', undefined, undefined, undefined, undefined]])
    })

    it('rejects conflicting decisions on deny without consuming the request', async () => {
        const { calls, post } = permissionClient('dsh')
        for (const body of [
            { decision: 'approved' }, { decision: 'approved_for_session' }, { mode: 'auto' },
            { allowTools: ['Bash'] }, { decision: 'denied', answers: {} }, null, '{"decision":'
        ]) {
            expect((await post('deny', body)).status).toBe(400)
        }
        expect(calls).toEqual([])
        expect((await post('deny', {})).status).toBe(200)
        expect(calls).toEqual([['deny', 'session-1', 'request-1', undefined]])
    })

    it('forwards the explicit one-shot choices and the separate abort operation', async () => {
        const { post, calls } = permissionClient('dsh')
        expect((await post('approve', { decision: 'approved' })).status).toBe(200)
        expect((await post('deny', { decision: 'denied' })).status).toBe(200)
        expect((await post('deny', { decision: 'abort' })).status).toBe(200)
        expect(calls).toEqual([
            ['approve', 'session-1', 'request-1', undefined, undefined, 'approved', undefined],
            ['deny', 'session-1', 'request-1', 'denied'],
            ['deny', 'session-1', 'request-1', 'abort']
        ])
    })

    it('still forwards supported session-wide decisions for Codex', async () => {
        const { calls, post } = permissionClient('codex')
        expect((await post('approve', { decision: 'approved_for_session' })).status).toBe(200)
        expect(calls).toEqual([
            ['approve', 'session-1', 'request-1', undefined, undefined, 'approved_for_session', undefined]
        ])
    })
})

// tiann/hapi#1735: a stale/canceled permission request must not silently
// accept an answer — the operator needs to see it failed.
describe('permissions routes (tiann/hapi#1735)', () => {
    it('approves a pending request', async () => {
        const app = createApp()
        const res = await app.request('/api/sessions/session-1/permissions/request-1/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ answers: { '0': ['Alpha'] } })
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
    })

    it('returns 409 when the CLI no longer has the request pending on approve', async () => {
        const app = createApp({
            approvePermission: async () => { throw new PermissionRequestNotFoundError('request-1') }
        })
        const res = await app.request('/api/sessions/session-1/permissions/request-1/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ answers: { '0': ['Alpha'] } })
        })
        expect(res.status).toBe(409)
        expect(await res.json()).toEqual({ error: 'Permission request is no longer active: request-1' })
    })

    it('returns 409 when the CLI no longer has the request pending on deny', async () => {
        const app = createApp({
            denyPermission: async () => { throw new PermissionRequestNotFoundError('request-1') }
        })
        const res = await app.request('/api/sessions/session-1/permissions/request-1/deny', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        expect(res.status).toBe(409)
        expect(await res.json()).toEqual({ error: 'Permission request is no longer active: request-1' })
    })

    it('404s for a request id the session has never heard of, without calling the engine', async () => {
        let called = false
        const app = createApp({ approvePermission: async () => { called = true } })
        const res = await app.request('/api/sessions/session-1/permissions/unknown-request/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        expect(res.status).toBe(404)
        expect(called).toBe(false)
    })

    it('lets an unrelated engine error propagate instead of being swallowed as a 409', async () => {
        const app = createApp({
            approvePermission: async () => { throw new Error('boom') }
        })
        const res = await app.request('/api/sessions/session-1/permissions/request-1/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        // Hono's default error handling turns an unhandled throw into a 500,
        // not a 409 — the route only special-cases PermissionRequestNotFoundError.
        expect(res.status).toBe(500)
    })
})

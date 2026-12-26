import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import type { SyncEvent } from '@hapi/protocol'
import { CleanupSessionRequestSchema, type CleanupSessionRequest, type SessionsResponse } from '@hapi/protocol/apiTypes'
import { RpcRegistry } from '../../socket/rpcRegistry'
import { Store } from '../../store'
import { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createSessionsRoutes } from './sessions'

const contract = JSON.parse(readFileSync(
    new URL('../../../../shared/fixtures/sessions/cleanup.json', import.meta.url), 'utf8'
)) as { sessionId: string; request: CleanupSessionRequest; response: { ok: true } }

const metadata = { path: '/project', host: 'test' }

function createHarness() {
    const store = new Store(':memory:')
    const events: SyncEvent[] = []
    const engine = new SyncEngine(store, {} as never, new RpcRegistry(), {
        broadcast: (event: SyncEvent) => events.push(event)
    } as never)
    const { id } = engine.getOrCreateSession('review', metadata, null, 'alice', undefined, undefined, undefined, contract.sessionId)
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', c.req.header('test-namespace') ?? 'alice')
        await next()
    })
    app.route('/api', createSessionsRoutes(() => engine))

    async function snapshot(sessionId = id): Promise<CleanupSessionRequest> {
        const response = await app.request('/api/sessions')
        expect(response.status).toBe(200)
        const { sessions } = await response.json() as SessionsResponse
        const session = sessions.find(item => item.id === sessionId)
        expect(session).toBeDefined()
        const { createdAt, updatedAt, metadataVersion, agentStateVersion, contentRevision } = session!
        return CleanupSessionRequestSchema.parse({ createdAt, updatedAt, metadataVersion, agentStateVersion, contentRevision })
    }

    function cleanup(body: unknown, { sessionId = id, namespace = 'alice', query = '' } = {}) {
        return app.request(`/api/sessions/${sessionId}/cleanup${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'test-namespace': namespace },
            body: typeof body === 'string' ? body : JSON.stringify(body)
        })
    }

    const removals = () => events.filter(event => event.type === 'session-removed')
    function expectRetained(sessionId = id) {
        expect(store.sessions.getSession(sessionId)?.id).toBe(sessionId)
        expect(engine.getSession(sessionId)?.id).toBe(sessionId)
        expect(removals()).toEqual([])
    }
    return { app, store, engine, id, snapshot, cleanup, removals, expectRetained }
}

async function expectChanged(response: Response) {
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'session_changed' })
}

describe('POST /api/sessions/:id/cleanup', () => {
    let h: ReturnType<typeof createHarness>
    beforeEach(() => { h = createHarness() })
    afterEach(() => { h.engine.stop(); h.store.close() })

    it('deletes only the confirmed session and emits one namespace-scoped removal', async () => {
        const other = h.engine.getOrCreateSession('other', metadata, null, 'alice')
        const confirmed = await h.snapshot()
        expect(Object.keys(confirmed).sort()).toEqual(Object.keys(contract.request).sort())
        const response = await h.cleanup(confirmed)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual(contract.response)
        expect(h.store.sessions.getSession(h.id)).toBeNull()
        expect(h.engine.getSession(h.id)).toBeUndefined()
        expect(h.store.sessions.getSession(other.id)?.id).toBe(other.id)
        expect((await h.cleanup(confirmed)).status).toBe(404)
        expect(h.removals()).toEqual([{ type: 'session-removed', sessionId: h.id, namespace: 'alice' }])
    })

    it('requires a match for each of the five confirmation fields', async () => {
        const confirmed = await h.snapshot()
        for (const [key, value] of Object.entries(confirmed)) {
            await expectChanged(await h.cleanup({ ...confirmed, [key]: value + 1 }))
        }
        h.expectRetained()
    })

    it('rejects malformed, incomplete, out-of-range and extended bodies, including force', async () => {
        const confirmed = await h.snapshot()
        const invalid = [
            '{', null, [], { ...confirmed, force: true }, { ...confirmed, force: false }, { ...confirmed, extra: 1 },
            { ...confirmed, createdAt: String(confirmed.createdAt) }, { ...confirmed, updatedAt: Number.MAX_SAFE_INTEGER + 1 },
            { ...confirmed, metadataVersion: -1 }, { ...confirmed, agentStateVersion: 1.5 }, { ...confirmed, contentRevision: null },
            ...Object.keys(confirmed).map(key => ({ ...confirmed, [key]: undefined }))
        ]
        for (const body of invalid) {
            const response = await h.cleanup(body)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid_cleanup_request' })
        }
        h.expectRetained()
    })

    it('rejects any force query even with a valid confirmation', async () => {
        const confirmed = await h.snapshot()
        for (const query of ['?force=false', '?force=true', '?force=0', '?force']) {
            const response = await h.cleanup(confirmed, { query })
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid_cleanup_request' })
        }
        h.expectRetained()
    })

    it('denies another namespace even with all five correct values', async () => {
        const response = await h.cleanup(await h.snapshot(), { namespace: 'bob' })
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ code: 'session_access_denied' })
        h.expectRetained()
    })

    it('does not follow a merge alias even when the target has matching values', async () => {
        const confirmed = await h.snapshot()
        const resolve = h.engine.resolveSessionAccess.bind(h.engine)
        h.engine.resolveSessionAccess = (id, namespace) => resolve(id === 'merged' ? h.id : id, namespace)
        await expectChanged(await h.cleanup(confirmed, { sessionId: 'merged' }))
        h.expectRetained()
    })

    for (const mode of ['project', 'global'] as const) {
        it(`preserves a ${mode} pin set on another device after confirmation`, async () => {
            const confirmed = await h.snapshot()
            const pin = await h.app.request(`/api/sessions/${h.id}/pin`, {
                method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode })
            })
            expect(pin.status).toBe(200)
            expect(await h.snapshot()).toEqual(confirmed)
            await expectChanged(await h.cleanup(confirmed))
            expect(h.store.sessions.getSession(h.id)).toMatchObject({
                pinned: mode === 'project', globalPinned: mode === 'global'
            })
            h.expectRetained()
        })
    }

    it('protects an archived session even with a current confirmation', async () => {
        const archived = h.engine.getOrCreateSession('archived', { ...metadata, lifecycleState: 'archived' }, null, 'alice')
        await expectChanged(await h.cleanup(await h.snapshot(archived.id), { sessionId: archived.id }))
        h.expectRetained(archived.id)
    })

    it('protects a session that came online after confirmation', async () => {
        const confirmed = await h.snapshot()
        h.engine.handleSessionAlive({ sid: h.id, time: Date.now(), thinking: false })
        expect(h.engine.getSession(h.id)?.active).toBe(true)
        await expectChanged(await h.cleanup(confirmed))
        await expectChanged(await h.cleanup(await h.snapshot()))
        h.expectRetained()
    })

    it('preserves a newly received reply until its new revision is confirmed', async () => {
        const confirmed = await h.snapshot()
        const message = h.store.messages.addMessage(h.id, {
            role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'reply' } }
        })
        h.engine.handleRealtimeEvent({ type: 'message-received', sessionId: h.id, message })
        const refreshed = await h.snapshot()
        expect(refreshed.contentRevision).toBe(confirmed.contentRevision + 1)
        await expectChanged(await h.cleanup(confirmed))
        h.expectRetained()
        expect(h.store.messages.getMessages(h.id).map(item => item.id)).toEqual([message.id])
        expect((await h.cleanup(refreshed)).status).toBe(200)
        expect(h.store.messages.getMessages(h.id)).toEqual([])
    })

    for (const delivery of ['queued', 'scheduled']) {
        it(`protects a ${delivery} message even after refreshing the confirmation`, async () => {
            const confirmed = await h.snapshot()
            const scheduledAt = delivery === 'scheduled' ? Date.now() + 60_000 : null
            const message = h.store.messages.addMessage(h.id, {
                role: 'user', content: { type: 'text', text: 'pending' }
            }, 'local-request', scheduledAt)
            h.engine.handleRealtimeEvent({ type: 'message-received', sessionId: h.id, message })
            await expectChanged(await h.cleanup(confirmed))
            await expectChanged(await h.cleanup(await h.snapshot()))
            h.expectRetained()
            expect(h.store.messages.getMessages(h.id)).toMatchObject([{ id: message.id, scheduledAt, invokedAt: null }])
        })
    }
})

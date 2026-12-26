import { describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { toSessionSummary } from '@hapi/protocol'
import { SessionSchema } from '@hapi/protocol/schemas'
import type { Session, SyncEvent } from '@hapi/protocol/types'
import { registerCliHandlers } from '../../socket/handlers/cli'
import { RpcRegistry } from '../../socket/rpcRegistry'
import type { CliSocketWithData } from '../../socket/socketTypes'
import { TerminalRegistry } from '../../socket/terminalRegistry'
import { SSEManager } from '../../sse/sseManager'
import { Store } from '../../store'
import { EventPublisher } from '../../sync/eventPublisher'
import { SessionCache } from '../../sync/sessionCache'
import { SyncEngine } from '../../sync/syncEngine'
import { VisibilityTracker } from '../../visibility/visibilityTracker'
import type { WebAppEnv } from '../middleware/auth'
import { createSessionsRoutes } from './sessions'

type SessionSettings = Pick<Session, 'model' | 'modelReasoningEffort' | 'effort' | 'serviceTier'>

function settings({ model, modelReasoningEffort, effort, serviceTier }: SessionSettings) {
    return { model, modelReasoningEffort, effort, serviceTier }
}

describe('session settings in the Hub read model', () => {
    const fixture = JSON.parse(readFileSync(new URL('../../../../shared/fixtures/sessions/service-tier.json', import.meta.url), 'utf8'))
    const source = SessionSchema.parse(fixture.session)

    it('applies explicit null but preserves the tier when an incremental patch omits it on the wire', () => {
        const store = new Store(':memory:')
        try {
            const publisher = new EventPublisher(new SSEManager(0, new VisibilityTracker()), () => source.namespace)
            const cache = new SessionCache(store, publisher)
            const { id, namespace } = cache.getOrCreateSession('settings-patch', source.metadata, null, source.namespace)
            expect(cache.applySessionPatch(id, settings(source), namespace)).toBe(true)
            expect(cache.applySessionPatch(id, { serviceTier: null }, 'other')).toBe(false)
            expect(cache.applySessionPatch(id, { active: true, serviceTier: undefined }, namespace)).toBe(true)
            expect(cache.getSession(id)?.serviceTier).toBe('fast')

            for (const { patch, expectedSummary } of fixture.updates) {
                expect(cache.applySessionPatch(id, patch, namespace)).toBe(true)
                expect(toSessionSummary(cache.getSession(id)!)).toMatchObject(settings(expectedSummary))
            }
        } finally {
            store.close()
        }
    })

    it('keeps CLI heartbeats, storage, REST and session SSE consistent within the owning namespace', async () => {
        const store = new Store(':memory:')
        const rpcRegistry = new RpcRegistry()
        const io = { of: () => ({ to: () => ({ emit() {} }) }) } as never
        const sse = new SSEManager(0, new VisibilityTracker())
        const engine = new SyncEngine(store, io, rpcRegistry, sse)
        try {
            const { namespace, metadata } = source
            const { id } = engine.getOrCreateSession('settings-test', metadata, null, namespace)
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', c.req.header('x-test-namespace') ?? namespace)
                await next()
            })
            app.route('/', createSessionsRoutes(() => engine))

            const updates: SyncEvent[] = []
            const foreign: SyncEvent[] = []
            sse.subscribe({
                id: 'owner', namespace, sessionId: id,
                send: event => { updates.push(structuredClone(event)) },
                sendHeartbeat() {}
            })
            sse.subscribe({
                id: 'other', namespace: 'other', all: true,
                send: event => { foreign.push(event) },
                sendHeartbeat() {}
            })

            const socket = Object.assign(new EventEmitter(), { data: { namespace }, handshake: { auth: {} } })
            registerCliHandlers(socket as unknown as CliSocketWithData, {
                io, store, rpcRegistry,
                terminalRegistry: new TerminalRegistry({ idleTimeoutMs: 0 }),
                onSessionAlive: payload => engine.handleSessionAlive(payload)
            })
            const heartbeat = (values: Record<string, unknown>) => socket.emit('session-alive', {
                sid: id, time: Date.now(), thinking: false, ...values
            })
            heartbeat({ serviceTier: true, model: 'malformed' })
            expect(updates).toHaveLength(0)
            expect(engine.getSession(id)?.model).toBeNull()
            expect(engine.getSession(id)?.serviceTier).toBeNull()

            for (const { patch, expectedSummary } of [
                { patch: settings(source), expectedSummary: source },
                ...fixture.updates
            ]) {
                const expected = settings(expectedSummary)
                updates.length = 0
                heartbeat(patch)
                expect(updates).toContainEqual(expect.objectContaining({
                    type: 'session-updated', namespace, sessionId: id, data: expect.objectContaining(expected)
                }))
                expect(store.sessions.getSession(id)).toMatchObject(expected)
                expect(engine.getSessionByNamespace(id, namespace)).toMatchObject(expected)

                const detail = await app.request('/sessions/' + id)
                expect(detail.status).toBe(200)
                expect(await detail.json()).toMatchObject({ session: { id, ...expected } })
                const list = await app.request('/sessions')
                expect(list.status).toBe(200)
                expect(await list.json()).toMatchObject({ sessions: [{ id, ...expected }] })
            }
            expect(foreign).toHaveLength(0)
            const otherList = await app.request('/sessions', { headers: { 'x-test-namespace': 'other' } })
            expect(await otherList.json()).toEqual({ sessions: [] })
        } finally {
            sse.unsubscribe('owner')
            sse.unsubscribe('other')
            engine.stop()
            store.close()
        }
    })
})

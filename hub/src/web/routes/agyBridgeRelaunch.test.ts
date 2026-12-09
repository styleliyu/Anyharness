import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { createMachinesRoutes } from './machines'
import { createMessagesRoutes } from './messages'
import { RpcGateway } from '../../sync/rpcGateway'
import { RpcRegistry } from '../../socket/rpcRegistry'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

describe('Stage 1 · POST /api/machines/:id/agy-bridge/relaunch & 409 AGY_DESKTOP_BRIDGE_OFFLINE', () => {
    function buildMachineApp(opts: {
        hasActiveThinkingAgy?: boolean
        relaunchHandler?: (machineId: string, req: { confirmed: boolean; forceHungTray?: boolean; port?: number }) => Promise<{ status: number; body: Record<string, unknown> }>
    } = {}) {
        const machine = { id: 'm1', active: true, namespace: 'default', metadata: { host: 'pc' } }
        const sessions = opts.hasActiveThinkingAgy
            ? [{
                id: 's-agy',
                active: true,
                thinking: true,
                metadata: { flavor: 'agy', machineId: 'm1', sessionOrigin: 'local-gui' }
            }]
            : []
        const engine = {
            getMachine: (id: string) => id === 'm1' ? machine : undefined,
            getMachineByNamespace: (id: string, ns: string) => id === 'm1' && ns === 'default' ? machine : undefined,
            getSessionsByNamespace: (ns: string) => ns === 'default' ? sessions : [],
        } as unknown as SyncEngine

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine, {
            relaunchAgyBridge: opts.relaunchHandler ?? (async (_id, req) => ({
                status: 200,
                body: { ok: true, ready: true, port: req.port ?? 9333, forceHungTray: req.forceHungTray === true }
            }))
        }))
        return app
    }

    it('rejects missing confirmation, forbidden port 9222, and active AGY turn, then forwards valid request', async () => {
        const app = buildMachineApp()

        const unconfirmed = await app.request('/api/machines/m1/agy-bridge/relaunch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        expect(unconfirmed.status).toBe(400)
        expect((await unconfirmed.json() as { code: string }).code).toBe('confirmation_required')

        const port9222 = await app.request('/api/machines/m1/agy-bridge/relaunch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirmed: true, port: 9222 })
        })
        expect(port9222.status).toBe(400)
        expect((await port9222.json() as { code: string }).code).toBe('invalid_port')

        const busyApp = buildMachineApp({ hasActiveThinkingAgy: true })
        const busyRes = await busyApp.request('/api/machines/m1/agy-bridge/relaunch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirmed: true, port: 9333 })
        })
        expect(busyRes.status).toBe(409)
        expect((await busyRes.json() as { code: string }).code).toBe('agy_turn_active')

        const okRes = await app.request('/api/machines/m1/agy-bridge/relaunch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirmed: true, port: 9333, forceHungTray: true })
        })
        expect(okRes.status).toBe(200)
        expect(await okRes.json()).toMatchObject({ ok: true, ready: true, port: 9333, forceHungTray: true })
    })

    it('returns HTTP 409 AGY_DESKTOP_BRIDGE_OFFLINE without calling resume or sendMessage for pinned desktop session when 9333 is down', async () => {
        let resumeCalled = 0
        let sendCalled = 0
        const engine = {
            resolveSessionAccess: () => ({
                ok: true,
                sessionId: 'sess-agy-1',
                session: {
                    id: 'sess-agy-1',
                    active: false,
                    metadata: { flavor: 'agy', sessionOrigin: 'local-gui', machineId: 'm1', agySessionId: 'orig-uuid' }
                }
            }),
            checkAgyDesktopBridge: async () => ({
                ready: false,
                port: 9333,
                processRunning: true,
                reason: 'port closed'
            }),
            resumeSession: async () => {
                resumeCalled += 1
                return { type: 'success', sessionId: 'sess-agy-1' }
            },
            sendMessage: async () => {
                sendCalled += 1
                return { sessionId: 'sess-agy-1', deduplicated: false }
            }
        } as unknown as SyncEngine

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMessagesRoutes(() => engine))

        const res = await app.request('/api/sessions/sess-agy-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'ping', localId: 'loc-agy' })
        })
        expect(res.status).toBe(409)
        expect(await res.json()).toMatchObject({
            code: 'AGY_DESKTOP_BRIDGE_OFFLINE',
            port: 9333,
            processRunning: true,
            machineId: 'm1',
            recoverableViaBridgeRelaunch: true
        })
        expect(resumeCalled).toBe(0)
        expect(sendCalled).toBe(0)
    })

    it('RpcGateway.probeSessionSocketAlive marks zombie session stale after 2 consecutive ping timeouts', async () => {
        const staleEvents: Array<{ sessionId: string; reason: string }> = []
        const registry = new RpcRegistry()
        const fakeSocket = {
            id: 'sock-zombie',
            connected: true,
            data: { namespace: 'default' },
            timeout: () => ({
                emitWithAck: async () => { throw new Error('operation has timed out') }
            })
        }
        registry.register(fakeSocket as never, 'sess-z:abort')
        const fakeIo = {
            of: () => ({
                sockets: new Map([['sock-zombie', fakeSocket]])
            })
        }
        const gateway = new RpcGateway(fakeIo as never, registry, undefined, (sessionId, _sockId, reason) => {
            staleEvents.push({ sessionId, reason })
        })

        expect(await gateway.probeSessionSocketAlive('sess-z', 'sock-zombie', 20)).toBe(false)
        expect(staleEvents).toHaveLength(0)

        expect(await gateway.probeSessionSocketAlive('sess-z', 'sock-zombie', 20)).toBe(false)
        expect(staleEvents).toEqual([{ sessionId: 'sess-z', reason: 'ping-timeout' }])
        expect(registry.getSocketIdForMethod('sess-z:abort', 'default')).toBeNull()
    })
})

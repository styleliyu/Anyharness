import { describe, expect, it, beforeAll, afterAll, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SignJWT } from 'jose'
import { createConfiguration } from '../configuration'
import { Store } from '../store'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { DiagnosticsRegistry } from './diagnosticsRegistry'
import { createManagerApp, createWebApp } from '../web/server'
import { createAuthRoutes } from '../web/routes/auth'
import { AuthFailureRateLimiter } from '../web/rateLimit'

const SECRET = new TextEncoder().encode('test-secret-key-for-v070-diagnostics-and-rl5')
const MANAGER_TOKEN = 'm'.repeat(40)

describe('DiagnosticsRegistry & RL-5 Manager isolation', () => {
    const originalManagerToken = process.env.HAPI_MANAGER_TOKEN
    const originalHapiHome = process.env.HAPI_HOME
    let tempHome = ''

    beforeAll(async () => {
        tempHome = mkdtempSync(join(tmpdir(), 'hapi-diag-test-'))
        process.env.HAPI_HOME = tempHome
        await createConfiguration()
    })

    afterAll(() => {
        if (originalHapiHome === undefined) delete process.env.HAPI_HOME
        else process.env.HAPI_HOME = originalHapiHome
        try { rmSync(tempHome, { recursive: true, force: true }) } catch {}
    })

    afterEach(() => {
        if (originalManagerToken === undefined) delete process.env.HAPI_MANAGER_TOKEN
        else process.env.HAPI_MANAGER_TOKEN = originalManagerToken
    })

    it('tracks SSE resume verdicts, backpressure drops, and RPC P95/error/timeout counters', () => {
        const diagnostics = new DiagnosticsRegistry(1_000)
        const sse = new SSEManager(0, new VisibilityTracker(), diagnostics)

        // Subscribe and emit an event so we have a valid cursor
        const sent: unknown[] = []
        let closed = false
        const sub1 = sse.subscribe({
            id: 'c1',
            namespace: 'default',
            all: true,
            deviceId: 'dev-1',
            send: (ev) => { sent.push(ev) },
            sendHeartbeat: () => {}
        })
        expect(sse.getActiveConnectionCount()).toBe(1)
        expect(sse.getActiveDeviceIds('default').has('dev-1')).toBe(true)

        sse.broadcast({ type: 'machine-updated', namespace: 'default', machineId: 'm1' } as never)
        expect(sent.length).toBe(1)

        // Gap resume (bogus cursor)
        sse.subscribe({
            id: 'c2',
            namespace: 'default',
            all: true,
            resumeFrom: 'stale:1:deadbeef',
            send: () => {},
            sendHeartbeat: () => {}
        })

        // Unsubscribe fast clients so only the slow client triggers backpressure drop
        sse.unsubscribe('c1')
        sse.unsubscribe('c2')

        // Backpressure drop (>8 MiB inflight)
        sse.subscribe({
            id: 'slow',
            namespace: 'default',
            all: true,
            send: () => new Promise<void>(() => {}), // never resolves
            sendHeartbeat: () => {},
            close: () => { closed = true }
        })
        const bigPayload = 'x'.repeat(5 * 1024 * 1024)
        sse.broadcast({ type: 'message-received', namespace: 'default', sessionId: 's1', message: bigPayload } as never)
        expect(closed).toBe(true)

        // RPC latency & error/timeout metrics
        for (let i = 1; i <= 20; i++) diagnostics.recordRpc(i * 10, 'ok')
        diagnostics.recordRpc(250, 'error')
        diagnostics.recordRpc(30_000, 'timeout')

        const snap = diagnostics.snapshot(11_000)
        expect(snap.process.uptimeSec).toBe(10)
        expect(snap.process.rssBytes).toBeGreaterThan(0)
        expect(snap.sse.resumeGap).toBe(1)
        expect(snap.sse.backpressureDrops).toBe(1)
        expect(snap.rpc.total).toBe(22)
        expect(snap.rpc.errors).toBe(1)
        expect(snap.rpc.timeouts).toBe(1)
        expect(snap.rpc.recentP95Ms).toBeGreaterThanOrEqual(200)

        sse.stop()
        expect(diagnostics.snapshot().sse.activeConnections).toBe(0)
        expect(sub1.id).toBe('c1')
    })

    it('RL-5: main listener returns 404 for all Manager routes even with localhost headers', async () => {
        process.env.HAPI_MANAGER_TOKEN = MANAGER_TOKEN
        const store = new Store(':memory:')
        const diagnostics = new DiagnosticsRegistry()
        const sse = new SSEManager(0, new VisibilityTracker(), diagnostics)
        const mainApp = createWebApp({
            getSyncEngine: () => null,
            getSseManager: () => sse,
            getVisibilityTracker: () => new VisibilityTracker(),
            jwtSecret: SECRET,
            store,
            diagnostics
        })

        const managerJwt = await new SignJWT({ uid: 1, ns: 'default', mgr: true })
            .setProtectedHeader({ alg: 'HS256' })
            .setIssuedAt()
            .setExpirationTime('1h')
            .sign(SECRET)

        const localhostHeaders = {
            Host: '127.0.0.1:3006',
            'X-Forwarded-For': '127.0.0.1',
            Authorization: `Bearer ${managerJwt}`,
            'Content-Type': 'application/json'
        }

        const authRes = await mainApp.request('http://127.0.0.1:3006/api/manager/auth', {
            method: 'POST',
            headers: localhostHeaders,
            body: JSON.stringify({ managerToken: MANAGER_TOKEN })
        })
        expect(authRes.status).toBe(404)

        const grantRes = await mainApp.request('http://127.0.0.1:3006/api/pairing-grants', {
            method: 'POST',
            headers: localhostHeaders,
            body: '{}'
        })
        expect(grantRes.status).toBe(404)

        const listRes = await mainApp.request('http://127.0.0.1:3006/api/access-devices', {
            method: 'GET',
            headers: localhostHeaders
        })
        expect(listRes.status).toBe(404)

        const renameRes = await mainApp.request('http://127.0.0.1:3006/api/access-devices/00000000-0000-0000-0000-000000000001', {
            method: 'PATCH',
            headers: localhostHeaders,
            body: JSON.stringify({ name: 'Pixel' })
        })
        expect(renameRes.status).toBe(404)

        const revokeAllRes = await mainApp.request('http://127.0.0.1:3006/api/access-devices/revoke-all', {
            method: 'POST',
            headers: localhostHeaders
        })
        expect(revokeAllRes.status).toBe(404)

        // GET /api/diagnostics IS available to authenticated clients and responds quickly (NFR-1.1)
        const t0 = performance.now()
        const diagRes = await mainApp.request('http://127.0.0.1:3006/api/diagnostics', {
            method: 'GET',
            headers: localhostHeaders
        })
        const elapsedMs = performance.now() - t0
        expect(diagRes.status).toBe(200)
        expect(elapsedMs).toBeLessThan(25)
        const diagJson = await diagRes.json() as { process: { rssBytes: number }; sse: { activeConnections: number }; machines: unknown[] }
        expect(diagJson.process.rssBytes).toBeGreaterThan(0)
        expect(diagJson.sse.activeConnections).toBe(0)
        expect(Array.isArray(diagJson.machines)).toBe(true)

        sse.stop()
    })

    it('Manager listener supports auth, pairing, device_model/last_used_at, online status, rename, revoke, and failure rate limiting', async () => {
        process.env.HAPI_MANAGER_TOKEN = MANAGER_TOKEN
        const store = new Store(':memory:')
        const diagnostics = new DiagnosticsRegistry()
        const sse = new SSEManager(0, new VisibilityTracker(), diagnostics)
        const managerApp = createManagerApp({
            getSyncEngine: () => null,
            getSseManager: () => sse,
            jwtSecret: SECRET,
            store,
            diagnostics
        })

        // 1. Authenticate manager
        const authRes = await managerApp.request('http://127.0.0.1:41000/api/manager/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ managerToken: MANAGER_TOKEN })
        })
        expect(authRes.status).toBe(200)
        const { token } = await authRes.json() as { token: string }
        const mgrHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

        // 2. Grant pairing token & exchange with deviceModel
        const grantRes = await managerApp.request('http://127.0.0.1:41000/api/pairing-grants', {
            method: 'POST',
            headers: mgrHeaders,
            body: '{}'
        })
        expect(grantRes.status).toBe(200)
        const { accessToken } = await grantRes.json() as { accessToken: string }

        const exchanged = store.accessDevices.exchange(accessToken, { deviceModel: 'Pixel 9 Pro' })
        expect(exchanged).not.toBeNull()
        const devId = exchanged!.device.id
        expect(exchanged!.device.device_model).toBe('Pixel 9 Pro')
        expect(exchanged!.device.last_used_at).toBeGreaterThan(0)

        // 3. Connect SSE for that device and check online=true
        sse.subscribe({
            id: 'sub-dev',
            namespace: 'default',
            all: true,
            deviceId: devId,
            send: () => {},
            sendHeartbeat: () => {}
        })
        const listRes = await managerApp.request('http://127.0.0.1:41000/api/access-devices', {
            headers: mgrHeaders
        })
        expect(listRes.status).toBe(200)
        const listBody = await listRes.json() as { items: Array<{ id: string; name: string; device_model: string; online: boolean; last_used_at: number }> }
        expect(listBody.items.length).toBe(1)
        expect(listBody.items[0].online).toBe(true)
        expect(listBody.items[0].device_model).toBe('Pixel 9 Pro')

        // 4. Rename device via PATCH
        const renameRes = await managerApp.request(`http://127.0.0.1:41000/api/access-devices/${devId}`, {
            method: 'PATCH',
            headers: mgrHeaders,
            body: JSON.stringify({ name: '主力测试机' })
        })
        expect(renameRes.status).toBe(200)
        const renamedBody = await renameRes.json() as { device: { name: string; online: boolean } }
        expect(renamedBody.device.name).toBe('主力测试机')
        expect(renamedBody.device.online).toBe(true)

        // 5. Revoke device
        const revokeRes = await managerApp.request(`http://127.0.0.1:41000/api/access-devices/${devId}/revoke`, {
            method: 'POST',
            headers: mgrHeaders
        })
        expect(revokeRes.status).toBe(200)
        const revokedBody = await revokeRes.json() as { device: { revoked_at: number | null; online: boolean } }
        expect(revokedBody.device.revoked_at).not.toBeNull()
        expect(revokedBody.device.online).toBe(false)

        // 6. Rate limiting on failed manager auth (10 failures -> 429 on 11th)
        for (let i = 0; i < 10; i++) {
            const bad = await managerApp.request('http://127.0.0.1:41000/api/manager/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ managerToken: 'x'.repeat(40) })
            })
            expect(bad.status).toBe(401)
        }
        const limited = await managerApp.request('http://127.0.0.1:41000/api/manager/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ managerToken: 'x'.repeat(40) })
        })
        expect(limited.status).toBe(429)
        expect(limited.headers.get('Retry-After')).toBeTruthy()

        // 7. Rate limiting on /api/auth
        const authLimiter = new AuthFailureRateLimiter(2, 60_000)
        const authApp = createAuthRoutes(SECRET, store, authLimiter)
        for (let i = 0; i < 2; i++) {
            const fail = await authApp.request('http://127.0.0.1/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '192.168.1.99' },
                body: JSON.stringify({ accessToken: 'ahd.bad.token' })
            })
            expect(fail.status).toBe(401)
        }
        const authLimited = await authApp.request('http://127.0.0.1/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '192.168.1.99' },
            body: JSON.stringify({ accessToken: 'ahd.bad.token' })
        })
        expect(authLimited.status).toBe(429)

        sse.stop()
    })

    it('Manager app exposes POST /api/host/reload-config strictly on loopback manager port (v0.11.0 Stage 2)', async () => {
        const store = new Store(':memory:')
        const sse = new SSEManager(0, new VisibilityTracker())
        const prevMgrToken = process.env.HAPI_MANAGER_TOKEN
        const mgrToken = 'stage2-host-reload-token-1234567890abcdef'
        process.env.HAPI_MANAGER_TOKEN = mgrToken
        const receivedPayloads: Array<{ workspaceRoots?: string[]; envOverrides?: Record<string, string | null> }> = []
        try {
            const managerApp = createManagerApp({
                getSyncEngine: () => null,
                getSseManager: () => sse,
                jwtSecret: SECRET,
                store,
                onHotReloadConfig: async (payload) => {
                    receivedPayloads.push(payload)
                    return { workspaceRoots: payload.workspaceRoots ?? [], machineId: 'm-unified' }
                }
            })
            const authRes = await managerApp.request('http://127.0.0.1:41000/api/manager/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ managerToken: mgrToken })
            })
            expect(authRes.status).toBe(200)
            const { token } = await authRes.json() as { token: string }

            const reloadRes = await managerApp.request('http://127.0.0.1:41000/api/host/reload-config', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    workspaceRoots: ['D:\\AIdeas\\AnyHarness'],
                    envOverrides: { HAPI_AGY_PATH: 'C:\\bin\\agy.cmd' }
                })
            })
            expect(reloadRes.status).toBe(200)
            const body = await reloadRes.json() as { ok: boolean; machineId: string; workspaceRoots: string[] }
            expect(body.ok).toBe(true)
            expect(body.machineId).toBe('m-unified')
            expect(body.workspaceRoots).toEqual(['D:\\AIdeas\\AnyHarness'])
            expect(receivedPayloads).toHaveLength(1)
        } finally {
            if (prevMgrToken === undefined) delete process.env.HAPI_MANAGER_TOKEN
            else process.env.HAPI_MANAGER_TOKEN = prevMgrToken
            sse.stop()
            store.close()
        }
    })
})

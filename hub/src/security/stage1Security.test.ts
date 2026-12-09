import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { registerCliHandlers } from '../socket/handlers/cli'
import { RpcGateway } from '../sync/rpcGateway'
import { SessionCache } from '../sync/sessionCache'
import { createManagerApp } from '../web/server'
import { createAuthRoutes } from '../web/routes/auth'
import { AuthFailureRateLimiter } from '../web/rateLimit'
import { createAgentDefaultsRoutes } from '../web/routes/agentDefaults'
import { createGitRoutes } from '../web/routes/git'
import { createSessionsRoutes } from '../web/routes/sessions'
import type { WebAppEnv } from '../web/middleware/auth'
import type { Session, SyncEngine } from '../sync/syncEngine'

function makeFakeCliSocket(id: string, namespace: string, auth: Record<string, unknown> = {}) {
    const handlers = new Map<string, (...args: unknown[]) => void>()
    const emitted: Array<{ room?: string; event: string; payload: unknown }> = []
    const socket = {
        id,
        connected: true,
        data: { namespace },
        handshake: { auth },
        on(event: string, fn: (...args: unknown[]) => void) {
            handlers.set(event, fn)
        },
        join() {},
        emit(event: string, payload: unknown) {
            emitted.push({ event, payload })
        },
        to(room: string) {
            return {
                emit(event: string, payload: unknown) {
                    emitted.push({ room, event, payload })
                }
            }
        },
        timeout() {
            return {
                emitWithAck: async (_event: string, req: unknown) => JSON.stringify({ from: id, req })
            }
        },
        trigger(event: string, ...args: unknown[]) {
            const fn = handlers.get(event)
            if (!fn) throw new Error(`Missing handler for ${event}`)
            return fn(...args)
        },
        emitted
    }
    return socket
}

describe('v0.16.0 Stage 1 · Hub P0 security & protocol invariants', () => {
    it('FR-1.1: isolates RpcRegistry and rpc-register across namespaces and blocks cross-namespace hijacking', async () => {
        const store = new Store(':memory:')
        const registry = new RpcRegistry()
        const sessionA = store.sessions.getOrCreateSession('tag-a', { path: '/a', host: 'h' }, null, 'ns-a')
        const machineA = store.machines.getOrCreateMachine('machine-a', { host: 'h' }, null, 'ns-a')

        const socketA = makeFakeCliSocket('sock-a', 'ns-a', { sessionId: sessionA.id })
        const socketB = makeFakeCliSocket('sock-b', 'ns-b')

        const socketsMap = new Map<string, unknown>([
            [socketA.id, socketA],
            [socketB.id, socketB]
        ])
        const fakeIo = {
            of: (ns: string) => ({ sockets: ns === '/cli' ? socketsMap : new Map() })
        }
        const terminalRegistry = {
            removeByCliSocket: () => []
        }

        registerCliHandlers(socketA as never, {
            io: fakeIo as never,
            store,
            rpcRegistry: registry,
            terminalRegistry: terminalRegistry as never
        })
        registerCliHandlers(socketB as never, {
            io: fakeIo as never,
            store,
            rpcRegistry: registry,
            terminalRegistry: terminalRegistry as never
        })

        socketA.trigger('rpc-register', { method: `${sessionA.id}:abort` })
        socketA.trigger('rpc-register', { method: `${machineA.id}:stop-runner` })

        // Attacker in ns-b tries to overwrite ns-a session & machine RPC methods
        socketB.trigger('rpc-register', { method: `${sessionA.id}:abort` })
        socketB.trigger('rpc-register', { method: `${machineA.id}:stop-runner` })

        const gateway = new RpcGateway(
            fakeIo as never,
            registry,
            undefined,
            undefined,
            {
                resolveSessionNamespace: (sid) => store.sessions.getSession(sid)?.namespace ?? null,
                resolveMachineNamespace: (mid) => store.machines.getMachine(mid)?.namespace ?? null
            }
        )

        const abortRes = await gateway.abortSession(sessionA.id).then(() => 'ok')
        expect(abortRes).toBe('ok')

        // Direct check: ns-a lookup must still point to sock-a, never sock-b
        const resolvedSessionSock = (registry.getSocketIdForMethod as (m: string, ns?: string) => string | null)(
            `${sessionA.id}:abort`,
            'ns-a'
        )
        const resolvedMachineSock = (registry.getSocketIdForMethod as (m: string, ns?: string) => string | null)(
            `${machineA.id}:stop-runner`,
            'ns-a'
        )
        expect(resolvedSessionSock).toBe('sock-a')
        expect(resolvedMachineSock).toBe('sock-a')
        expect(
            (registry.getSocketIdForMethod as (m: string, ns?: string) => string | null)(`${sessionA.id}:abort`, 'ns-b')
        ).toBeNull()
        store.close()
    })

    it('FR-1.2: POST /api/host/reload-config requires manager===true and allowlists envOverrides keys', async () => {
        const store = new Store(':memory:')
        const jwtSecret = new TextEncoder().encode('test-secret-stage1-reload-config-32bytes')
        let reloadCalls = 0
        const app = createManagerApp({
            getSyncEngine: () => null,
            getSseManager: () => null,
            jwtSecret,
            store,
            onHotReloadConfig: async (payload) => {
                reloadCalls += 1
                return { workspaceRoots: payload.workspaceRoots ?? [] }
            }
        })

        const userJwt = await new SignJWT({ uid: 1, ns: 'default' })
            .setProtectedHeader({ alg: 'HS256' })
            .setExpirationTime('1h')
            .sign(jwtSecret)

        const nonManagerRes = await app.request('/api/host/reload-config', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${userJwt}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ workspaceRoots: ['D:\\proj'] })
        })
        expect(nonManagerRes.status).toBe(403)
        expect(reloadCalls).toBe(0)

        const managerJwt = await new SignJWT({ uid: 1, ns: 'default', mgr: true })
            .setProtectedHeader({ alg: 'HS256' })
            .setExpirationTime('1h')
            .sign(jwtSecret)

        const badEnvRes = await app.request('/api/host/reload-config', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${managerJwt}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ envOverrides: { NODE_OPTIONS: '--require=/tmp/evil.js' } })
        })
        expect(badEnvRes.status).toBe(400)
        expect(reloadCalls).toBe(0)

        const goodRes = await app.request('/api/host/reload-config', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${managerJwt}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ envOverrides: { HAPI_AGY_PATH: 'C:\\tools\\agy.exe' } })
        })
        expect(goodRes.status).toBe(200)
        expect(reloadCalls).toBe(1)
        store.close()
    })

    it('FR-1.2: POST /api/auth ignores spoofed X-Forwarded-For by default and enforces 429', async () => {
        const store = new Store(':memory:')
        const jwtSecret = new TextEncoder().encode('test-secret-stage1-auth-ratelimit-32bytes')
        const prevTrustProxy = process.env.HAPI_TRUST_PROXY
        delete process.env.HAPI_TRUST_PROXY
        try {
            const limiter = new AuthFailureRateLimiter(3, 60_000)
            const app = new Hono<WebAppEnv>()
            app.route('/api', createAuthRoutes(jwtSecret, store, limiter))

            for (let i = 0; i < 3; i += 1) {
                const res = await app.request('/api/auth', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Forwarded-For': `198.51.100.${i + 1}`
                    },
                    body: JSON.stringify({ accessToken: 'ahp.invalid-token' })
                })
                expect(res.status).toBe(401)
            }

            const blocked = await app.request('/api/auth', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Forwarded-For': '203.0.113.99'
                },
                body: JSON.stringify({ accessToken: 'ahp.invalid-token' })
            })
            expect(blocked.status).toBe(429)
        } finally {
            if (prevTrustProxy !== undefined) process.env.HAPI_TRUST_PROXY = prevTrustProxy
            else delete process.env.HAPI_TRUST_PROXY
            store.close()
        }
    })

    it('FR-1.2: PUT /api/agent-defaults rejects non-default namespaces with 403 and writes atomically', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-stage1-defaults-'))
        try {
            const buildApp = (ns: string) => {
                const app = new Hono<WebAppEnv>()
                app.use('*', async (c, next) => {
                    c.set('namespace', ns)
                    await next()
                })
                app.route('/api', createAgentDefaultsRoutes(dir))
                return app
            }

            const forbidden = await buildApp('tenant-b').request('/api/agent-defaults', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ defaults: { agy: { model: 'evil' } } })
            })
            expect(forbidden.status).toBe(403)

            const ok = await buildApp('default').request('/api/agent-defaults', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ defaults: { agy: { model: 'gemini-4-neon' } } })
            })
            expect(ok.status).toBe(200)
            const files = readdirSync(dir)
            expect(files).toEqual(['agent-defaults.json'])
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('FR-1.2: startHub.ts never prints raw CLI_API_TOKEN to console logs', () => {
        const source = readFileSync(join(import.meta.dir, '..', 'startHub.ts'), 'utf8')
        expect(source).not.toContain('`  Token: ${config.cliApiToken}`')
        expect(source).not.toContain('`  ${directAccessUrl}`')
        expect(source).not.toContain('`  ${companionDeeplink}`')
    })

    it('FR-1.3: /generated-images/:imageId forces attachment+sandbox on SVG and rejects >10 MiB payloads', async () => {
        const session = { id: 'session-1', namespace: 'default', active: true } as unknown as Session
        const buildApp = (payload: { content: string; mimeType: string; fileName: string }) => {
            const engine = {
                resolveSessionAccess: () => ({ ok: true as const, sessionId: 'session-1', session }),
                readGeneratedImage: async () => ({ success: true, ...payload })
            } as unknown as Partial<SyncEngine>
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', 'default')
                await next()
            })
            app.route('/api', createGitRoutes(() => engine as SyncEngine))
            return app
        }

        const svgRes = await buildApp({
            content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64'),
            mimeType: 'image/svg+xml',
            fileName: 'xss.svg'
        }).request('/api/sessions/session-1/generated-images/img-svg')

        expect(svgRes.status).toBe(200)
        expect(svgRes.headers.get('content-disposition') ?? '').toContain('attachment')
        expect(svgRes.headers.get('content-security-policy') ?? '').toContain('sandbox')

        const oversized = Buffer.alloc(10 * 1024 * 1024 + 16, 0x41)
        const bigRes = await buildApp({
            content: oversized.toString('base64'),
            mimeType: 'image/png',
            fileName: 'huge.png'
        }).request('/api/sessions/session-1/generated-images/img-huge')
        expect(bigRes.status).toBe(413)
    })

    it('FR-1.3: POST /sessions/:id/upload sanitizes path traversal filenames at the Hub boundary', async () => {
        let capturedFilename = ''
        const session = { id: 'session-1', namespace: 'default', active: true } as unknown as Session
        const engine = {
            resolveSessionAccess: () => ({ ok: true as const, sessionId: 'session-1', session }),
            uploadFile: async (_sid: string, filename: string) => {
                capturedFilename = filename
                return { success: true, path: `/uploads/${filename}` }
            }
        } as unknown as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createSessionsRoutes(() => engine as SyncEngine))

        const res = await app.request('/api/sessions/session-1/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                filename: '..\\..\\../etc/passwd\0.png',
                content: Buffer.from('hello').toString('base64'),
                mimeType: 'image/png'
            })
        })
        expect(res.status).toBe(200)
        expect(capturedFilename).not.toContain('..')
        expect(capturedFilename).not.toContain('/')
        expect(capturedFilename).not.toContain('\\')
        expect(capturedFilename).not.toContain('\0')
        expect(capturedFilename.length).toBeGreaterThan(0)
    })

    it('FR-1.4: SessionCache.applySessionPatch rejects stale or equal versions for metadata, agentState, todos, and teamState', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('tag-ver', { path: '/proj', host: 'h', name: 'v5' }, null, 'default')
        const cache = new SessionCache(store, { emit() {} } as never)
        const cached = cache.refreshSession(session.id)!
        cached.metadata = { path: '/proj', host: 'h', name: 'v5' }
        cached.metadataVersion = 5
        cached.agentState = { controlledByUser: true }
        cached.agentStateVersion = 4
        cached.todos = [{ content: 'new', status: 'pending', priority: 'high', id: '1' }]
        cached.todosUpdatedAt = 500
        cached.teamState = { teamName: 'alpha', members: [], tasks: [] } as never
        cached.teamStateUpdatedAt = 600

        // Attempt stale/equal version overwrites
        cache.applySessionPatch(session.id, {
            metadata: { version: 5, value: { path: '/proj', host: 'h', name: 'stale-equal' } },
            agentState: { version: 3, value: { controlledByUser: false } },
            todos: { version: 500, value: [{ content: 'old', status: 'completed', priority: 'low', id: '2' }] },
            teamState: { version: 599, value: null }
        })

        expect(cached.metadata?.name).toBe('v5')
        expect(cached.metadataVersion).toBe(5)
        expect(cached.agentState?.controlledByUser).toBe(true)
        expect(cached.agentStateVersion).toBe(4)
        expect(cached.todos?.[0]?.content).toBe('new')
        expect(cached.todosUpdatedAt).toBe(500)
        expect(cached.teamState).toBeTruthy()
        expect(cached.teamStateUpdatedAt).toBe(600)

        // Strictly newer versions apply
        cache.applySessionPatch(session.id, {
            metadata: { version: 6, value: { path: '/proj', host: 'h', name: 'v6' } },
            agentState: { version: 5, value: { controlledByUser: false } },
            todos: { version: 501, value: [{ content: 'v6-todo', status: 'pending', priority: 'medium', id: '3' }] },
            teamState: { version: 601, value: null }
        })
        expect(cached.metadata?.name).toBe('v6')
        expect(cached.metadataVersion).toBe(6)
        expect(cached.agentState?.controlledByUser).toBe(false)
        expect(cached.agentStateVersion).toBe(5)
        expect(cached.todos?.[0]?.content).toBe('v6-todo')
        expect(cached.todosUpdatedAt).toBe(501)
        expect(cached.teamState).toBeUndefined()
        expect(cached.teamStateUpdatedAt).toBe(601)
        store.close()
    })

    it('FR-1.4: sessionHandlers and machineHandlers broadcast persisted result.value rather than raw incoming params', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('tag-bcast', { path: '/proj', host: 'h' }, null, 'default')
        const machine = store.machines.getOrCreateMachine('mach-bcast', { host: 'h' }, null, 'default')

        const canonicalAgentState = { controlledByUser: false, normalizedByStore: true }
        const canonicalMachineMeta = { host: 'canonical-host' }
        const canonicalRunnerState = { canonical: true }

        store.sessions.updateSessionAgentState = () => ({
            result: 'success',
            version: 2,
            value: canonicalAgentState
        }) as never
        store.machines.updateMachineMetadata = () => ({
            result: 'success',
            version: 2,
            value: canonicalMachineMeta
        }) as never
        store.machines.updateMachineRunnerState = () => ({
            result: 'success',
            version: 2,
            value: canonicalRunnerState
        }) as never

        const webappEvents: unknown[] = []
        const sock = makeFakeCliSocket('sock-bcast', 'default', { sessionId: session.id, machineId: machine.id })
        const fakeIo = { of: () => ({ sockets: new Map([[sock.id, sock]]) }) }

        registerCliHandlers(sock as never, {
            io: fakeIo as never,
            store,
            rpcRegistry: new RpcRegistry(),
            terminalRegistry: { removeByCliSocket: () => [] } as never,
            onWebappEvent: (ev) => webappEvents.push(ev)
        })

        sock.trigger('update-state', {
            sid: session.id,
            agentState: { controlledByUser: true },
            expectedVersion: 0
        }, () => {})
        sock.trigger('machine-update-metadata', {
            machineId: machine.id,
            metadata: { host: 'raw-host' },
            expectedVersion: 0
        }, () => {})
        sock.trigger('machine-update-state', {
            machineId: machine.id,
            runnerState: { canonical: false },
            expectedVersion: 0
        }, () => {})

        const sessionUpdate = sock.emitted.find(e => e.room === `session:${session.id}` && e.event === 'update')
        expect((sessionUpdate?.payload as { body?: { agentState?: { value?: unknown } } })?.body?.agentState?.value)
            .toEqual(canonicalAgentState)

        const webappSessionEvent = webappEvents.find((e: any) => e.type === 'session-updated') as any
        expect(webappSessionEvent?.data?.agentState?.value).toEqual(canonicalAgentState)

        const machineUpdates = sock.emitted.filter(e => e.room === `machine:${machine.id}` && e.event === 'update')
        expect((machineUpdates[0]?.payload as any)?.body?.metadata?.value).toEqual(canonicalMachineMeta)
        expect((machineUpdates[1]?.payload as any)?.body?.runnerState?.value).toEqual(canonicalRunnerState)

        store.close()
    })
})

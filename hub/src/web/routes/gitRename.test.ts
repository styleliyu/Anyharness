import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import type { Server, Socket } from 'socket.io'
import { MACHINE_CAPABILITIES, type GitCommandResponse } from '@hapi/protocol'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcRegistry } from '../../socket/rpcRegistry'
import { Store } from '../../store'
import { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createGitRoutes } from './git'

const fixture = JSON.parse(readFileSync(
    new URL('../../../../shared/fixtures/git/rename.json', import.meta.url), 'utf8'
)) as {
    request: { path: string; originalPath: string; staged: boolean }
    response: GitCommandResponse
}

const cwd = 'C:\\项目\\功能 验收'
const machineId = 'runner-1'

function createHarness() {
    const store = new Store(':memory:')
    const registry = new RpcRegistry()
    const sockets = new Map<string, Socket>()
    const server = { of: () => ({ sockets }) } as unknown as Server
    const engine = new SyncEngine(store, server, registry, { broadcast() {} } as never)
    const session = engine.getOrCreateSession('rename', {
        path: cwd, machineId, host: 'pc', flavor: 'codex',
        lifecycleState: 'archived', archivedBy: 'cli', archiveReason: 'User terminated'
    }, null, 'owner')
    engine.getOrCreateMachine(machineId, {
        host: 'pc', platform: 'win32', happyCliVersion: 'test',
        capabilities: [MACHINE_CAPABILITIES.WorkspaceFileAccess]
    }, { status: 'running' }, 'owner')
    engine.handleMachineAlive({ machineId, time: Date.now() })

    const calls: Array<{ namespace: string; method: string; params: unknown }> = []
    const sessionMethod = `${session.id}:${RPC_METHODS.GitDiffFile}`
    const runnerMethod = `${machineId}:${RPC_METHODS.WorkspaceGitDiffFile}`
    function register(namespace: string, method: string) {
        const socket = {
            id: `${namespace}:${method}`,
            data: { namespace },
            timeout: () => ({
                async emitWithAck(_event: string, payload: { method: string; params: string }) {
                    calls.push({ namespace, method: payload.method, params: JSON.parse(payload.params) })
                    return JSON.stringify(fixture.response)
                }
            })
        } as unknown as Socket
        sockets.set(socket.id, socket)
        registry.register(socket, method)
        return socket
    }
    const owner = register('owner', sessionMethod)
    register('owner', runnerMethod)
    register('other', sessionMethod)
    register('other', runnerMethod)

    return {
        calls, sessionMethod, runnerMethod,
        disconnectSession() { registry.unregister(owner, sessionMethod) },
        request(query: string, namespace = 'owner') {
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', namespace)
                await next()
            })
            app.route('/api', createGitRoutes(() => engine))
            return app.request(`/api/sessions/${session.id}/git-diff-file?${query}`)
        },
        close() { engine.stop(); store.close() }
    }
}

describe('GET /api/sessions/:id/git-diff-file', () => {
    it('preserves the Git rename pair through both the session and archived workspace RPC', async () => {
        const api = createHarness()
        try {
            const { path, originalPath, staged } = fixture.request
            const query = new URLSearchParams({
                path, originalPath, staged: String(staged), cwd: '/ignored', timeout: '1'
            }).toString()
            const params = { cwd, filePath: path, originalPath, staged }
            const primary = await api.request(query)
            expect(primary.status).toBe(200)
            expect(await primary.json()).toEqual(fixture.response)
            api.disconnectSession()
            const fallback = await api.request(query)
            expect(fallback.status).toBe(200)
            expect(await fallback.json()).toEqual(fixture.response)
            expect(api.calls).toEqual([
                { namespace: 'owner', method: api.sessionMethod, params },
                { namespace: 'owner', method: api.runnerMethod, params }
            ])
        } finally {
            api.close()
        }
    })

    it('keeps ordinary staged and unstaged file requests free of a synthetic source path', async () => {
        const api = createHarness()
        try {
            await api.request('path=one.ts&staged=false')
            await api.request('path=two.ts&staged=true')
            await api.request('path=three.ts')
            expect(api.calls.map(({ params }) => params)).toEqual([
                { cwd, filePath: 'one.ts', staged: false },
                { cwd, filePath: 'two.ts', staged: true },
                { cwd, filePath: 'three.ts' }
            ])
        } finally {
            api.close()
        }
    })

    it('rejects empty paths and checks session ownership before invoking either RPC', async () => {
        const api = createHarness()
        try {
            for (const query of ['originalPath=old.ts', 'path=&originalPath=old.ts', 'path=new.ts&originalPath=']) {
                const invalid = await api.request(query)
                expect(invalid.status).toBe(400)
                expect(await invalid.json()).toEqual({ error: 'Invalid file path' })
            }
            const denied = await api.request('path=new.ts&originalPath=old.ts', 'other')
            expect(denied.status).toBe(403)
            expect(await denied.json()).toMatchObject({ code: 'session_access_denied' })
            expect(api.calls).toHaveLength(0)
        } finally {
            api.close()
        }
    })
})

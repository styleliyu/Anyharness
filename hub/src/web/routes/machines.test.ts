import { describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import type { Machine, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createMachinesRoutes } from './machines'
import { RpcTargetMissingError } from '../../sync/rpcGateway'
import { MACHINE_CAPABILITIES, RPC_TARGET_MISSING_ERROR_CODE } from '@hapi/protocol'

function createMachine(overrides?: Partial<Machine>): Machine {
    return {
        id: 'machine-1',
        namespace: 'default',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: {
            host: 'localhost',
            platform: 'darwin',
            happyCliVersion: '1.0.0',
            capabilities: [MACHINE_CAPABILITIES.AgentAvailability]
        },
        metadataVersion: 1,
        runnerState: null,
        runnerStateVersion: 1,
        ...overrides
    }
}

describe('machines routes', () => {
    it('blocks spawn and availability inspection when the runner needs an upgrade', async () => {
        const machine = createMachine({
            metadata: {
                host: 'localhost',
                platform: 'darwin',
                happyCliVersion: '0.9.0',
                capabilities: []
            }
        })
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: () => { throw new Error('must not spawn') },
            getAgentAvailability: () => { throw new Error('must not inspect') },
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const spawn = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project', agent: 'codex' })
        })
        expect(spawn.status).toBe(200)
        expect(await spawn.json()).toEqual({
            type: 'error',
            message: 'This runner must be upgraded before creating sessions',
            code: 'runner_upgrade_required'
        })

        const availability = await app.request('/api/machines/machine-1/agent-availability')
        expect(availability.status).toBe(409)
        expect(await availability.json()).toEqual({
            error: 'This runner must be upgraded before creating sessions',
            code: 'runner_upgrade_required'
        })
    })

    it('returns Agent availability and complete path boundary results', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            getAgentAvailability: async () => ({
                agents: [
                    { agent: 'codex' as const, available: false, reason: 'not_found' as const },
                    { agent: 'codex' as const, available: true }
                ]
            }),
            checkPathsExist: async () => ({
                exists: { '/workspace': true, '/outside': false },
                outsideWorkspaceRoots: ['/outside']
            })
        } as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const availability = await app.request('/api/machines/machine-1/agent-availability')
        expect(availability.status).toBe(200)
        expect(await availability.json()).toEqual({
            agents: [
                { agent: 'codex', available: false, reason: 'not_found' },
                { agent: 'codex', available: true }
            ]
        })

        const paths = await app.request('/api/machines/machine-1/paths/exists', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ paths: ['/workspace', '/outside'] })
        })
        expect(paths.status).toBe(200)
        expect(await paths.json()).toEqual({
            exists: { '/workspace': true, '/outside': false },
            outsideWorkspaceRoots: ['/outside']
        })
    })

    it('applies hub peerSpawnDefaults when agent and permissionMode are omitted', async () => {
        const machine = createMachine()
        let capturedAgent: string | undefined
        let capturedPermissionMode: string | undefined
        let capturedModel: string | undefined
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (
                _machineId: string,
                _directory: string,
                agent?: string,
                model?: string,
                _modelReasoningEffort?: string,
                _yolo?: boolean,
                _sessionType?: string,
                _worktreeName?: string,
                _resumeSessionId?: string,
                _effort?: string,
                permissionMode?: string
            ) => {
                capturedAgent = agent
                capturedModel = model
                capturedPermissionMode = permissionMode
                return { type: 'success' as const, sessionId: 'session-1' }
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'codex',
                permissionMode: 'yolo',
                models: { codex: 'gpt-5.4' }
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project' })
        })

        expect(response.status).toBe(200)
        expect(capturedAgent).toBe('codex')
        expect(capturedPermissionMode).toBe('yolo')
        expect(capturedModel).toBe('gpt-5.4')
    })

    it('keeps explicit spawn overrides over hub peerSpawnDefaults', async () => {
        const machine = createMachine()
        let capturedAgent: string | undefined
        let capturedPermissionMode: string | undefined
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (
                _machineId: string,
                _directory: string,
                agent?: string,
                _model?: string,
                _modelReasoningEffort?: string,
                _yolo?: boolean,
                _sessionType?: string,
                _worktreeName?: string,
                _resumeSessionId?: string,
                _effort?: string,
                permissionMode?: string
            ) => {
                capturedAgent = agent
                capturedPermissionMode = permissionMode
                return { type: 'success' as const, sessionId: 'session-1' }
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'agy',
                permissionMode: 'yolo'
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                directory: '/tmp/project',
                agent: 'codex',
                permissionMode: 'default'
            })
        })

        expect(response.status).toBe(200)
        expect(capturedAgent).toBe('codex')
        expect(capturedPermissionMode).toBe('default')
    })

    it('preserves explicit yolo boolean when permissionMode is omitted', async () => {
        const machine = createMachine()
        let capturedYolo: boolean | undefined
        let capturedPermissionMode: string | undefined
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (
                _machineId: string,
                _directory: string,
                _agent?: string,
                _model?: string,
                _modelReasoningEffort?: string,
                yolo?: boolean,
                _sessionType?: string,
                _worktreeName?: string,
                _resumeSessionId?: string,
                _effort?: string,
                permissionMode?: string
            ) => {
                capturedYolo = yolo
                capturedPermissionMode = permissionMode
                return { type: 'success' as const, sessionId: 'session-1' }
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'codex',
                permissionMode: 'yolo',
                models: { claude: 'sonnet' }
            })
        }))

        for (const yolo of [false, true] as const) {
            const response = await app.request('/api/machines/machine-1/spawn', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    directory: '/tmp/project',
                    agent: 'codex',
                    yolo
                })
            })
            expect(response.status).toBe(200)
            expect(capturedYolo).toBe(yolo)
            expect(capturedPermissionMode).toBeUndefined()
        }
    })


    it('does not forward an inherited mode or claim to apply an explicit mode for DSH', async () => {
        const machine = createMachine()
        const spawns: Parameters<SyncEngine['spawnSession']>[] = []
        const engine: Partial<SyncEngine> = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (...args) => {
                spawns.push(args)
                return { type: 'success', sessionId: 'session-1' }
            }
        }
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'dsh', permissionMode: 'auto', models: { dsh: 'deepseek-test' }
            })
        }))
        const spawn = (args: object) => app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project', ...args })
        })

        for (const args of [{ permissionMode: 'plan' }, { permissionMode: 'auto' }, { yolo: true }]) {
            const response = await spawn(args)
            expect(response.status).toBe(400)
            expect(await response.json()).toMatchObject({ code: 'invalid_permission_mode' })
        }
        expect((await spawn({})).status).toBe(200)
        expect((await spawn({ agent: 'dsh', yolo: false })).status).toBe(200)
        expect(spawns).toHaveLength(2)
        expect(spawns[0]?.[3]).toBe('deepseek-test')
        for (const args of spawns) {
            expect(args[2]).toBe('dsh')
            expect(args[5]).toBeUndefined()
            expect(args[10]).toBeUndefined()
        }
    })

    it('rejects incompatible explicit permissionMode for the resolved agent', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: () => { throw new Error('must not spawn') }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'codex',
                permissionMode: 'yolo',
                models: { claude: 'sonnet' }
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                directory: '/tmp/project',
                agent: 'codex',
                permissionMode: 'always-proceed'
            })
        })
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ code: 'invalid_permission_mode' })
    })


    it('does not inject hub model when agent is explicit and model omitted', async () => {
        const machine = createMachine()
        let capturedModel: string | undefined
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (
                _machineId: string,
                _directory: string,
                _agent?: string,
                model?: string
            ) => {
                capturedModel = model
                return { type: 'success' as const, sessionId: 'session-1' }
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'codex',
                permissionMode: 'default',
                models: { codex: 'gpt-5.4' }
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                directory: '/tmp/project',
                agent: 'codex'
            })
        })
        expect(response.status).toBe(200)
        expect(capturedModel).toBeUndefined()
    })

    it('returns 500 when hub spawn defaults cannot be loaded', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: () => { throw new Error('must not spawn') }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => {
                throw new Error('settings unreadable')
            }
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project' })
        })
        expect(response.status).toBe(500)
        expect(await response.json()).toMatchObject({
            code: 'hub_spawn_defaults_unavailable'
        })
    })

    it('returns Codex models for an online machine', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            listCodexModelsForMachine: async () => ({
                success: true,
                models: [
                    { id: 'gpt-5.5', displayName: 'GPT-5.5', isDefault: true }
                ]
            })
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/codex-models')

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            success: true,
            models: [
                { id: 'gpt-5.5', displayName: 'GPT-5.5', isDefault: true }
            ]
        })
    })

    it('returns a stable code when the Codex machine RPC target is absent', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            listCodexModelsForMachine: async () => {
                throw new RpcTargetMissingError(
                    'machine-1:listCodexModels',
                    'handler-not-registered'
                )
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/codex-models')

        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({
            success: false,
            error: 'RPC handler not registered: machine-1:listCodexModels',
            code: 'rpc_target_missing'
        })
    })

    it('forwards startingMode "pty" to SyncEngine.spawnSession in the startingMode slot', async () => {
        const machine = createMachine()
        let captured: unknown[] | null = null
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (...args: unknown[]) => {
                captured = args
                return { type: 'success', sessionId: 's-1' }
            }
        } as unknown as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/x', startingMode: 'pty' })
        })

        expect(response.status).toBe(200)
        expect(captured).not.toBeNull()
        expect(captured![14]).toBe('pty')
        expect(captured![12]).toBeUndefined()
    })

    it('forwards AGY spawns without forcing a starting mode', async () => {
        const machine = createMachine()
        let captured: unknown[] | null = null
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (...args: unknown[]) => {
                captured = args
                return { type: 'success', sessionId: 's-agy' }
            }
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/x', agent: 'agy' })
        })

        expect(response.status).toBe(200)
        // agy is headless-only now: no hub-side forcing, the CLI defaults to remote.
        expect(captured![14]).toBeUndefined()
    })

    it('rejects spawn bodies that include message/prompt/text instead of silently stripping', async () => {
        const machine = createMachine()
        const spawnSession = () => { throw new Error('must not spawn') }
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession,
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        for (const key of ['message', 'prompt', 'text'] as const) {
            const response = await app.request('/api/machines/machine-1/spawn', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ directory: '/tmp/x', [key]: 'do the work' })
            })
            expect(response.status).toBe(400)
            const body = await response.json() as { error?: string; code?: string }
            expect(body.code).toBe('spawn_remit_not_supported')
            expect(body.error).toMatch(/spawn-peer|messages/i)
        }
    })

    it('accepts an explicit remote AGY machine spawn', async () => {
        const machine = createMachine()
        let captured: unknown[] | null = null
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (...args: unknown[]) => {
                captured = args
                return { type: 'success', sessionId: 's-agy' }
            }
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/x', agent: 'agy', startingMode: 'remote' })
        })

        expect(response.status).toBe(200)
        expect(captured![14]).toBe('remote')
    })

    it('rejects a non-remote headless-agent machine spawn', async () => {
        const machine = createMachine()
        const spawnSession = () => { throw new Error('must not spawn') }
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession,
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        for (const agent of ['agy', 'dsh']) {
            for (const startingMode of ['local', 'pty']) {
                const response = await app.request('/api/machines/machine-1/spawn', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ directory: '/tmp/x', agent, startingMode })
                })
                expect(response.status).toBe(400)
            }
        }
    })

    it('rejects non-remote startingMode when hub default agent is AGY and request omits agent', async () => {
        const machine = createMachine()
        const spawnSession = mock(async () => ({ type: 'success' as const, sessionId: 'session-1' }))
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession,
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'agy',
                permissionMode: 'default',
                models: {}
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/x', startingMode: 'pty' })
        })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({
            error: 'AGY only supports remote mode'
        })
        expect(spawnSession).not.toHaveBeenCalled()
    })

    describe('PATCH /machines/:id', () => {
        function createApp(engine: Partial<SyncEngine>) {
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', 'default')
                await next()
            })
            app.route('/api', createMachinesRoutes(() => engine as SyncEngine))
            return app
        }

        function patch(app: Hono<WebAppEnv>, body: unknown, machineId = 'machine-1') {
            return app.request(`/api/machines/${machineId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            })
        }

        it('renames a machine', async () => {
            const machine = createMachine()
            let captured: { id: string; displayName: string } | undefined
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async (id: string, displayName: string) => {
                    captured = { id, displayName }
                }
            } as Partial<SyncEngine>)

            const response = await patch(app, { displayName: 'Workstation' })

            expect(response.status).toBe(200)
            expect(captured).toEqual({ id: 'machine-1', displayName: 'Workstation' })
        })

        it('trims the name before storing it', async () => {
            const machine = createMachine()
            let captured: string | undefined
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async (_id: string, displayName: string) => {
                    captured = displayName
                }
            } as Partial<SyncEngine>)

            await patch(app, { displayName: '  Workstation  ' })

            expect(captured).toBe('Workstation')
        })

        it('clears the name when given an empty string', async () => {
            const machine = createMachine()
            let captured: string | undefined
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async (_id: string, displayName: string) => {
                    captured = displayName
                }
            } as Partial<SyncEngine>)

            const response = await patch(app, { displayName: '   ' })

            expect(response.status).toBe(200)
            expect(captured).toBe('')
        })

        it('rejects a name longer than 64 characters', async () => {
            const machine = createMachine()
            let called = false
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {
                    called = true
                }
            } as Partial<SyncEngine>)

            const response = await patch(app, { displayName: 'x'.repeat(65) })

            expect(response.status).toBe(400)
            expect(called).toBe(false)
        })

        it('rejects a body without displayName', async () => {
            const machine = createMachine()
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {}
            } as Partial<SyncEngine>)

            expect((await patch(app, {})).status).toBe(400)
        })

        it('returns 404 for an unknown machine', async () => {
            const app = createApp({
                getMachine: () => undefined,
                renameMachine: async () => {}
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Nope' }, 'missing')).status).toBe(404)
        })

        it('returns 403 for a machine in another namespace', async () => {
            const machine = createMachine({ namespace: 'other' })
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {}
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Nope' })).status).toBe(403)
        })

        it('maps a concurrency failure to 409', async () => {
            const machine = createMachine()
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {
                    throw new Error('Machine was modified concurrently. Please try again.')
                }
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Workstation' })).status).toBe(409)
        })

        it('maps an unexpected failure to 500', async () => {
            const machine = createMachine()
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {
                    throw new Error('disk on fire')
                }
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Workstation' })).status).toBe(500)
        })
    })

    it('forwards an explicit agy model refresh to the machine and defaults to the cached catalog', async () => {
        const machine = createMachine()
        const calls: Array<{ refresh?: boolean } | undefined> = []
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            listAgyModelsForMachine: (_machineId: string, options?: { refresh?: boolean }) => {
                calls.push(options)
                return Promise.resolve({ success: true, availableModels: [] })
            },
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        expect((await app.request('/api/machines/machine-1/agy-models')).status).toBe(200)
        expect((await app.request('/api/machines/machine-1/agy-models?refresh=true')).status).toBe(200)

        expect(calls).toEqual([{ refresh: false }, { refresh: true }])
    })
})

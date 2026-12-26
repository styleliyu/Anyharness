import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'

function createEngine(store?: Store): SyncEngine {
    const engine = new SyncEngine(
        store ?? new Store(':memory:'),
        {} as never,
        new RpcRegistry(),
        { broadcast() {} } as never
    )
    engine.stop()
    return engine
}

function simulateHubRestart(store: Store): SyncEngine {
    return createEngine(store)
}

describe('permission mode persistence', () => {
    for (const source of ['config', 'keepalive'] as const) {
        it(`persists a switch back to default across an unrelated metadata update via ${source}`, async () => {
            const store = new Store(':memory:')
            const engine = createEngine(store)
            const session = engine.getOrCreateSession(
                'permission-mode-conflict-' + source,
                { path: '/tmp/project', host: 'localhost', flavor: 'codex', preferredPermissionMode: 'yolo' },
                null,
                'default'
            )
            const concurrent = store.sessions.updateSessionMetadata(
                session.id, { ...session.metadata, codexSessionId: 'new-thread' },
                session.metadataVersion, session.namespace
            )
            expect(concurrent.result).toBe('success')
            if (source === 'config') {
                await engine.applySessionConfig(session.id, { permissionMode: 'default' })
            } else {
                engine.handleSessionAlive({ sid: session.id, time: Date.now(), permissionMode: 'default' })
            }

            const persisted = simulateHubRestart(store).getSession(session.id)
            expect(persisted?.permissionMode).toBe('default')
            expect(persisted?.metadata?.preferredPermissionMode).toBe('default')
            expect(persisted?.metadata?.codexSessionId).toBe('new-thread')
            expect(engine.getSession(session.id)?.metadataVersion).toBe(persisted?.metadataVersion)
        })
    }

    it('does not acknowledge or cache a new permission mode after a failed save', async () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)
        const session = engine.getOrCreateSession(
            'permission-mode-save-error',
            { path: '/tmp/project', host: 'localhost', flavor: 'codex', preferredPermissionMode: 'default' },
            null,
            'default'
        )
        store.sessions.updateSessionMetadata = () => ({ result: 'error' })
        await expect(engine.applySessionConfig(session.id, { permissionMode: 'yolo' })).rejects.toThrow()
        expect(engine.getSession(session.id)?.permissionMode).toBe('default')
        expect(simulateHubRestart(store).getSession(session.id)?.permissionMode).toBe('default')
    })

    it('keeps a competing read-only choice instead of retrying an old request for yolo', async () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)
        const session = engine.getOrCreateSession(
            'permission-mode-competition',
            { path: '/tmp/project', host: 'localhost', flavor: 'codex', preferredPermissionMode: 'default' },
            null,
            'default'
        )
        const concurrent = store.sessions.updateSessionMetadata(
            session.id, { ...session.metadata, preferredPermissionMode: 'read-only' },
            session.metadataVersion, session.namespace
        )
        expect(concurrent.result).toBe('success')
        await expect(engine.applySessionConfig(session.id, { permissionMode: 'yolo' })).rejects.toThrow()
        expect(engine.getSession(session.id)?.permissionMode).toBe('read-only')
        expect(simulateHubRestart(store).getSession(session.id)?.permissionMode).toBe('read-only')
    })

    it('restores permission mode from keepalive after hub restart', () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)

        const session = engine.getOrCreateSession(
            'permission-mode-keepalive',
            { path: '/tmp/project', host: 'localhost', flavor: 'codex' },
            { requests: {}, completedRequests: {} },
            'default'
        )

        engine.handleSessionAlive({
            sid: session.id,
            time: Date.now(),
            permissionMode: 'yolo'
        })

        const reloadedEngine = simulateHubRestart(store)
        const reloadedSession = reloadedEngine.getSession(session.id)

        expect(reloadedSession?.metadata?.preferredPermissionMode).toBe('yolo')
        expect(reloadedSession?.permissionMode).toBe('yolo')
    })

    it('restores permission mode from applySessionConfig after hub restart', async () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)

        const session = engine.getOrCreateSession(
            'permission-mode-config',
            { path: '/tmp/project', host: 'localhost', flavor: 'codex' },
            { requests: {}, completedRequests: {} },
            'default'
        )

        await engine.applySessionConfig(session.id, { permissionMode: 'yolo' })

        const reloadedEngine = simulateHubRestart(store)
        const reloadedSession = reloadedEngine.getSession(session.id)

        expect(reloadedSession?.metadata?.preferredPermissionMode).toBe('yolo')
        expect(reloadedSession?.permissionMode).toBe('yolo')
    })

    it('shows persisted permission mode before keepalive after hub restart', () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)

        const session = engine.getOrCreateSession(
            'permission-mode-active-restart',
            { path: '/tmp/project', host: 'localhost', flavor: 'codex' },
            { requests: {}, completedRequests: {} },
            'default'
        )

        engine.handleSessionAlive({
            sid: session.id,
            time: Date.now(),
            permissionMode: 'yolo'
        })

        const reloadedEngine = simulateHubRestart(store)
        const reloadedSession = reloadedEngine.getSession(session.id)

        expect(reloadedSession?.active).toBe(false)
        expect(reloadedSession?.permissionMode).toBe('yolo')
    })

    it('keeps DSH model selection independent of unsupported approval modes while offline', async () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)
        const session = engine.getOrCreateSession(
            'dsh-offline-approval',
            { path: '/tmp/project', host: 'localhost', flavor: 'dsh', preferredPermissionMode: 'plan' },
            null,
            'default'
        )
        await expect(engine.applySessionConfig(session.id, { permissionMode: 'auto' })).rejects.toThrow()
        await expect(engine.applySessionConfig(session.id, { executionMode: 'plan' })).rejects.toThrow()
        await engine.applySessionConfig(session.id, { model: 'deepseek-test' })
        const response = await engine.getSessionCapabilities(session.id)
        expect(response.capabilities).toMatchObject({
            permissionModes: [], executionModes: [], currentExecutionMode: null, currentModel: 'deepseek-test'
        })
        expect(simulateHubRestart(store).getSession(session.id)?.metadata?.preferredPermissionMode).toBe('plan')
    })

    it.each([
        ['yolo', undefined],
        ['read-only', 'yolo'],
        ['default', 'yolo'],
        ['read-only', 'default']
    ] as const)('resumes persisted %s despite the phone reporting %s after hub restart', async (saved, reported) => {
        const store = new Store(':memory:')
        const engine = createEngine(store)

        const machine = engine.getOrCreateMachine(
            'machine-1',
            { host: 'localhost', platform: 'linux', happyCliVersion: '0.1.0' },
            null,
            'default'
        )
        engine.handleMachineAlive({ machineId: machine.id, time: Date.now() })

        const session = engine.getOrCreateSession(
            'resume-permission-mode-restart',
            {
                path: '/tmp/project',
                host: 'localhost',
                machineId: machine.id,
                flavor: 'codex',
                codexSessionId: 'resume-token'
            },
            { requests: {}, completedRequests: {} },
            'default'
        )

        engine.handleSessionAlive({
            sid: session.id,
            time: Date.now(),
            permissionMode: saved
        })
        engine.handleSessionEnd({ sid: session.id, time: Date.now() })

        const restartedEngine = simulateHubRestart(store)
        restartedEngine.handleMachineAlive({ machineId: machine.id, time: Date.now() })

        let capturedSpawnPermissionMode: string | undefined
        let configRpcCalls = 0
        ;(restartedEngine as any).rpcGateway.spawnSession = async (
            _machineId: string,
            _directory: string,
            _agent: string,
            _model?: string,
            _modelReasoningEffort?: string,
            _yolo?: boolean,
            _sessionType?: string,
            _worktreeName?: string,
            _resumeSessionId?: string,
            _effort?: string,
            permissionMode?: string
        ) => {
            capturedSpawnPermissionMode = permissionMode
            restartedEngine.handleSessionAlive({
                sid: session.id,
                time: Date.now(),
                permissionMode: permissionMode as never
            })
            return { type: 'success', sessionId: session.id }
        }
        ;(restartedEngine as any).rpcGateway.requestSessionConfig = async () => {
            configRpcCalls += 1
            throw new Error('RPC handler not registered')
        }
        ;(restartedEngine as any).waitForSessionActive = async () => true

        const result = await restartedEngine.resumeSession(session.id, 'default',
            reported === undefined ? undefined : { permissionMode: reported })

        expect(result).toEqual({ type: 'success', sessionId: session.id })
        expect(capturedSpawnPermissionMode).toBe(saved)
        expect(configRpcCalls).toBe(0)
    })

})

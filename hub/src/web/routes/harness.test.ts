import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { Store } from '../../store'
import { createHarnessRoutes } from './harness'
import type { WebAppEnv } from '../middleware/auth'
import type { SyncEngine } from '../../sync/syncEngine'
import type { HarnessManagedLaunch } from '@hapi/protocol'

function setup() {
    const store = new Store(':memory:')
    const project = store.harness.importProject('one', 'computer', '/project', 'Project').project
    const connectionId = randomUUID()
    store.harness.insertConnection('one', { connectionId, machineId: 'computer', providerId: 'test', displayName: 'Test',
        authMethods: ['api_key'], credentialStatus: 'configured', credentialRevision: 1, catalogStatus: 'available', catalogRevision: 1,
        models: [{ providerId: 'test', modelId: 'model', name: 'Model', reasoning: true, inputKinds: ['text'] }], revision: 1, observedAt: Date.now() })
    store.harness.saveConfiguration('one', 'machine', 'computer', 0, {
        main: { model: { mode: 'value', value: { connectionId, providerId: 'test', modelId: 'model' } }, thinking: { mode: 'value', value: 'low' } }
    })
    const spawns: Array<{ sessionId: string; managed: HarnessManagedLaunch }> = []
    const sends: string[] = []
    let loseResponse = false
    let startupExited = false
    const workerSessions = new Map<string, unknown>()
    let ready = false
    const engine = {
        getMachineByNamespace: (_id: string, ns: string) => ns === 'one' ? { id: 'computer', active: true } : undefined,
        resolveProjectDirectory: async () => ({ success: true, path: '/project', name: 'Project' }),
        getAgentAvailability: async () => ({ agents: [{ agent: 'pi', available: true }] }),
        modelConnectionControl: async () => ({ success: true }),
        spawnHarnessTask: async (sessionId: string, _machine: string, _directory: string, _namespace: string, managed: HarnessManagedLaunch) => {
            spawns.push({ sessionId, managed })
            return startupExited ? { type: 'error', childExited: true, message: 'Pi exited before readiness' } : { type: 'success', sessionId }
        },
        getSessionByNamespace: (id: string, ns: string) => {
            const target = spawns.find(item => item.sessionId === id)
            if (ns === 'one' && workerSessions.has(id)) return workerSessions.get(id)
            return ns === 'one' && target ? { id, updatedAt: Date.now(), active: ready, metadata: { machineId: 'computer', harnessTask: {
                taskId: target.managed.taskId, memberId: target.managed.memberId, runtimeId: target.managed.runtimeId,
                configSnapshotId: target.managed.snapshot.configSnapshotId, ready
            } } } : undefined
        },
        sendMessage: async (id: string, payload: { text: string }, onAccepted?: (sessionId: string) => void) => {
            sends.push(payload.text)
            onAccepted?.(id)
            if (loseResponse) throw new Error('response lost after acceptance')
        },
        handleRealtimeEvent: () => {}
    } as unknown as SyncEngine
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => { c.set('namespace', c.req.header('X-Test-Namespace') ?? 'one'); await next() })
    app.route('/api', createHarnessRoutes(store, () => engine))
    const request = (path: string, body?: unknown, namespace = 'one') => app.request('/api' + path, {
        method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Namespace': namespace },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { store, project, connectionId, request, spawns, sends, workerSessions, ready: () => { ready = true },
        loseResponse: () => { loseResponse = true }, exitStartup: () => { startupExited = true } }
}

async function createTask(context: ReturnType<typeof setup>) {
    const { project, request, store } = context
    const resolved = await request('/configuration/resolve', { projectId: project.projectId, expectedRevision: 0 })
    const { snapshot } = await resolved.json() as { snapshot: { configSnapshotId: string; runtimeDefinitionId: string } }
    const body = { operationId: randomUUID(), expectedProjectRevision: 0, runtimeDefinitionId: snapshot.runtimeDefinitionId,
        configSnapshotId: snapshot.configSnapshotId, initialLocalId: randomUUID() }
    context.ready()
    const response = await request(`/projects/${project.projectId}/tasks`, body)
    expect(response.status).toBe(201)
    const result = await response.json() as { task: { taskId: string }; sessionId: string; runtimeId: string }
    const member = store.harness.members('one', result.task.taskId)[0]!
    return { ...result, member, ...body }
}

describe('managed task reservation', () => {
    it('pins a snapshot, reuses accepted identity after edits, and confirms only the actual runtime', async () => {
        const context = setup()
        const { store, project, request, spawns } = context
        try {
            const resolved = await request('/configuration/resolve', { projectId: project.projectId, expectedRevision: 0 })
            expect(resolved.status).toBe(201)
            const { snapshot } = await resolved.json() as { snapshot: { configSnapshotId: string; runtimeDefinitionId: string } }
            const body = { operationId: randomUUID(), expectedProjectRevision: 0, runtimeDefinitionId: snapshot.runtimeDefinitionId,
                configSnapshotId: snapshot.configSnapshotId, initialLocalId: randomUUID() }
            const first = await request(`/projects/${project.projectId}/tasks`, body)
            expect(first.status).toBe(202)
            const created = await first.json() as { task: { taskId: string }; sessionId: string }
            expect(spawns).toHaveLength(1)
            expect(store.harness.members('one', created.task.taskId)[0]?.runtimeId).toBeNull()
            store.harness.patchProject('one', project.projectId, 0, { displayName: 'Renamed' })
            store.harness.saveConfiguration('one', 'machine', 'computer', 1, { main: { thinking: { mode: 'value', value: 'high' } } })
            expect(store.harness.snapshot('one', snapshot.configSnapshotId)?.main.thinking).toEqual({ mode: 'value', value: 'low' })
            const retry = await request(`/projects/${project.projectId}/tasks`, body)
            expect(retry.status).toBe(202)
            expect((await retry.json() as { sessionId: string }).sessionId).toBe(created.sessionId)
            expect(spawns).toHaveLength(1)
            context.ready()
            const confirmed = await request(`/operations/${body.operationId}`)
            expect((await confirmed.json() as { operation: { state: string } }).operation.state).toBe('succeeded')
            expect(store.harness.members('one', created.task.taskId)[0]).toMatchObject({ runtimeId: spawns[0]!.managed.runtimeId, bindingRevision: 1 })
            expect((await request(`/operations/${body.operationId}`, undefined, 'two')).status).toBe(404)
            expect(store.harness.snapshot('two', snapshot.configSnapshotId)).toBeNull()
            expect(store.harness.tasks('one', project.projectId)).toHaveLength(1)
        } finally { store.close() }
    })

    it('keeps omitted overrides and lets inherit reveal the parent value without rewriting snapshots', async () => {
        const { store, project, request } = setup()
        try {
            store.harness.saveConfiguration('one', 'project', project.projectId, 0, { main: { thinking: { mode: 'value', value: 'high' } } })
            store.harness.saveConfiguration('one', 'project', project.projectId, 1, { worker: { thinking: { mode: 'value', value: 'off' } } })
            expect(store.harness.configuration('one', 'project', project.projectId).overrides.main?.thinking).toEqual({ mode: 'value', value: 'high' })
            store.harness.saveConfiguration('one', 'project', project.projectId, 2, { main: { thinking: { mode: 'inherit' } } })
            const response = await request('/configuration/resolve', { projectId: project.projectId, expectedRevision: 3,
                overrides: { main: { thinking: { mode: 'inherit' } } } })
            const { snapshot } = await response.json() as { snapshot: { main: { thinking: unknown }; worker: { thinking: unknown } } }
            expect(snapshot.main.thinking).toEqual({ mode: 'value', value: 'low' })
            expect(snapshot.worker.thinking).toEqual({ mode: 'value', value: 'off' })
        } finally { store.close() }
    })

    it('reports the effective model and records stale creation as a terminal result without spawning', async () => {
        const { store, project, request, spawns } = setup()
        try {
            const settings = { projectId: project.projectId, expectedRevision: 0 }
            const preview = await request('/configuration/preview', settings)
            expect(await preview.json()).toMatchObject({ modelSource: 'machine', main: { model: { modelId: 'model' } } })
            const resolved = await request('/configuration/resolve', settings)
            const { snapshot } = await resolved.json() as { snapshot: { configSnapshotId: string; runtimeDefinitionId: string } }
            store.harness.saveConfiguration('one', 'machine', 'computer', 1, { main: { thinking: { mode: 'value', value: 'high' } } })
            const body = { operationId: randomUUID(), expectedProjectRevision: 0, runtimeDefinitionId: snapshot.runtimeDefinitionId,
                configSnapshotId: snapshot.configSnapshotId, initialLocalId: randomUUID() }
            const route = `/projects/${project.projectId}/tasks`
            for (const response of [await request(route, body), await request(`/operations/${body.operationId}`), await request(route, body)]) {
                expect(await response.json()).toMatchObject({ operation: { state: 'failed', result: null } })
            }
            expect(spawns).toHaveLength(0)
            expect(store.harness.tasks('one', project.projectId)).toHaveLength(0)
        } finally { store.close() }
    })

    it('allows receipt recovery after a lost first-send response and rejects changed content under the same identity', async () => {
        const context = setup()
        const { store, request, sends } = context
        try {
            const task = await createTask(context)
            const route = `/tasks/${task.task.taskId}/messages`
            const input = { text: 'original input', localId: task.initialLocalId, expectedRuntimeId: task.runtimeId,
                configSnapshotId: task.configSnapshotId, bindingRevision: task.member.bindingRevision }
            context.loseResponse()
            expect((await request(route, input)).status).toBe(500)
            const receipt = await request(`/operations/${input.localId}`)
            expect(await receipt.json()).toMatchObject({ operation: { kind: 'task-first-input', state: 'succeeded',
                result: { taskId: task.task.taskId, sessionId: task.sessionId } } })
            expect((await request(route, input)).status).toBe(200)
            expect((await request(route, { ...input, text: 'edited input' })).status).toBe(409)
            expect(sends).toEqual(['original input'])
        } finally { store.close() }
    })

    it('keeps a proven startup exit out of the active list and retains its failure receipt', async () => {
        const context = setup()
        const { store, project, request } = context
        try {
            const resolved = await request('/configuration/resolve', { projectId: project.projectId, expectedRevision: 0 })
            const { snapshot } = await resolved.json() as { snapshot: { configSnapshotId: string; runtimeDefinitionId: string } }
            const body = { operationId: randomUUID(), expectedProjectRevision: 0, configSnapshotId: snapshot.configSnapshotId,
                runtimeDefinitionId: snapshot.runtimeDefinitionId, initialLocalId: randomUUID() }
            const route = `/projects/${project.projectId}/tasks`
            context.exitStartup()
            expect(await (await request(route, body)).json()).toMatchObject({ operation: { state: 'failed', error: 'Pi exited before readiness' } })
            expect(await (await request(`/operations/${body.operationId}`)).json()).toMatchObject({ operation: { state: 'failed' } })
            expect(await (await request(route + '?history=false')).json()).toMatchObject({ items: [] })
            expect(store.harness.tasks('one', project.projectId)).toHaveLength(1)
        } finally { store.close() }
    })

    it('keeps reporting a worker’s activity and exact request after the main member settles', async () => {
        const context = setup()
        const { store, project, request, workerSessions } = context
        try {
            const task = await createTask(context)
            const identity = { taskId: task.task.taskId, memberId: task.member.memberId, runtimeId: task.runtimeId,
                executionId: randomUUID(), localId: task.initialLocalId }
            store.harness.beginExecution('one', task.sessionId, { ...identity, action: 'begin' }, task.configSnapshotId)
            store.harness.reserveWorker('one', task.sessionId, { ...identity, action: 'create', operationId: randomUUID(), assignment: 'Inspect project files' })
            store.harness.settleExecution('one', task.sessionId, { ...identity, action: 'settled' })
            const worker = store.harness.members('one', task.task.taskId).find(member => member.role === 'worker')!
            const detail = `/tasks/${task.task.taskId}`
            expect(await (await request(detail)).json()).toMatchObject({ task: { status: { phase: 'collaborating', collaborative: true } } })
            workerSessions.set(worker.sessionId!, {
                id: worker.sessionId, active: true, updatedAt: Date.now(),
                metadata: { harnessTask: { taskId: task.task.taskId, memberId: worker.memberId, runtimeId: worker.runtimeId } },
                agentState: { requests: { 'worker-approval': { tool: 'Edit', createdAt: 1 } } }
            })
            const status = { phase: 'waiting', collaborative: true, requests: [{
                sessionId: worker.sessionId, memberId: worker.memberId, role: 'worker', requestId: 'worker-approval', kind: 'permission'
            }] }
            expect(await (await request(detail)).json()).toMatchObject({ task: { status } })
            expect(await (await request(`/projects/${project.projectId}/tasks?history=false`)).json()).toMatchObject({ items: [{ status }] })
            expect((await request(`/sessions/${worker.sessionId}/harness-task`, undefined, 'another')).status).toBe(404)
        } finally { store.close() }
    })
})

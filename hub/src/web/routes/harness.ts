import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z, ZodError } from 'zod'
import {
    HARNESS_TASK_PROTOCOL,
    HARNESS_UPDATE_PROTOCOL,
    HarnessConfigurationSchema,
    HarnessProjectImportSchema,
    HarnessProjectPatchSchema,
    HarnessTaskPatchSchema,
    HarnessConfigurationResolveSchema,
    HarnessTaskCreateSchema,
    HarnessTaskControlRequestSchema,
    HarnessRoleDefinitionSchema,
    ResolveProjectDirectoryResponseSchema,
    SendMessageRequestSchema,
    classifyKind,
    type HarnessProject,
    type HarnessTask,
    type SyncEvent
} from '@hapi/protocol'
import type { Store } from '../../store'
import { HarnessStoreError } from '../../store/harnessStore'
import type { SyncEngine } from '../../sync/syncEngine'
import { inspectHarnessConfiguration, resolveHarnessConfiguration } from '../../sync/harnessConfiguration'
import { QueueControlError } from '../../sync/queueControlService'
import type { WebAppEnv } from '../middleware/auth'

const Revision = z.number().int().nonnegative().safe()
const Relink = z.object({ operationId: z.string().min(1), expectedRevision: Revision, path: z.string().trim().min(1) }).strict()
const ConfigRequest = z.object({ operationId: z.string().min(1), expectedRevision: Revision, changes: HarnessConfigurationSchema }).strict()
const ConfigScope = z.enum(['machine', 'project', 'task', 'member'])
const TaskMessage = SendMessageRequestSchema.safeExtend({
    localId: z.string().uuid(), bindingRevision: Revision, expectedRuntimeId: z.string().uuid(), configSnapshotId: z.string().uuid()
}).strict()
type HarnessEvent = Extract<SyncEvent, { resourceId: string }>

function isWithin(path: string, root: string): boolean {
    const value = path.replaceAll('\\', '/').replace(/\/$/, '')
    const parent = root.replaceAll('\\', '/').replace(/\/$/, '')
    return value === parent || value.startsWith(parent + '/')
}

type HistoryRequest = (path: string, authorization: string, body?: unknown) => Promise<Response>
export function createHarnessRoutes(store: Store, getEngine: () => SyncEngine | null, historyRequest?: HistoryRequest): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.onError((error, c) => {
        if (error instanceof QueueControlError) return c.json({ error: { code: error.code,
            message: error.code === 'task_resume_not_ready' ? '多个成员一起恢复尚未就绪，旧输入继续冻结'
                : error.code === 'stale_queue_control' ? '显示的执行已变化，请核对当前任务后重新操作'
                : '任务控制或配置尚未确认，输入未发送', retryable: false, latest: error.queueControl } }, 409)
        if (error instanceof SyntaxError) return c.json({ error: { code: 'invalid_request', message: '请求格式无效', retryable: false } }, 400)
        if (error instanceof ZodError) return c.json({ error: { code: 'invalid_request', message: '请求字段无效', retryable: false } }, 400)
        if (error instanceof HarnessStoreError) return c.json({ error: { code: error.code, message: error.code, latest: error.latest, retryable: false } }, error.code === 'not_found' ? 404 : 409)
        if (error instanceof HTTPException) return error.getResponse()
        console.error('[AnyHarness] request failed', error instanceof Error ? error.name : 'unknown')
        return c.json({ error: { code: 'request_failed', message: '操作失败，请核对当前状态后重试', retryable: true } }, 500)
    })
    function engine(): SyncEngine {
        const value = getEngine()
        if (!value) throw new HTTPException(503, { message: '电脑服务尚未连接' })
        return value
    }
    function project(c: Context<WebAppEnv>, id: string): HarnessProject {
        const value = store.harness.project(c.get('namespace'), id)
        if (!value) throw new HarnessStoreError('not_found')
        return value
    }
    function emit(namespace: string, machineId: string, type: HarnessEvent['type'], resourceId: string, revision: number): void {
        getEngine()?.handleRealtimeEvent({ type, namespace, machineId, resourceId, revision, observedAt: Date.now() })
    }
    function scopeTarget(c: Context<WebAppEnv>): { scope: z.infer<typeof ConfigScope>; id: string; machineId: string } {
        const scope = ConfigScope.parse(c.req.query('scope'))
        const id = z.string().min(1).parse(c.req.query('id'))
        const namespace = c.get('namespace')
        if (scope === 'machine') {
            if (!engine().getMachineByNamespace(id, namespace)) throw new HarnessStoreError('not_found')
            return { scope, id, machineId: id }
        }
        if (scope === 'project') return { scope, id, machineId: project(c, id).machineId }
        const member = scope === 'member' ? store.harness.projects(namespace).flatMap(item => store.harness.tasks(namespace, item.projectId))
            .flatMap(task => store.harness.members(namespace, task.taskId)).find(item => item.memberId === id) : null
        const task = store.harness.task(namespace, member?.taskId ?? id)
        if (!task || (scope === 'member' && !member)) throw new HarnessStoreError('not_found')
        return { scope, id, machineId: project(c, task.projectId).machineId }
    }

    function reconcileTaskCreation(namespace: string, operationId: string) {
        const operation = store.harness.operation(namespace, operationId)
        if (!operation || operation.kind !== 'task-create' || !['running', 'waiting_confirmation'].includes(operation.state)) return operation
        const result = operation.result as { task?: { taskId: string; mainMemberId: string }; sessionId?: string; runtimeId?: string } | null
        if (!result?.task || !result.sessionId || !result.runtimeId) return operation
        const session = getEngine()?.getSessionByNamespace(result.sessionId, namespace)
        const binding = session?.metadata?.harnessTask
        if (session?.active && binding?.ready && binding.runtimeId === result.runtimeId && binding.taskId === result.task.taskId && binding.memberId === result.task.mainMemberId) {
            const member = store.harness.confirmMemberRuntime(namespace, result.task.taskId, result.sessionId, result.runtimeId)
            const updated = store.harness.finishOperation(namespace, operationId, 'succeeded', { ...result, member })
            emit(namespace, session.metadata!.machineId!, 'task-member-updated', member.memberId, member.revision)
            emit(namespace, session.metadata!.machineId!, 'operation-updated', operationId, updated.revision)
            return updated
        }
        return operation
    }

    function readTask(namespace: string, task: HarnessTask) {
        const live = getEngine()
        const members = store.harness.members(namespace, task.taskId)
        const observed = members.map(member => {
            const session = member.sessionId ? live?.getSessionByNamespace(member.sessionId, namespace) : undefined
            const binding = session?.metadata?.harnessTask
            const current = !member.runtimeId || binding?.runtimeId === member.runtimeId &&
                binding.taskId === task.taskId && binding.memberId === member.memberId
            return { member, session: current ? session : undefined }
        })
        const main = observed.find(item => item.member.memberId === task.mainMemberId)
        const inExecution = observed.filter(({ member }) => !member.executionId || member.executionId === task.executionId)
        const running = inExecution.filter(({ member, session }) =>
            member.executionState === 'starting' || member.executionState === 'running' || session?.thinking)
        const requests = observed.flatMap(({ member, session }) => session?.active && session.agentState?.requests
            ? Object.entries(session.agentState.requests).map(([requestId, request]) => ({
                sessionId: session.id, memberId: member.memberId, role: member.role, requestId, kind: classifyKind(request.tool),
                createdAt: request.createdAt ?? session.updatedAt
            })) : []).sort((a, b) => a.createdAt - b.createdAt || a.requestId.localeCompare(b.requestId))
        const control = task.control?.phase
        const collaborative = running.some(item => item.member.role === 'worker')
        const uncertain = inExecution.some(({ member, session }) => member.executionState === 'unknown' ||
            (member.executionState === 'running' && !session?.active) || session?.queueControl?.phase === 'unknown')
        const creation = task.creationOperationId ? store.harness.operation(namespace, task.creationOperationId) : null
        const phase = !live ? 'offline'
            : control === 'stopping' || control === 'resuming' ? control
            : control === 'unknown' ? 'control_unknown'
            : uncertain ? 'unknown'
            : requests.length ? 'waiting'
            : collaborative ? 'collaborating'
            : running.length ? 'running'
            : creation?.state === 'failed' ? 'failed'
            : creation && creation.state !== 'succeeded' ? 'unknown'
            : inExecution.some(({ member }) => member.outcome === 'failed') ? 'failed'
            : task.control?.policy === 'held' || main?.session && !main.session.active ? 'stopped'
            : task.executionId && inExecution.length && inExecution.every(({ member }) => member.executionState === 'settled') ? 'turn_finished'
            : main?.session ? 'idle' : 'unavailable'
        const title = !task.title.trim() || task.title === '新任务' || task.title === '未命名任务'
            ? main?.session?.metadata?.name?.trim() || main?.session?.metadata?.summary?.text?.trim() || task.title || '未命名任务'
            : task.title
        const access = main?.session?.active ? 'live' : task.configSnapshotId && main?.session ? 'restorable' : main?.session ? 'read_only' : 'unavailable'
        return {
            ...task, title, members, sessionId: main?.member.sessionId ?? null, session: main?.session ?? null,
            status: { phase, access, collaborative, requests, running: running.length > 0, observedAt: Date.now(),
                startedAt: running.map(item => item.session?.activeTurnStartedAt).filter((at): at is number => Boolean(at)).sort((a, b) => a - b)[0] }
        }
    }

    app.get('/harness/protocol', c => c.json({ taskProtocolRange: [HARNESS_TASK_PROTOCOL, HARNESS_TASK_PROTOCOL], updateProtocol: HARNESS_UPDATE_PROTOCOL }))
    app.get('/machines/:id/role-definitions', c => {
        if (!engine().getMachineByNamespace(c.req.param('id'), c.get('namespace'))) throw new HarnessStoreError('not_found')
        return c.json({ items: store.harness.roleDefinitions(c.get('namespace'), c.req.param('id')) })
    })
    app.post('/machines/:id/role-definitions', async c => {
        if (!c.get('manager')) throw new HTTPException(403)
        const machineId = c.req.param('id'), namespace = c.get('namespace')
        if (!engine().getMachineByNamespace(machineId, namespace)) throw new HarnessStoreError('not_found')
        const body = z.object({ operationId: z.string().uuid(), definitions: z.array(HarnessRoleDefinitionSchema).min(1).max(100) }).strict().parse(await c.req.json())
        let operation
        store.runInTransaction(() => {
            const accepted = store.harness.acceptOperation(namespace, body.operationId, 'role-definition-import', { machineId, ...body })
            if (!accepted.created) { operation = accepted.operation; return }
            for (const definition of body.definitions) {
                if (definition.model && store.harness.connection(namespace, definition.model.connectionId)?.machineId !== machineId) throw new HarnessStoreError('not_found')
                store.harness.insertRoleDefinition(namespace, machineId, definition)
            }
            operation = store.harness.finishOperation(namespace, body.operationId, 'succeeded', { items: body.definitions })
        })
        return c.json({ operation })
    })
    app.get('/machines/:id/runtime-definitions', async c => {
        const machine = engine().getMachineByNamespace(c.req.param('id'), c.get('namespace'))
        if (!machine) throw new HarnessStoreError('not_found')
        if (!machine.active) return c.json({ items: [{ runtimeDefinitionId: `pi:${machine.id}`, flavor: 'pi', readiness: 'offline', missingCapabilities: ['machine_offline'] }] })
        const availability = await engine().getAgentAvailability(machine.id)
        const pi = availability.agents.find(item => item.agent === 'pi')
        let sdk = false
        if (pi?.available) {
            const result = await engine().modelConnectionControl(machine.id, 'providers', {}) as { success?: boolean }
            sdk = result?.success === true
        }
        return c.json({ items: [{ runtimeDefinitionId: `pi:${machine.id}`, flavor: 'pi',
            readiness: pi?.available && sdk ? 'configured' : 'unavailable',
            missingCapabilities: [...(!pi?.available ? ['supported_cli_entry'] : []), ...(!sdk ? ['matched_sdk'] : [])],
            verification: 'startup_readback_required' }] })
    })
    app.post('/configuration/resolve', async c => {
        const body = HarnessConfigurationResolveSchema.parse(await c.req.json())
        return c.json({ snapshot: resolveHarnessConfiguration(store.harness, c.get('namespace'), body.projectId, body.expectedRevision, body.overrides) }, 201)
    })
    app.post('/configuration/preview', async c => {
        const body = HarnessConfigurationResolveSchema.parse(await c.req.json())
        const namespace = c.get('namespace')
        const runner = engine()
        const value = project(c, body.projectId)
        const { configuration, modelSource } = inspectHarnessConfiguration(store.harness, namespace, body.projectId, body.expectedRevision, body.overrides)
        const { main, worker } = configuration
        let blocked: string | undefined
        if (!runner.getMachineByNamespace(value.machineId, namespace)?.active) blocked = '电脑执行环境离线，请在电脑工作台检查 Runner'
        else {
            const [directory, availability] = await Promise.all([
                runner.resolveProjectDirectory(value.machineId, value.path),
                runner.getAgentAvailability(value.machineId)
            ])
            const resolved = ResolveProjectDirectoryResponseSchema.parse(directory)
            if (!resolved.success || resolved.path !== value.path) blocked = '项目目录不可用，请在电脑的项目页检查开放范围或重新关联'
            else if (!availability.agents.some(item => item.agent === 'pi' && item.available)) blocked = '请在电脑的 Agent 环境配置 Pi'
            else {
                const bridge = await runner.modelConnectionControl(value.machineId, 'providers', {}) as { success?: boolean }
                if (bridge?.success !== true) blocked = 'Pi SDK 尚未就绪，请在电脑的 Agent 环境检查 Pi 安装'
            }
        }
        return c.json({ main, worker, modelSource, blocked })
    })
    app.post('/projects/:id/tasks', async c => {
        const body = HarnessTaskCreateSchema.parse(await c.req.json())
        const namespace = c.get('namespace')
        const request = { projectId: c.req.param('id'), ...body }
        // Check an accepted retry before checking mutable defaults or bindings.
        if (store.harness.operation(namespace, body.operationId)) {
            store.harness.acceptOperation(namespace, body.operationId, 'task-create', request)
            const operation = reconcileTaskCreation(namespace, body.operationId)!
            return c.json({ operation, ...((operation.result ?? {}) as object) }, operation.state === 'succeeded' ? 200 : 202)
        }
        const reject = (message: string) => {
            const accepted = store.harness.acceptOperation(namespace, body.operationId, 'task-create', request)
            const operation = accepted.created
                ? store.harness.finishOperation(namespace, body.operationId, 'failed', null, message)
                : reconcileTaskCreation(namespace, body.operationId)!
            return c.json({ operation, ...((operation.result ?? {}) as object) }, 202)
        }
        const value = project(c, request.projectId)
        if (value.visibility !== 'visible') return reject('项目已移除')
        const machine = engine().getMachineByNamespace(value.machineId, namespace)
        if (!machine?.active) throw new HTTPException(503, { message: '电脑执行环境离线' })
        const snapshot = store.harness.snapshot(namespace, body.configSnapshotId)
        if (!snapshot || snapshot.projectId !== value.projectId || snapshot.machineId !== value.machineId || snapshot.runtimeDefinitionId !== body.runtimeDefinitionId) {
            return reject('任务配置快照不存在或不属于当前项目')
        }
        const resolved = ResolveProjectDirectoryResponseSchema.parse(await engine().resolveProjectDirectory(value.machineId, value.path))
        if (!resolved.success || resolved.path !== value.path) return reject('项目目录不可用或已变化，请在电脑重新关联')
        if (store.harness.project(namespace, value.projectId)?.revision !== body.expectedProjectRevision) return reject('项目已变化，请先重新读取')
        for (const expected of snapshot.connections) {
            const connection = store.harness.connection(namespace, expected.connectionId)
            if (!connection || connection.credentialRevision !== expected.credentialRevision || connection.catalogRevision !== expected.catalogRevision || connection.credentialStatus !== 'configured') {
                return reject('服务连接已变化，请重新确认模型配置')
            }
        }
        if (snapshot.sourceRevisions.some(source => store.harness.configuration(namespace, source.scope, source.id).revision !== source.revision)) {
            return reject('默认配置已变化，请重新确认实际采用的模型')
        }
        const accepted = store.harness.prepareTask(namespace, body.operationId, request, value.projectId, body.expectedProjectRevision)
        if (!accepted.created) return c.json({ operation: accepted.operation, ...((accepted.operation.result ?? {}) as object) }, 202)
        const target = accepted.operation.result as { task: { taskId: string; mainMemberId: string }; sessionId: string; runtimeId: string }
        emit(namespace, value.machineId, 'task-updated', target.task.taskId, 0)
        let operation = accepted.operation
        try {
            const result = await engine().spawnHarnessTask(target.sessionId, value.machineId, resolved.path, namespace, {
                taskId: target.task.taskId, memberId: target.task.mainMemberId, runtimeId: target.runtimeId, snapshot,
            })
            if (result.type === 'error') {
                const confirmedExit = result.childExited && !engine().getSessionByNamespace(target.sessionId, namespace)?.active
                operation = store.harness.finishOperation(namespace, body.operationId,
                    result.childStarted === false || confirmedExit ? 'failed' : 'waiting_confirmation', target, result.message)
            }
            else operation = reconcileTaskCreation(namespace, body.operationId) ?? operation
        } catch {
            operation = store.harness.finishOperation(namespace, body.operationId, 'waiting_confirmation', target, '启动回执未确认，请查询原操作；不要重复创建任务')
        }
        emit(namespace, value.machineId, 'operation-updated', body.operationId, operation.revision)
        return c.json({ operation, ...((operation.result ?? {}) as object) }, operation.state === 'succeeded' ? 201 : 202)
    })
    app.get('/projects', c => {
        const visibility = z.enum(['visible', 'removed', 'all']).default('visible').parse(c.req.query('visibility'))
        const items = store.harness.projects(c.get('namespace'), c.req.query('machineId'))
            .filter(item => visibility === 'all' || item.visibility === visibility).sort((a, b) => a.projectId.localeCompare(b.projectId))
        const cursor = c.req.query('cursor')
        const remaining = cursor ? items.filter(item => item.projectId > cursor) : items
        const page = remaining.slice(0, 100)
        return c.json({ items: page, nextCursor: remaining.length > page.length ? page.at(-1)?.projectId : null })
    })
    app.get('/projects/:id', c => c.json(project(c, c.req.param('id'))))
    app.post('/projects/import', async c => {
        const body = HarnessProjectImportSchema.parse(await c.req.json())
        const namespace = c.get('namespace')
        const runner = engine().getMachineByNamespace(body.machineId, namespace)
        if (!runner) throw new HarnessStoreError('not_found')
        if (!runner.active) throw new HTTPException(503, { message: '电脑执行环境离线' })
        const accepted = store.harness.acceptOperation(namespace, body.operationId, 'project-import', body)
        if (!accepted.created) return c.json({ operation: accepted.operation, ...((accepted.operation.result ?? {}) as object) })
        const items = []
        for (const entry of body.entries) {
            try {
                const resolved = ResolveProjectDirectoryResponseSchema.parse(await engine().resolveProjectDirectory(body.machineId, entry.path))
                if (!resolved.success) {
                    items.push({ clientEntryId: entry.clientEntryId, status: 'failed', error: resolved.error, code: resolved.code })
                    continue
                }
                const result = store.harness.importProject(namespace, body.machineId, resolved.path, entry.displayName ?? resolved.name)
                items.push({ clientEntryId: entry.clientEntryId, ...result })
                if (result.status !== 'existing') emit(namespace, body.machineId, 'project-updated', result.project.projectId, result.project.revision)
            } catch {
                items.push({ clientEntryId: entry.clientEntryId, status: 'failed', error: '目录校验失败或执行环境已离线' })
            }
        }
        const failures = items.filter(item => item.status === 'failed').length
        const operation = store.harness.finishOperation(namespace, body.operationId, failures === 0 ? 'succeeded' : failures === items.length ? 'failed' : 'partial', { items })
        emit(namespace, body.machineId, 'operation-updated', body.operationId, operation.revision)
        return c.json({ operation, items })
    })
    app.patch('/projects/:id', async c => {
        const body = HarnessProjectPatchSchema.parse(await c.req.json())
        const value = store.harness.patchProject(c.get('namespace'), c.req.param('id'), body.expectedRevision, body)
        emit(c.get('namespace'), value.machineId, 'project-updated', value.projectId, value.revision)
        return c.json({ project: value })
    })
    app.post('/projects/:id/relink', async c => {
        const body = Relink.parse(await c.req.json())
        const previous = project(c, c.req.param('id'))
        const namespace = c.get('namespace')
        const accepted = store.harness.acceptOperation(namespace, body.operationId, 'project-relink', { projectId: previous.projectId, ...body })
        if (!accepted.created) return c.json({ operation: accepted.operation })
        try {
            const resolved = ResolveProjectDirectoryResponseSchema.parse(await engine().resolveProjectDirectory(previous.machineId, body.path))
            if (!resolved.success) {
                return c.json({ operation: store.harness.finishOperation(namespace, body.operationId, 'failed', null, resolved.error) }, 422)
            }
            const updated = store.harness.patchProject(namespace, previous.projectId, body.expectedRevision, { path: resolved.path })
            const operation = store.harness.finishOperation(namespace, body.operationId, 'succeeded', { project: updated })
            emit(namespace, updated.machineId, 'project-updated', updated.projectId, updated.revision)
            return c.json({ operation, project: updated })
        } catch (error) {
            store.harness.finishOperation(namespace, body.operationId, 'failed', null, error instanceof HarnessStoreError ? error.code : '目录重新关联失败')
            throw error
        }
    })
    app.get('/projects/:id/tasks', async c => {
        const value = project(c, c.req.param('id'))
        const namespace = c.get('namespace')
        const live = getEngine()
        const includeHistory = c.req.query('history') !== 'false'
        const sources: Array<{ source: string; status: string; error?: string }> = [{ source: 'hub', status: live ? 'available' : 'offline' }]
        if (includeHistory && live && historyRequest && c.req.query('archived') !== 'true') {
            for (const source of ['pi', 'codex', 'opencode']) {
                try {
                    const query = new URLSearchParams({ machineId: value.machineId, cwd: value.path })
                    const response = await historyRequest(`/api/${source}/sessions?${query}`, c.req.header('Authorization') ?? '')
                    const listed = await response.json() as { success?: boolean; sessions?: Array<{ id: string; cwd?: string }>; error?: unknown }
                    if (!response.ok || !listed.success || !Array.isArray(listed.sessions)) throw new Error(typeof listed.error === 'string' ? listed.error : '读取失败')
                    const nativeKey = `${source}SessionId` as 'piSessionId' | 'codexSessionId' | 'opencodeSessionId'
                    const active = new Set(live.getSessionsByNamespace(namespace).filter(item => item.active && item.metadata?.machineId === value.machineId)
                        .map(item => item.metadata?.[nativeKey]))
                    const ids = listed.sessions.filter(item => item.cwd && isWithin(item.cwd, value.path) && !active.has(item.id)).map(item => item.id)
                    for (let index = 0; index < ids.length; index += 20) {
                        const imported = await historyRequest(`/api/${source}/${source === 'codex' ? 'sync-session' : 'import-sessions'}`, c.req.header('Authorization') ?? '',
                            { machineId: value.machineId, cwd: value.path, sessionIds: ids.slice(index, index + 20) })
                        const result = await imported.json() as { success?: boolean }
                        if (!imported.ok || !result.success) throw new Error('部分历史导入失败；已有记录保留，请在原历史入口核对')
                    }
                    sources.push({ source, status: 'available' })
                } catch (error) {
                    sources.push({ source, status: 'unavailable', error: `${source} 历史未完整读取：${error instanceof Error ? error.message : '电脑离线或读取器不可用'}` })
                }
            }
        }
        const projects = store.harness.projects(namespace, value.machineId)
        if (live && includeHistory) {
            // Existing task ownership is stable; a deeper import must not move it.
            for (const session of live.getSessionsByNamespace(namespace)) {
                if (session.metadata?.machineId !== value.machineId || !session.metadata.path) continue
                const owner = projects.filter(item => isWithin(session.metadata!.path, item.path)).sort((a, b) => b.path.length - a.path.length)[0]
                if (owner?.projectId === value.projectId) store.harness.linkSession(namespace, value.projectId, session.id, session.metadata.name ?? '未命名任务')
            }
        }
        const query = (c.req.query('query') ?? '').toLocaleLowerCase()
        const archived = c.req.query('archived') === 'true'
        const items = store.harness.tasks(namespace, value.projectId).filter(task =>
            task.archived === archived
            && (archived || !task.creationOperationId || store.harness.operation(namespace, task.creationOperationId)?.state !== 'failed'))
            .map(task => readTask(namespace, task)).filter(task => task.title.toLocaleLowerCase().includes(query))
            .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.session?.updatedAt ?? b.updatedAt) - (a.session?.updatedAt ?? a.updatedAt) || a.taskId.localeCompare(b.taskId))
        return c.json({ items, nextCursor: null, sources })
    })
    app.get('/tasks/:id', c => {
        const namespace = c.get('namespace')
        const task = store.harness.task(namespace, c.req.param('id'))
        if (!task) throw new HarnessStoreError('not_found')
        const operation = task.creationOperationId ? reconcileTaskCreation(namespace, task.creationOperationId) : undefined
        const read = readTask(namespace, task)
        return c.json({ task: read, members: read.members, operation })
    })
    app.get('/sessions/:id/harness-task', c => {
        const namespace = c.get('namespace')
        const task = store.harness.taskForSession(namespace, c.req.param('id'))
        if (!task) throw new HarnessStoreError('not_found')
        return c.json({ task: readTask(namespace, task) })
    })
    app.get('/tasks/:id/members', c => {
        if (!store.harness.task(c.get('namespace'), c.req.param('id'))) throw new HarnessStoreError('not_found')
        return c.json({ items: store.harness.members(c.get('namespace'), c.req.param('id')) })
    })
    app.post('/tasks/:id/restore', async c => {
        const body = z.object({ operationId: z.string().uuid(), expectedRevision: Revision }).strict().parse(await c.req.json())
        const operation = await engine().restoreHarnessTask(c.get('namespace'), c.req.param('id'), body.operationId, body.expectedRevision)
        return c.json({ operation }, 202)
    })
    app.post('/tasks/:id/restore/cancel', async c => {
        const body = z.object({ operationId: z.string().uuid() }).strict().parse(await c.req.json())
        return c.json({ operation: await engine().cancelHarnessRestore(c.get('namespace'), c.req.param('id'), body.operationId) }, 202)
    })
    app.get('/tasks/:id/worker-configuration', c => {
        const task = store.harness.task(c.get('namespace'), c.req.param('id'))
        if (!task?.configSnapshotId) throw new HarnessStoreError('not_found')
        return c.json({ revision: task.revision, worker: store.harness.snapshot(c.get('namespace'), task.configSnapshotId)!.worker })
    })
    app.patch('/tasks/:id/worker-configuration', async c => {
        const body = z.object({ operationId: z.string().uuid(), expectedRevision: Revision,
            worker: z.object({ model: z.object({ connectionId: z.string(), providerId: z.string(), modelId: z.string() }).strict(),
                thinking: z.union([z.object({ mode: z.literal('model-default') }).strict(), z.object({ mode: z.literal('value'), value: z.string() }).strict()]) }).strict() }).strict().parse(await c.req.json())
        const namespace = c.get('namespace'), taskId = c.req.param('id')
        const previous = store.harness.operation(namespace, body.operationId)
        if (previous) return c.json({ operation: store.harness.acceptOperation(namespace, body.operationId, 'task-worker-configuration', { taskId, ...body }).operation })
        let operation
        store.runInTransaction(() => {
            const task = store.harness.task(namespace, taskId)
            if (!task?.configSnapshotId) throw new HarnessStoreError('not_found')
            if (task.revision !== body.expectedRevision) throw new HarnessStoreError('revision_conflict', task)
            if (task.control && task.control.phase !== 'synced') throw new HarnessStoreError('control_unsettled')
            const baseline = store.harness.snapshot(namespace, task.configSnapshotId)!
            const role = (value: typeof baseline.main) => ({ model: { mode: 'value' as const, value: value.model }, thinking: value.thinking, ...(value.roleDefinitionId ? { roleDefinitionId: { mode: 'value' as const, value: value.roleDefinitionId } } : {}) })
            const snapshot = resolveHarnessConfiguration(store.harness, namespace, task.projectId,
                store.harness.configuration(namespace, 'project', task.projectId).revision,
                { runtimeDefinitionId: { mode: 'value', value: baseline.runtimeDefinitionId }, main: role(baseline.main), worker: role({ ...baseline.worker, ...body.worker }) })
            store.harness.acceptOperation(namespace, body.operationId, 'task-worker-configuration', { taskId, ...body })
            const updated = store.harness.patchTask(namespace, taskId, task.revision, { configSnapshotId: snapshot.configSnapshotId })
            operation = store.harness.finishOperation(namespace, body.operationId, 'succeeded', { task: updated, worker: snapshot.worker, applyBoundary: 'next-input' })
        })
        const task = store.harness.task(namespace, taskId)!
        emit(namespace, project(c, task.projectId).machineId, 'task-updated', taskId, task.revision)
        return c.json({ operation })
    })
    app.post('/sessions/:id/configuration/confirm', async c => {
        const session = engine().getSessionByNamespace(c.req.param('id'), c.get('namespace'))
        if (!session) throw new HarnessStoreError('not_found')
        const body = z.object({ operationId: z.string().uuid(), runtimeId: z.string().uuid(), observedAt: z.number(), action: z.enum(['observe', 'accept']) }).strict().parse(await c.req.json())
        return c.json({ operation: await engine().confirmPiConfiguration(session.id, body) }, 202)
    })
    app.get('/tasks/:id/control', async c => {
        const namespace = c.get('namespace')
        const taskId = c.req.param('id')
        const task = store.harness.task(namespace, taskId)
        if (!task) throw new HarnessStoreError('not_found')
        if (task.restoreOperationId && ['running', 'waiting_confirmation'].includes(store.harness.operation(namespace, task.restoreOperationId)?.state ?? '')) {
            await engine().inspectHarnessRestore(namespace, task.restoreOperationId)
        }
        const control = await engine().inspectHarnessTaskControl(namespace, taskId)
        const members = store.harness.members(namespace, taskId)
        const operation = control.operationId ? store.harness.operation(namespace, control.operationId) : null
        const result = operation?.result as { request?: unknown } | null
        return c.json({ control, members, mainMember: members.find(member => member.memberId === task.mainMemberId), request: result?.request })
    })
    app.post('/tasks/:id/control', async c => {
        const body = HarnessTaskControlRequestSchema.parse(await c.req.json())
        return c.json(await engine().controlHarnessTask(c.get('namespace'), c.req.param('id'), body), 202)
    })
    app.post('/tasks/:id/messages', async c => {
        const body = TaskMessage.parse(await c.req.json())
        const namespace = c.get('namespace')
        const task = store.harness.task(namespace, c.req.param('id'))
        if (!task) throw new HarnessStoreError('not_found')
        const firstInput = task.initialLocalId === body.localId
        const request = firstInput ? { taskId: task.taskId,
            inputDigest: createHash('sha256').update(JSON.stringify(TaskMessage.parse(body))).digest('hex') } : null
        if (request && store.harness.operation(namespace, body.localId)) {
            const { operation } = store.harness.acceptOperation(namespace, body.localId, 'task-first-input', request)
            return c.json(operation.result)
        }
        const member = store.harness.members(namespace, task.taskId).find(item => item.memberId === task.mainMemberId)
        if (!member?.sessionId || member.bindingRevision !== body.bindingRevision || member.runtimeId !== body.expectedRuntimeId) {
            return c.json({ error: { code: 'binding_changed', message: '任务运行绑定已变化，请重新读取任务', retryable: false, latest: member } }, 409)
        }
        if (task.configSnapshotId !== body.configSnapshotId) throw new HTTPException(409, { message: '任务配置已变化' })
        const session = engine().getSessionByNamespace(member.sessionId, namespace)
        if (!session?.active || session.metadata?.harnessTask?.runtimeId !== member.runtimeId) throw new HTTPException(409, { message: '任务运行端未就绪' })
        if (!body.text.trim() && !body.attachments?.length) throw new HTTPException(400, { message: '输入不能为空' })
        const response = (sessionId: string) => ({ ok: true, taskId: task.taskId, sessionId, localId: body.localId })
        if (request) {
            const previous = store.messages.lookupQueuedMessage(member.sessionId, body.localId)
            const stored = previous.status === 'invoked' ? previous.message
                : previous.status === 'absent' ? null : store.messages.getMessageById(member.sessionId, previous.resolvedId)
            if (stored) {
                const content = stored.content as { content?: { text?: string; attachments?: unknown } }
                if (content.content?.text !== body.text || !isDeepStrictEqual(content.content?.attachments ?? [], body.attachments ?? [])) {
                    throw new HarnessStoreError('operation_mismatch')
                }
            }
        }
        await engine().sendMessage(member.sessionId, { text: body.text, localId: body.localId, attachments: body.attachments,
            scheduledAt: body.scheduledAt, deliveryMode: body.deliveryMode, sentFrom: 'webapp' }, request ? sessionId => {
            if (sessionId !== member.sessionId) throw new HarnessStoreError('binding_changed')
            store.harness.acceptOperation(namespace, body.localId, 'task-first-input', request)
            store.harness.finishOperation(namespace, body.localId, 'succeeded', response(sessionId))
        } : undefined)
        return c.json(response(member.sessionId))
    })
    app.patch('/tasks/:id', async c => {
        const body = HarnessTaskPatchSchema.parse(await c.req.json())
        const task = store.harness.patchTask(c.get('namespace'), c.req.param('id'), body.expectedRevision, body)
        emit(c.get('namespace'), project(c, task.projectId).machineId, 'task-updated', task.taskId, task.revision)
        return c.json({ task })
    })
    app.get('/configuration', c => {
        const target = scopeTarget(c)
        return c.json(store.harness.configuration(c.get('namespace'), target.scope, target.id))
    })
    app.patch('/configuration', async c => {
        const target = scopeTarget(c)
        const body = ConfigRequest.parse(await c.req.json())
        const namespace = c.get('namespace')
        // Current runtime changes require native readback; this route saves defaults only.
        if (target.scope === 'task' || target.scope === 'member') return c.json({ error: { code: 'unsupported_capability', message: '请使用任务的原生配置回读入口', retryable: false } }, 422)
        const accepted = store.harness.acceptOperation(namespace, body.operationId, 'configuration', { ...target, ...body })
        if (!accepted.created) return c.json({ operation: accepted.operation })
        try {
            const configuration = store.harness.saveConfiguration(namespace, target.scope, target.id, body.expectedRevision, body.changes)
            const operation = store.harness.finishOperation(namespace, body.operationId, 'succeeded', configuration)
            emit(namespace, target.machineId, 'configuration-updated', target.id, configuration.revision)
            return c.json({ ...configuration, operation })
        } catch (error) {
            store.harness.finishOperation(namespace, body.operationId, 'failed', null, error instanceof HarnessStoreError ? error.code : '配置保存失败')
            throw error
        }
    })
    app.get('/operations/:id', async c => {
        let operation = reconcileTaskCreation(c.get('namespace'), c.req.param('id'))
        if (!operation) throw new HarnessStoreError('not_found')
        if (operation.kind === 'task-restore') operation = await engine().inspectHarnessRestore(c.get('namespace'), operation.operationId)
        return c.json({ operation })
    })
    return app
}

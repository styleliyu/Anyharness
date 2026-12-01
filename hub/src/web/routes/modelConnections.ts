import { randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z, ZodError } from 'zod'
import { HarnessConnectionCreateSchema, HarnessConnectionSchema, type HarnessConnection } from '@hapi/protocol'
import type { Store } from '../../store'
import { HarnessStoreError } from '../../store/harnessStore'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

const Revision = z.number().int().nonnegative().safe()
const Operation = z.object({ operationId: z.string().min(1).max(512), expectedRevision: Revision }).strict()
const Credential = Operation.extend({ kind: z.literal('api-key'), secret: z.string().min(1).max(65536) }).strict()
const AuthBegin = Operation.extend({ method: z.literal('oauth') }).strict()
const AuthRespond = Operation.extend({ interactionId: z.string().min(1), value: z.string().max(65536) }).strict()
const BridgeResult = z.object({ success: z.boolean(), error: z.string().nullable().optional() }).passthrough()
const Provider = z.object({ providerId: z.string(), name: z.string(), authMethods: z.array(z.enum(['api_key', 'oauth'])) })
const SessionStatus = z.object({
    authSessionId: z.string(), connectionId: z.string(), state: z.string(), revision: Revision,
    expiresAt: z.number(), credentialsSaved: z.boolean(), interaction: z.unknown().nullable(),
    authLink: z.unknown().nullable().optional(), error: z.string().nullable()
})

export function createModelConnectionsRoutes(store: Store, getEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const locks = new Map<string, Promise<unknown>>()
    app.onError((error, c) => {
        if (error instanceof ZodError) return c.json({ error: { code: 'invalid_request', message: '服务连接字段无效', retryable: false } }, 400)
        if (error instanceof HarnessStoreError) return c.json({ error: { code: error.code, message: error.code, latest: error.latest, retryable: false } }, error.code === 'not_found' ? 404 : 409)
        if (error instanceof HTTPException) return error.getResponse()
        return c.json({ error: { code: 'bridge_unavailable', message: '模型服务桥接不可用，请检查电脑运行环境', retryable: true } }, 503)
    })
    function manager(c: Context<WebAppEnv>): void {
        if (!c.get('manager') && !c.get('manageModelConnections')) throw new HTTPException(403, { message: '请由电脑管理端授权模型服务管理权限' })
    }
    function owner(c: Context<WebAppEnv>): string {
        return c.get('manager') ? `manager:${c.get('userId')}` : `device:${c.get('deviceId')}`
    }
    function connection(c: Context<WebAppEnv>, id: string): HarnessConnection {
        const item = store.harness.connection(c.get('namespace'), id)
        if (!item) throw new HarnessStoreError('not_found')
        return item
    }
    function notify(namespace: string, item: HarnessConnection, type: 'model-connection-updated' | 'operation-updated' = 'model-connection-updated', resourceId = item.connectionId, revision = item.revision) {
        getEngine()?.handleRealtimeEvent({ type, namespace, machineId: item.machineId, resourceId, revision, observedAt: Date.now() })
    }
    async function locked<T>(id: string, action: () => Promise<T>): Promise<T> {
        const previous = locks.get(id) ?? Promise.resolve()
        const next = previous.catch(() => {}).then(action)
        locks.set(id, next)
        try { return await next } finally { if (locks.get(id) === next) locks.delete(id) }
    }
    async function bridge(c: Context<WebAppEnv>, item: HarnessConnection, action: string, input: Record<string, unknown> = {}) {
        const engine = getEngine()
        const machine = engine?.getMachineByNamespace(item.machineId, c.get('namespace'))
        if (!engine || !machine?.active) throw new HTTPException(503, { message: '电脑执行环境离线' })
        const response = BridgeResult.parse(await engine.modelConnectionControl(item.machineId, action, {
            connectionId: item.connectionId, providerId: item.providerId, revision: item.revision,
            configuration: store.harness.connectionConfiguration(c.get('namespace'), item.connectionId), ...input
        }))
        if (!response.success) throw new HTTPException(response.error === 'authorization_active' || response.error === 'request_resolved' ? 409 : 422, {
            res: new Response(JSON.stringify({ error: { code: response.error ?? 'bridge_failed', message: response.error ?? '模型服务操作失败', retryable: false } }), { status: response.error === 'authorization_active' || response.error === 'request_resolved' ? 409 : 422, headers: { 'Content-Type': 'application/json' } })
        })
        return response
    }
    function catalog(namespace: string, item: HarnessConnection, result: Record<string, unknown>, credentialsChanged = false): HarnessConnection {
        const models = z.array(HarnessConnectionSchema.shape.models.element).safeParse(result.models)
        const updated = store.harness.updateConnection(namespace, item.connectionId, item.revision, {
            credentialStatus: result.credentialStatus === 'configured' ? 'configured' : result.credentialStatus === 'missing' ? 'missing' : item.credentialStatus,
            credentialRevision: item.credentialRevision + (credentialsChanged ? 1 : 0),
            catalogStatus: result.catalogError ? 'failed' : models.success ? 'available' : 'stale',
            catalogRevision: item.catalogRevision + (models.success ? 1 : 0),
            models: models.success ? models.data : item.models,
            observedAt: typeof result.observedAt === 'number' ? result.observedAt : item.observedAt
        })
        notify(namespace, updated)
        return updated
    }

    app.get('/machines/:id/model-connections', c => {
        const namespace = c.get('namespace')
        if (!getEngine()?.getMachineByNamespace(c.req.param('id'), namespace)) throw new HarnessStoreError('not_found')
        return c.json({ items: store.harness.connections(namespace, c.req.param('id')), canManage: c.get('manager') === true || c.get('manageModelConnections') === true })
    })
    app.get('/machines/:id/model-providers', async c => {
        const machine = getEngine()?.getMachineByNamespace(c.req.param('id'), c.get('namespace'))
        if (!machine) throw new HarnessStoreError('not_found')
        if (!machine.active) throw new HTTPException(503, { message: '电脑执行环境离线' })
        const response = BridgeResult.parse(await getEngine()!.modelConnectionControl(machine.id, 'providers', {}))
        if (!response.success) throw new HTTPException(422, { message: '请先配置独立 Pi CLI、Node 与匹配 SDK' })
        return c.json({ items: z.array(Provider).parse(response.providers) })
    })
    app.post('/model-connections', async c => {
        manager(c)
        const body = HarnessConnectionCreateSchema.parse(await c.req.json())
        const namespace = c.get('namespace')
        if (!getEngine()?.getMachineByNamespace(body.machineId, namespace)) throw new HarnessStoreError('not_found')
        if (body.endpoint) {
            const url = new URL(body.endpoint)
            if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new HTTPException(422, { message: '服务地址须使用 HTTPS；本机回环服务可用 HTTP，地址不能内嵌凭据' })
        }
        const accepted = store.harness.acceptOperation(namespace, body.operationId, 'model-connection-create', body)
        if (!accepted.created) return c.json({ operation: accepted.operation, ...((accepted.operation.result ?? {}) as object) })
        try {
            const response = BridgeResult.parse(await getEngine()!.modelConnectionControl(body.machineId, 'providers', {}))
            if (!response.success) throw new HTTPException(422, { message: 'Pi SDK 尚未配置' })
            const provider = z.array(Provider).parse(response.providers).find(item => item.providerId === body.providerId)
            if (!provider && !body.endpoint) throw new HTTPException(422, { message: '该提供方没有可用原生接入；自定义服务需要明确协议和地址' })
            const item: HarnessConnection = { connectionId: randomUUID(), machineId: body.machineId, providerId: body.providerId,
                displayName: body.displayName, endpoint: body.endpoint, protocol: body.protocol,
                authMethods: body.endpoint ? ['api_key'] : provider!.authMethods,
                credentialStatus: 'missing', credentialRevision: 0, catalogStatus: 'empty', catalogRevision: 0, models: [], revision: 0, observedAt: null }
            const configuration = body.providerConfiguration ? { providers: { [body.providerId]: body.providerConfiguration } } : body.endpoint ? { providers: { [body.providerId]: {
                baseUrl: body.endpoint, api: body.protocol,
                ...(body.modelIds?.length ? { models: body.modelIds.map(id => ({ id })) } : {})
            } } } : undefined
            store.harness.insertConnection(namespace, item, configuration)
            const operation = store.harness.finishOperation(namespace, body.operationId, 'succeeded', { connection: item })
            notify(namespace, item)
            return c.json({ operation, connection: item }, 201)
        } catch (error) {
            store.harness.finishOperation(namespace, body.operationId, 'failed', null, 'connection_create_failed')
            throw error
        }
    })
    app.get('/model-connections/:id/models', c => {
        const item = connection(c, c.req.param('id'))
        return c.json({ models: item.models, catalogRevision: item.catalogRevision, observedAt: item.observedAt, stale: item.catalogStatus !== 'available', credentialStatus: item.credentialStatus })
    })
    for (const action of ['credential', 'logout', 'refresh'] as const) app.post(`/model-connections/:id/${action}`, async c => {
        manager(c)
        c.header('Cache-Control', 'no-store')
        const body = action === 'credential' ? Credential.parse(await c.req.json()) : Operation.parse(await c.req.json())
        const namespace = c.get('namespace')
        return locked(`${namespace}:${c.req.param('id')}`, async () => {
            const item = connection(c, c.req.param('id'))
            const accepted = store.harness.acceptOperation(namespace, body.operationId, `model-${action}`, { connectionId: item.connectionId, expectedRevision: body.expectedRevision })
            if (!accepted.created) return c.json({ operation: accepted.operation, connection: item })
            if (item.revision !== body.expectedRevision) {
                store.harness.finishOperation(namespace, body.operationId, 'failed', null, 'revision_conflict')
                throw new HarnessStoreError('revision_conflict', item)
            }
            try {
                const response = await bridge(c, item, action, action === 'credential' && 'secret' in body ? { secret: body.secret } : {})
                const updated = catalog(namespace, item, response, action !== 'refresh')
                const runtimes = await getEngine()!.refreshModelConnectionRuntimes(namespace, item.connectionId)
                const pending = runtimes.some(item => item.status !== 'refreshed')
                const operation = store.harness.finishOperation(namespace, body.operationId, response.catalogError || pending ? 'partial' : 'succeeded',
                    { connection: updated, runtimes }, response.catalogError ? 'catalog_refresh_failed' : pending ? '连接已保存，部分任务运行端仍待刷新确认' : null)
                notify(namespace, updated, 'operation-updated', body.operationId, operation.revision)
                return c.json({ operation, connection: updated })
            } catch (error) {
                const operation = store.harness.finishOperation(namespace, body.operationId, 'waiting_confirmation', null, 'outcome_requires_readback')
                notify(namespace, item, 'operation-updated', body.operationId, operation.revision)
                throw error
            }
        })
    })
    app.post('/model-connections/:id/auth-sessions', async c => {
        manager(c)
        c.header('Cache-Control', 'no-store')
        const body = AuthBegin.parse(await c.req.json())
        const item = connection(c, c.req.param('id'))
        const namespace = c.get('namespace')
        return locked(`${namespace}:${item.connectionId}`, async () => {
            const current = connection(c, item.connectionId)
            const accepted = store.harness.acceptOperation(namespace, body.operationId, 'model-auth', { connectionId: item.connectionId, ...body })
            if (!accepted.created) return c.json({ operation: accepted.operation })
            if (current.revision !== body.expectedRevision) {
                store.harness.finishOperation(namespace, body.operationId, 'failed', null, 'revision_conflict')
                throw new HarnessStoreError('revision_conflict', current)
            }
            if (!current.authMethods.includes('oauth')) {
                store.harness.finishOperation(namespace, body.operationId, 'failed', null, 'unsupported_capability')
                throw new HTTPException(422, { message: '该服务连接不提供账号授权' })
            }
            const authSessionId = randomUUID()
            store.harness.saveAuthSession(namespace, authSessionId, item.connectionId, owner(c), { operationId: body.operationId, state: 'starting', revision: 0, credentialsSaved: false })
            try {
                const status = SessionStatus.parse(await bridge(c, current, 'auth-begin', { authSessionId, method: body.method }))
                const latest = store.harness.authSession(namespace, authSessionId)!
                store.harness.saveAuthSession(namespace, authSessionId, item.connectionId, owner(c), {
                    ...(latest.metadata as object), operationId: body.operationId, state: status.state, revision: status.revision,
                    expiresAt: status.expiresAt, credentialsSaved: status.credentialsSaved, credentialApplied: false
                })
                const existing = store.harness.operation(namespace, body.operationId)!
                const operation = ['accepted', 'running'].includes(existing.state)
                    ? store.harness.finishOperation(namespace, body.operationId, 'running', { authSessionId }) : existing
                notify(namespace, item, 'operation-updated', body.operationId, operation.revision)
                return c.json({ authSessionId, state: status.state, revision: status.revision, expiresAt: status.expiresAt, operation }, 202)
            } catch (error) {
                store.harness.finishOperation(namespace, body.operationId, 'waiting_confirmation', { authSessionId }, 'authorization_start_unknown')
                throw error
            }
        })
    })
    function ownedSession(c: Context<WebAppEnv>) {
        manager(c)
        const record = store.harness.authSession(c.get('namespace'), c.req.param('id'))
        if (!record) throw new HarnessStoreError('not_found')
        if (!c.get('manager') && record.ownerId !== owner(c)) throw new HTTPException(403, { message: '只有发起设备或电脑管理端可处理此授权' })
        return record
    }
    app.get('/auth-sessions/:id', async c => {
        c.header('Cache-Control', 'no-store')
        const record = ownedSession(c)
        const item = connection(c, record.connectionId)
        const namespace = c.get('namespace')
        return locked(`${namespace}:${item.connectionId}`, async () => {
            const status = SessionStatus.parse(await bridge(c, connection(c, item.connectionId), 'auth-status', { authSessionId: c.req.param('id') }))
            let synchronizeCatalog = false
            let operationId = ''
            store.runInTransaction(() => {
                const latest = store.harness.authSession(namespace, c.req.param('id'))!
                const previous = z.object({ operationId: z.string(), revision: Revision, credentialsSaved: z.boolean(),
                    credentialApplied: z.boolean().default(false), catalogSyncAttempted: z.boolean().default(false) }).passthrough().parse(latest.metadata)
                operationId = previous.operationId
                synchronizeCatalog = status.state === 'completed' && status.credentialsSaved && !previous.catalogSyncAttempted
                if (status.revision <= previous.revision && (previous.credentialApplied || !status.credentialsSaved) && !synchronizeCatalog) return
                if (status.credentialsSaved && !previous.credentialApplied) {
                    const current = connection(c, item.connectionId)
                    const updated = store.harness.updateConnection(namespace, current.connectionId, current.revision, {
                        credentialStatus: 'configured', credentialRevision: current.credentialRevision + 1, catalogStatus: 'stale'
                    })
                    notify(namespace, updated)
                }
                store.harness.saveAuthSession(namespace, c.req.param('id'), item.connectionId, latest.ownerId, {
                    ...previous, operationId: previous.operationId, state: status.state, revision: status.revision,
                    expiresAt: status.expiresAt, credentialsSaved: status.credentialsSaved,
                    credentialApplied: previous.credentialApplied || status.credentialsSaved,
                    catalogSyncAttempted: previous.catalogSyncAttempted || synchronizeCatalog
                })
                const state = status.state === 'completed' ? 'running' : status.state === 'credentials_saved' && status.error ? 'partial'
                    : status.state === 'failed' || status.state === 'expired' ? 'failed' : status.state === 'cancelled' ? 'cancelled' : 'running'
                const operation = store.harness.finishOperation(namespace, previous.operationId, state, { authSessionId: c.req.param('id'), credentialsSaved: status.credentialsSaved }, status.error)
                notify(namespace, item, 'operation-updated', operation.operationId, operation.revision)
            })
            if (synchronizeCatalog) {
                try {
                    const current = connection(c, item.connectionId)
                    const result = await bridge(c, current, 'refresh')
                    const updated = catalog(namespace, current, result)
                    const runtimes = await getEngine()!.refreshModelConnectionRuntimes(namespace, item.connectionId)
                    const pending = result.catalogError || runtimes.some(item => item.status !== 'refreshed')
                    const operation = store.harness.finishOperation(namespace, operationId, pending ? 'partial' : 'succeeded',
                        { authSessionId: c.req.param('id'), credentialsSaved: true, runtimes }, pending ? '凭据已保存，部分目录刷新仍待确认' : null)
                    notify(namespace, updated, 'operation-updated', operationId, operation.revision)
                } catch {
                    const operation = store.harness.finishOperation(namespace, operationId, 'partial',
                        { authSessionId: c.req.param('id'), credentialsSaved: true }, '凭据已保存，请手动刷新模型目录')
                    notify(namespace, connection(c, item.connectionId), 'operation-updated', operationId, operation.revision)
                }
            }
            return c.json(status)
        })
    })
    for (const action of ['respond', 'cancel'] as const) app.post(`/auth-sessions/:id/${action}`, async c => {
        c.header('Cache-Control', 'no-store')
        const record = ownedSession(c)
        const body = action === 'respond' ? AuthRespond.parse(await c.req.json()) : Operation.parse(await c.req.json())
        const namespace = c.get('namespace')
        const accepted = store.harness.acceptOperation(namespace, body.operationId, `auth-${action}`, {
            authSessionId: c.req.param('id'), expectedRevision: body.expectedRevision, ...('interactionId' in body ? { interactionId: body.interactionId } : {})
        })
        if (!accepted.created) return c.json({ operation: accepted.operation })
        const status = SessionStatus.parse(await bridge(c, connection(c, record.connectionId), action === 'respond' ? 'auth-respond' : 'auth-cancel', {
            authSessionId: c.req.param('id'), expectedRevision: body.expectedRevision,
            ...('interactionId' in body && 'value' in body ? { interactionId: body.interactionId, value: body.value } : {})
        }))
        const operation = store.harness.finishOperation(namespace, body.operationId, 'succeeded', { authSessionId: status.authSessionId, state: status.state })
        return c.json({ operation, state: status.state, revision: status.revision })
    })
    return app
}

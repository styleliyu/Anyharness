import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z, ZodError } from 'zod'
import {
    HarnessProjectImportSchema,
    HarnessProjectPatchSchema,
    ResolveProjectDirectoryResponseSchema,
    type HarnessProject,
    type SyncEvent
} from '@hapi/protocol'
import type { Store } from '../../store'
import { HarnessStoreError } from '../../store/harnessStore'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

const Revision = z.number().int().nonnegative().safe()
const Relink = z.object({ operationId: z.string().min(1), expectedRevision: Revision, path: z.string().trim().min(1) }).strict()
type HarnessEvent = Extract<SyncEvent, { resourceId: string }>

function normalizePathForMatch(raw: string): string {
    const slashed = raw.replaceAll('\\', '/')
    if (slashed === '/' || /^[A-Za-z]:\/$/.test(slashed)) return slashed
    return slashed.replace(/\/+$/, '')
}

function isWithin(path: string, root: string): boolean {
    const value = normalizePathForMatch(path)
    const parent = normalizePathForMatch(root)
    const windows = /^[A-Za-z]:\//.test(parent) || /^[A-Za-z]:\//.test(value)
    const left = windows ? value.toLowerCase() : value
    const right = windows ? parent.toLowerCase() : parent
    if (left === right) return true
    const prefix = right.endsWith('/') ? right : `${right}/`
    return left.startsWith(prefix)
}

function sessionProjectPaths(session: { metadata?: { path?: string; worktree?: { basePath?: string } } | null }): string[] {
    const paths: string[] = []
    if (session.metadata?.worktree?.basePath) paths.push(session.metadata.worktree.basePath)
    if (session.metadata?.path) paths.push(session.metadata.path)
    return paths
}

function resolveSessionOwnerProject(
    projects: HarnessProject[],
    session: { metadata?: { machineId?: string; path?: string; worktree?: { basePath?: string } } | null }
): HarnessProject | undefined {
    for (const candidatePath of sessionProjectPaths(session)) {
        const owner = projects
            .filter(item => isWithin(candidatePath, item.path))
            .sort((a, b) => normalizePathForMatch(b.path).length - normalizePathForMatch(a.path).length)[0]
        if (owner) return owner
    }
    return undefined
}

function buildOperationResult(
    operationId: string,
    kind: string,
    state: 'succeeded' | 'partial' | 'failed',
    result: unknown = null,
    error: string | null = null
) {
    const now = Date.now()
    return {
        operationId,
        kind,
        state,
        revision: 1,
        result,
        error,
        createdAt: now,
        updatedAt: now
    }
}

export function createHarnessRoutes(store: Store, getEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.onError((error, c) => {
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

    app.get('/projects', c => {
        const namespace = c.get('namespace')
        const visibility = z.enum(['visible', 'removed', 'all']).default('visible').parse(c.req.query('visibility'))
        const includeSummary = c.req.query('includeSummary') === 'true'
        const allProjects = store.harness.projects(namespace, c.req.query('machineId'))
        const items = allProjects
            .filter(item => visibility === 'all' || item.visibility === visibility)
            .sort((a, b) => a.projectId.localeCompare(b.projectId))
        const cursor = c.req.query('cursor')
        const remaining = cursor ? items.filter(item => item.projectId > cursor) : items
        const page = remaining.slice(0, 100)
        if (!includeSummary) {
            return c.json({ items: page, nextCursor: remaining.length > page.length ? page.at(-1)?.projectId : null })
        }
        const live = getEngine()
        const sessions = live?.getSessionsByNamespace?.(namespace) ?? []
        const visibleProjects = allProjects.filter(item => item.visibility === 'visible')
        const sessionsByProject = new Map<string, typeof sessions>()
        for (const session of sessions) {
            const machineId = session.metadata?.machineId
            if (!machineId) continue
            const candidates = visibleProjects.filter(item => item.machineId === machineId)
            const owner = resolveSessionOwnerProject(candidates, session)
            if (!owner) continue
            const bucket = sessionsByProject.get(owner.projectId) ?? []
            bucket.push(session)
            sessionsByProject.set(owner.projectId, bucket)
        }
        const enriched = page.map(item => {
            const matched = (sessionsByProject.get(item.projectId) ?? []).slice().sort((a, b) => b.updatedAt - a.updatedAt)
            const active = matched.filter(s => s.active)
            const running = matched.filter(s => s.active && s.thinking)
            const waiting = matched.filter(s => s.active && Object.keys(s.agentState?.requests ?? {}).length > 0)
            const activeFlavors = [...new Set(active.map(s => s.metadata?.flavor).filter((f): f is string => Boolean(f)))]
            const lastFlavor = matched.find(s => Boolean(s.metadata?.flavor))?.metadata?.flavor ?? null
            return {
                ...item,
                summary: {
                    totalCount: matched.length,
                    activeCount: active.length,
                    runningCount: running.length,
                    waitingCount: waiting.length,
                    activeFlavors,
                    lastFlavor,
                    occupied: running.length > 0
                }
            }
        })
        return c.json({ items: enriched, nextCursor: remaining.length > page.length ? page.at(-1)?.projectId : null })
    })

    app.get('/projects/:id', c => c.json(project(c, c.req.param('id'))))

    app.post('/projects/import', async c => {
        const rawBody = HarnessProjectImportSchema.parse(await c.req.json())
        const body = 'entries' in rawBody
            ? rawBody
            : {
                operationId: rawBody.operationId ?? crypto.randomUUID(),
                machineId: rawBody.machineId,
                entries: [{ clientEntryId: crypto.randomUUID(), path: rawBody.path, displayName: rawBody.displayName }]
            }
        const namespace = c.get('namespace')
        const runner = engine().getMachineByNamespace(body.machineId, namespace)
        if (!runner) throw new HarnessStoreError('not_found')
        if (!runner.active) throw new HTTPException(503, { message: '电脑执行环境离线' })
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
        const state = failures === 0 ? 'succeeded' : failures === items.length ? 'failed' : 'partial'
        const operation = buildOperationResult(body.operationId, 'project-import', state, { items })
        return c.json({ operation, items })
    })

    app.patch('/projects/:id', async c => {
        const body = HarnessProjectPatchSchema.parse(await c.req.json())
        const namespace = c.get('namespace')
        const projectId = c.req.param('id')
        const expectedRevision = body.expectedRevision ?? project(c, projectId).revision
        const visibility = body.visibility ?? (body.hidden === true ? 'removed' : body.hidden === false ? 'visible' : undefined)
        const value = store.harness.patchProject(namespace, projectId, expectedRevision, {
            ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
            ...(visibility !== undefined ? { visibility } : {})
        })
        emit(namespace, value.machineId, 'project-updated', value.projectId, value.revision)
        return c.json({ project: value })
    })

    app.post('/projects/:id/relink', async c => {
        const body = Relink.parse(await c.req.json())
        const previous = project(c, c.req.param('id'))
        const namespace = c.get('namespace')
        const resolved = ResolveProjectDirectoryResponseSchema.parse(await engine().resolveProjectDirectory(previous.machineId, body.path))
        if (!resolved.success) {
            return c.json({ operation: buildOperationResult(body.operationId, 'project-relink', 'failed', null, resolved.error) }, 422)
        }
        const updated = store.harness.patchProject(namespace, previous.projectId, body.expectedRevision, { path: resolved.path })
        const operation = buildOperationResult(body.operationId, 'project-relink', 'succeeded', { project: updated })
        emit(namespace, updated.machineId, 'project-updated', updated.projectId, updated.revision)
        return c.json({ operation, project: updated })
    })

    return app
}

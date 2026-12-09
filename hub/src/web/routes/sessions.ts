import { compareSessionSummaries } from '@hapi/protocol'
import { QueueControlRequestSchema } from '@hapi/protocol'
import { QueueControlError } from '../../sync/queueControlService'
import { SessionConfigurationError } from '../../sync/sessionConfigurationError'
import {
    SessionReadStateRequestSchema,
    CursorMigrateToAcpRequestSchema,
    DeleteUploadRequestSchema,
    ForkConversationRequestSchema,
    ImplementCodexPlanRequestSchema,
    getPermissionModesForFlavor,
    isLiveLifecycleState,
    isPermissionModeAllowedForFlavor,
    RenameSessionRequestSchema,
    SetSessionPinnedRequestSchema,
    ResumeSessionRequestSchema,
    RewindConversationRequestSchema,
    SessionCollaborationModeRequestSchema,
    SessionCopilotAgentModeRequestSchema,
    SessionEffortRequestSchema,
    SessionModelReasoningEffortRequestSchema,
    SessionServiceTierRequestSchema,
    SessionModelRequestSchema,
    SessionPermissionModeRequestSchema,
    UpdateSessionSummaryRequestSchema,
    supportsModelChange,
    supportsEffort,
    toSessionSummary,
    UploadFileRequestSchema
} from '@hapi/protocol'
import { RPC_METHODS, RPC_TARGET_MISSING_ERROR_CODE } from '@hapi/protocol/rpcMethods'
import type { SlashCommand } from '@hapi/protocol/apiTypes'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { SyncEngine, Session } from '../../sync/syncEngine'
import { RpcTargetMissingError } from '../../sync/rpcGateway'
import type { WebAppEnv } from '../middleware/auth'
import { TitleSuggestionError } from '../../sync/titleSuggestion'
import {
    MAX_CONTENT_SEARCH_SESSION_SCOPE_BYTES,
    serializeContentSearchSessionIds
} from '../../store/messageContentSearch'
import { ArchiveCleanupError } from '../../sync/archiveCleanupError'
import { requireSessionFromParam, requireSyncEngine } from './guards'

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
// Leave room for the query, limit, and JSON envelope; the serialized session
// scope itself remains bounded by MAX_CONTENT_SEARCH_SESSION_SCOPE_BYTES.
const MAX_CONTENT_SEARCH_REQUEST_BYTES = MAX_CONTENT_SEARCH_SESSION_SCOPE_BYTES + 4 * 1024
const MAX_CONTENT_SEARCH_QUERY_CHARACTERS = 200
export const MAX_SEARCH_SNIPPET_LENGTH = 160

/**
 * Normalizes whitespace, crops around the first match within [maxLength] (<= 160 chars
 * per NFR-3.3), and returns exact highlight offsets inside the cropped snippet.
 */
export function buildBoundedSearchSnippet(
    rawText: string,
    query: string,
    maxLength: number = MAX_SEARCH_SNIPPET_LENGTH
): { snippet: string; matchStart: number; matchEnd: number } {
    const clean = rawText.replace(/\s+/g, ' ').trim()
    if (!clean) {
        return { snippet: '', matchStart: -1, matchEnd: -1 }
    }
    const lowerText = clean.toLocaleLowerCase()
    const lowerQuery = query.trim().toLocaleLowerCase()
    const matchIndex = lowerQuery ? lowerText.indexOf(lowerQuery) : -1

    let snippet = clean
    if (clean.length > maxLength) {
        if (matchIndex >= 0) {
            const budget = Math.max(1, maxLength - 2) // reserve space for optional leading/trailing ellipsis
            const queryLen = Math.min(lowerQuery.length, budget)
            const contextBefore = Math.floor((budget - queryLen) / 2)
            let start = Math.max(0, matchIndex - contextBefore)
            let end = Math.min(clean.length, start + budget)
            if (end - start < budget) {
                start = Math.max(0, end - budget)
            }
            const prefix = start > 0 ? '…' : ''
            const suffix = end < clean.length ? '…' : ''
            const innerBudget = maxLength - prefix.length - suffix.length
            snippet = `${prefix}${clean.slice(start, start + innerBudget)}${suffix}`
        } else {
            snippet = `${clean.slice(0, Math.max(1, maxLength - 1))}…`
        }
    }

    if (snippet.length > maxLength) {
        snippet = snippet.slice(0, maxLength)
    }
    const finalMatchStart = lowerQuery ? snippet.toLocaleLowerCase().indexOf(lowerQuery) : -1
    const finalMatchEnd = finalMatchStart >= 0 ? Math.min(snippet.length, finalMatchStart + lowerQuery.length) : -1
    return { snippet, matchStart: finalMatchStart, matchEnd: finalMatchEnd }
}

function commandsFromMetadataSlashCommands(names: readonly string[] | undefined): SlashCommand[] {
    if (!names?.length) {
        return []
    }

    return names
        .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
        .map((name) => ({
            name,
            source: 'builtin'
        }))
}

function mergeSlashCommands(
    primary: readonly SlashCommand[],
    fallback: readonly SlashCommand[]
): SlashCommand[] {
    const commandMap = new Map<string, SlashCommand>()
    for (const command of [...fallback, ...primary]) {
        commandMap.set(command.name, command)
    }
    return Array.from(commandMap.values())
}

function estimateBase64Bytes(base64: string): number {
    const len = base64.length
    if (len === 0) return 0
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
    return Math.floor((len * 3) / 4) - padding
}

export function createSessionsRoutes(getSyncEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/sessions', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const namespace = c.get('namespace')
        const limitRaw = c.req.query('limit')
        const parsedLimit = limitRaw === undefined ? null : Number(limitRaw)
        const limit = parsedLimit !== null && Number.isFinite(parsedLimit)
            ? Math.min(500, Math.max(1, Math.floor(parsedLimit)))
            : null
        const order = c.req.query('order')

        let sessionRecords = engine.getSessionsByNamespace(namespace)
            .sort((a, b) => {
                // Peer discovery wants newest activity first before limit truncation.
                if (order === 'updatedAt') {
                    return b.updatedAt - a.updatedAt
                }
                return compareSessionSummaries(a, b)
            })
        if (limit !== null) {
            sessionRecords = sessionRecords.slice(0, limit)
        }
        const scheduledCounts = engine.getFutureScheduledMessageCounts(sessionRecords.map((session) => session.id))
        const nextScheduledAt = engine.getNextScheduledAtBySessionIds(sessionRecords.map((session) => session.id))
        const sessions = sessionRecords.map((session) => {
            const summary = toSessionSummary(session)
            return {
                ...summary,
                futureScheduledMessageCount: scheduledCounts.get(session.id) ?? 0,
                nextScheduledAt: nextScheduledAt.get(session.id) ?? null
            }
        })

        return c.json({ sessions })
    })

    const respondToSessionContentSearch = async (
        c: Context<WebAppEnv>,
        engine: SyncEngine,
        query: string,
        limit: number,
        sessionIds?: readonly string[]
    ) => {
        if (!query) return c.json({ results: [], hasPotentiallyIncompleteResults: false })
        if (Array.from(query).length > MAX_CONTENT_SEARCH_QUERY_CHARACTERS) {
            return c.json({ error: 'Content search query too long' }, 400)
        }

        const namespace = c.get('namespace')
        const sessionsList = engine.getSessionsByNamespace(namespace)
        const sessionsById = new Map(
            sessionsList.map((session) => [session.id, session])
        )
        const normalizedSessionIds = sessionIds === undefined
            ? undefined
            : [...new Set(sessionIds.map((sessionId) => sessionId.trim()).filter(Boolean))]
        const scopedSessionIds = normalizedSessionIds?.filter((sessionId) => sessionsById.has(sessionId))
        if (scopedSessionIds && serializeContentSearchSessionIds(scopedSessionIds) === null) {
            return c.json({ error: 'sessionIds too large' }, 400)
        }
        const matches = engine.searchSessionContent(query, namespace, limit, scopedSessionIds)
        const hasPotentiallyIncompleteResults = engine.hasPotentiallyIncompleteSessionContent(
            namespace,
            query,
            scopedSessionIds
        )
        const seenSessionIds = new Set(matches.map((m) => m.sessionId))
        // Also search recent native transcripts (agy/codex/dsh) so native-first content is searchable (#40).
        const nativeCandidates = scopedSessionIds
            ? scopedSessionIds.map((id) => sessionsById.get(id)).filter((s): s is NonNullable<typeof s> => Boolean(s))
            : sessionsList
        const nativeSearch = typeof engine.searchRecentNativeTranscripts === 'function'
            ? await engine.searchRecentNativeTranscripts(nativeCandidates, query, { maxHits: limit })
            : null
        const nativeEntries = (nativeSearch?.hits ?? []).filter((hit) => !seenSessionIds.has(hit.sessionId))
        const matchedSessionIds = [...seenSessionIds, ...nativeEntries.map((hit) => hit.sessionId)]
        const scheduledCounts = engine.getFutureScheduledMessageCounts(matchedSessionIds)
        const nextScheduledAt = engine.getNextScheduledAtBySessionIds(matchedSessionIds)
        const results = [
            ...matches.flatMap((match) => {
                const session = sessionsById.get(match.sessionId)
                if (!session) return []
                const summary = toSessionSummary(session)
                return [{
                    session: {
                        ...summary,
                        futureScheduledMessageCount: scheduledCounts.get(session.id) ?? 0,
                        nextScheduledAt: nextScheduledAt.get(session.id) ?? null
                    },
                    match: {
                        messageId: match.messageId,
                        role: match.role,
                        seq: match.seq,
                        createdAt: match.createdAt,
                        snippet: match.snippet,
                        truncated: match.truncated
                    }
                }]
            }),
            ...nativeEntries.flatMap((hit) => {
                const session = sessionsById.get(hit.sessionId)
                if (!session) return []
                const summary = toSessionSummary(session)
                return [{
                    session: {
                        ...summary,
                        futureScheduledMessageCount: scheduledCounts.get(session.id) ?? 0,
                        nextScheduledAt: nextScheduledAt.get(session.id) ?? null
                    },
                    match: {
                        messageId: hit.localId,
                        role: hit.role,
                        seq: 0,
                        createdAt: hit.createdAt,
                        snippet: hit.snippet,
                        truncated: false
                    }
                }]
            })
        ].slice(0, limit)

        return c.json({ results, hasPotentiallyIncompleteResults: hasPotentiallyIncompleteResults || Boolean(nativeSearch?.timedOut) })
    }

    app.get('/capabilities/catalog', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }
        const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true'
        const machineId = c.req.query('machineId')?.trim() || undefined
        const catalog = await engine.getCapabilitiesCatalog(c.get('namespace'), { machineId, refresh })
        c.header('Cache-Control', 'no-store')
        return c.json({ success: true, ...catalog })
    })

    app.get('/sessions/search', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const startedAt = performance.now()
        const query = (c.req.query('q') ?? c.req.query('query') ?? '').trim()
        if (!query) {
            return c.json({ query: '', results: [], total: 0, tookMs: 0 })
        }
        if (Array.from(query).length > MAX_CONTENT_SEARCH_QUERY_CHARACTERS) {
            return c.json({ error: 'Search query too long' }, 400)
        }

        const limitRaw = Number(c.req.query('limit'))
        const limit = Number.isFinite(limitRaw)
            ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
            : 30
        const flavorFilter = c.req.query('flavor')?.trim().toLowerCase() || null
        const statusFilter = c.req.query('status')?.trim().toLowerCase() || 'all'
        const pathFilter = c.req.query('path')?.trim().toLowerCase() || null

        // RL-2: strictly isolate by authenticated namespace.
        const namespace = c.get('namespace')
        const namespaceSessions = engine.getSessionsByNamespace(namespace)
        const filteredSessions = namespaceSessions.filter((session) => {
            if (flavorFilter && (session.metadata?.flavor ?? '').toLowerCase() !== flavorFilter) {
                return false
            }
            const archived = session.metadata?.lifecycleState === 'archived'
            if (statusFilter === 'active' && archived) return false
            if (statusFilter === 'archived' && !archived) return false
            if (pathFilter) {
                const sessionPath = (session.metadata?.worktree?.basePath ?? session.metadata?.path ?? '').toLowerCase()
                if (!sessionPath.includes(pathFilter)) return false
            }
            return true
        })
        const sessionsById = new Map(filteredSessions.map((session) => [session.id, session]))
        if (sessionsById.size === 0) {
            return c.json({ query, results: [], total: 0, tookMs: Math.round(performance.now() - startedAt) })
        }

        const lowerQuery = query.toLocaleLowerCase()
        type SearchCandidate = {
            session: Session
            source: 'metadata' | 'content'
            snippet: string
            matchStart: number
            matchEnd: number
            messageId: string | null
            seq: number | null
            role: 'user' | 'assistant' | null
            score: number
            matchedAt: number
        }

        const merged = new Map<string, SearchCandidate>()

        // 1. Metadata matches (title, summary, path, flavor)
        for (const session of filteredSessions) {
            const name = session.metadata?.name ?? ''
            const summaryText = session.metadata?.summary?.text ?? ''
            const path = session.metadata?.worktree?.basePath ?? session.metadata?.path ?? ''
            const flavor = session.metadata?.flavor ?? ''
            const fields: Array<{ value: string; weight: number }> = [
                { value: name, weight: 300 },
                { value: summaryText, weight: 240 },
                { value: path, weight: 200 },
                { value: flavor, weight: 150 }
            ]
            const hit = fields.find((field) => field.value.toLocaleLowerCase().includes(lowerQuery))
            if (!hit) continue
            const bounded = buildBoundedSearchSnippet(hit.value, query, MAX_SEARCH_SNIPPET_LENGTH)
            merged.set(session.id, {
                session,
                source: 'metadata',
                snippet: bounded.snippet,
                matchStart: bounded.matchStart,
                matchEnd: bounded.matchEnd,
                messageId: null,
                seq: null,
                role: null,
                score: hit.weight,
                matchedAt: session.updatedAt
            })
        }

        // 2. Layer-2 time-bounded (<= 1.5s) async native transcript scan + legacy SQLite FTS fallback
        let scannedScope = '已匹配标题/摘要/目录'
        if (typeof engine.searchNativeTranscripts === 'function') {
            const nativeSearch = await engine.searchNativeTranscripts(filteredSessions, query, { budgetMs: 1_500, maxFiles: 25 })
            scannedScope = nativeSearch.scannedScope
            for (const hit of nativeSearch.hits) {
                const session = sessionsById.get(hit.sessionId)
                if (!session) continue
                const bounded = buildBoundedSearchSnippet(hit.snippet, query, MAX_SEARCH_SNIPPET_LENGTH)
                const existing = merged.get(session.id)
                if (!existing || existing.source === 'metadata') {
                    merged.set(session.id, {
                        session,
                        source: 'content',
                        snippet: bounded.snippet,
                        matchStart: bounded.matchStart,
                        matchEnd: bounded.matchEnd,
                        messageId: hit.localId,
                        seq: null,
                        role: hit.role === 'user' ? 'user' : 'assistant',
                        score: existing ? existing.score + 120 : 220,
                        matchedAt: Math.max(session.updatedAt, hit.createdAt)
                    })
                }
            }
        }

        const scopedIds = filteredSessions.length === namespaceSessions.length
            ? undefined
            : filteredSessions.map((session) => session.id)
        const contentMatches = engine.searchSessionContent(query, namespace, Math.min(100, limit * 2), scopedIds)
        for (const match of contentMatches) {
            const session = sessionsById.get(match.sessionId)
            if (!session) continue
            const bounded = buildBoundedSearchSnippet(match.snippet, query, MAX_SEARCH_SNIPPET_LENGTH)
            const existing = merged.get(session.id)
            // Prefer showing message excerpt when content matched; elevate score if metadata also matched.
            if (!existing || existing.source === 'metadata') {
                merged.set(session.id, {
                    session,
                    source: 'content',
                    snippet: bounded.snippet,
                    matchStart: bounded.matchStart,
                    matchEnd: bounded.matchEnd,
                    messageId: match.messageId,
                    seq: match.seq,
                    role: match.role,
                    score: existing ? existing.score + 120 : 220,
                    matchedAt: Math.max(session.updatedAt, match.createdAt)
                })
            }
        }

        const ranked = Array.from(merged.values())
            .sort((a, b) => (b.score - a.score) || (b.matchedAt - a.matchedAt))
            .slice(0, limit)

        const matchedIds = ranked.map((item) => item.session.id)
        const scheduledCounts = engine.getFutureScheduledMessageCounts(matchedIds)
        const nextScheduledAt = engine.getNextScheduledAtBySessionIds(matchedIds)

        const results = ranked.map((item) => {
            const summary = toSessionSummary(item.session)
            return {
                session: {
                    ...summary,
                    futureScheduledMessageCount: scheduledCounts.get(item.session.id) ?? 0,
                    nextScheduledAt: nextScheduledAt.get(item.session.id) ?? null
                },
                source: item.source,
                snippet: item.snippet,
                matchStart: item.matchStart,
                matchEnd: item.matchEnd,
                messageId: item.messageId,
                seq: item.seq,
                role: item.role
            }
        })

        return c.json({
            query,
            results,
            total: merged.size,
            tookMs: Math.round(performance.now() - startedAt),
            scannedScope
        })
    })

    app.get('/sessions/content-search', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const query = (c.req.query('query') ?? c.req.query('q'))?.trim() ?? ''
        const limitRaw = Number(c.req.query('limit'))
        const limit = Number.isFinite(limitRaw)
            ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
            : 50
        const searchUrl = new URL(c.req.url)
        const requestedSessionIds = searchUrl.searchParams.getAll('sessionId')
            .map((sessionId) => sessionId.trim())
            .filter(Boolean)
        const sessionIds = searchUrl.searchParams.has('sessionId')
            ? [...new Set(requestedSessionIds)]
            : undefined
        return await respondToSessionContentSearch(c, engine, query, limit, sessionIds)
    })

    app.post(
        '/sessions/content-search',
        bodyLimit({
            maxSize: MAX_CONTENT_SEARCH_REQUEST_BYTES,
            onError: (c) => c.json({ error: 'Content search request too large' }, 413)
        }),
        async (c) => {
            const engine = requireSyncEngine(c, getSyncEngine)
            if (engine instanceof Response) {
                return engine
            }

            let body: {
                query?: unknown
                limit?: unknown
                sessionIds?: unknown
            } | null
            try {
                body = await c.req.json() as {
                    query?: unknown
                    limit?: unknown
                    sessionIds?: unknown
                }
            } catch (error) {
                if (error instanceof Error && error.name === 'BodyLimitError') {
                    return c.json({ error: 'Content search request too large' }, 413)
                }
                body = null
            }
            if (body === null || typeof body !== 'object' || Array.isArray(body)) {
                return c.json({ error: 'Invalid body' }, 400)
            }
            if (body.query !== undefined && typeof body.query !== 'string') {
                return c.json({ error: 'Invalid query' }, 400)
            }
            if (body.sessionIds !== undefined && (
                !Array.isArray(body.sessionIds)
                || body.sessionIds.some((sessionId) => typeof sessionId !== 'string')
            )) {
                return c.json({ error: 'Invalid sessionIds' }, 400)
            }

            const query = typeof body.query === 'string' ? body.query.trim() : ''
            const limitRaw = Number(body.limit)
            const limit = Number.isFinite(limitRaw)
                ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
                : 50
            const sessionIds = body.sessionIds === undefined
                ? undefined
                : [...new Set(
                    (body.sessionIds as string[])
                        .map((sessionId) => sessionId.trim())
                        .filter(Boolean)
                )]
            return await respondToSessionContentSearch(c, engine, query, limit, sessionIds)
        }
    )

    app.get('/sessions/:id/content-search', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const query = c.req.query('query')?.trim() ?? ''
        if (!query) return c.json({ matches: [], total: 0, hasPotentiallyIncompleteResults: false })
        if (Array.from(query).length > MAX_CONTENT_SEARCH_QUERY_CHARACTERS) {
            return c.json({ error: 'Content search query too long' }, 400)
        }

        const limitRaw = Number(c.req.query('limit'))
        const limit = Number.isFinite(limitRaw)
            ? Math.min(1000, Math.max(1, Math.floor(limitRaw)))
            : 500
        const result = engine.searchSessionContentMatches(
            query,
            c.get('namespace'),
            sessionResult.session.id,
            limit
        )

        return c.json({
            matches: result.matches.map(({ sessionId: _sessionId, ...match }) => match),
            total: result.total,
            hasPotentiallyIncompleteResults: result.hasPotentiallyIncompleteResults
        })
    })

    app.put('/sessions/:id/read-state', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        // A revision belongs to one session ID. Never apply an old ID's
        // pending operation to a replacement session via alias resolution.
        if (access.sessionId !== c.req.param('id')) return c.json({ error: 'Session replaced' }, 409)
        const body = SessionReadStateRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid read state' }, 400)
        const result = engine.updateReadState(access.sessionId, c.get('namespace'), body.data)
        if (!result) return c.json({ error: 'Session not found' }, 404)
        return c.json(result, result.status === 'invalid' ? 400 : result.status === 'conflict' ? 409 : 200)
    })

    app.get('/sessions/:id/export', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const force = c.req.query('force') === 'true'
        const result = engine.getSessionExport(
            sessionResult.sessionId,
            sessionResult.session,
            { force }
        )
        if (result.type === 'too-large') {
            return c.json({
                type: 'too-large',
                error: 'Session export exceeds the resource limit',
                code: 'session_export_too_large',
                count: result.count,
                estimatedBytes: result.estimatedBytes,
                maxBytes: result.maxBytes
            }, 413)
        }
        if (result.type === 'warning') {
            return c.json(result)
        }

        return c.json(result.payload)
    })

    app.get('/sessions/:id', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        return c.json({ session: sessionResult.session })
    })

    app.get('/sessions/:id/cursor-chat-store', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const result = await engine.getCursorChatStoreStatus(
            sessionResult.sessionId,
            c.get('namespace')
        )
        if (result.type === 'error') {
            const status = result.code === 'session_not_found' ? 404
                : result.code === 'access_denied' ? 403
                    : result.code === 'resume_unavailable' ? 409
                        : result.code === 'no_machine_online' ? 503
                            : 502
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json(result.status)
    })

    app.post('/sessions/:id/resume', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = body ? ResumeSessionRequestSchema.safeParse(body) : { success: true as const, data: {} }
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const { permissionMode } = parsed.data
        if (permissionMode !== undefined) {
            const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
            if (!isPermissionModeAllowedForFlavor(permissionMode, flavor)) {
                return c.json({ error: 'Invalid permission mode for session flavor' }, 400)
            }
        }

        const namespace = c.get('namespace')
        const result = await engine.resumeSession(
            sessionResult.sessionId,
            namespace,
            permissionMode !== undefined ? { permissionMode } : undefined
        )
        if (result.type === 'error') {
            const status = result.code === 'no_machine_online' ? 503
                : result.code === 'access_denied' ? 403
                    : result.code === 'session_not_found' ? 404
                        : result.code === 'resume_unavailable' ? 409
                            : 500
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json({ type: 'success', sessionId: result.sessionId })
    })

    app.post('/sessions/:id/reopen', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: false })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const namespace = c.get('namespace')
        const result = await engine.reopenSession(sessionResult.sessionId, namespace)

        if (result.type === 'incomplete') {
            return c.json({ error: result.message, missing: result.missing }, 422)
        }

        if (result.type === 'error') {
            const status = result.code === 'no_machine_online' ? 503
                : result.code === 'access_denied' ? 403
                    : result.code === 'session_not_found' ? 404
                        : result.code === 'resume_unavailable' ? 409
                            : result.code === 'metadata_conflict' ? 409
                                : 500
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json({
            ok: true,
            sessionId: result.sessionId,
            resumed: result.resumed,
            ...(result.cursorSessionProtocol ? { cursorSessionProtocol: result.cursorSessionProtocol } : {})
        })
    })

    app.post('/sessions/:id/upload', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const contentType = c.req.header('content-type') ?? ''
        let filename: string
        let contentBase64: string
        let mimeType: string

        if (contentType.toLowerCase().includes('multipart/form-data')) {
            const form = await c.req.formData().catch(() => null)
            const filePart = form?.get('file')
            if (!(filePart instanceof File)) {
                return c.json({ error: 'Invalid multipart upload: missing file part' }, 400)
            }
            if (filePart.size <= 0) {
                return c.json({ success: false, code: 'empty_file', error: 'Cannot upload an empty file (0 bytes)' }, 400)
            }
            if (filePart.size > MAX_UPLOAD_BYTES) {
                return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
            }
            const explicitName = form?.get('filename')
            filename = (typeof explicitName === 'string' && explicitName.trim().length > 0)
                ? explicitName.trim()
                : (filePart.name || 'upload')
            const explicitMime = form?.get('mimeType')
            mimeType = (typeof explicitMime === 'string' && explicitMime.trim().length > 0)
                ? explicitMime.trim()
                : (filePart.type || 'application/octet-stream')
            const arrayBuf = await filePart.arrayBuffer()
            contentBase64 = Buffer.from(arrayBuf).toString('base64')
        } else {
            const body = await c.req.json().catch(() => null)
            const parsed = UploadFileRequestSchema.safeParse(body)
            if (!parsed.success) {
                return c.json({ error: 'Invalid body' }, 400)
            }

            const estimatedBytes = estimateBase64Bytes(parsed.data.content)
            if (estimatedBytes <= 0) {
                return c.json({ success: false, code: 'empty_file', error: 'Cannot upload an empty file (0 bytes)' }, 400)
            }
            if (estimatedBytes > MAX_UPLOAD_BYTES) {
                return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
            }
            filename = parsed.data.filename
            contentBase64 = parsed.data.content
            mimeType = parsed.data.mimeType
        }

        // Sanitize uploaded filename at the Hub boundary to block path traversal and control bytes.
        const sanitizeUploadFilename = (raw: string): string => {
            const stripped = raw.replace(/[\x00-\x1f\x7f]/g, '').replaceAll('\\', '/')
            const lastSegment = stripped.split('/').filter(Boolean).pop() ?? ''
            const cleaned = lastSegment
                .replace(/\.\.+/g, '_')
                .replace(/[<>:"/\\|?*]/g, '_')
                .replace(/^[.\s]+|[.\s]+$/g, '')
                .slice(0, 180)
            return cleaned || 'upload'
        }
        filename = sanitizeUploadFilename(filename)

        // Auto-resume dormant sessions before file upload so mobile image upload works seamlessly (#3).
        let targetSessionId = sessionResult.sessionId
        if (!sessionResult.session.active && typeof engine.resumeSession === 'function') {
            const resumed = await engine.resumeSession(sessionResult.sessionId, c.get('namespace'))
            if (resumed.type === 'error') {
                return c.json({
                    success: false,
                    code: resumed.code,
                    error: resumed.message || '会话唤醒失败，暂时无法上传附件'
                }, resumed.code === 'no_machine_online' ? 503 : 409)
            }
            if (resumed.sessionId) {
                targetSessionId = resumed.sessionId
            }
        }

        try {
            const result = await engine.uploadFile(
                targetSessionId,
                filename,
                contentBase64,
                mimeType
            )
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to upload file'
            }, 500)
        }
    })

    app.post('/sessions/:id/upload/delete', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = DeleteUploadRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.deleteUploadFile(sessionResult.sessionId, parsed.data.path)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to delete upload'
            }, 500)
        }
    })

    app.post('/sessions/:id/queue-control', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const target = requireSessionFromParam(c, engine, { requireActive: true })
        if (target instanceof Response) return target
        const parsed = QueueControlRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid queue control', issues: parsed.error.flatten() }, 400)
        try {
            const queueControl = await engine.controlQueue(target.sessionId, c.get('namespace'), parsed.data)
            return c.json({ queueControl }, queueControl.phase === 'synced' ? 200 : 202)
        } catch (error) {
            if (error instanceof QueueControlError) return c.json({ error: error.message, code: error.code, queueControl: error.queueControl }, 409)
            throw error
        }
    })

    app.post('/sessions/:id/abort', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        try {
            await engine.abortSession(sessionResult.sessionId)
        } catch (error) {
            if (error instanceof QueueControlError) return c.json({ error: error.message, code: error.code, queueControl: error.queueControl }, 409)
            throw error
        }
        const queueControl = engine.getSession(sessionResult.sessionId)?.queueControl
        if (queueControl) return c.json({ ok: queueControl.phase === 'synced', queueControl }, queueControl.phase === 'synced' ? 200 : 202)
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/fork', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const rawBody = await c.req.text()
        let body: unknown = {}
        if (rawBody.trim()) {
            try {
                body = JSON.parse(rawBody)
            } catch {
                return c.json({ error: 'Invalid JSON body' }, 400)
            }
        }
        const parsed = ForkConversationRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const result = await engine.forkConversation(
            sessionResult.sessionId,
            c.get('namespace'),
            parsed.data.messageLocalId
        )
        if (result.type === 'error') {
            return c.json({ error: result.message }, 409)
        }
        return c.json({ sessionId: result.sessionId })
    })

    app.post('/sessions/:id/rewind', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = RewindConversationRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const result = await engine.rewindConversation(
            sessionResult.sessionId,
            c.get('namespace'),
            parsed.data.messageLocalId
        )
        if (result.type === 'error') {
            return c.json({
                error: result.message,
                code: result.code,
                hydrateFailed: result.hydrateFailed === true
            }, result.hydrateFailed ? 500 : 409)
        }
        return c.json({ success: true as const })
    })

    app.post('/sessions/:id/archive', async (c) => {
        // tiann/hapi#916: relax the blanket `requireActive: true` guard so
        // the endpoint is idempotent for already-archived rows AND can clean
        // up split-brain rows after a hub-restart cascade (inactive in cache
        // but metadata.lifecycleState still 'running'). Normal inactive rows
        // that are not archived (completed stubs, UI Delete/Reopen targets)
        // keep the old 409 contract.
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const lifecycleState = sessionResult.session.metadata?.lifecycleState
        const runnerOwned = sessionResult.session.metadata?.startedBy === 'runner'
            || sessionResult.session.metadata?.startedFromRunner === true
        if (!runnerOwned && !sessionResult.session.active && lifecycleState === 'archived') {
            return c.json({ ok: true, alreadyArchived: true })
        }

        // tiann/hapi#1820: `idle` is a live lifecycle too — a session the hub
        // reconciled as keepalive-only must stay archivable once its socket
        // finally drops, exactly like a stale `running` row.
        if (!sessionResult.session.active && !isLiveLifecycleState(lifecycleState)
            && !(runnerOwned && lifecycleState === 'archived')) {
            return c.json({ error: 'Session is inactive' }, 409)
        }

        try {
            await engine.archiveSession(sessionResult.sessionId)
        } catch (error) {
            if (error instanceof ArchiveCleanupError) {
                return c.json({ error: error.message, code: error.code }, error.status)
            }
            throw error
        }
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/unarchive', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        if (sessionResult.session.metadata?.lifecycleState !== 'archived') {
            return c.json({ ok: true, alreadyUnarchived: true })
        }

        await engine.unarchiveSession(sessionResult.sessionId)
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/codex/plan/implement', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine, { requireActive: true })
        if (access instanceof Response) return access
        if (access.session.metadata?.flavor !== 'codex' || !access.session.metadata.capabilities?.concurrentClients) {
            return c.json({ ok: false, code: 'unavailable', error: 'An active shared Codex session is required' }, 409)
        }
        const parsed = ImplementCodexPlanRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const result = await engine.implementCodexPlan(access.sessionId, c.get('namespace'), parsed.data.planId).catch(() => ({
            ok: false as const, code: 'indeterminate' as const,
            error: 'Plan implementation could not be confirmed. Reconnect and check the mode, queue and conversation before retrying.'
        }))
        const status = result.ok ? 200 : result.code === 'indeterminate' ? 503 : result.code === 'failed' ? 502 : 409
        return c.json(result, status)
    })

    app.post('/sessions/:id/clear', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        if (!session.session.metadata?.capabilities?.concurrentClients) return c.json({ error: 'Shared session required' }, 409)
        let sessionId = session.sessionId
        const namespace = c.get('namespace')
        if (!session.session.active) {
            // All clients intercept /clear and /new. Resume here so they share
            // the normal Runner lifecycle instead of reimplementing it.
            const result = await engine.resumeSession(sessionId, namespace, { permissionMode: session.session.permissionMode })
            if (result.type === 'error') {
                const status = result.code === 'no_machine_online' ? 503
                    : result.code === 'access_denied' ? 403
                        : result.code === 'session_not_found' ? 404
                            : result.code === 'resume_unavailable' ? 409 : 500
                return c.json({ error: result.message, code: result.code }, status)
            }
            sessionId = result.sessionId
        }
        return c.json(await engine.clearConversation(sessionId, namespace))
    })

    app.post('/sessions/:id/switch', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        if (sessionResult.session.metadata?.capabilities?.concurrentClients) return c.json({ error: 'Shared sessions do not switch modes', code: 'control_mode_not_applicable' }, 409)
        await engine.switchSession(sessionResult.sessionId, 'remote')
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/permission-mode', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionPermissionModeRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        const mode = parsed.data.mode

        const allowedModes = getPermissionModesForFlavor(flavor)
        if (allowedModes.length === 0) {
            return c.json({ error: 'Permission mode not supported for session flavor' }, 400)
        }

        if (!isPermissionModeAllowedForFlavor(mode, flavor)) {
            return c.json({ error: 'Invalid permission mode for session flavor' }, 400)
        }
        if (flavor === 'opencode' && mode === 'plan' && sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'OpenCode plan mode is only supported for remote sessions' }, 409)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, { permissionMode: mode })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply permission mode'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/collaboration-mode', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'codex') {
            return c.json({ error: 'Collaboration mode is only supported for Codex sessions' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Collaboration mode can only be changed for remote Codex sessions' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionCollaborationModeRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, { collaborationMode: parsed.data.mode })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply collaboration mode'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/copilot-agent-mode', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'copilot') {
            return c.json({ error: 'Copilot agent mode is only supported for Copilot sessions' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Copilot agent mode can only be changed for remote Copilot sessions' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionCopilotAgentModeRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, { copilotAgentMode: parsed.data.mode })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply Copilot agent mode'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/model', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionModelRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (!supportsModelChange(flavor)) {
            return c.json({ error: 'Model selection is not supported for this session' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            if (flavor === 'codex') {
                return c.json({ error: 'Model selection can only be changed for remote Codex sessions' }, 409)
            }
            if (flavor === 'cursor') {
                return c.json({ error: 'Model selection can only be changed for remote Cursor sessions' }, 409)
            }
            if (flavor === 'grok') {
                return c.json({ error: 'Model selection can only be changed for remote Grok sessions' }, 409)
            }
        }

        // Pi reports the actual combination after both native setters. Partial
        // application is returned explicitly and its actual state is retained.
        const { model, effort } = parsed.data
        if (effort !== undefined && flavor !== 'claude' && flavor !== 'agy' && flavor !== 'pi') {
            return c.json({ error: 'Effort can only be sent with a model change for Claude, Antigravity and Pi sessions' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, effort === undefined ? { model } : { model, effort })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply model'
            if (message.startsWith('Invalid model ')) {
                return c.json({ error: message, code: 'invalid_model' }, 400)
            }
            if (error instanceof SessionConfigurationError) return c.json({ error: message, code: error.code, status: 'partial', applied: error.applied }, 409)
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/model-reasoning-effort', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'codex' && flavor !== 'opencode') {
            return c.json({ error: 'Model reasoning effort is only supported for Codex and OpenCode sessions' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Model reasoning effort can only be changed for remote sessions' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionModelReasoningEffortRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, {
                modelReasoningEffort: parsed.data.modelReasoningEffort
            })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply model reasoning effort'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/effort', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionEffortRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (!supportsEffort(flavor)) {
            return c.json({ error: 'Effort selection is not supported for this session type' }, 400)
        }
        if (flavor === 'grok' && sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Effort can only be changed for remote Grok sessions' }, 409)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, { effort: parsed.data.effort })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply effort'
            if (error instanceof SessionConfigurationError) return c.json({ error: message, code: error.code, status: 'partial', applied: error.applied }, 409)
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/service-tier', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'codex') {
            return c.json({ error: 'Fast mode is only supported for Codex sessions' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Fast mode can only be changed for remote sessions' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionServiceTierRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, {
                serviceTier: parsed.data.serviceTier
            })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply service tier'
            return c.json({ error: message }, 409)
        }
    })

    app.get('/sessions/:id/capabilities', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true'
        try {
            const result = await engine.getSessionCapabilities(sessionResult.sessionId, { refresh })
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to load session capabilities'
            }, 500)
        }
    })

    app.post('/sessions/:id/execution-mode', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null) as { executionMode?: unknown } | null
        const mode = typeof body?.executionMode === 'string' ? body.executionMode.trim() : null
        if (!mode) {
            return c.json({ error: 'Invalid executionMode' }, 400)
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        try {
            if (flavor === 'codex') {
                const collaborationMode = mode === 'plan' ? 'plan' : 'default'
                await engine.applySessionConfig(sessionResult.sessionId, { collaborationMode })
            } else if (flavor === 'agy') {
                await engine.applySessionConfig(sessionResult.sessionId, { executionMode: mode })
            } else {
                return c.json({ error: 'Execution mode is not supported for this session type' }, 400)
            }
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply execution mode'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/sandbox', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'agy') {
            return c.json({ error: 'Sandbox toggle is only supported for Antigravity sessions' }, 400)
        }

        const body = await c.req.json().catch(() => null) as { enabled?: unknown } | null
        if (typeof body?.enabled !== 'boolean') {
            return c.json({ error: 'Invalid sandbox flag' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, { sandbox: body.enabled })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply sandbox setting'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/codex-device-auth', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        try {
            const result = await engine.startCodexDeviceAuthForSession(sessionResult.sessionId)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to start Codex device auth'
            }, 500)
        }
    })

    app.patch('/sessions/:id', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = RenameSessionRequestSchema.safeParse(body)
        if (!parsed.success) {
            const issue = parsed.error.issues[0]?.message || 'Invalid body: name or titleLocked is required'
            return c.json({ error: issue }, 400)
        }

        try {
            await engine.renameSession(sessionResult.sessionId, parsed.data.name, parsed.data.titleLocked)
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to rename session'
            // Map concurrency/version errors to 409 conflict
            if (message.includes('concurrently') || message.includes('version')) {
                return c.json({ error: message }, 409)
            }
            return c.json({ error: message }, 500)
        }
    })

    app.post('/sessions/:id/title-suggestion', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        try {
            const title = await engine.suggestSessionTitle(sessionResult.sessionId)
            return c.json({ title })
        } catch (error) {
            if (error instanceof TitleSuggestionError) {
                return c.json({ error: error.message }, error.status)
            }
            return c.json({ error: 'Failed to generate a session title' }, 502)
        }
    })

    app.patch('/sessions/:id/summary', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = UpdateSessionSummaryRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: text is required' }, 400)
        }

        try {
            await engine.updateSessionSummary(sessionResult.sessionId, parsed.data.text, parsed.data.titleLocked)
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to update session summary'
            if (message.includes('concurrently') || message.includes('version')) {
                return c.json({ error: message }, 409)
            }
            return c.json({ error: message }, 500)
        }
    })

    app.put('/sessions/:id/pin', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) return sessionResult

        const body = await c.req.json().catch(() => null)
        const parsed = SetSessionPinnedRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: mode must be none, project, or global' }, 400)
        }

        engine.setSessionPinMode(sessionResult.sessionId, parsed.data.mode)
        return c.json({ ok: true })
    })

    app.delete('/sessions/:id', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const force = c.req.query('force') === 'true' || c.req.query('force') === '1'
        if (sessionResult.session.active) {
            if (!force) {
                return c.json({ error: 'Cannot delete active session. Archive it first.' }, 409)
            }
            try {
                await engine.archiveSession(sessionResult.sessionId)
            } catch (archiveErr) {
                const msg = archiveErr instanceof Error ? archiveErr.message : 'Failed to stop active session before delete'
                return c.json({ error: msg }, 500)
            }
        }

        try {
            await engine.deleteSession(sessionResult.sessionId)
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to delete session'
            // Map "active session" error to 409 conflict (race condition: session became active)
            if (message.includes('active')) {
                return c.json({ error: message }, 409)
            }
            return c.json({ error: message }, 500)
        }
    })

    app.get('/sessions/:id/slash-commands', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        // Session must exist but doesn't need to be active
        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        // Get agent type from session metadata, default to 'claude'
        const agent = sessionResult.session.metadata?.flavor ?? 'claude'

        const metadataCommands = commandsFromMetadataSlashCommands(
            sessionResult.session.metadata?.slashCommands
        )

        try {
            const result = await engine.listSlashCommands(sessionResult.sessionId, agent)
            if (result.success && result.commands) {
                return c.json({
                    ...result,
                    commands: mergeSlashCommands(result.commands, metadataCommands)
                })
            }

            if (metadataCommands.length > 0) {
                return c.json({ success: true, commands: metadataCommands })
            }

            return c.json(result)
        } catch (error) {
            if (metadataCommands.length > 0) {
                return c.json({ success: true, commands: metadataCommands })
            }

            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list slash commands'
            })
        }
    })

    app.get('/sessions/:id/skills', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        // Session must exist but doesn't need to be active
        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        try {
            const result = await engine.listSkills(
                sessionResult.sessionId,
                sessionResult.session.metadata?.flavor ?? 'claude'
            )
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list skills'
            })
        }
    })

    app.get('/sessions/:id/codex-models', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'codex') {
            return c.json({
                success: false,
                error: 'Codex models are only available for Codex sessions'
            }, 400)
        }

        try {
            const result = await engine.listCodexModelsForSession(sessionResult.sessionId)
            return c.json(result)
        } catch (error) {
            if (error instanceof RpcTargetMissingError) {
                return c.json({
                    success: false,
                    error: error.message,
                    code: RPC_TARGET_MISSING_ERROR_CODE
                }, 503)
            }
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Codex models'
            }, 500)
        }
    })

    app.get('/sessions/:id/opencode-models', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'opencode') {
            return c.json({
                success: false,
                error: 'OpenCode models are only available for OpenCode sessions'
            }, 400)
        }

        try {
            const result = await engine.listOpencodeModelsForSession(sessionResult.sessionId)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list OpenCode models'
            }, 500)
        }
    })

    app.get('/sessions/:id/opencode-reasoning-effort-options', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'opencode') {
            return c.json({
                success: false,
                error: 'OpenCode reasoning effort options are only available for OpenCode sessions'
            }, 400)
        }

        try {
            const result = await engine.listOpencodeReasoningEffortOptionsForSession(sessionResult.sessionId)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list OpenCode reasoning effort options'
            }, 500)
        }
    })

    app.get('/sessions/:id/grok-models', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult
        if (sessionResult.session.metadata?.flavor !== 'grok') {
            return c.json({ success: false, error: 'Grok models are only available for Grok sessions' }, 400)
        }
        try {
            return c.json(await engine.listGrokModelsForSession(sessionResult.sessionId))
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Grok models'
            }, 500)
        }
    })

    app.get('/sessions/:id/dsh-models', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult
        if (sessionResult.session.metadata?.flavor !== 'dsh') {
            return c.json({ success: false, error: 'DSH models are only available for DeepSeek Harness sessions' }, 400)
        }
        try {
            return c.json(await engine.listDshModelsForSession(sessionResult.sessionId))
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list DSH models'
            }, 500)
        }
    })

    app.get('/sessions/:id/grok-reasoning-effort-options', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult
        if (sessionResult.session.metadata?.flavor !== 'grok') {
            return c.json({ success: false, error: 'Grok effort options are only available for Grok sessions' }, 400)
        }
        try {
            return c.json(await engine.listGrokReasoningEffortOptionsForSession(sessionResult.sessionId))
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Grok effort options'
            }, 500)
        }
    })

    app.get('/sessions/:id/copilot-models', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult
        if (sessionResult.session.metadata?.flavor !== 'copilot') {
            return c.json({ success: false, error: 'Copilot models are only available for Copilot sessions' }, 400)
        }
        try {
            return c.json(await engine.listCopilotModelsForSession(sessionResult.sessionId))
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Copilot models'
            }, 500)
        }
    })

    app.get('/sessions/:id/kimi-models', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult
        if (sessionResult.session.metadata?.flavor !== 'kimi') {
            return c.json({ success: false, error: 'Kimi models are only available for Kimi sessions' }, 400)
        }
        try {
            return c.json(await engine.listKimiModelsForSession(sessionResult.sessionId))
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Kimi models'
            }, 500)
        }
    })

    app.get('/sessions/:id/cursor-models', (c) => {
        return c.json({ success: false, error: 'Cursor is no longer supported' }, 404)
    })

    // Helper: guard + flavor check + error handling for Pi session endpoints
    async function withPiSession(
        c: Context<WebAppEnv>,
        handler: (ctx: { sessionId: string; engine: SyncEngine }) => Promise<Response>
    ): Promise<Response> {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult

        const flavor = sessionResult.session.metadata?.flavor ?? 'claude'
        if (flavor !== 'pi') {
            return c.json({ success: false, error: 'Not a Pi session' }, 400)
        }

        try {
            return await handler({ sessionId: sessionResult.sessionId, engine })
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Internal error'
            }, 500)
        }
    }

    // --- Pi models (deprecated) ---
    app.get('/sessions/:id/pi-models', (c) =>
        withPiSession(c, async ({ sessionId, engine }) =>
            c.json(await engine.callPiRpc(sessionId, RPC_METHODS.ListPiModels, {}, 120_000))
        )
    )

    return app
}

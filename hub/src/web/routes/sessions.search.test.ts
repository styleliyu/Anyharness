import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { SessionSchema } from '@hapi/protocol/schemas'
import { Hono } from 'hono'
import { Store } from '../../store'
import type { Session, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import {
    buildBoundedSearchSnippet,
    createSessionsRoutes,
    MAX_SEARCH_SNIPPET_LENGTH
} from './sessions'

function makeSession(id: string, namespace: string, overrides?: Partial<Session>): Session {
    const baseMetadata = {
        name: `Session ${id}`,
        path: `/workspace/${id}`,
        host: 'win-host',
        flavor: 'codex' as const
    }
    return {
        id,
        namespace,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 2_000,
        active: true,
        activeAt: 2_000,
        metadata: { ...baseMetadata, ...(overrides?.metadata ?? {}) },
        metadataVersion: 1,
        agentState: {
            controlledByUser: false,
            requests: {},
            completedRequests: {}
        },
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        model: 'gpt-5.4',
        modelReasoningEffort: null,
        effort: null,
        serviceTier: null,
        permissionMode: 'default',
        collaborationMode: 'default',
        ...overrides
    }
}

function createSearchApp(store: Store, sessions: Session[]) {
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', c.req.header('x-test-namespace') ?? 'ns-a')
        await next()
    })

    const fakeEngine = {
        getSessionsByNamespace: (ns: string) => sessions.filter((s) => s.namespace === ns),
        searchSessionContent: (query: string, ns: string, limit?: number, sessionIds?: readonly string[]) =>
            store.messages.searchContent(query, ns, limit, sessionIds),
        hasPotentiallyIncompleteSessionContent: () => false,
        getFutureScheduledMessageCounts: () => new Map<string, number>(),
        getNextScheduledAtBySessionIds: () => new Map<string, number | null>()
    } as unknown as SyncEngine

    app.route('/', createSessionsRoutes(() => fakeEngine))
    return app
}

describe('GET /sessions/search (v0.9.0 Stage 1 · RL-2 & NFR-3.3)', () => {
    it('returns the same session settings in search and list summaries', async () => {
        const fixture = JSON.parse(readFileSync(new URL('../../../../shared/fixtures/sessions/service-tier.json', import.meta.url), 'utf8'))
        const session = SessionSchema.parse(fixture.session)
        const store = new Store(':memory:')
        try {
            const app = createSearchApp(store, [session])
            const headers = { 'x-test-namespace': session.namespace }
            const list = await app.request('/sessions', { headers })
            expect(list.status).toBe(200)
            expect(await list.json()).toEqual({ sessions: [fixture.summary] })
            const search = await app.request('/sessions/search?q=settings', { headers })
            expect(search.status).toBe(200)
            const { results } = await search.json() as { results: { session: unknown }[] }
            expect(results.map(result => result.session)).toEqual([fixture.summary])
        } finally {
            store.close()
        }
    })

    it('crops long excerpts to <= 160 chars and returns exact match highlight offsets', () => {
        const longText = `${'alpha '.repeat(40)}AnyHarnessNeedleToken${' omega'.repeat(40)}`
        const result = buildBoundedSearchSnippet(longText, 'AnyHarnessNeedleToken')
        expect(result.snippet.length).toBeLessThanOrEqual(MAX_SEARCH_SNIPPET_LENGTH)
        expect(result.matchStart).toBeGreaterThanOrEqual(0)
        expect(result.matchEnd).toBeGreaterThan(result.matchStart)
        expect(result.snippet.slice(result.matchStart, result.matchEnd)).toBe('AnyHarnessNeedleToken')
    })

    it('strictly isolates results by namespace and merges metadata + full-text hits', async () => {
        const store = new Store(':memory:')
        try {
            const sA1 = makeSession('s-a1', 'ns-a', {
                updatedAt: 5_000,
                metadata: { name: 'Refactor Router', path: '/repo/alpha', host: 'h', flavor: 'codex' }
            })
            const sA2 = makeSession('s-a2', 'ns-a', {
                updatedAt: 4_000,
                metadata: { name: 'UI Polish', path: '/repo/beta', host: 'h', flavor: 'codex' }
            })
            const sB1 = makeSession('s-b1', 'ns-b', {
                updatedAt: 9_000,
                metadata: { name: 'Secret Vault Token', path: '/repo/secret', host: 'h', flavor: 'codex' }
            })
            const createdA1 = store.sessions.getOrCreateSession('tag-a1', sA1.metadata, sA1.agentState, 'ns-a')
            const createdA2 = store.sessions.getOrCreateSession('tag-a2', sA2.metadata, sA2.agentState, 'ns-a')
            const createdB1 = store.sessions.getOrCreateSession('tag-b1', sB1.metadata, sB1.agentState, 'ns-b')
            const realSessions = [
                makeSession(createdA1.id, 'ns-a', { updatedAt: 5_000, metadata: sA1.metadata }),
                makeSession(createdA2.id, 'ns-a', { updatedAt: 4_000, metadata: sA2.metadata }),
                makeSession(createdB1.id, 'ns-b', { updatedAt: 9_000, metadata: sB1.metadata })
            ]

            const longReply = `${'context '.repeat(35)}SecretVaultKeyword${' trailing'.repeat(35)}`
            store.messages.addMessage(createdA2.id, { role: 'user', content: { type: 'text', text: longReply } }, 'ns-a-user')
            store.messages.markMessagesInvoked(createdA2.id, ['ns-a-user'], Date.now())
            store.messages.addMessage(createdB1.id, { role: 'user', content: { type: 'text', text: 'SecretVaultKeyword leaked in ns-b' } }, 'ns-b-user')
            store.messages.markMessagesInvoked(createdB1.id, ['ns-b-user'], Date.now())

            const app = createSearchApp(store, realSessions)

            const resA = await app.request('/sessions/search?q=SecretVaultKeyword', {
                headers: { 'x-test-namespace': 'ns-a' }
            })
            expect(resA.status).toBe(200)
            const bodyA = await resA.json() as {
                results: Array<{
                    session: { id: string }
                    source: string
                    snippet: string
                    matchStart: number
                    matchEnd: number
                }>
                tookMs: number
            }
            expect(bodyA.results.map((r) => r.session.id)).toEqual([createdA2.id])
            expect(bodyA.results[0]!.source).toBe('content')
            expect(bodyA.results[0]!.snippet.length).toBeLessThanOrEqual(MAX_SEARCH_SNIPPET_LENGTH)
            expect(bodyA.results[0]!.snippet.slice(bodyA.results[0]!.matchStart, bodyA.results[0]!.matchEnd))
                .toBe('SecretVaultKeyword')
            expect(bodyA.tookMs).toBeLessThanOrEqual(150)

            // Cross-namespace query for ns-a metadata must return empty in ns-b
            const resB = await app.request('/sessions/search?q=Refactor', {
                headers: { 'x-test-namespace': 'ns-b' }
            })
            const bodyB = await resB.json() as { results: unknown[] }
            expect(bodyB.results).toEqual([])
        } finally {
            store.close()
        }
    })
})

import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { getAgentActivity } from './activityService'

function completed(createdAt: number, completedAt: number) {
    return { tool: 'Bash', arguments: {}, status: 'approved', createdAt, completedAt }
}

describe('activity time window', () => {
    it('returns original endpoints only for waits intersecting a turn inside [since, until)', () => {
        const store = new Store(':memory:')
        try {
            const session = store.sessions.getOrCreateSession('tag', { path: '/project', host: 'studio' }, {
                requests: {
                    later: { tool: 'Edit', arguments: {}, createdAt: 4_001 },
                    active: { tool: 'AskUserQuestion', arguments: {}, createdAt: 3_900 }
                },
                completedRequests: {
                    after: completed(4_000, 4_200),
                    before: completed(100, 1_000),
                    spansGap: completed(2_999, 3_501),
                    between: completed(3_000, 3_500),
                    acrossStart: completed(800, 1_100),
                    acrossEnd: completed(3_800, 4_050)
                }
            }, 'default')
            store.turns.open(session.id, 'default', 500, 'agent')
            store.turns.close(session.id, 3_000, 'idle')
            store.turns.open(session.id, 'default', 3_500, 'hub_prompt')

            const [row] = getAgentActivity(store, 'default', 1_000, 4_000, 6_000).sessions
            expect(row.turns).toEqual([
                { start: 500, end: 3_000, endReason: 'idle', startedBy: 'agent' },
                { start: 3_500, end: null, endReason: null, startedBy: 'hub_prompt' }
            ])
            expect(row.waits).toEqual([
                { start: 800, end: 1_100, kind: 'permission', tool: 'Bash' },
                { start: 2_999, end: 3_501, kind: 'permission', tool: 'Bash' },
                { start: 3_800, end: 4_050, kind: 'permission', tool: 'Bash' },
                { start: 3_900, end: null, kind: 'input', tool: 'AskUserQuestion' }
            ])
        } finally {
            store.close()
        }
    })

    it('does not project open turns and waits beyond the observation time', () => {
        const store = new Store(':memory:')
        try {
            const session = store.sessions.getOrCreateSession('tag', { path: '/project', host: 'studio' }, {
                requests: { active: { tool: 'Edit', arguments: {}, createdAt: 800 } },
                completedRequests: { future: completed(1_000, 1_100) }
            }, 'default')
            store.turns.open(session.id, 'default', 500, 'agent')
            expect(getAgentActivity(store, 'default', 600, 2_000, 1_000).sessions[0].waits)
                .toEqual([{ start: 800, end: null, kind: 'permission', tool: 'Edit' }])
            expect(getAgentActivity(store, 'default', 1_000, 2_000, 1_000))
                .toEqual({ since: 1_000, until: 2_000, generatedAt: 1_000, sessions: [] })
        } finally {
            store.close()
        }
    })

    it('matches out-of-order waits against overlapping merged turns and ignores zero-duration intersections', () => {
        const store = new Store(':memory:')
        try {
            const source = store.sessions.getOrCreateSession('source', { path: '/project', host: 'studio' }, null, 'default')
            const target = store.sessions.getOrCreateSession('target', { path: '/project', host: 'studio' }, {
                completedRequests: {
                    point: completed(395, 405),
                    early: completed(40, 70),
                    late: completed(200, 230),
                    between: completed(250, 310),
                    across: completed(80, 330),
                    later: completed(515, 520)
                }
            }, 'default')
            for (const [start, end] of [[20, 100], [400, 400], [500, 600]]) {
                store.turns.open(source.id, 'default', start, 'agent')
                store.turns.close(source.id, end, 'idle')
            }
            for (const [start, end] of [[20, 250], [310, 380]]) {
                store.turns.open(target.id, 'default', start, 'hub_prompt')
                store.turns.close(target.id, end, 'idle')
            }
            store.turns.transferSession(source.id, target.id, 700)
            const [row] = getAgentActivity(store, 'default', 0, 700, 700).sessions
            expect(row.turns.map((turn) => turn.end)).toEqual([100, 250, 380, 400, 600])
            expect(row.waits.map((wait) => wait.start)).toEqual([40, 80, 200, 515])
        } finally {
            store.close()
        }
    })
})

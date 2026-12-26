import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { CleanupSessionRequest } from '@hapi/protocol'
import type { Session, SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { sessionDeletionEpoch } from '../store/sessionInvalidation'
import type { EventPublisher } from './eventPublisher'
import { SessionCache } from './sessionCache'

const namespace = 'reviewer'
const metadata = { path: '/project', host: 'host', flavor: 'claude' }
const prompt = { role: 'user', content: { type: 'text', text: 'review checklist' } }
const requests = { review: { tool: 'Read', arguments: {} } }

function snapshot(session: Session): CleanupSessionRequest {
    const { createdAt, updatedAt, metadataVersion, agentStateVersion, contentRevision } = session
    if (contentRevision === undefined) throw new Error('Missing revision')
    return { createdAt, updatedAt, metadataVersion, agentStateVersion, contentRevision }
}

describe('conditional session cleanup', () => {
    let store: Store
    let cache: SessionCache
    let events: SyncEvent[]
    let session: Session
    let expected: CleanupSessionRequest
    let epoch: number

    beforeEach(() => {
        store = new Store(':memory:')
        events = []
        const publisher = { emit: (event: SyncEvent) => events.push(event) } as unknown as EventPublisher
        cache = new SessionCache(store, publisher)
        session = cache.getOrCreateSession('review', metadata, null, namespace)
        expected = snapshot(session)
        epoch = sessionDeletionEpoch()
        events.length = 0
    })

    afterEach(() => store.close())

    function expectPreserved() {
        expect(cache.getSession(session.id)).toBe(session)
        expect(store.sessions.getSession(session.id)?.id).toBe(session.id)
        expect(store.sessions.getDeletedLocalSessionTombstones(namespace).size).toBe(0)
        expect(sessionDeletionEpoch()).toBe(epoch)
        expect(events).toEqual([])
    }

    it('rejects a different owner or any stale watermark in either layer', () => {
        expect(cache.cleanupSession(session.id, 'other', expected)).toBe(false)
        expect(store.sessions.cleanupSession(session.id, 'other', expected)).toBe(false)
        for (const key of Object.keys(expected) as (keyof CleanupSessionRequest)[]) {
            const stale = { ...expected, [key]: expected[key] + 1 }
            expect(cache.cleanupSession(session.id, namespace, stale)).toBe(false)
            expect(store.sessions.cleanupSession(session.id, namespace, stale)).toBe(false)
        }
        expectPreserved()
    })

    it('protects activity which may only be visible to the live cache', () => {
        const changes: Partial<Session>[] = [
            { active: true }, { thinking: true }, { pinned: true }, { globalPinned: true },
            { backgroundTaskCount: 1 },
            { backgroundTasks: [{ id: 'job', type: 'shell', description: 'Testing' }] },
            { agentState: { requests } },
            { metadata: { ...session.metadata!, lifecycleState: 'archived' } },
            { metadata: { ...session.metadata!, lifecycleState: 'running' } },
            { metadata: { ...session.metadata!, codexResumePending: { machineId: 'm', nativeSessionId: 'n' } } },
            { contentRevision: expected.contentRevision + 1 }
        ]
        const initial = { ...session }
        for (const change of changes) {
            Object.assign(session, initial, change)
            expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
        }
        expectPreserved()
    })

    it('checks both database pins and activity even when the cache is stale', () => {
        for (const mode of ['project', 'global'] as const) {
            expect(store.sessions.setSessionPinMode(session.id, mode, namespace)).toBe(true)
            expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
        }
        expect(store.sessions.setSessionPinMode(session.id, 'none', namespace)).toBe(true)
        expect(store.sessions.setSessionActive(session.id, true, Date.now(), namespace)).toBe(true)
        expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
        expectPreserved()
    })

    it('checks stored archive, running and request state even if parsing hid it in memory', () => {
        for (const lifecycleState of ['archived', 'running', 'idle']) {
            const item = cache.getOrCreateSession(lifecycleState, { ...metadata, lifecycleState },
                lifecycleState === 'idle' ? { requests } : null, namespace)
            item.agentState = null
            item.metadata = null
            events.length = 0
            expect(cache.cleanupSession(item.id, namespace, snapshot(item))).toBe(false)
            expect(cache.getSession(item.id)).toBe(item)
            expect(store.sessions.getSession(item.id)?.id).toBe(item.id)
            expect(events).toEqual([])
        }
        expectPreserved()
    })

    it('protects outstanding resume state when the rest of the stored metadata is unreadable', () => {
        const item = cache.getOrCreateSession('pending', {
            path: 42, codexResumePending: { machineId: 'm', nativeSessionId: 'n' }
        }, null, namespace)
        expect(item.metadata).toBeNull()
        events.length = 0
        expect(cache.cleanupSession(item.id, namespace, snapshot(item))).toBe(false)
        expect(cache.getSession(item.id)).toBe(item)
        expectPreserved()
    })

    it('rejects a new assistant reply on disk, then permits the refreshed revision', () => {
        const reply = { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'done' } } }
        const message = store.messages.addMessage(session.id, reply, 'reply')
        expect(message.invokedAt).toBeNull()
        expect(message.contentRevision).toBe(expected.contentRevision + 1)
        expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
        expectPreserved()
        const refreshed = cache.refreshSession(session.id)!
        expect(cache.cleanupSession(session.id, namespace, snapshot(refreshed))).toBe(true)
    })

    for (const timing of ['immediate', 'mature', 'future'] as const) {
        it(`preserves an unacknowledged ${timing} prompt until it is consumed`, () => {
            const scheduledAt = timing === 'immediate' ? null : Date.now() + (timing === 'future' ? 60_000 : -60_000)
            store.messages.addMessage(session.id, prompt, 'prompt', scheduledAt)
            expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
            expect(store.messages.countMessages(session.id)).toBe(1)
            expectPreserved()
            expect(store.messages.markMessagesInvoked(session.id, ['prompt'], Date.now())).toBe(1)
            expect(cache.cleanupSession(session.id, namespace, expected)).toBe(true)
        })
    }

    it('unwraps compressed queued input and preserves unresolved delivery states', () => {
        const data = { message: { role: 'user', content: { type: 'text', text: 'queued'.repeat(200) } } }
        store.messages.addMessage(session.id, { data }, 'wrapped')
        for (const state of ['dispatching', 'indeterminate'] as const) {
            expect(store.messages.setMessagesDeliveryState(session.id, ['wrapped'], state)).toBe(1)
            expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
        }
        expectPreserved()
    })

    it('deletes acknowledged history and local tool events through the normal removal path exactly once', () => {
        store.messages.addMessage(session.id, prompt)
        store.messages.addMessage(session.id, { role: 'agent', content: { type: 'output', data: prompt } }, 'tool')
        expect(store.messages.searchContent('checklist', namespace)).toHaveLength(1)
        expect(cache.cleanupSession(session.id, namespace, expected)).toBe(true)
        expect(cache.cleanupSession(session.id, namespace, expected)).toBe(false)
        expect(cache.getSession(session.id)).toBeUndefined()
        expect(store.sessions.getSession(session.id)).toBeNull()
        expect(store.messages.countMessages(session.id)).toBe(0)
        expect(store.messages.searchContent('checklist', namespace)).toHaveLength(0)
        expect(sessionDeletionEpoch()).toBe(epoch + 1)
        expect(events).toEqual([{ type: 'session-removed', sessionId: session.id, namespace }])
    })

    it('writes a local mirror tombstone only after the final checks succeed', () => {
        const mirror = cache.getOrCreateSession('mirror', { ...metadata, flavor: 'codex', codexSessionId: 'native' },
            null, namespace)
        const reviewed = snapshot(mirror)
        store.sessions.setSessionPinMode(mirror.id, 'global', namespace)
        expect(cache.cleanupSession(mirror.id, namespace, reviewed)).toBe(false)
        expect(store.sessions.getDeletedLocalSessionTombstones(namespace).size).toBe(0)
        store.sessions.setSessionPinMode(mirror.id, 'none', namespace)
        expect(cache.cleanupSession(mirror.id, namespace, reviewed)).toBe(true)
        expect(store.sessions.getDeletedLocalSessionTombstones(namespace).size).toBe(1)
        expect(store.sessions.getDeletedLocalSessionTombstones('other').size).toBe(0)
    })

    it('preserves explicit single-session deletion semantics', async () => {
        store.sessions.setSessionPinMode(session.id, 'project', namespace)
        store.messages.addMessage(session.id, prompt, 'prompt')
        await cache.deleteSession(session.id)
        expect(cache.getSession(session.id)).toBeUndefined()
        expect(events).toEqual([{ type: 'session-removed', sessionId: session.id, namespace }])
    })
})

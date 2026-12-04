import { describe, expect, it } from 'bun:test'
import { SSEManager } from './sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { Store } from '../store'

describe('Stage 0 streaming upsert & SSE replay coalescing', () => {
    it('upserts streaming messages in place keeping the same id and seq', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('sess-stream', { path: '/tmp', host: 'h' }, null, 'default')

        const first = store.messages.upsertMessage(
            session.id,
            { role: 'agent', content: { type: 'output', data: { type: 'agy_message', content: 'Hel', live: true } } },
            'agy:turn1:step:2'
        )
        const second = store.messages.upsertMessage(
            session.id,
            { role: 'agent', content: { type: 'output', data: { type: 'agy_message', content: 'Hello world' } } },
            'agy:turn1:step:2'
        )

        expect(second.id).toBe(first.id)
        expect(second.seq).toBe(first.seq)
        expect(second.invokedAt).not.toBeNull()
        expect(store.messages.countMessages(session.id)).toBe(1)
        const stored = store.messages.getMessageById(session.id, first.id)
        expect((stored?.content as any)?.content?.data?.content).toBe('Hello world')
        store.close()
    })

    it('coalesces superseded streaming SSE frames in the replay ring without causing gaps', () => {
        const tracker = new VisibilityTracker()
        const sse = new SSEManager(0, tracker)
        const received: Array<{ id?: string; content: string }> = []
        const sub = sse.subscribe({
            id: 'c1',
            namespace: 'default',
            all: true,
            send: (ev, eventId) => {
                if (ev.type === 'message-received') {
                    received.push({ id: eventId, content: (ev.message.content as any)?.text ?? '' })
                }
            },
            sendHeartbeat: () => {}
        })
        expect(sub.resume).toBe('gap')

        // Simulate 300 streaming frames for the SAME message id (> 256 ring capacity).
        for (let i = 1; i <= 300; i++) {
            sse.broadcast({
                type: 'message-received',
                namespace: 'default',
                sessionId: 's1',
                message: {
                    id: 'msg-live-1',
                    seq: 1,
                    localId: 'agy:t1:step:1',
                    content: { text: `chunk-${i}` },
                    createdAt: 1000,
                    invokedAt: 1000
                }
            })
        }

        const firstCursor = received[0]!.id!
        // Because superseded frames were coalesced instead of evicted, resuming from cursor 1 succeeds with 1 latest frame!
        const resumed = sse.subscribe({
            id: 'c2',
            namespace: 'default',
            all: true,
            resumeFrom: firstCursor,
            send: () => {},
            sendHeartbeat: () => {}
        })
        expect(resumed.resume).toBe('ok')
        expect(resumed.replay.length).toBe(1)
        expect((resumed.replay[0]!.event as any).message.content.text).toBe('chunk-300')
        sse.stop()
    })
})

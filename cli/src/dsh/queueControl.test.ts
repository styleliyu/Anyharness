import { describe, expect, it, vi } from 'vitest'
import type { QueueControlRpcRequest } from '@hapi/protocol'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import { DshQueueControl } from './queueControl'
import type { DshMode } from './types'

function setup() {
    const queue = new MessageQueue2<DshMode>(JSON.stringify)
    const control = new DshQueueControl(queue)
    const request = (action: 'stop' | 'resume', revision = 1): QueueControlRpcRequest => ({
        action, revision, expectedRevision: revision - 1, operationId: `op-${revision}`,
        expectedRuntimeId: control.runtimeId, expectedTurnId: control.snapshot().turnId
    })
    return { queue, control, request }
}

describe('DSH queue control', () => {
    it('holds old input before a woken reader can dequeue, while new input remains runnable', async () => {
        const { queue, control, request } = setup()
        const waiting = queue.waitForMessagesAndGetAsString()
        queue.push('old', { model: null }, 'old')
        const stopped = control.apply(request('stop'), vi.fn())
        expect((await stopped).status).toBe('synced')
        queue.push('new', {}, 'new')
        expect((await waiting)?.message).toBe('new')
        expect(control.snapshot().pending).toEqual([{ localId: 'old', mode: { model: null }, held: true }])
        control.finishTurn()
        await control.apply(request('resume', 3), vi.fn())
        expect((await queue.waitForMessagesAndGetAsString())?.mode).toEqual({ model: null })
    })

    it('captures an already collected batch and waits for turn cleanup before acknowledging stop', async () => {
        const { queue, control, request } = setup()
        queue.push('active', {}, 'active')
        const batch = queue.waitForMessagesAndGetAsString()
        expect(control.snapshot().activeLocalIds).toEqual(['active'])
        queue.push('pending', { model: 'original' }, 'pending')
        const cancel = vi.fn(async () => {})
        let settled = false
        const stopped = control.apply(request('stop'), cancel).then(result => { settled = true; return result })
        await batch
        await Promise.resolve()
        expect(settled).toBe(false)
        queue.push('in transit', {}, 'late')
        expect(control.isTurnCancelled()).toBe(true)
        control.finishTurn()
        expect((await stopped).status).toBe('synced')
        expect(cancel).toHaveBeenCalledOnce()
        expect(control.snapshot().pending[0]).toEqual({ localId: 'pending', mode: { model: 'original' }, held: true })
        expect(control.snapshot().pending[1]).toEqual({ localId: 'late', mode: {}, held: true })
    })

    it('does not cancel a later turn on duplicate or stale control requests', async () => {
        const { queue, control, request } = setup()
        const old = request('stop')
        const cancel = vi.fn(async () => {})
        const first = control.apply(old, cancel)
        await first
        queue.push('new turn', {}, 'new')
        await queue.waitForMessagesAndGetAsString()
        expect(control.apply(old, cancel)).toBe(first)
        expect((await control.apply({ ...request('resume', 3), operationId: old.operationId }, cancel)).status).toBe('stale')
        expect((await control.apply({ ...request('stop', 3), expectedTurnId: null }, cancel)).status).toBe('stale')
        expect(cancel).not.toHaveBeenCalled()
        expect(control.isTurnCancelled()).toBe(false)
        control.finishTurn()
    })

    it('rejects old runtime identities and malformed revision transitions', async () => {
        const { control, request } = setup()
        const cancel = vi.fn()
        expect((await control.apply({ ...request('stop'), expectedRuntimeId: 'old-runtime' }, cancel)).status).toBe('stale')
        expect((await control.apply({ ...request('stop'), revision: 4 }, cancel)).status).toBe('stale')
        expect(cancel).not.toHaveBeenCalled()
    })

    it('keeps dequeue closed after cancellation fails, including newly arriving input', async () => {
        const { queue, control, request } = setup()
        queue.push('active', {}, 'active')
        await queue.waitForMessagesAndGetAsString()
        const result = await control.apply(request('stop'), async () => { throw new Error('cancel failed') })
        expect(result).toMatchObject({ status: 'failed', error: 'cancel failed' })
        control.finishTurn()
        queue.push('new', {}, 'new')
        expect((await control.apply(request('resume', 3), vi.fn())).status).toBe('stale')
        const abort = new AbortController()
        const waiting = queue.waitForMessagesAndGetAsString(abort.signal)
        abort.abort()
        expect(await waiting).toBeNull()
        expect(queue.pendingLocalIds()).toEqual(['new'])
    })

    it('returns unknown on timeout and a late cancellation cannot reopen dequeue', async () => {
        vi.useFakeTimers()
        try {
            const { queue, control, request } = setup()
            queue.push('active', {}, 'active')
            await queue.waitForMessagesAndGetAsString()
            let finishCancel!: () => void
            const stopped = control.apply(request('stop'), () => new Promise<void>(resolve => { finishCancel = resolve }))
            await vi.advanceTimersByTimeAsync(10_000)
            expect(await stopped).toMatchObject({ status: 'failed', error: 'Queue stop outcome is unknown' })
            control.finishTurn()
            finishCancel()
            await Promise.resolve()
            queue.push('new', {}, 'new')
            expect(queue.takeByLocalId('new')).toBeNull()
        } finally {
            vi.useRealTimers()
        }
    })

    it('resumes without interrupting a new turn and preserves original order and model states', async () => {
        const { queue, control, request } = setup()
        queue.push('unspecified', {}, 'a')
        queue.push('default', { model: null }, 'b')
        queue.push('specific', { model: 'saved' }, 'c')
        await control.apply(request('stop'), vi.fn())
        queue.push('new turn', {}, 'd')
        await queue.waitForMessagesAndGetAsString()
        const cancel = vi.fn()
        expect((await control.apply(request('resume', 3), cancel)).status).toBe('synced')
        expect(cancel).not.toHaveBeenCalled()
        expect(control.snapshot().activeLocalIds).toEqual(['d'])
        control.finishTurn()
        for (const [id, mode] of [['a', {}], ['b', { model: null }], ['c', { model: 'saved' }]] as const) {
            const batch = await queue.waitForMessagesAndGetAsString()
            expect(batch?.items[0].localId).toBe(id)
            expect(batch?.mode).toEqual(mode)
            control.finishTurn()
        }
    })
})

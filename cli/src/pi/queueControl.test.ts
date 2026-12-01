import { describe, expect, it, vi } from 'vitest';
import { PiPromptQueue } from './promptQueue';
import { RuntimeQueueControl } from '@/modules/common/queueRuntimeControl';
import type { QueueControl, QueueMessageSnapshot } from '@hapi/protocol';

function setup() {
    const queue = new PiPromptQueue();
    const control = new RuntimeQueueControl(queue.asRuntimeQueue(), true);
    const commit = (revision: number, pending: QueueMessageSnapshot[], policy: 'held' | 'open' = 'open') => {
        const snapshot = control.snapshot();
        const state: QueueControl = { runtimeId: control.runtimeId, turnId: snapshot.turnId,
            revision, phase: 'synced', policy, action: null, operationId: null };
        return control.sync({ stage: 'commit', control: state, pending, consumedLocalIds: snapshot.consumedLocalIds ?? [] });
    };
    commit(0, []);
    const request = (action: 'stop' | 'resume', revision: number) => ({ action, revision, expectedRevision: revision - 1,
        operationId: `operation-${revision}`, expectedRuntimeId: control.runtimeId, expectedTurnId: control.snapshot().turnId });
    return { queue, control, commit, request };
}

describe('Pi queue preparation and stop fence', () => {
    it('freezes an input still preparing, runs new input separately, and releases old input only on explicit resume', async () => {
        const { queue, control, commit, request } = setup();
        queue.reserve('old', 1, { model: 'original' });
        expect((await control.apply(request('stop', 1), vi.fn())).status).toBe('synced');
        queue.enqueue({ message: 'prepared later', images: [], localId: 'old', outboundSequence: 1 });
        const old = control.snapshot().pending;
        expect(old).toEqual([{ localId: 'old', held: true, mode: { model: 'original' } }]);
        commit(2, old, 'held');
        expect(queue.dequeue()).toBeUndefined();
        queue.enqueue({ message: 'new independent input', images: [], localId: 'new', outboundSequence: 2 });
        expect(queue.dequeue()?.localId).toBe('new');
        control.finishTurn();
        await control.apply(request('resume', 3), vi.fn());
        expect(queue.dequeue()).toBeUndefined();
        commit(4, [{ ...old[0]!, held: false }]);
        expect(queue.dequeue()?.localId).toBe('old');
    });

    it('does not resurrect a cancelled reservation when its async preparation finishes', () => {
        const { queue, commit } = setup();
        queue.reserve('cancelled', 1);
        commit(1, []);
        queue.enqueue({ message: 'late bytes', images: [], localId: 'cancelled', outboundSequence: 1 });
        expect(queue.size).toBe(0);
        expect(queue.dequeue()).toBeUndefined();
    });

    it('waits for actual turn cleanup and does not cancel another turn on a repeated stop', async () => {
        const { queue, control, commit, request } = setup();
        queue.enqueue({ message: 'active', images: [], localId: 'active', outboundSequence: 1 });
        queue.dequeue();
        const stop = request('stop', 1);
        const cancel = vi.fn(async () => {});
        let finished = false;
        const operation = control.apply(stop, cancel).then(result => { finished = true; return result; });
        await Promise.resolve();
        expect(finished).toBe(false);
        control.finishTurn();
        expect((await operation).status).toBe('synced');
        commit(2, [], 'held');
        queue.enqueue({ message: 'next', images: [], localId: 'next', outboundSequence: 2 });
        queue.dequeue();
        await control.apply(stop, cancel);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(control.snapshot().activeLocalIds).toEqual(['next']);
    });
});

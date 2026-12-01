import { describe, expect, it } from 'vitest';
import { MessageQueue2 } from './MessageQueue2';

describe('MessageQueue2 retained requirements', () => {
    it('executes new requirements without consuming older held requirements', async () => {
        const consumed: string[][] = [];
        const queue = new MessageQueue2<string>(mode => mode);
        queue.onBatchConsumed = ids => consumed.push(ids);
        queue.push('old requirement', 'old-model', 'old');
        queue.setDequeuePaused(true);
        queue.holdPending();
        queue.setDequeuePaused(false);
        queue.push('new requirement', 'new-model', 'new');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('new requirement');
        expect(queue.pendingLocalIds()).toEqual(['old']);
        expect(consumed).toEqual([['new']]);
        queue.releaseHeld();
        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({ message: 'old requirement', mode: 'old-model' });
        expect(consumed).toEqual([['new'], ['old']]);
    });

    it('does not dequeue a message when stopped between waking and collecting', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abort = new AbortController();
        const waiting = queue.waitForMessagesAndGetAsString(abort.signal);
        queue.push('must remain pending', 'model', 'pending');
        queue.setDequeuePaused(true);
        queue.holdPending();
        abort.abort();
        expect(await waiting).toBeNull();
        expect(queue.pendingLocalIds()).toEqual(['pending']);
        queue.setDequeuePaused(false);
        queue.releaseHeld();
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('must remain pending');
    });

    it('preserves isolation and FIFO order across held messages and mode changes', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('first', 'a', '1');
        queue.pushIsolated('isolated', 'a', '2');
        queue.push('third', 'b', '3');
        queue.holdPending();
        queue.push('new', 'a', '4');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('new');
        queue.releaseHeld();
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('first');
        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({ message: 'isolated', isolate: true });
        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({ message: 'third', mode: 'b' });
    });

    it('allows cancelling held requirements but cannot reserve them for dispatch', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('cancel me', 'model', 'cancel');
        queue.push('keep me', 'model', 'keep');
        queue.holdPending();
        expect(queue.takeByLocalId('cancel')).toBeNull();
        expect(queue.cancelByLocalId('cancel')).toBe(true);
        expect(queue.pendingLocalIds()).toEqual(['keep']);
    });

    it('wakes a pending read only for available requirements or explicit resume', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('held', 'model', 'held');
        queue.holdPending();
        let settled = false;
        const waiting = queue.waitForMessagesAndGetAsString().then(batch => { settled = true; return batch; });
        await Promise.resolve();
        expect(settled).toBe(false);
        queue.releaseHeld();
        expect((await waiting)?.message).toBe('held');
    });
});

import { describe, expect, it, vi } from 'vitest';
import { freezePiNativeSteers } from './nativeQueue';
import type { PiPreparedPrompt } from './promptQueue';

describe('native Pi queued steer reconciliation', () => {
    const input = (id: string, sequence: number): PiPreparedPrompt => ({ localId: id, outboundSequence: sequence,
        message: 'identical text', images: [], mode: { model: `model-${sequence}` } });

    it('uses dispatch and history identities to retain only the unconsumed duplicate', async () => {
        const pending = [input('first', 1), input('second', 2)];
        const retained: PiPreparedPrompt[] = [];
        await freezePiNativeSteers({
            synchronizeHistory: async () => { pending.shift(); },
            pending: () => pending,
            rpc: async command => command.type === 'get_state' ? { isStreaming: false, pendingMessageCount: 1 }
                : { steering: ['identical text'], followUp: [] },
            retain: entry => retained.push(entry),
        });
        expect(retained).toEqual([input('second', 2)]);
    });

    it('refuses to infer an unknown native identity from text or a different queue size', async () => {
        const rpc = vi.fn(async () => ({ isStreaming: false, pendingMessageCount: 2 }));
        const retain = vi.fn();
        await expect(freezePiNativeSteers({ synchronizeHistory: async () => {}, pending: () => [input('known', 1)], rpc, retain })).rejects.toThrow('dispatch identity');
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(retain).not.toHaveBeenCalled();
    });

    it('does not reconstruct or replay a queue whose native clear acknowledgement is missing', async () => {
        const retain = vi.fn();
        await expect(freezePiNativeSteers({ synchronizeHistory: async () => {}, pending: () => [input('known', 1)],
            rpc: async command => {
                if (command.type === 'get_state') return { isStreaming: false, pendingMessageCount: 1 };
                throw new Error('acknowledgement lost');
            }, retain })).rejects.toThrow('acknowledgement lost');
        expect(retain).not.toHaveBeenCalled();
    });

    it('rejects a still-running native turn and an unmatched native follow-up queue', async () => {
        const retain = vi.fn();
        await expect(freezePiNativeSteers({ synchronizeHistory: async () => {}, pending: () => [],
            rpc: async () => ({ isStreaming: true, pendingMessageCount: 0 }), retain })).rejects.toThrow();
        await expect(freezePiNativeSteers({ synchronizeHistory: async () => {}, pending: () => [input('known', 1)],
            rpc: async command => command.type === 'get_state' ? { isStreaming: false, pendingMessageCount: 1 }
                : { steering: [], followUp: ['identical text'] }, retain })).rejects.toThrow('dispatch log');
        expect(retain).not.toHaveBeenCalled();
    });
});

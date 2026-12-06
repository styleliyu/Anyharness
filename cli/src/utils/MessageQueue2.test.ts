import { describe, it, expect } from 'vitest';
import { MessageQueue2 } from './MessageQueue2';
import { hashObject } from './deterministicJson';

describe('MessageQueue2', () => {
    it('should create a queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        expect(queue.size()).toBe(0);
        expect(queue.isClosed()).toBe(false);
    });

    it('should push and retrieve messages strictly one per turn in FIFO order', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        queue.push('message1', 'local');
        queue.push('message2', 'local');
        queue.push('message3', 'local');
        
        const r1 = await queue.waitForMessagesAndGetAsString();
        expect(r1?.message).toBe('message1');
        expect(r1?.mode).toBe('local');
        expect(queue.size()).toBe(2);

        const r2 = await queue.waitForMessagesAndGetAsString();
        expect(r2?.message).toBe('message2');
        expect(queue.size()).toBe(1);

        const r3 = await queue.waitForMessagesAndGetAsString();
        expect(r3?.message).toBe('message3');
        expect(queue.size()).toBe(0);
    });

    it('should dequeue messages one by one preserving mode per message', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        queue.push('local1', 'local');
        queue.push('local2', 'local');
        queue.push('remote1', 'remote');
        queue.push('remote2', 'remote');
        
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1?.message).toBe('local1');
        expect(result1?.mode).toBe('local');
        expect(queue.size()).toBe(3);

        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2?.message).toBe('local2');
        expect(result2?.mode).toBe('local');
        expect(queue.size()).toBe(2);
        
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3?.message).toBe('remote1');
        expect(result3?.mode).toBe('remote');
        expect(queue.size()).toBe(1);

        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4?.message).toBe('remote2');
        expect(result4?.mode).toBe('remote');
        expect(queue.size()).toBe(0);
    });

    it('should handle complex mode objects', async () => {
        interface Mode {
            type: string;
            context?: string;
        }
        
        const queue = new MessageQueue2<Mode>(
            mode => `${mode.type}-${mode.context || 'default'}`
        );
        
        queue.push('message1', { type: 'local' });
        queue.push('message2', { type: 'local' });
        queue.push('message3', { type: 'local', context: 'test' });
        
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1?.message).toBe('message1');
        expect(result1?.mode).toEqual({ type: 'local' });

        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2?.message).toBe('message2');
        expect(result2?.mode).toEqual({ type: 'local' });
        
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3?.message).toBe('message3');
        expect(result3?.mode).toEqual({ type: 'local', context: 'test' });
    });

    it('should wait for messages when queue is empty', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        
        // Push messages while waiting
        setTimeout(() => {
            queue.push('delayed1', 'local');
            queue.push('delayed2', 'local');
        }, 10);
        
        const result = await waitPromise;
        expect(result).not.toBeNull();
        expect(result?.message).toBe('delayed1');
        expect(result?.mode).toBe('local');

        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2?.message).toBe('delayed2');
    });

    it('should return null when waiting and queue closes', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        
        // Close queue
        setTimeout(() => {
            queue.close();
        }, 10);
        
        const result = await waitPromise;
        expect(result).toBeNull();
    });

    it('should handle abort signal', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString(abortController.signal);
        
        // Abort
        setTimeout(() => {
            abortController.abort();
        }, 10);
        
        const result = await waitPromise;
        expect(result).toBeNull();
    });

    it('should return null immediately if abort signal is already aborted', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Abort before calling
        abortController.abort();
        
        const result = await queue.waitForMessagesAndGetAsString(abortController.signal);
        expect(result).toBeNull();
    });

    it('should handle abort signal with existing messages', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Add messages
        queue.push('message1', 'local');
        
        // Should return messages even with abort signal
        const result = await queue.waitForMessagesAndGetAsString(abortController.signal);
        expect(result).not.toBeNull();
        expect(result?.message).toBe('message1');
    });

    it('should throw when pushing to closed queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.close();
        
        expect(() => queue.push('message', 'local')).toThrow('Cannot push to closed queue');
    });

    it('should handle multiple waiting and pushing cycles', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // First cycle
        queue.push('cycle1', 'mode1');
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1?.message).toBe('cycle1');
        expect(result1?.mode).toBe('mode1');
        
        // Second cycle with waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        queue.push('cycle2', 'mode2');
        const result2 = await waitPromise;
        expect(result2?.message).toBe('cycle2');
        expect(result2?.mode).toBe('mode2');
        
        // Third cycle (strict 1 message per turn)
        queue.push('cycle3-1', 'mode3');
        queue.push('cycle3-2', 'mode3');
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3?.message).toBe('cycle3-1');
        expect(result3?.mode).toBe('mode3');
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4?.message).toBe('cycle3-2');
        expect(result4?.mode).toBe('mode3');
    });

    it('should preserve enhanced mode hashing per individual message', async () => {
        
        interface EnhancedMode {
            permissionMode: string;
            model?: string;
            fallbackModel?: string;
            customSystemPrompt?: string;
            appendSystemPrompt?: string;
            allowedTools?: string[];
            disallowedTools?: string[];
        }
        
        const queue = new MessageQueue2<EnhancedMode>(mode => hashObject(mode));
        
        // Push messages with different enhanced mode combinations
        queue.push('message1', { permissionMode: 'default', model: 'sonnet' });
        queue.push('message2', { permissionMode: 'default', model: 'sonnet' }); // Same as message1, still separate turn
        queue.push('message3', { permissionMode: 'default', model: 'haiku' }); // Different model
        queue.push('message4', { permissionMode: 'default', fallbackModel: 'opus' }); // Different fallback model
        queue.push('message5', { permissionMode: 'default', customSystemPrompt: 'You are a helpful assistant' }); // Different system prompt
        queue.push('message6', { permissionMode: 'default', appendSystemPrompt: 'Be concise' }); // Different append prompt
        queue.push('message7', { permissionMode: 'default', allowedTools: ['Read', 'Write'] }); // Different allowed tools
        queue.push('message8', { permissionMode: 'default', disallowedTools: ['Bash'] }); // Different disallowed tools
        
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1?.message).toBe('message1');
        expect(result1?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        expect(queue.size()).toBe(7);

        const result1b = await queue.waitForMessagesAndGetAsString();
        expect(result1b?.message).toBe('message2');
        expect(result1b?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        expect(queue.size()).toBe(6);
        
        // Second batch - same permission mode, different model
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message3');
        expect(result2?.mode).toEqual({ permissionMode: 'default', model: 'haiku' });
        expect(queue.size()).toBe(5); // remaining messages
        
        // Third batch - same permission mode, fallback model
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3).not.toBeNull();
        expect(result3?.message).toBe('message4');
        expect(result3?.mode).toEqual({ permissionMode: 'default', fallbackModel: 'opus' });
        expect(queue.size()).toBe(4); // remaining messages
        
        // Fourth batch - same permission mode, custom system prompt
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4).not.toBeNull();
        expect(result4?.message).toBe('message5');
        expect(result4?.mode).toEqual({ permissionMode: 'default', customSystemPrompt: 'You are a helpful assistant' });
        expect(queue.size()).toBe(3); // remaining messages
        
        // Fifth batch - same permission mode, append system prompt
        const result5 = await queue.waitForMessagesAndGetAsString();
        expect(result5).not.toBeNull();
        expect(result5?.message).toBe('message6');
        expect(result5?.mode).toEqual({ permissionMode: 'default', appendSystemPrompt: 'Be concise' });
        expect(queue.size()).toBe(2); // remaining messages
        
        // Sixth batch - same permission mode, allowed tools
        const result6 = await queue.waitForMessagesAndGetAsString();
        expect(result6).not.toBeNull();
        expect(result6?.message).toBe('message7');
        expect(result6?.mode).toEqual({ permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        expect(queue.size()).toBe(1); // one message left
        
        // Seventh batch - same permission mode, disallowed tools
        const result7 = await queue.waitForMessagesAndGetAsString();
        expect(result7).not.toBeNull();
        expect(result7?.message).toBe('message8');
        expect(result7?.mode).toEqual({ permissionMode: 'default', disallowedTools: ['Bash'] });
        expect(queue.size()).toBe(0);
    });

    it('should handle null reset values properly', async () => {
        
        interface EnhancedMode {
            permissionMode: string;
            model?: string;
            customSystemPrompt?: string;
            allowedTools?: string[];
            disallowedTools?: string[];
        }
        
        const queue = new MessageQueue2<EnhancedMode>(mode => hashObject(mode));
        
        // Push messages with null reset behavior
        queue.push('message1', { permissionMode: 'default', model: 'sonnet' });
        queue.push('message2', { permissionMode: 'default', model: undefined }); // Reset
        queue.push('message3', { permissionMode: 'default', customSystemPrompt: 'You are helpful' });
        queue.push('message4', { permissionMode: 'default', customSystemPrompt: undefined }); // Reset
        queue.push('message5', { permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        queue.push('message6', { permissionMode: 'default', allowedTools: undefined }); // Reset
        queue.push('message7', { permissionMode: 'default', disallowedTools: ['Bash'] });
        queue.push('message8', { permissionMode: 'default', disallowedTools: undefined }); // Reset
        
        // First batch - model set
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1');
        expect(result1?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        
        // Second batch - model reset (undefined)
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message2');
        expect(result2?.mode).toEqual({ permissionMode: 'default' }); // No model field
        
        // Third batch - custom system prompt set
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3).not.toBeNull();
        expect(result3?.message).toBe('message3');
        expect(result3?.mode).toEqual({ permissionMode: 'default', customSystemPrompt: 'You are helpful' });
        
        // Fourth batch - custom system prompt reset (undefined)
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4).not.toBeNull();
        expect(result4?.message).toBe('message4');
        expect(result4?.mode).toEqual({ permissionMode: 'default' }); // No customSystemPrompt field
        
        // Fifth batch - allowed tools set
        const result5 = await queue.waitForMessagesAndGetAsString();
        expect(result5).not.toBeNull();
        expect(result5?.message).toBe('message5');
        expect(result5?.mode).toEqual({ permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        
        // Sixth batch - allowed tools reset (undefined)
        const result6 = await queue.waitForMessagesAndGetAsString();
        expect(result6).not.toBeNull();
        expect(result6?.message).toBe('message6');
        expect(result6?.mode).toEqual({ permissionMode: 'default' }); // No allowedTools field
        
        // Seventh batch - disallowed tools set
        const result7 = await queue.waitForMessagesAndGetAsString();
        expect(result7).not.toBeNull();
        expect(result7?.message).toBe('message7');
        expect(result7?.mode).toEqual({ permissionMode: 'default', disallowedTools: ['Bash'] });
        
        // Eighth batch - disallowed tools reset (undefined)
        const result8 = await queue.waitForMessagesAndGetAsString();
        expect(result8).not.toBeNull();
        expect(result8?.message).toBe('message8');
        expect(result8?.mode).toEqual({ permissionMode: 'default' }); // No disallowedTools field
        
        expect(queue.size()).toBe(0);
    });

    it('should notify waiter immediately when message is pushed', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        let resolved = false;
        const waitPromise = queue.waitForMessagesAndGetAsString().then(result => {
            resolved = true;
            return result;
        });
        
        // Should not be resolved yet
        expect(resolved).toBe(false);
        
        // Push message
        queue.push('immediate', 'local');
        
        // Give a tiny bit of time for promise to resolve
        await new Promise(resolve => setTimeout(resolve, 0));
        
        expect(resolved).toBe(true);
        const result = await waitPromise;
        expect(result?.message).toBe('immediate');
    });

    it('should dequeue messages pushed with pushImmediate one per turn in FIFO order', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        queue.pushImmediate('immediate', { type: 'A' });
        queue.push('message3', { type: 'A' });
        queue.push('message4', { type: 'A' });
        
        const collected: string[] = [];
        while (queue.size() > 0) {
            const item = await queue.waitForMessagesAndGetAsString();
            expect(item?.mode.type).toBe('A');
            collected.push(item!.message);
        }
        expect(collected).toEqual(['message1', 'message2', 'immediate', 'message3', 'message4']);
    });

    it('should preserve pending messages when pushIsolated is used', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);

        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });

        queue.pushIsolated('isolated', { type: 'A' });

        queue.push('message3', { type: 'A' });

        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('message1');
        expect(batch1?.isolate).toBe(false);

        const batch1b = await queue.waitForMessagesAndGetAsString();
        expect(batch1b?.message).toBe('message2');
        expect(batch1b?.isolate).toBe(false);

        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('isolated');
        expect(batch2?.isolate).toBe(true);

        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('message3');
    });

    it('should isolate messages pushed with pushIsolateAndClear', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        queue.pushIsolateAndClear('isolated', { type: 'A' });
        queue.push('message3', { type: 'A' });
        queue.push('message4', { type: 'A' });
        
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('isolated');
        expect(batch1?.mode.type).toBe('A');
        
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('message3');
        expect(batch2?.mode.type).toBe('A');

        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('message4');
        expect(batch3?.mode.type).toBe('A');
    });

    it('should preserve isolate flag on isolated message', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        queue.queue.push({
            message: 'isolated',
            mode: { type: 'A' },
            modeHash: 'A',
            isolate: true
        });
        queue.push('message3', { type: 'A' });
        
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('message1');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('message2');
        const iso = await queue.waitForMessagesAndGetAsString();
        expect(iso?.message).toBe('isolated');
        expect(iso?.isolate).toBe(true);
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('message3');
    });

    it('should call onBatchConsumed with collected localIds one turn at a time', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const received: string[][] = [];
        queue.onBatchConsumed = (localIds) => { received.push(localIds); };

        queue.push('message1', 'local', 'id1');
        queue.push('message2', 'local', 'id2');

        await queue.waitForMessagesAndGetAsString();
        expect(received).toEqual([['id1']]);

        await queue.waitForMessagesAndGetAsString();
        expect(received).toEqual([['id1'], ['id2']]);

        // Push more with a different mode and consume again
        queue.push('message3', 'remote', 'id3');
        await queue.waitForMessagesAndGetAsString();
        expect(received).toEqual([['id1'], ['id2'], ['id3']]);
    });

    it('should report localIds batch-by-batch when modes differ', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const received: string[][] = [];
        queue.onBatchConsumed = (localIds) => { received.push(localIds); };

        // Two messages land in different batches because their mode hashes differ.
        queue.push('first', 'A', 'id1');
        queue.push('second', 'B', 'id2');

        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('first');
        expect(received).toEqual([['id1']]);
        // Second message still waiting in the queue.
        expect(queue.size()).toBe(1);

        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('second');
        expect(received).toEqual([['id1'], ['id2']]);
        expect(queue.size()).toBe(0);
    });

    it('should skip onBatchConsumed when batch has no localIds', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        let called = false;
        queue.onBatchConsumed = () => { called = true; };

        // Push without localIds (e.g., internal commands that do not need UI ack)
        queue.push('internal', 'local');
        await queue.waitForMessagesAndGetAsString();
        expect(called).toBe(false);
    });

    it('should not call onBatchConsumed when collectBatch returns null', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        let consumedCount = 0;
        queue.onBatchConsumed = () => { consumedCount++; };

        // Close queue while waiting — should return null
        const waitPromise = queue.waitForMessagesAndGetAsString();
        queue.close();
        const result = await waitPromise;

        expect(result).toBeNull();
        expect(consumedCount).toBe(0);
    });

    describe('cancelByLocalId', () => {
        it('should remove the message with matching localId and return true', () => {
            const queue = new MessageQueue2<string>(mode => mode);
            queue.push('msg1', 'local', 'id-abc');
            queue.push('msg2', 'local', 'id-def');

            const removed = queue.cancelByLocalId('id-abc');
            expect(removed).toBe(true);
            expect(queue.size()).toBe(1);
            expect(queue.queue[0].localId).toBe('id-def');
        });

        it('should return false when localId is not found', () => {
            const queue = new MessageQueue2<string>(mode => mode);
            queue.push('msg1', 'local', 'id-abc');

            const removed = queue.cancelByLocalId('id-nonexistent');
            expect(removed).toBe(false);
            expect(queue.size()).toBe(1);
        });

        it('should return false when queue is empty', () => {
            const queue = new MessageQueue2<string>(mode => mode);
            const removed = queue.cancelByLocalId('id-abc');
            expect(removed).toBe(false);
        });

        it('should not remove a message without localId even if localId param matches empty string', () => {
            const queue = new MessageQueue2<string>(mode => mode);
            queue.push('msg-no-localid', 'local'); // no localId

            const removed = queue.cancelByLocalId('');
            expect(removed).toBe(false);
            expect(queue.size()).toBe(1);
        });

        it('should only remove the first matching localId when duplicates exist', () => {
            const queue = new MessageQueue2<string>(mode => mode);
            queue.push('msg1', 'local', 'id-dup');
            queue.push('msg2', 'local', 'id-dup');

            const removed = queue.cancelByLocalId('id-dup');
            expect(removed).toBe(true);
            expect(queue.size()).toBe(1);
            // msg2 still remains
            expect(queue.queue[0].message).toBe('msg2');
        });

        it('should not affect messages without localId when cancelling by id', () => {
            const queue = new MessageQueue2<string>(mode => mode);
            queue.push('msg-no-id', 'local');
            queue.push('msg-with-id', 'local', 'target-id');
            queue.push('msg-no-id-2', 'local');

            const removed = queue.cancelByLocalId('target-id');
            expect(removed).toBe(true);
            expect(queue.size()).toBe(2);
            expect(queue.queue[0].message).toBe('msg-no-id');
            expect(queue.queue[1].message).toBe('msg-no-id-2');
        });
    });

    it('restores a reserved item relative to surviving neighbors', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'A', 'a');
        queue.push('b', 'B', 'b');
        queue.push('c', 'B', 'c');

        const reservation = queue.takeByLocalId('b');
        expect(reservation).not.toBeNull();
        expect(queue.cancelByLocalId('a')).toBe(true);
        expect(queue.restoreReservation(reservation!)).toBe(true);
        expect(queue.queue.map((item) => item.localId)).toEqual(['b', 'c']);
    });

    it('restores multiple reservations in FIFO order regardless of completion order', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'A', 'a');
        queue.push('b', 'A', 'b');
        queue.push('c', 'A', 'c');
        queue.push('d', 'A', 'd');
        const b = queue.takeByLocalId('b');
        const c = queue.takeByLocalId('c');
        expect(b).not.toBeNull();
        expect(c).not.toBeNull();
        expect(queue.restoreReservation(c!)).toBe(true);
        expect(queue.restoreReservation(b!)).toBe(true);
        expect(queue.queue.map((item) => item.localId)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('retries an indeterminate reservation without automatic replay', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('b', 'B', 'b');
        const reservation = queue.takeByLocalId('b');
        expect(reservation).not.toBeNull();
        expect(queue.beginReservationDispatch(reservation!)).toBe(true);
        expect(queue.markReservationIndeterminate(reservation!)).toBe(true);
        expect(queue.size()).toBe(0);
        const retry = queue.takeByLocalId('b');
        expect(retry).not.toBeNull();
        expect(retry).not.toBe(reservation);
        expect(queue.beginReservationDispatch(retry!)).toBe(true);
        expect(queue.commitReservation(reservation!)).toBe(false);
        expect(queue.markReservationIndeterminate(reservation!)).toBe(false);
        expect(queue.cancelByLocalId('b')).toBe('in-flight');
        expect(queue.restoreReservation(retry!)).toBe(true);
        const nextRetry = queue.takeByLocalId('b');
        expect(nextRetry).not.toBeNull();
        expect(nextRetry).not.toBe(retry);
        expect(queue.commitReservation(retry!)).toBe(false);
    });

    it('allows a positive reconciliation after a queue reset', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('steer', 'B', 'steer');
        const reservation = queue.takeByLocalId('steer');
        expect(reservation).not.toBeNull();
        expect(queue.beginReservationDispatch(reservation!)).toBe(true);
        expect(queue.markReservationIndeterminate(reservation!)).toBe(true);
        queue.reset();
        expect(queue.commitReservation(reservation!)).toBe(true);
    });

    it('preserves a dispatched reservation across an abort reset', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('b', 'B', 'b');
        const reservation = queue.takeByLocalId('b');
        expect(reservation).not.toBeNull();
        expect(queue.beginReservationDispatch(reservation!)).toBe(true);
        queue.reset({ preserveDispatchingReservations: true });
        expect(queue.cancelByLocalId('b')).toBe('in-flight');
        expect(queue.markReservationIndeterminate(reservation!)).toBe(true);
        expect(queue.commitReservation(reservation!)).toBe(true);
    });

    it('releases an indeterminate reservation on explicit cancel', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('old', 'B', 'b');
        const reservation = queue.takeByLocalId('b');
        expect(reservation).not.toBeNull();
        expect(queue.beginReservationDispatch(reservation!)).toBe(true);
        expect(queue.markReservationIndeterminate(reservation!)).toBe(true);
        expect(queue.cancelByLocalId('b')).toBe(true);
        queue.push('replacement', 'B', 'b');
        expect(queue.takeByLocalId('b')?.item.message).toBe('replacement');
    });

    it('does not restore an indeterminate reservation after clear', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('b', 'B', 'b');
        const reservation = queue.takeByLocalId('b');
        expect(reservation).not.toBeNull();
        expect(queue.beginReservationDispatch(reservation!)).toBe(true);
        expect(queue.markReservationIndeterminate(reservation!)).toBe(true);
        queue.pushIsolateAndClear('clear', 'B');
        expect(queue.restoreReservation(reservation!)).toBe(false);
        expect(queue.queue.map((item) => item.message)).toEqual(['clear']);
    });

    it('should differentiate between pushImmediate and pushIsolateAndClear behavior', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Test pushImmediate behavior - does NOT clear queue, dequeues one per turn
        queue.push('before1', { type: 'A' });
        queue.push('before2', { type: 'A' });
        queue.pushImmediate('immediate', { type: 'A' });
        queue.push('after', { type: 'A' });
        
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('before1');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('before2');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('immediate');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('after');
        
        // Test pushIsolateAndClear behavior - DOES clear queue and isolate
        queue.push('will-be-cleared1', { type: 'B' });
        queue.push('will-be-cleared2', { type: 'B' });
        queue.pushIsolateAndClear('isolated', { type: 'B' });
        queue.push('after-isolated', { type: 'B' });
        
        // First batch should only be the isolated message
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('isolated');
        expect(batch2?.mode.type).toBe('B');
        
        // Second batch should be the message added after
        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('after-isolated');
        expect(batch3?.mode.type).toBe('B');
    });
});

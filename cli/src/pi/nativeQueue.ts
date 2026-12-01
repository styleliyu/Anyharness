import { z } from 'zod';
import type { PiPreparedPrompt } from './promptQueue';

const NativeQueueState = z.object({ isStreaming: z.literal(false), pendingMessageCount: z.number().int().nonnegative() });
const ClearedQueue = z.object({ steering: z.array(z.string()), followUp: z.array(z.string()) });

/** Called after native abort/idle, with dispatch fenced and the runtime lease held. */
export async function freezePiNativeSteers(options: {
    rpc: (command: Record<string, unknown>) => Promise<unknown>;
    synchronizeHistory: () => Promise<void>;
    pending: () => readonly PiPreparedPrompt[];
    retain: (entry: PiPreparedPrompt) => void;
}): Promise<void> {
    await options.synchronizeHistory();
    const state = NativeQueueState.parse(await options.rpc({ type: 'get_state' }));
    const pending = options.pending();
    // Only our dispatch log can introduce native inputs into a managed process.
    // History entry identities retire consumed dispatches; text never does.
    if (state.pendingMessageCount !== pending.length) throw new Error('Native Pi queue contains inputs without a confirmed dispatch identity');
    if (pending.length === 0) return;
    const cleared = ClearedQueue.parse(await options.rpc({ type: 'clear_queue' }));
    if (cleared.followUp.length !== 0 || cleared.steering.length !== pending.length) {
        throw new Error('Native Pi queue clear did not match the fenced dispatch log');
    }
    for (const entry of pending) options.retain(entry);
}

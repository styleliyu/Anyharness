import type { PiImageContent } from './types';
import type { PiSpecialCommand } from './specialCommands';
import type { QueueModeSnapshot } from '@hapi/protocol';
import type { RuntimeQueue } from '@/modules/common/queueRuntimeControl';

type QueueState = { held?: boolean; mode?: QueueModeSnapshot; modeHash?: string };

export type PiPreparedPrompt = QueueState & {
    message: string;
    images: PiImageContent[];
    /** Monotonic arrival reservation assigned before asynchronous preparation. */
    outboundSequence: number;
    localId?: string;
};

/**
 * A Pi built-in slash command queued through the same FIFO as prompts so
 * dispatch order matches message arrival order (a /compact typed after a
 * prompt never jumps the queue).
 */
export type PiSpecialQueued = {
    kind: 'special';
    command: PiSpecialCommand;
    outboundSequence: number;
    localId?: string;
};

export type PiPromptQueueEntry = (PiPreparedPrompt | PiSpecialQueued) & QueueState;
type Reservation = { kind: 'preparing' | 'native-steer'; localId?: string; outboundSequence: number } & QueueState;

export function isPiSpecialQueued(entry: PiPromptQueueEntry): entry is PiSpecialQueued {
    return 'kind' in entry && entry.kind === 'special';
}

/**
 * Small cancellable FIFO: HAPI owns queueing, Pi receives only real turns.
 *
 * A native steer can asynchronously degrade to a prompt after a later ordinary
 * prompt was prepared. Arrival reservations preserve original message order at
 * that boundary instead of using completion order.
 */
export class PiPromptQueue {
    private readonly entries: Array<PiPromptQueueEntry | Reservation> = [];
    private readonly retired = new Set<number>();
    private paused = false;
    onPauseChange?: (paused: boolean) => void;
    private onDequeued: ((localIds: string[]) => void) | null = null;

    reserve(localId: string | undefined, outboundSequence: number, mode?: QueueModeSnapshot, held?: boolean): void {
        this.insert({ kind: 'preparing', localId, outboundSequence, mode, held });
    }

    reserveNative(entry: PiPreparedPrompt): void {
        this.insert({ kind: 'native-steer', localId: entry.localId, outboundSequence: entry.outboundSequence, mode: entry.mode });
    }

    removeNative(localId: string, consumed: boolean): void {
        const index = this.entries.findIndex(entry => entry.localId === localId && 'kind' in entry && entry.kind === 'native-steer');
        if (index === -1) return;
        if (consumed) this.retired.add(this.entries[index]!.outboundSequence);
        this.entries.splice(index, 1);
    }

    asRuntimeQueue(): RuntimeQueue {
        const owner = this;
        return {
            get queue() { return owner.entries.map(entry => ({
                localId: entry.localId,
                get mode() { return entry.mode ?? {}; }, set mode(value) { entry.mode = value; },
                get modeHash() { return entry.modeHash ?? ''; }, set modeHash(value) { entry.modeHash = value; },
                get held() { return entry.held; }, set held(value) { entry.held = value; },
            })); },
            get onBatchDequeued() { return owner.onDequeued; }, set onBatchDequeued(value) { owner.onDequeued = value; },
            setDequeuePaused(value) { owner.paused = value; owner.onPauseChange?.(value); },
            holdPending() { for (const entry of owner.entries) entry.held = true; },
            releaseHeld() { for (const entry of owner.entries) delete entry.held; },
            modeHasher: mode => JSON.stringify(mode),
            removeItemsMatching(predicate) {
                let removed = 0;
                const views = this.queue;
                for (let index = owner.entries.length - 1; index >= 0; index--) {
                    if (!predicate(views[index]!)) continue;
                    owner.retired.add(owner.entries[index]!.outboundSequence);
                    owner.entries.splice(index, 1); removed++;
                }
                return removed;
            },
        };
    }

    private insert(entry: PiPromptQueueEntry | Reservation): void {
        const index = this.entries.findIndex(item => item.outboundSequence > entry.outboundSequence);
        if (index === -1) this.entries.push(entry);
        else this.entries.splice(index, 0, entry);
    }

    enqueue(entry: PiPromptQueueEntry): void {
        if (this.retired.has(entry.outboundSequence)) return;
        const index = this.entries.findIndex(item => item.outboundSequence === entry.outboundSequence);
        if (index !== -1) {
            const reserved = this.entries[index]!;
            this.entries[index] = { ...entry, mode: reserved.mode ?? entry.mode, held: reserved.held ?? entry.held };
        } else this.insert(entry);
    }

    dequeue(): PiPromptQueueEntry | undefined {
        const next = this.peek();
        if (!next) return undefined;
        this.entries.splice(this.entries.indexOf(next), 1);
        this.onDequeued?.(next.localId ? [next.localId] : []);
        return next;
    }

    peek(): PiPromptQueueEntry | undefined {
        if (this.paused) return undefined;
        const next = this.entries.find(entry => !entry.held);
        return next && !('kind' in next && next.kind !== 'special') ? next : undefined;
    }

    cancelByLocalId(localId: string): boolean {
        if (!localId) return false;
        const index = this.entries.findIndex((entry) => entry.localId === localId);
        if (index === -1) return false;
        const queued = this.entries[index]!;
        if ('kind' in queued && queued.kind === 'native-steer') return false;
        this.retired.add(this.entries[index]!.outboundSequence);
        this.entries.splice(index, 1);
        return true;
    }

    /**
     * Remove and return a queued entry by localId — used to promote a message
     * into the active turn (explicit steer). Returns undefined when the entry
     * is absent (already dispatched, cancelled, or still preparing).
     */
    removeByLocalId(localId: string): PiPromptQueueEntry | undefined {
        if (!localId) return undefined;
        const index = this.entries.findIndex((entry) => entry.localId === localId);
        if (index === -1) return undefined;
        const entry = this.entries[index]!;
        if (entry.held || ('kind' in entry && entry.kind !== 'special') || this.paused) return undefined;
        this.entries.splice(index, 1);
        return entry;
    }

    get size(): number {
        return this.entries.length;
    }
}

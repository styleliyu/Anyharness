import { randomUUID } from 'node:crypto'
import {
    QueueControlRpcRequestSchema,
    QueueSyncRequestSchema,
    type QueueControlRpcRequest,
    type QueueControlRpcResponse,
    type QueueModeSnapshot,
    type QueueRuntimeSnapshot
} from '@hapi/protocol'
export interface RuntimeQueueItem {
    localId?: string
    mode: QueueModeSnapshot
    modeHash: string
    held?: boolean
}
export interface RuntimeQueue {
    readonly queue: RuntimeQueueItem[]
    onBatchDequeued: ((localIds: string[]) => void) | null
    setDequeuePaused(paused: boolean): void
    holdPending(): void
    releaseHeld(): void
    removeItemsMatching(predicate: (item: RuntimeQueueItem) => boolean): number
    modeHasher(mode: QueueModeSnapshot): string
}

/** Owns the synchronous boundary between collecting a batch and stopping it. */
export class RuntimeQueueControl {
    readonly runtimeId: string
    private turn: { id: string; localIds: string[]; cancelled: boolean; done: Promise<void>; finish: () => void } | null = null
    private revision = -1
    private latest: { key: string; operationId: string; result: Promise<QueueControlRpcResponse> } | null = null
    private unsettled = false
    private readonly consumed = new Set<string>()
    private contextReset = false
    private cancelSettled = true
    private operation: QueueRuntimeSnapshot['operation']

    constructor(private readonly queue: RuntimeQueue, private readonly managed = false, private readonly options: { runtimeId?: string; stopTimeoutMs?: number; cancelWhenIdle?: boolean } = {}) {
        this.runtimeId = options.runtimeId ?? randomUUID()
        if (managed) this.pause()
        queue.onBatchDequeued = localIds => {
            for (const id of localIds) this.consumed.add(id)
            let finish!: () => void
            const done = new Promise<void>(resolve => { finish = resolve })
            this.turn = { id: randomUUID(), localIds, cancelled: false, done, finish }
        }
    }

    snapshot(): QueueRuntimeSnapshot {
        if (this.managed && this.operation?.action === 'stop' && this.operation.status === 'failed'
            && !this.turn && this.cancelSettled && !this.contextReset) {
            this.operation.status = 'synced'
            this.unsettled = false
        }
        return {
            runtimeId: this.runtimeId,
            turnId: this.turn?.id ?? null,
            activeLocalIds: [...(this.turn?.localIds ?? [])],
            ...(this.managed ? { consumedLocalIds: [...this.consumed] } : {}),
            ...(this.contextReset ? { contextReset: true as const } : {}),
            ...(this.operation ? { operation: { ...this.operation } } : {}),
            pending: this.queue.queue.flatMap(item => item.localId ? [{
                localId: item.localId,
                mode: { ...item.mode },
                held: item.held === true
            }] : [])
        }
    }

    pause(): void { this.queue.setDequeuePaused(true) }

    recordConsumed(localIds: string[]): void {
        for (const id of localIds) {
            this.consumed.add(id)
            if (this.turn && !this.turn.localIds.includes(id)) this.turn.localIds.push(id)
        }
    }

    markContextReset(): void { this.contextReset = true; if (this.managed) this.pause() }

    sync(input: unknown): QueueRuntimeSnapshot {
        const request = QueueSyncRequestSchema.parse(input)
        if (request.stage === 'observe') {
            if (request.runtimeId !== this.runtimeId) throw new Error('Queue runtime changed')
            for (const id of request.consumedLocalIds) this.consumed.delete(id)
            return this.snapshot()
        }
        this.pause()
        if (request.stage === 'prepare') return this.snapshot()
        const { control } = request
        if (control.runtimeId !== this.runtimeId || control.revision < this.revision
            || control.phase !== 'synced' || this.unsettled) throw new Error('Stale or unsettled queue commit')
        const pending = new Map(request.pending.map(item => [item.localId, item]))
        // Canonical Hub rows arbitrate offline cancellation and uncertain delivery.
        this.queue.removeItemsMatching(item => Boolean(item.localId && !pending.has(item.localId)))
        for (const item of this.queue.queue) {
            const saved = item.localId ? pending.get(item.localId) : undefined
            if (!saved) continue
            item.mode = { ...saved.mode }
            item.modeHash = this.queue.modeHasher(item.mode)
            // Queue adapters can expose setters backed by preparation entries.
            // Deleting an accessor would leave the underlying input frozen.
            item.held = saved.held ? true : undefined
        }
        for (const id of request.consumedLocalIds) this.consumed.delete(id)
        this.revision = control.revision
        this.contextReset = false
        this.queue.setDequeuePaused(false)
        return this.snapshot()
    }

    isTurnCancelled(): boolean { return this.turn?.cancelled === true }

    finishTurn(): void {
        const turn = this.turn
        this.turn = null
        turn?.finish()
    }

    apply(input: unknown, cancel: () => Promise<void>): Promise<QueueControlRpcResponse> {
        const request = QueueControlRpcRequestSchema.parse(input)
        const key = JSON.stringify(request)
        if (this.latest?.key === key) return this.latest.result
        if (this.managed) {
            this.pause()
            if (request.action === 'stop') this.queue.holdPending()
        }
        if (this.unsettled || this.latest?.operationId === request.operationId || request.revision <= this.revision
            || request.revision !== request.expectedRevision + 1
            || request.expectedRuntimeId !== this.runtimeId
            || request.expectedTurnId !== (this.turn?.id ?? null)) {
            return Promise.resolve(this.response(request, 'stale'))
        }
        // Set the fence before the first await, including when the queue waiter
        // has resolved but has not yet collected its next batch.
        this.revision = request.revision
        const result = this.perform(request, cancel)
        this.latest = { key, operationId: request.operationId, result }
        return result
    }

    private async perform(request: QueueControlRpcRequest, cancel: () => Promise<void>): Promise<QueueControlRpcResponse> {
        if (this.managed) this.pause()
        try {
            if (request.action === 'stop') {
                await this.stop(cancel)
            } else {
                if (!this.managed) this.queue.releaseHeld()
            }
            this.operation = { operationId: request.operationId, revision: request.revision, action: request.action, status: 'synced' }
            return this.response(request, 'synced')
        } catch (error) {
            this.operation = { operationId: request.operationId, revision: request.revision, action: request.action, status: 'failed' }
            return { ...this.response(request, 'failed'), error: error instanceof Error ? error.message : String(error) }
        }
    }

    /** Also used by the existing abort entry point; never resets pending input. */
    async stop(cancel: () => Promise<void>): Promise<void> {
        if (this.unsettled) throw new Error('Queue control is unsettled; reconcile before retrying')
        this.unsettled = true
        this.queue.setDequeuePaused(true)
        this.queue.holdPending()
        const turn = this.turn
        if (turn) turn.cancelled = true
        this.cancelSettled = !turn
        let timeout: ReturnType<typeof setTimeout> | undefined
        try {
            await Promise.race([
                (async () => {
                    if (turn || this.options.cancelWhenIdle) {
                        try { await cancel() } finally { this.cancelSettled = true }
                    }
                    await turn?.done
                })(),
                new Promise<never>((_, reject) => {
                    timeout = setTimeout(() => reject(new Error('Queue stop outcome is unknown')), this.options.stopTimeoutMs ?? 10_000)
                })
            ])
            // Deliveries already in transit when stop began also predate the
            // confirmed stop. Hub rejects new submissions while it is unsettled.
            this.queue.holdPending()
            this.unsettled = false
            if (!this.managed) this.queue.setDequeuePaused(false)
        } finally {
            if (timeout) clearTimeout(timeout)
            // Failure deliberately leaves the dequeue fence closed.
        }
    }

    private response(request: QueueControlRpcRequest, status: QueueControlRpcResponse['status']): QueueControlRpcResponse {
        return { operationId: request.operationId, revision: request.revision, status, snapshot: this.snapshot() }
    }
}

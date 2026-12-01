import type { QueueControl, QueueControlRequest, QueueRuntimeSnapshot, QueueMessageSnapshot } from '@hapi/protocol'
import type { Store, StoredSession } from '../store'
import type { RpcGateway } from './rpcGateway'
import type { MessageService } from './messageService'

export function hasControlledQueue(session: StoredSession | null): boolean {
    const metadata = session?.metadata as { flavor?: string; capabilities?: { queueControl?: boolean } } | null
    return Boolean(session?.queueControl || ((metadata?.flavor === 'dsh' || metadata?.flavor === 'pi') && metadata.capabilities?.queueControl))
}

export class QueueControlError extends Error {
    constructor(readonly code: string, readonly queueControl?: QueueControl) { super(code) }
}

/** Serializes Hub intents, runtime fences and durable acknowledgements per session. */
export class QueueControlService {
    private readonly running = new Map<string, Promise<QueueControl | undefined>>()
    private readonly ready = new Map<string, string>()
    private readonly consumedAcknowledgements = new Map<string, string[]>()

    constructor(
        private readonly store: Store,
        private readonly rpc: RpcGateway,
        private readonly messages: MessageService,
        private readonly refresh: (sessionId: string) => void
    ) {}

    private connection(sessionId: string): string | undefined {
        const session = this.store.sessions.getSession(sessionId)
        return session ? this.rpc.queueConnection(sessionId, session.namespace) : undefined
    }

    isReady(sessionId: string): boolean {
        const connection = this.connection(sessionId)
        return Boolean(connection && this.ready.get(sessionId) === connection)
    }

    deliveryTarget(sessionId: string): string | undefined { return this.connection(sessionId) }

    /** Task-level stop first pauses every registered queue, before cancelling any turn. */
    async fenceForTask(sessionId: string, namespace: string): Promise<QueueControl> {
        const session = this.store.sessions.getSessionByNamespace(sessionId, namespace)
        if (!session || !hasControlledQueue(session)) throw new QueueControlError('queue_control_unsupported')
        const inProgress = this.running.get(sessionId)
        if (inProgress) await inProgress
        return (await this.run(sessionId, async () => {
            const connection = this.connection(sessionId)
            const state = this.current(sessionId)
            if (!state || state.phase !== 'synced' || !connection) throw new QueueControlError('control_unsettled', state)
            const snapshot = await this.rpc.syncQueue(sessionId, { stage: 'prepare' }, namespace)
            this.checkConnection(sessionId, connection)
            if (snapshot.runtimeId !== state.runtimeId || snapshot.contextReset) throw new QueueControlError('binding_changed', state)
            this.saveSnapshot(sessionId, snapshot)
            this.ready.set(sessionId, connection)
            const prepared = this.write(sessionId, { ...state, turnId: snapshot.turnId })
            this.refresh(sessionId)
            return prepared
        }))!
    }

    reconcile(sessionId: string): Promise<QueueControl | undefined> {
        const session = this.store.sessions.getSession(sessionId)
        const task = session ? this.store.harness.taskForSession(session.namespace, sessionId) : null
        // Background consumption/reconnect reconciliation must not reopen an
        // otherwise open queue between the task's prepare and cancel phases.
        const bound = task ? this.store.harness.members(session!.namespace, task.taskId).find(member => member.sessionId === sessionId) : null
        if (task?.control?.phase !== undefined && task.control.phase !== 'synced' && session?.queueControl?.phase === 'synced'
            && (!bound?.runtimeId || session.queueControl.runtimeId === bound.runtimeId)) {
            return this.running.get(sessionId) ?? Promise.resolve(session.queueControl)
        }
        return this.running.get(sessionId) ?? this.run(sessionId, () => this.synchronize(sessionId))
    }

    async control(sessionId: string, namespace: string, request: QueueControlRequest, options?: { deferCommit?: boolean }): Promise<QueueControl> {
        const session = this.store.sessions.getSessionByNamespace(sessionId, namespace)
        if (!session) throw new QueueControlError('session_not_found')
        if (!hasControlledQueue(session)) throw new QueueControlError('queue_control_unsupported')
        const state = session.queueControl
        const previous = this.store.queueControls.getOperation(sessionId, namespace, request.operationId)
        if (previous && previous.action !== request.action) throw new QueueControlError('operation_conflict', state)
        if (previous && state && state.operationId !== request.operationId) return state
        if (state?.operationId === request.operationId) {
            if (state.action !== request.action) throw new QueueControlError('operation_conflict', state)
            return (await this.reconcile(sessionId)) ?? state
        }
        const observing = this.running.get(sessionId)
        if (observing && state?.phase === 'synced') {
            await observing
            return this.control(sessionId, namespace, request, options)
        }
        if (!state || !this.isReady(sessionId) || state.phase !== 'synced' || this.running.has(sessionId)) {
            throw new QueueControlError('control_unsettled', state)
        }
        if (state.revision !== request.expectedRevision || state.runtimeId !== request.expectedRuntimeId
            || state.turnId !== request.expectedTurnId) throw new QueueControlError('stale_queue_control', state)
        const intent: QueueControl = {
            ...state, revision: state.revision + 1, phase: request.action === 'stop' ? 'stopping' : 'resuming',
            policy: 'held', operationId: request.operationId, action: request.action
        }
        this.store.runInTransaction(() => {
            if (request.action === 'resume') {
                // Reject missing historical preferences before sending any resume.
                const rows = this.store.messages.getUninvokedLocalMessages(sessionId)
                if (rows.some(row => row.queueHeld && !row.queueMode)) throw new QueueControlError('queue_mode_unavailable', state)
            }
            if (!this.store.queueControls.compareAndSet(sessionId, namespace, state.revision, intent)) {
                throw new QueueControlError('stale_queue_control', state)
            }
            if (request.action === 'stop') this.store.queueControls.holdPendingMessages(sessionId, namespace)
            this.store.queueControls.rememberOperation(sessionId, namespace, request)
        })
        this.ready.delete(sessionId)
        this.refresh(sessionId)
        return (await this.run(sessionId, async () => {
            const connection = this.connection(sessionId)
            try {
                const result = await this.rpc.controlQueue(sessionId, { ...request, revision: intent.revision }, namespace)
                this.checkConnection(sessionId, connection)
                if (result.operationId === intent.operationId && result.revision === intent.revision
                    && result.snapshot.runtimeId === intent.runtimeId && result.status === 'stale') {
                    this.saveSnapshot(sessionId, result.snapshot)
                    const current = this.write(sessionId, { ...intent, phase: 'synced',
                        turnId: result.snapshot.turnId, action: null, operationId: null })
                    this.refresh(sessionId)
                    await this.commit(sessionId, connection, current, result.snapshot)
                    throw new QueueControlError('stale_queue_control', current)
                }
                if (result.operationId !== intent.operationId || result.revision !== intent.revision
                    || result.snapshot.runtimeId !== intent.runtimeId || result.status !== 'synced') {
                    this.unknown(sessionId)
                    return this.current(sessionId)
                }
                this.saveSnapshot(sessionId, result.snapshot)
                const finalized = this.finalize(sessionId, result.snapshot)
                if (!options?.deferCommit) await this.commit(sessionId, connection, finalized, result.snapshot)
                return this.current(sessionId)
            } catch (error) {
                if (error instanceof QueueControlError) throw error
                this.unknown(sessionId)
                return this.current(sessionId)
            }
        })) ?? intent
    }

    private run(sessionId: string, action: () => Promise<QueueControl | undefined>): Promise<QueueControl | undefined> {
        const task = Promise.resolve().then(action).finally(() => { this.running.delete(sessionId) })
        this.running.set(sessionId, task)
        return task
    }

    async finishTaskResume(sessionId: string, namespace: string, operationId: string): Promise<QueueControl> {
        const current = this.running.get(sessionId)
        if (current) await current
        return (await this.run(sessionId, async () => {
            const state = this.store.sessions.getSessionByNamespace(sessionId, namespace)?.queueControl
            const connection = this.connection(sessionId)
            if (!state || state.operationId !== operationId || state.phase !== 'synced' || state.policy !== 'open') throw new QueueControlError('control_unsettled', state)
            const snapshot = await this.rpc.syncQueue(sessionId, { stage: 'observe', runtimeId: state.runtimeId, consumedLocalIds: [] }, namespace)
            this.checkConnection(sessionId, connection)
            if (snapshot.runtimeId !== state.runtimeId || snapshot.contextReset || snapshot.activeLocalIds.length) throw new QueueControlError('control_unsettled', state)
            await this.commit(sessionId, connection, state, snapshot)
            return this.current(sessionId)
        }))!
    }

    private current(sessionId: string): QueueControl | undefined {
        return this.store.sessions.getSession(sessionId)?.queueControl
    }

    private write(sessionId: string, next: Omit<QueueControl, 'revision'>): QueueControl {
        const session = this.store.sessions.getSession(sessionId)!
        const state = session.queueControl
        const updated = { ...next, revision: state ? state.revision + 1 : 0 }
        if (!this.store.queueControls.compareAndSet(sessionId, session.namespace, state?.revision ?? null, updated)) {
            throw new Error('Concurrent queue state transition')
        }
        return updated
    }

    private unknown(sessionId: string): void {
        this.ready.delete(sessionId)
        const state = this.current(sessionId)
        if (state && state.phase !== 'unknown') {
            this.write(sessionId, { ...state, phase: 'unknown' })
            this.refresh(sessionId)
        }
    }

    private checkConnection(sessionId: string, connection: string | undefined): void {
        if (!connection || connection !== this.connection(sessionId)) throw new Error('Queue runtime connection changed')
    }

    private saveSnapshot(sessionId: string, snapshot: QueueRuntimeSnapshot, resolveMissing = true): void {
        const session = this.store.sessions.getSession(sessionId)!
        const consumed = [...new Set([...(snapshot.consumedLocalIds ?? []), ...snapshot.activeLocalIds])]
        this.messages.confirmRuntimeConsumed(sessionId, consumed)
        this.store.runInTransaction(() => {
            const saved = new Map(this.store.messages.getUninvokedLocalMessages(sessionId).map(row => [row.localId, row]))
            this.store.queueControls.saveMessageSnapshots(sessionId, session.namespace,
                snapshot.pending.filter(item => saved.has(item.localId)).map(item => ({
                    ...item, held: item.held || saved.get(item.localId)?.queueHeld === true
                })))
            // Only a confirmed freeze proves these inputs cannot start later.
            // An ordinary pending input keeps its dispatch marker: after a
            // runtime crash it might have executed since the last observation.
            const frozen = snapshot.operation?.action === 'stop' && snapshot.operation.status === 'synced'
                || (session.queueControl?.runtimeId === snapshot.runtimeId && session.queueControl.phase === 'synced' && session.queueControl.policy === 'held')
            this.store.messages.setMessagesDeliveryState(sessionId,
                snapshot.pending.filter(item => frozen && item.held && saved.has(item.localId)).map(item => item.localId), 'queued')
            const known = new Set(snapshot.pending.map(item => item.localId))
            const missing = [...saved.values()].filter(row => row.deliveryPending && !known.has(row.localId!)
                && !(row.queueHeld && session.queueControl?.phase === 'synced'))
            if (resolveMissing) this.store.messages.setMessagesDeliveryState(sessionId, missing.map(row => row.localId!), 'indeterminate')
        })
    }

    private finalize(sessionId: string, snapshot: QueueRuntimeSnapshot): QueueControl {
        const session = this.store.sessions.getSession(sessionId)!
        const state = session.queueControl!
        const finalized = this.store.runInTransaction(() => {
            if (state.action === 'resume') {
                const buffered = new Set(snapshot.pending.map(item => item.localId))
                const releasing = this.store.messages.getUninvokedLocalMessages(sessionId)
                    .filter(row => row.queueHeld && row.localId && buffered.has(row.localId)).map(row => row.localId!)
                this.store.queueControls.releaseHeldMessages(sessionId, session.namespace)
                // Persist dispatch intent before commit can open the runtime
                // fence, including when it already owns these buffered inputs.
                this.store.messages.setMessagesDeliveryState(sessionId, releasing, 'dispatching')
            }
            return this.write(sessionId, {
                ...state, phase: 'synced', turnId: snapshot.turnId,
                policy: state.action === 'resume' ? 'open' : 'held'
            })
        })
        this.refresh(sessionId)
        return finalized
    }

    private async synchronize(sessionId: string): Promise<QueueControl | undefined> {
        if (!hasControlledQueue(this.store.sessions.getSession(sessionId))) return undefined
        const connection = this.connection(sessionId)
        const initial = this.current(sessionId)
        if (this.isReady(sessionId) && initial?.phase === 'synced') {
            try {
                const snapshot = await this.rpc.syncQueue(sessionId, {
                    stage: 'observe', runtimeId: initial.runtimeId,
                    consumedLocalIds: this.consumedAcknowledgements.get(sessionId) ?? []
                }, this.store.sessions.getSession(sessionId)!.namespace)
                this.checkConnection(sessionId, connection)
                if (snapshot.runtimeId !== initial.runtimeId) throw new Error('Queue runtime changed')
                this.saveSnapshot(sessionId, snapshot, false)
                this.consumedAcknowledgements.set(sessionId, [...(snapshot.consumedLocalIds ?? [])])
                if (snapshot.contextReset) {
                    this.ready.delete(sessionId)
                    return this.synchronize(sessionId)
                }
                if (snapshot.turnId !== initial.turnId) {
                    this.write(sessionId, { ...initial, turnId: snapshot.turnId })
                    this.refresh(sessionId)
                }
                return this.current(sessionId)
            } catch {
                this.unknown(sessionId)
                return this.current(sessionId)
            }
        }
        this.ready.delete(sessionId)
        try {
            const snapshot = await this.rpc.syncQueue(sessionId, { stage: 'prepare' }, this.store.sessions.getSession(sessionId)!.namespace)
            this.checkConnection(sessionId, connection)
            let state = this.current(sessionId)
            this.saveSnapshot(sessionId, snapshot)
            if (!state) {
                state = this.write(sessionId, {
                    runtimeId: snapshot.runtimeId, turnId: snapshot.turnId,
                    policy: snapshot.contextReset ? 'held' : 'open', phase: 'synced', action: null, operationId: null
                })
            } else if (state.runtimeId !== snapshot.runtimeId) {
                const wasUnsettled = state.phase !== 'synced'
                state = this.write(sessionId, {
                    ...state, runtimeId: snapshot.runtimeId, turnId: snapshot.turnId,
                    // This is a new observed runtime, not confirmation of the old
                    // operation. Retire that identity; ambiguous rows stay unknown.
                    phase: 'synced',
                    ...(wasUnsettled ? { operationId: null, action: null } : {}),
                    policy: snapshot.contextReset || wasUnsettled ? 'held' : state.policy
                })
            } else if (state.phase !== 'synced') {
                const operation = snapshot.operation
                // A missed reply is resolved from the same runtime's actual outcome,
                // never by re-running an old cancel against its next turn.
                if (state.operationId === null && state.action === null) {
                    state = this.write(sessionId, { ...state, phase: 'synced', turnId: snapshot.turnId })
                } else if (operation?.operationId === state.operationId && operation.status === 'synced'
                    && operation.action === state.action && operation.revision <= state.revision) {
                    state = this.finalize(sessionId, snapshot)
                } else {
                    this.unknown(sessionId)
                    return this.current(sessionId)
                }
            } else if (state.turnId !== snapshot.turnId) {
                state = this.write(sessionId, { ...state, turnId: snapshot.turnId })
            }
            if (snapshot.contextReset) {
                const session = this.store.sessions.getSession(sessionId)!
                this.store.queueControls.holdPendingMessages(sessionId, session.namespace)
                state = this.write(sessionId, { ...state, policy: 'held' })
            }
            this.refresh(sessionId)
            if (state.phase !== 'synced') return state
            await this.commit(sessionId, connection, state, snapshot)
            return this.current(sessionId)
        } catch {
            this.unknown(sessionId)
            return this.current(sessionId)
        }
    }

    private async commit(sessionId: string, connection: string | undefined, state: QueueControl, snapshot: QueueRuntimeSnapshot): Promise<void> {
        this.checkConnection(sessionId, connection)
        this.messages.restoreHeldMessages(sessionId, new Set(snapshot.pending.map(item => item.localId)))
        const pending: QueueMessageSnapshot[] = this.store.messages.getUninvokedLocalMessages(sessionId)
            .flatMap(row => row.localId && row.queueMode ? [{
                localId: row.localId, mode: row.queueMode, held: row.queueHeld === true || (row.deliveryState === 'indeterminate' && !row.deliveryPending)
            }] : [])
        const confirmed = await this.rpc.syncQueue(sessionId, {
            stage: 'commit', control: state, pending,
            consumedLocalIds: [...new Set([...(snapshot.consumedLocalIds ?? []), ...snapshot.activeLocalIds])]
        }, this.store.sessions.getSession(sessionId)!.namespace)
        this.checkConnection(sessionId, connection)
        if (confirmed.runtimeId !== state.runtimeId) throw new Error('Queue commit from wrong runtime')
        this.ready.set(sessionId, connection!)
        this.messages.replayImmediateQueuedMessages(sessionId)
    }
}

import { randomUUID } from 'node:crypto'
import type { HarnessTaskControl, HarnessTaskControlRequest } from '@hapi/protocol'
import type { Store } from '../store'
import { HarnessStoreError } from '../store/harnessStore'
import { QueueControlError, type QueueControlService } from './queueControlService'

/** Task facts aggregate the existing per-session queue protocol; no second queue. */
export class HarnessTaskControlService {
    private readonly running = new Map<string, Promise<void>>()

    constructor(private readonly store: Store, private readonly queues: QueueControlService,
        private readonly changed: (namespace: string, taskId: string, operationId: string) => void) {}

    read(namespace: string, taskId: string): HarnessTaskControl {
        const task = this.store.harness.task(namespace, taskId)
        if (!task) throw new HarnessStoreError('not_found')
        return task.control ? { ...task.control, executionId: task.executionId ?? null } : { revision: 0, policy: 'open', phase: 'synced', operationId: null,
            executionId: task.executionId ?? null, members: [] }
    }

    async control(namespace: string, taskId: string, request: HarnessTaskControlRequest) {
        const accepted = this.store.runInTransaction(() => {
            const task = this.store.harness.task(namespace, taskId)
            if (!task) throw new HarnessStoreError('not_found')
            const previous = this.store.harness.operation(namespace, request.operationId)
            // Validate the exact original payload before consulting mutable bindings.
            if (previous) return this.store.harness.acceptOperation(namespace, request.operationId, 'task-control', { taskId, ...request })
            const current = this.read(namespace, taskId)
            const members = this.store.harness.members(namespace, taskId)
            const main = members.find(member => member.memberId === task.mainMemberId)
            if (!main || main.runtimeId !== request.expectedRuntimeId || main.bindingRevision !== request.bindingRevision
                || current.revision !== request.expectedRevision || (task.executionId ?? null) !== request.expectedExecutionId) {
                throw new HarnessStoreError('revision_conflict', { control: current, member: main })
            }
            if (request.expectedExecutionId === null && request.expectedMainTurnId !== undefined && main.sessionId
                && this.store.sessions.getSessionByNamespace(main.sessionId, namespace)?.queueControl?.turnId !== request.expectedMainTurnId) {
                throw new QueueControlError('stale_queue_control')
            }
            if (current.phase === 'stopping' || current.phase === 'resuming') throw new QueueControlError('control_unsettled')
            if (request.action === 'resume' && (current.phase !== 'synced' || current.policy !== 'held')) throw new QueueControlError('control_unsettled')
            if (request.action === 'resume' && members.some(member => member.sessionId
                && this.store.sessions.getSessionByNamespace(member.sessionId, namespace)?.queueControl?.turnId)) throw new QueueControlError('execution_busy')
            const operation = this.store.harness.acceptOperation(namespace, request.operationId, 'task-control', { taskId, ...request })
            const next = this.store.harness.setTaskControl(namespace, taskId, current.revision, {
                ...current, operationId: request.operationId, executionId: task.executionId ?? null,
                policy: 'held', phase: request.action === 'stop' ? 'stopping' : 'resuming',
                members: members.map(member => ({ memberId: member.memberId, sessionId: member.sessionId,
                    runtimeId: member.runtimeId, bindingRevision: member.bindingRevision, operationId: randomUUID(), state: 'pending' })),
            })
            if (request.action === 'stop') for (const member of members) {
                if (member.sessionId) this.store.queueControls.holdPendingMessages(member.sessionId, namespace)
            }
            this.store.harness.finishOperation(namespace, request.operationId, 'running', { taskId, request, control: next })
            return operation
        })
        if (accepted.created) {
            this.changed(namespace, taskId, request.operationId)
            const key = `${namespace}:${taskId}`
            const work = this.perform(namespace, taskId, request).finally(() => { this.running.delete(key) })
            this.running.set(key, work)
            await work
        } else {
            const work = this.running.get(`${namespace}:${taskId}`)
            if (work && this.read(namespace, taskId).operationId === request.operationId) await work
        }
        const operation = this.store.harness.operation(namespace, request.operationId)!
        const result = operation.result as { control?: HarnessTaskControl } | null
        return { operation, control: result?.control ?? this.read(namespace, taskId) }
    }

    private save(namespace: string, taskId: string, control: HarnessTaskControl): HarnessTaskControl {
        return this.store.harness.setTaskControl(namespace, taskId, control.revision, control)
    }

    private bindingMatches(namespace: string, taskId: string, member: HarnessTaskControl['members'][number]): boolean {
        return this.store.harness.members(namespace, taskId).some(value => value.memberId === member.memberId
            && value.sessionId === member.sessionId && value.runtimeId === member.runtimeId && value.bindingRevision === member.bindingRevision)
    }

    private async perform(namespace: string, taskId: string, request: HarnessTaskControlRequest): Promise<void> {
        let control = this.read(namespace, taskId)
        try {
            // Complete every prepare attempt before issuing the first cancel.
            for (let index = 0; index < control.members.length; index++) {
                const member = control.members[index]!
                try {
                    if (!member.sessionId || !member.runtimeId || !this.bindingMatches(namespace, taskId, member)) throw new Error('member_binding_unconfirmed')
                    const state = await this.queues.fenceForTask(member.sessionId, namespace)
                    if (state.runtimeId !== member.runtimeId) throw new Error('member_runtime_changed')
                    if (request.action === 'resume' && state.turnId !== null) throw new Error('execution_busy')
                    member.request = { action: request.action, operationId: member.operationId,
                        expectedRevision: state.revision, expectedRuntimeId: state.runtimeId, expectedTurnId: state.turnId }
                } catch (error) {
                    member.state = 'unknown'
                    member.error = error instanceof Error ? error.message : String(error)
                }
                control = this.save(namespace, taskId, control)
                this.changed(namespace, taskId, request.operationId)
            }
            const task = this.store.harness.task(namespace, taskId)!
            const main = control.members.find(member => member.memberId === task.mainMemberId)
            if (request.expectedExecutionId === null && request.expectedMainTurnId !== undefined && main?.request?.expectedTurnId !== request.expectedMainTurnId) {
                // The displayed turn ended between acceptance and prepare. A
                // stale stop must never cancel its successor or any child.
                this.finish(namespace, taskId, { ...control, members: control.members.map(member => ({ ...member,
                    request: undefined, state: 'unknown' as const, error: 'stale_queue_control' })) }, request.action, true)
                return
            }
            if (request.action === 'resume' && control.members.some(member => member.state === 'unknown')) {
                this.finish(namespace, taskId, control, request.action, true)
                return
            }
            for (let index = 0; index < control.members.length; index++) {
                const member = control.members[index]!
                if (!member.request || !member.sessionId || member.state === 'unknown') continue
                try {
                    const state = await this.queues.control(member.sessionId, namespace, member.request, { deferCommit: request.action === 'resume' })
                    if (!this.bindingMatches(namespace, taskId, member) || state.runtimeId !== member.runtimeId
                        || state.operationId !== member.operationId || state.phase !== 'synced'
                        || state.policy !== (request.action === 'stop' ? 'held' : 'open')) throw new Error('member_control_unconfirmed')
                    member.state = request.action === 'resume' ? 'prepared' : 'synced'
                } catch (error) {
                    member.state = 'unknown'
                    member.error = error instanceof Error ? error.message : String(error)
                }
                control = this.save(namespace, taskId, control)
                this.changed(namespace, taskId, request.operationId)
            }
            if (request.action === 'resume') control = await this.releaseResume(namespace, taskId, control)
            this.finish(namespace, taskId, control, request.action)
        } catch {
            // A persistence failure must never turn a partly observed stop into success.
            const latest = this.read(namespace, taskId)
            if (latest.operationId === request.operationId) this.finish(namespace, taskId, { ...latest, members: latest.members.map(member =>
                member.state === 'pending' ? { ...member, state: 'unknown' as const, error: 'control_persistence_unconfirmed' } : member) }, request.action, true)
        }
    }

    private finish(namespace: string, taskId: string, control: HarnessTaskControl, action: 'stop' | 'resume', forceUnknown = false): void {
        const currentMembers = this.store.harness.members(namespace, taskId)
        const confirmed = !forceUnknown && control.members.length > 0 && currentMembers.length === control.members.length && control.members.every(member => member.state === 'synced'
            && this.bindingMatches(namespace, taskId, member))
        this.store.runInTransaction(() => {
            const original = this.store.harness.operation(namespace, control.operationId!)?.result as { request?: HarnessTaskControlRequest } | null
            if (confirmed && action === 'stop') for (const saved of control.members) {
                const member = this.store.harness.members(namespace, taskId).find(item => item.memberId === saved.memberId)!
                if (member.executionState !== 'settled') this.store.harness.updateMember(namespace, { ...member, executionState: 'settled', outcome: 'cancelled' })
            }
            const next = this.save(namespace, taskId, { ...control,
                phase: confirmed ? 'synced' : 'unknown', policy: confirmed && action === 'resume' ? 'open' : 'held' })
            this.store.harness.finishOperation(namespace, control.operationId!, confirmed ? 'succeeded' : 'waiting_confirmation', { taskId, request: original?.request, control: next }, confirmed ? null : 'member_control_unconfirmed')
        })
        this.changed(namespace, taskId, control.operationId!)
    }

    private async releaseResume(namespace: string, taskId: string, control: HarnessTaskControl): Promise<HarnessTaskControl> {
        if (control.members.some(member => member.state !== 'prepared' && member.state !== 'synced')) return control
        for (let index = 0; index < control.members.length; index++) {
            const member = control.members[index]!
            if (member.state === 'synced') continue
            try {
                if (!member.sessionId || !this.bindingMatches(namespace, taskId, member)) throw new Error('member_binding_unconfirmed')
                await this.queues.finishTaskResume(member.sessionId, namespace, member.operationId)
                member.state = 'synced'
            } catch { member.state = 'unknown'; member.error = 'resume_commit_unconfirmed' }
            control = this.save(namespace, taskId, control)
        }
        return control
    }

    /** Query may reconcile the original per-member intent, never mint a new cancel. */
    async inspect(namespace: string, taskId: string): Promise<HarnessTaskControl> {
        let control = this.read(namespace, taskId)
        if (!control.operationId || this.running.has(`${namespace}:${taskId}`) || control.phase === 'synced') return control
        const operation = this.store.harness.operation(namespace, control.operationId)
        if (!operation || operation.kind !== 'task-control') return control
        let action: 'stop' | 'resume' = 'stop'
        for (const member of control.members) {
            if (member.request) action = member.request.action
            if (!member.sessionId || !member.request || !this.bindingMatches(namespace, taskId, member)) { member.state = 'unknown'; continue }
            try {
                const state = await this.queues.reconcile(member.sessionId)
                member.state = state?.runtimeId === member.runtimeId && state.operationId === member.operationId && state.phase === 'synced'
                    && state.policy === (action === 'stop' ? 'held' : 'open') ? (action === 'resume' && !this.queues.isReady(member.sessionId) ? 'prepared' : 'synced') : 'unknown'
            } catch { member.state = 'unknown' }
        }
        // Read-only inspection races must not overwrite a later explicit operation.
        const latest = this.read(namespace, taskId)
        if (latest.revision !== control.revision || latest.operationId !== control.operationId) return latest
        if (action === 'resume') control = await this.releaseResume(namespace, taskId, control)
        this.finish(namespace, taskId, control, action)
        return this.read(namespace, taskId)
    }
}

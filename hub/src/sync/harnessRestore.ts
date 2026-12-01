import { randomUUID } from 'node:crypto'
import type { HarnessManagedLaunch, HarnessOperation, Session } from '@hapi/protocol'
import type { Store } from '../store'
import { HarnessStoreError } from '../store/harnessStore'

type Target = { memberId: string; sessionId: string; previousRuntimeId: string; runtimeId: string; nativeSessionId: string;
    configSnapshotId: string; role: 'main' | 'worker'; stage: 'stop' | 'stopped' | 'bound' | 'starting' | 'ready' }
type Result = { taskId: string; targets: Target[]; cancelRequested?: boolean }
type Dependencies = {
    session: (id: string, namespace: string) => Session | undefined
    stop: (machineId: string, sessionId: string) => Promise<string>
    prepareSession: (id: string, namespace: string) => Promise<void>
    spawn: (sessionId: string, machineId: string, path: string, namespace: string, launch: HarnessManagedLaunch) => Promise<{ type: string }>
    ready: (id: string) => boolean
    publish: (namespace: string, taskId: string, operationId: string) => void
}

/** Restore identities/history only; never replay an uncertain prompt. */
export class HarnessRestoreService {
    private readonly running = new Map<string, Promise<HarnessOperation>>()
    constructor(private readonly store: Store, private readonly deps: Dependencies) {}

    async start(namespace: string, taskId: string, operationId: string, expectedRevision: number) {
        const previous = this.store.harness.operation(namespace, operationId)
        if (previous) {
            this.store.harness.acceptOperation(namespace, operationId, 'task-restore', { taskId, expectedRevision })
            return this.inspect(namespace, operationId)
        }
        const task = this.store.harness.task(namespace, taskId)
        if (!task) throw new HarnessStoreError('not_found')
        const members = this.store.harness.members(namespace, taskId)
        const targets: Target[] = []
        this.store.runInTransaction(() => {
            for (const member of members) {
                const session = member.sessionId ? this.deps.session(member.sessionId, namespace) : null
                const nativeId = session?.metadata?.piSessionId
                if (!session || !nativeId || !member.runtimeId || !session.metadata?.harnessTask) throw new HarnessStoreError('binding_changed')
                if (session.active && session.thinking) throw new HarnessStoreError('execution_busy')
                const baseline = this.store.harness.snapshot(namespace, session.metadata.harnessTask.configSnapshotId)
                if (!baseline) throw new HarnessStoreError('not_found')
                const desired = session.metadata.harnessDesiredConfiguration
                const snapshot = desired ? this.store.harness.saveSnapshot(namespace, { ...baseline, configSnapshotId: randomUUID(), createdAt: Date.now(),
                    main: { ...baseline.main, model: { ...baseline.main.model, providerId: desired.model.provider, modelId: desired.model.modelId }, thinking: { mode: 'value', value: desired.effort } } }) : baseline
                targets.push({ memberId: member.memberId, sessionId: member.sessionId!, previousRuntimeId: member.runtimeId,
                    runtimeId: randomUUID(), nativeSessionId: nativeId, configSnapshotId: snapshot.configSnapshotId, role: member.role, stage: 'stop' })
            }
            this.store.harness.prepareRestore(namespace, taskId, operationId, expectedRevision, targets)
            for (const target of targets) this.store.queueControls.holdPendingMessages(target.sessionId, namespace)
        })
        this.deps.publish(namespace, taskId, operationId)
        return this.inspect(namespace, operationId)
    }

    inspect(namespace: string, operationId: string): Promise<HarnessOperation> {
        const operation = this.store.harness.operation(namespace, operationId)
        if (!operation || operation.kind !== 'task-restore') throw new HarnessStoreError('not_found')
        if (operation.state === 'succeeded' || operation.state === 'failed') return Promise.resolve(operation)
        const key = `${namespace}:${operationId}`
        const existing = this.running.get(key)
        if (existing) return existing
        const work = this.advance(namespace, operation).finally(() => { this.running.delete(key) })
        this.running.set(key, work)
        return work
    }

    async cancel(namespace: string, taskId: string, operationId: string) {
        const current = this.running.get(`${namespace}:${operationId}`)
        if (current) await current
        const operation = this.store.harness.operation(namespace, operationId)
        if (!operation || operation.kind !== 'task-restore' || (operation.result as Result).taskId !== taskId) throw new HarnessStoreError('not_found')
        if (operation.state === 'failed') return operation
        if (operation.state === 'succeeded') throw new HarnessStoreError('binding_changed')
        this.store.harness.finishOperation(namespace, operationId, 'waiting_confirmation', { ...(operation.result as Result), cancelRequested: true })
        return this.inspect(namespace, operationId)
    }

    private async advance(namespace: string, operation: HarnessOperation): Promise<HarnessOperation> {
        const result = operation.result as Result
        const task = this.store.harness.task(namespace, result.taskId)!
        const project = this.store.harness.project(namespace, task.projectId)!
        if (task.restoreOperationId !== operation.operationId) throw new HarnessStoreError('binding_changed')
        const save = () => this.store.harness.finishOperation(namespace, operation.operationId, 'running', result)
        try {
            if (result.cancelRequested) {
                for (const target of result.targets) {
                    const member = this.store.harness.members(namespace, task.taskId).find(item => item.memberId === target.memberId)!
                    if (member.runtimeId !== (target.stage === 'stop' || target.stage === 'stopped' ? target.previousRuntimeId : target.runtimeId)) throw new HarnessStoreError('binding_changed')
                    const status = await this.deps.stop(project.machineId, target.sessionId)
                    if (status !== 'stopped' && status !== 'already_gone') throw new Error('cancel_unconfirmed')
                    await this.deps.prepareSession(target.sessionId, namespace)
                    this.store.harness.updateMember(namespace, { ...member, executionState: 'settled', outcome: 'cancelled', activeLocalId: undefined })
                }
                const control = this.store.harness.task(namespace, task.taskId)!.control!
                this.store.runInTransaction(() => {
                    this.store.harness.setTaskControl(namespace, task.taskId, control.revision, { ...control, phase: 'synced', policy: 'held', members: [] })
                    this.store.harness.finishOperation(namespace, operation.operationId, 'failed', result, 'restore_cancelled')
                })
                this.deps.publish(namespace, task.taskId, operation.operationId)
                return this.store.harness.operation(namespace, operation.operationId)!
            }
            // All old generations must be ended before rebinding any member.
            for (const target of result.targets) {
                if (target.stage !== 'stop') continue
                const member = this.store.harness.members(namespace, task.taskId).find(item => item.memberId === target.memberId)!
                if (member.runtimeId !== target.previousRuntimeId) throw new HarnessStoreError('binding_changed')
                const status = await this.deps.stop(project.machineId, target.sessionId)
                if (status !== 'stopped' && status !== 'already_gone') throw new Error('old_runtime_unconfirmed')
                target.stage = 'stopped'; save()
            }
            for (const target of result.targets) {
                if (target.stage === 'stopped') {
                    this.store.runInTransaction(() => {
                        this.store.harness.replaceRuntime(namespace, task.taskId, target.memberId, target.previousRuntimeId, target.runtimeId)
                        target.stage = 'bound'; save()
                    })
                }
                if (target.stage === 'bound') {
                    await this.deps.prepareSession(target.sessionId, namespace)
                    // Persist before the spawn RPC. Lost acknowledgement means query,
                    // never another spawn of this identity.
                    target.stage = 'starting'; save()
                    const snapshot = this.store.harness.snapshot(namespace, target.configSnapshotId)!
                    await this.deps.spawn(target.sessionId, project.machineId, project.path, namespace, {
                        taskId: task.taskId, memberId: target.memberId, runtimeId: target.runtimeId, role: target.role, snapshot,
                        resume: { sessionId: target.sessionId, nativeSessionId: target.nativeSessionId },
                    })
                }
                const session = this.deps.session(target.sessionId, namespace)
                if (session?.active && session.metadata?.piSessionId === target.nativeSessionId && session.metadata.harnessTask?.ready
                    && session.metadata.harnessTask.runtimeId === target.runtimeId && session.queueControl?.runtimeId === target.runtimeId && this.deps.ready(target.sessionId)) {
                    target.stage = 'ready'; save()
                }
            }
            if (result.targets.every(target => target.stage === 'ready')) {
                const current = this.store.harness.task(namespace, task.taskId)!
                this.store.runInTransaction(() => {
                    this.store.harness.setTaskControl(namespace, task.taskId, current.control!.revision, { ...current.control!, phase: 'synced', policy: 'held', members: [] })
                    this.store.harness.finishOperation(namespace, operation.operationId, 'succeeded', result)
                })
            } else this.store.harness.finishOperation(namespace, operation.operationId, 'waiting_confirmation', result, 'native_restore_pending')
        } catch (error) {
            this.store.harness.finishOperation(namespace, operation.operationId, 'waiting_confirmation', result,
                error instanceof HarnessStoreError ? error.code : 'native_restore_unconfirmed')
        }
        this.deps.publish(namespace, task.taskId, operation.operationId)
        return this.store.harness.operation(namespace, operation.operationId)!
    }
}

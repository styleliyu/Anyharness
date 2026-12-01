import { afterEach, describe, expect, it } from 'bun:test'
import type { Server } from 'socket.io'
import type { QueueControlRequest, QueueSyncRequest, QueueControlRpcRequest, SyncEvent } from '@hapi/protocol'
import { Store } from '../src/store'
import { QueueControlService } from '../src/sync/queueControlService'
import { MessageService } from '../src/sync/messageService'
import type { RpcGateway } from '../src/sync/rpcGateway'
import type { EventPublisher } from '../src/sync/eventPublisher'
import { MessageQueue2 } from '../../cli/src/utils/MessageQueue2'
import { DshQueueControl } from '../../cli/src/dsh/queueControl'
import { HarnessTaskControlService } from '../src/sync/harnessTaskControl'
import type { DshMode } from '../../cli/src/dsh/types'

const stores: Store[] = []
afterEach(() => { for (const store of stores.splice(0)) store.close() })

function setup() {
    const store = new Store(':memory:')
    stores.push(store)
    const session = store.sessions.getOrCreateSession('controlled', {
        path: '/test', host: 'local', flavor: 'dsh', capabilities: { queueControl: true },
        runtimeConfiguration: { status: 'applied', observedAt: Date.now() },
        dshDesiredConfiguration: { model: null, effort: null }
    }, null, 'owner')
    let queue = new MessageQueue2<DshMode>(JSON.stringify)
    let runtime = new DshQueueControl(queue, true)
    let connection = 'socket-1'
    let loseControlReply = false
    let loseCommitReply = false
    let replaceDuringControl = false
    let cancelCount = 0
    let blockCancel: Promise<void> | undefined
    const events: SyncEvent[] = []
    const deliveries: string[] = []
    const targets: string[] = []
    const receive = (data: any) => {
        const message = data.body.message
        deliveries.push(message.localId)
        if (queue.peekByLocalId(message.localId)) return
        queue.push(message.content.content.text, message.queueMode ?? {}, message.localId)
        if (message.queueHeld) queue.peekByLocalId(message.localId)!.held = true
    }
    const room = {
        emit: (_event: string, data: unknown) => receive(data),
        timeout: () => ({ emit: (_event: string, data: any, ack: Function) => {
            if (data.body.t === 'retry-queued-message') { receive(data); ack(null, [{ accepted: true }]); return }
            const result = queue.cancelByLocalId(data.body.localId)
            ack(null, [{ removed: result === true }])
        } })
    }
    const io = { of: () => ({ to: (target: string) => { targets.push(target); return room }, adapter: { rooms: { get: () => new Set([connection]) } } }) } as unknown as Server
    const rpc = {
        queueConnection: (_id: string, namespace: string) => namespace === 'owner' ? connection || undefined : undefined,
        syncQueue: async (_id: string, request: QueueSyncRequest) => {
            const result = runtime.sync(request)
            if (request.stage === 'commit' && loseCommitReply) { loseCommitReply = false; throw new Error('reply lost') }
            return result
        },
        controlQueue: async (_id: string, request: QueueControlRpcRequest) => {
            const result = await runtime.apply(request, async () => {
                cancelCount++
                if (blockCancel) await blockCancel
                runtime.finishTurn()
            })
            if (replaceDuringControl) { replaceDuringControl = false; connection = 'replacement' }
            if (loseControlReply) { loseControlReply = false; throw new Error('reply lost') }
            return result
        }
    } as unknown as RpcGateway
    let service: QueueControlService
    const messages = new MessageService(store, io, { emit: (event: SyncEvent) => events.push(event) } as unknown as EventPublisher,
        undefined, () => service.isReady(session.id), () => connection)
    const restartHub = () => {
        service = new QueueControlService(store, rpc, messages, () => {})
        return service
    }
    restartHub()
    const state = () => store.sessions.getSession(session.id)!.queueControl!
    const request = (action: 'stop' | 'resume', operationId = crypto.randomUUID()): QueueControlRequest => ({
        action, operationId, expectedRevision: state().revision,
        expectedRuntimeId: state().runtimeId, expectedTurnId: state().turnId
    })
    const control = (action: 'stop' | 'resume', operationId?: string) => service.control(session.id, 'owner', request(action, operationId))
    const send = (id: string, scheduledAt?: number) => messages.sendMessage(session.id, { text: id, localId: id, scheduledAt })
    return {
        store, session, messages, state, request, control, send, events, deliveries, targets, restartHub,
        get service() { return service }, get queue() { return queue }, get runtime() { return runtime },
        get cancelCount() { return cancelCount },
        loseControlReply: () => { loseControlReply = true }, loseCommitReply: () => { loseCommitReply = true },
        replaceDuringControl: () => { replaceDuringControl = true },
        blockCancel: (value: Promise<void>) => { blockCancel = value },
        restartCli: () => { queue.close(); queue = new MessageQueue2<DshMode>(JSON.stringify); runtime = new DshQueueControl(queue, true); connection += '-new' }
    }
}

describe('Hub and real CLI queue-control integration', () => {
    it('does not cancel a successor turn discovered while preparing a task stop', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        const project = f.store.harness.importProject('owner', 'machine', '/test', 'Project').project
        const task = f.store.harness.linkSession('owner', project.projectId, f.session.id, 'Task')
        const member = f.store.harness.confirmMemberRuntime('owner', task.taskId, f.session.id, f.runtime.runtimeId)
        const service = new HarnessTaskControlService(f.store, f.service, () => {})
        await f.send('successor')
        await f.queue.waitForMessagesAndGetAsString()
        const request = { action: 'stop' as const, operationId: crypto.randomUUID(), expectedRevision: 0,
            expectedExecutionId: null, expectedMainTurnId: null, expectedRuntimeId: member.runtimeId!, bindingRevision: member.bindingRevision }
        const stale = await service.control('owner', task.taskId, request)
        expect(stale.control.phase).toBe('unknown')
        expect(f.cancelCount).toBe(0)
        await service.inspect('owner', task.taskId)
        expect(f.cancelCount).toBe(0)
        const explicit = await service.control('owner', task.taskId, { ...request, operationId: crypto.randomUUID(),
            expectedRevision: f.store.harness.task('owner', task.taskId)!.control!.revision,
            expectedMainTurnId: f.runtime.snapshot().turnId })
        expect(explicit.control.phase).toBe('synced')
        expect(f.cancelCount).toBe(1)
    })
    it('persists task stop, rejects changed retries, and keeps new input separate from its held input', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        const project = f.store.harness.importProject('owner', 'machine', '/test', 'Project').project
        const task = f.store.harness.linkSession('owner', project.projectId, f.session.id, 'Task')
        const member = f.store.harness.confirmMemberRuntime('owner', task.taskId, f.session.id, f.runtime.runtimeId)
        const service = new HarnessTaskControlService(f.store, f.service, () => {})
        const request = { action: 'stop' as const, operationId: crypto.randomUUID(), expectedRevision: 0,
            expectedExecutionId: null, expectedRuntimeId: member.runtimeId!, bindingRevision: member.bindingRevision }
        await f.send('old-task-input')
        const stopped = await service.control('owner', task.taskId, request)
        expect(stopped.control.phase).toBe('synced')
        expect(stopped.control.policy).toBe('held')
        expect(f.queue.queue.find(item => item.localId === 'old-task-input')?.held).toBe(true)
        expect((await service.control('owner', task.taskId, request)).operation).toEqual(stopped.operation)
        await expect(service.control('owner', task.taskId, { ...request, action: 'resume' })).rejects.toThrow('operation_mismatch')
        await f.send('independent-task-input')
        expect((await f.queue.waitForMessagesAndGetAsString())?.message).toBe('independent-task-input')
        f.runtime.finishTurn()
        expect(f.queue.pendingLocalIds()).toEqual(['old-task-input'])
        const resumed = await service.control('owner', task.taskId, { ...request, action: 'resume', operationId: crypto.randomUUID(), expectedRevision: stopped.control.revision })
        expect(resumed.control.policy).toBe('open')
        expect((await f.queue.waitForMessagesAndGetAsString())?.message).toBe('old-task-input')
        f.runtime.finishTurn()
    })

    it('keeps a task blocked after a lost stop receipt and queries that original intent without another cancel', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        const project = f.store.harness.importProject('owner', 'machine', '/test', 'Project').project
        const task = f.store.harness.linkSession('owner', project.projectId, f.session.id, 'Task')
        const member = f.store.harness.confirmMemberRuntime('owner', task.taskId, f.session.id, f.runtime.runtimeId)
        const service = new HarnessTaskControlService(f.store, f.service, () => {})
        await f.send('active-task-input')
        await f.queue.waitForMessagesAndGetAsString()
        f.loseControlReply()
        const request = { action: 'stop' as const, operationId: crypto.randomUUID(), expectedRevision: 0,
            expectedExecutionId: null, expectedRuntimeId: member.runtimeId!, bindingRevision: member.bindingRevision }
        const stopped = await service.control('owner', task.taskId, request)
        expect(stopped.control.phase).toBe('unknown')
        await expect(f.send('not-accepted-while-unknown')).rejects.toThrow('control_unsettled')
        const reconstructed = new HarnessTaskControlService(f.store, f.service, () => {})
        expect((await reconstructed.inspect('owner', task.taskId)).phase).toBe('synced')
        expect(f.cancelCount).toBe(1)
        await expect(service.control('foreign', task.taskId, request)).rejects.toThrow('not_found')
    })
    it('confirms frozen retention, then preserves uncertainty if a resumed runtime disappears before consumption', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('frozen')
        await f.service.reconcile(f.session.id)
        expect(f.messages.getQueuedState(f.session.id, ['frozen']).dispatchingLocalIds).toEqual(['frozen'])
        await f.control('stop')
        expect(f.messages.getQueuedState(f.session.id, ['frozen']).queuedLocalIds).toEqual(['frozen'])
        await f.control('resume')
        expect(f.messages.getQueuedState(f.session.id, ['frozen']).dispatchingLocalIds).toEqual(['frozen'])
        f.restartCli()
        await f.service.reconcile(f.session.id)
        expect(f.messages.getQueuedState(f.session.id, ['frozen']).indeterminateLocalIds).toEqual(['frozen'])
        expect(f.queue.pendingLocalIds()).toEqual([])
    })
    it('requires explicit retry for an uncertain row and never auto-replays the retried dispatch', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('uncertain')
        f.restartCli()
        await f.service.reconcile(f.session.id)
        expect((await f.messages.retryIndeterminateMessage(f.session.id, 'uncertain')).status).toBe('retried')
        expect(f.queue.pendingLocalIds()).toEqual(['uncertain'])
        expect(f.messages.replayImmediateQueuedMessages(f.session.id)).toBe(0)
        expect(f.deliveries).toEqual(['uncertain', 'uncertain'])
    })
    it('targets only the owning socket and denies backfill to a retired runtime', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        const oldRuntime = f.runtime.runtimeId
        f.restartCli()
        await f.service.reconcile(f.session.id)
        await f.send('new')
        expect(f.targets).toEqual(['socket-1-new'])
        f.store.messages.addMessage(f.session.id, { role: 'user', content: { type: 'text', text: 'unsent' } }, 'unsent')
        expect(f.messages.getDeliverableMessagesAfter(f.session.id, { afterSeq: 0, limit: 100, now: Date.now(), runtimeId: oldRuntime })).toEqual([])
        expect(f.messages.getDeliverableMessagesAfter(f.session.id, { afterSeq: 0, limit: 100, now: Date.now(), runtimeId: f.runtime.runtimeId }).map(row => row.localId)).toEqual(['unsent'])
    })

    it('retires an unresolved old operation on runtime replacement without replaying uncertain input', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('old')
        const request = f.request('stop')
        f.loseControlReply()
        await f.service.control(f.session.id, 'owner', request)
        f.restartCli()
        await f.service.reconcile(f.session.id)
        expect(f.state()).toMatchObject({ phase: 'synced', policy: 'held', operationId: null })
        await f.control('resume')
        expect(f.queue.size()).toBe(0)
        expect(f.messages.getQueuedState(f.session.id, ['old']).indeterminateLocalIds).toEqual(['old'])
    })
    it('does not execute an old operation again even if a caller updates its expected revision', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.control('stop', 'old-stop')
        await f.control('resume')
        await f.send('active')
        await f.queue.waitForMessagesAndGetAsString()
        await f.service.reconcile(f.session.id)
        f.restartHub()
        await f.service.reconcile(f.session.id)
        const before = f.state()
        await f.service.control(f.session.id, 'owner', f.request('stop', 'old-stop'))
        expect(f.cancelCount).toBe(0)
        expect(f.runtime.isTurnCancelled()).toBe(false)
        expect(f.state()).toEqual(before)
    })
    it('rejects an outdated displayed turn without cancelling the actual new turn', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        const oldView = f.request('stop')
        await f.send('new turn')
        await f.queue.waitForMessagesAndGetAsString()
        await expect(f.service.control(f.session.id, 'owner', oldView)).rejects.toThrow('stale_queue_control')
        expect(f.cancelCount).toBe(0)
        expect(f.runtime.isTurnCancelled()).toBe(false)
        expect(f.state().turnId).toBe(f.runtime.snapshot().turnId)
        expect(f.state().phase).toBe('synced')
    })

    it('does not let stop/resume deliver future scheduled input early', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('future', Date.now() + 60_000)
        await f.control('stop')
        await f.control('resume')
        expect(f.queue.size()).toBe(0)
        f.messages.releaseMatureScheduledMessages(Date.now())
        expect(f.deliveries).toEqual([])
        f.messages.releaseMatureScheduledMessages(Date.now() + 61_000)
        expect(f.deliveries).toEqual(['future'])
    })

    it('does not partially resume a retained queue whose saved mode is missing', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('known')
        f.store.messages.addMessage(f.session.id, { role: 'user', content: { type: 'text', text: 'legacy' } }, 'legacy')
        await f.control('stop')
        await expect(f.control('resume')).rejects.toThrow('queue_mode_unavailable')
        expect(f.queue.peekByLocalId('known')?.held).toBe(true)
        expect(f.messages.getQueuedState(f.session.id, ['known', 'legacy']).heldLocalIds).toEqual(['known', 'legacy'])
    })

    it('fences initial delivery, stops/retains, runs new input, and resumes old input under the same identities', async () => {
        const f = setup()
        await expect(f.send('early')).rejects.toThrow('control_unsettled')
        await f.service.reconcile(f.session.id)
        await f.send('active')
        expect((await f.queue.waitForMessagesAndGetAsString())?.items[0].localId).toBe('active')
        await f.send('old')
        await f.service.reconcile(f.session.id)
        expect((await f.control('stop')).policy).toBe('held')
        expect(f.messages.getQueuedState(f.session.id, ['old']).heldLocalIds).toEqual(['old'])
        await f.send('new')
        expect((await f.queue.waitForMessagesAndGetAsString())?.message).toBe('new')
        f.runtime.finishTurn()
        await f.service.reconcile(f.session.id)
        await f.control('resume')
        expect((await f.queue.waitForMessagesAndGetAsString())?.message).toBe('old')
        expect(f.cancelCount).toBe(1)
    })

    it('reconciles a lost stop receipt with the same operation without cancelling a later turn', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('active')
        await f.queue.waitForMessagesAndGetAsString()
        await f.send('old')
        await f.service.reconcile(f.session.id)
        const request = f.request('stop')
        f.loseControlReply()
        expect((await f.service.control(f.session.id, 'owner', request)).phase).toBe('unknown')
        expect((await f.service.control(f.session.id, 'owner', request)).phase).toBe('synced')
        await f.send('new')
        await f.queue.waitForMessagesAndGetAsString()
        await f.service.control(f.session.id, 'owner', request)
        expect(f.cancelCount).toBe(1)
        expect(f.runtime.isTurnCancelled()).toBe(false)
        expect(f.queue.peekByLocalId('old')?.held).toBe(true)
    })

    it('keeps drafts rejectable while stopping and treats existing localIds as idempotent submissions', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('active')
        await f.queue.waitForMessagesAndGetAsString()
        await f.send('old')
        await f.service.reconcile(f.session.id)
        let finish!: () => void
        f.blockCancel(new Promise<void>(resolve => { finish = resolve }))
        const stopped = f.control('stop')
        await Promise.resolve()
        await expect(f.send('new-draft')).rejects.toThrow('control_unsettled')
        await f.send('old')
        expect(f.deliveries.filter(id => id === 'old')).toHaveLength(1)
        finish()
        await stopped
        expect(f.queue.pendingLocalIds()).toEqual(['old'])
    })

    it('restores frozen rows after both Hub and CLI replacement, retaining order and original mode states', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        for (const [id, mode] of [['a', {}], ['b', { model: null }], ['c', { model: 'original' }]] as const) {
            const msg = f.store.messages.addMessage(f.session.id, { role: 'user', content: { type: 'text', text: id } }, id)
            f.store.queueControls.saveMessageSnapshots(f.session.id, 'owner', [{ localId: id, mode, held: false }])
            f.queue.push(msg.content ? id : '', mode, id)
        }
        await f.control('stop')
        f.restartCli()
        f.restartHub()
        await f.service.reconcile(f.session.id)
        expect(f.queue.pendingLocalIds()).toEqual(['a', 'b', 'c'])
        expect(f.queue.queue.every(row => row.held)).toBe(true)
        await f.control('resume')
        for (const mode of [{}, { model: null }, { model: 'original' }]) {
            expect((await f.queue.waitForMessagesAndGetAsString())?.mode).toEqual(mode)
            f.runtime.finishTurn()
        }
    })

    it('does not replay inputs whose execution receipt was lost across CLI replacement', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('unknown')
        await f.queue.waitForMessagesAndGetAsString()
        f.restartCli()
        await f.service.reconcile(f.session.id)
        expect(f.messages.getQueuedState(f.session.id, ['unknown']).indeterminateLocalIds).toEqual(['unknown'])
        expect(f.queue.size()).toBe(0)
        f.messages.replayImmediateQueuedMessages(f.session.id)
        f.messages.releaseDeliverableQueuedMessages(f.session.id)
        f.messages.releaseMatureScheduledMessages(Date.now())
        expect(f.deliveries).toEqual(['unknown'])
    })

    it('recovers a lost resume commit acknowledgement without resending or changing localIds', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('old')
        await f.control('stop')
        const request = f.request('resume')
        f.loseCommitReply()
        expect((await f.service.control(f.session.id, 'owner', request)).phase).toBe('unknown')
        await f.service.control(f.session.id, 'owner', request)
        expect(f.state().phase).toBe('synced')
        expect(f.queue.pendingLocalIds()).toEqual(['old'])
        expect((await f.queue.waitForMessagesAndGetAsString())?.message).toBe('old')
        expect(f.deliveries).toEqual(['old'])
    })

    it('rejects stale revisions, conflicting operations, and a different namespace', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        const request = f.request('stop')
        await expect(f.service.control(f.session.id, 'other', request)).rejects.toThrow('session_not_found')
        await f.service.control(f.session.id, 'owner', request)
        await expect(f.service.control(f.session.id, 'owner', { ...request, operationId: 'stale' })).rejects.toThrow('stale_queue_control')
        await expect(f.service.control(f.session.id, 'owner', { ...request, action: 'resume' })).rejects.toThrow('operation_conflict')
    })

    it('rejects a delayed cancellation reply from a replaced connection', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('active')
        await f.queue.waitForMessagesAndGetAsString()
        await f.service.reconcile(f.session.id)
        f.replaceDuringControl()
        expect((await f.control('stop')).phase).toBe('unknown')
        expect(f.service.isReady(f.session.id)).toBe(false)
    })

    it('keeps all delivery paths and session-end cleanup from executing frozen input', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('old')
        await f.send('scheduled', Date.now() + 1000)
        await f.control('stop')
        const before = [...f.deliveries]
        expect(f.messages.replayImmediateQueuedMessages(f.session.id)).toBe(0)
        expect(f.messages.releaseDeliverableQueuedMessages(f.session.id, Date.now() + 2000)).toBe(0)
        f.messages.releaseMatureScheduledMessages(Date.now() + 2000)
        expect(f.messages.getDeliverableMessagesAfter(f.session.id, { afterSeq: 0, limit: 100, now: Date.now() + 2000 })).toEqual([])
        expect(f.messages.sweepImmediateQueuedOnSessionEnd(f.session.id, Date.now())).toBeNull()
        expect(f.deliveries).toEqual(before)
        expect(f.store.messages.lookupQueuedMessage(f.session.id, 'old').status).not.toBe('invoked')
    })

    it('cancels a retained item before editing and never edits an already collected batch', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('retained')
        await f.control('stop')
        expect((await f.messages.cancelQueuedMessage(f.session.id, 'retained')).status).toBe('cancelled')
        expect(f.queue.size()).toBe(0)
        await f.send('active')
        await f.queue.waitForMessagesAndGetAsString()
        expect((await f.messages.cancelQueuedMessage(f.session.id, 'active')).status).toBe('busy')
        await f.service.reconcile(f.session.id)
        expect((await f.messages.cancelQueuedMessage(f.session.id, 'active')).status).toBe('invoked')
    })

    it('keeps old queue frozen when DSH falls back to a new native context', async () => {
        const f = setup()
        await f.service.reconcile(f.session.id)
        await f.send('old')
        f.runtime.markContextReset()
        await f.service.reconcile(f.session.id)
        expect(f.state().policy).toBe('held')
        expect(f.queue.peekByLocalId('old')?.held).toBe(true)
    })
})

import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '.'
import type { QueueControl } from '@hapi/protocol'

const initial: QueueControl = {
    revision: 0, policy: 'open', phase: 'synced', runtimeId: 'runtime-1',
    turnId: null, operationId: null, action: null
}
const opened: Store[] = []
const directories: string[] = []
function open(path = ':memory:'): Store {
    const store = new Store(path)
    opened.push(store)
    return store
}
afterEach(() => {
    for (const store of opened.splice(0)) store.close()
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
})
const userMessage = { role: 'user', content: { type: 'text', text: 'queued requirement' } }

describe('durable queue control', () => {
    it('rejects stale and cross-namespace writes, and remains separate from agent state', () => {
        const store = open()
        const session = store.sessions.getOrCreateSession('test', {}, null, 'owner')
        expect(store.queueControls.compareAndSet(session.id, 'other', null, initial)).toBe(false)
        expect(store.queueControls.get(session.id, 'other')).toBeUndefined()
        expect(store.queueControls.compareAndSet(session.id, 'owner', null, initial)).toBe(true)
        expect(store.queueControls.compareAndSet(session.id, 'owner', null, initial)).toBe(false)
        const stopped: QueueControl = { ...initial, revision: 1, policy: 'held', phase: 'stopping', action: 'stop', operationId: 'op' }
        expect(store.queueControls.compareAndSet(session.id, 'owner', 0, stopped)).toBe(true)
        expect(store.queueControls.compareAndSet(session.id, 'owner', 0, stopped)).toBe(false)
        store.sessions.updateSessionAgentState(session.id, { controlledByUser: false }, session.agentStateVersion, 'owner')
        expect(store.sessions.getSession(session.id)?.queueControl).toEqual(stopped)
    })

    it('preserves omitted/default/explicit models and does not mark held messages consumed', () => {
        const store = open()
        const session = store.sessions.getOrCreateSession('models', {}, null, 'owner')
        const modes = [{}, { model: null }, { model: 'provider/model' }]
        modes.forEach((_, i) => store.messages.addMessage(session.id, userMessage, `local-${i}`))
        store.queueControls.saveMessageSnapshots(session.id, 'owner', modes.map((mode, i) => ({ localId: `local-${i}`, mode, held: false })))
        expect(store.queueControls.holdPendingMessages(session.id, 'other')).toBe(0)
        expect(store.queueControls.holdPendingMessages(session.id, 'owner')).toBe(3)
        const held = store.messages.getAllMessages(session.id)
        expect(held.map(message => message.queueMode)).toEqual(modes)
        expect(Object.hasOwn(held[0].queueMode!, 'model')).toBe(false)
        expect(held.every(message => message.queueHeld && message.invokedAt === null)).toBe(true)
        store.queueControls.saveMessageSnapshots(session.id, 'owner', [{ localId: 'local-2', mode: { model: 'different-later-model' }, held: true }])
        expect(store.messages.getAllMessages(session.id)[2].queueMode).toEqual({ model: 'provider/model' })
        // A new requirement does not unfreeze previous requirements.
        store.messages.addMessage(session.id, userMessage, 'new-requirement')
        expect(store.messages.getAllMessages(session.id).at(-1)?.queueHeld).toBeUndefined()
        expect(store.queueControls.releaseHeldMessages(session.id, 'owner')).toBe(3)
        expect(store.messages.getAllMessages(session.id).every(message => !message.queueHeld && message.invokedAt === null)).toBe(true)
    })

    it('refuses to resume missing mode snapshots without partially releasing the queue', () => {
        const store = open()
        const session = store.sessions.getOrCreateSession('missing', {}, null, 'owner')
        store.messages.addMessage(session.id, userMessage, 'known')
        store.messages.addMessage(session.id, userMessage, 'unknown')
        store.queueControls.saveMessageSnapshots(session.id, 'owner', [{ localId: 'known', mode: {}, held: true }])
        store.queueControls.holdPendingMessages(session.id, 'owner')
        expect(() => store.queueControls.releaseHeldMessages(session.id, 'owner')).toThrow('modes are reconciled')
        expect(store.messages.getAllMessages(session.id).every(message => message.queueHeld)).toBe(true)
    })

    it('rolls back the control version and held messages together on transaction failure', () => {
        const store = open()
        const session = store.sessions.getOrCreateSession('rollback', {}, null, 'owner')
        store.messages.addMessage(session.id, userMessage, 'pending')
        expect(() => store.runInTransaction(() => {
            store.queueControls.compareAndSet(session.id, 'owner', null, initial)
            store.queueControls.holdPendingMessages(session.id, 'owner')
            throw new Error('interrupted')
        })).toThrow('interrupted')
        expect(store.queueControls.get(session.id, 'owner')).toBeNull()
        expect(store.messages.getAllMessages(session.id)[0].queueHeld).toBeUndefined()
    })

    it.each([31, 32])('upgrades v%s without consuming messages and retains control facts after reopening', version => {
        const directory = mkdtempSync(join(tmpdir(), 'hapi-queue-control-'))
        directories.push(directory)
        const path = join(directory, 'hub.db')
        const before = open(path)
        const session = before.sessions.getOrCreateSession('migration', {}, null, 'owner')
        before.messages.addMessage(session.id, userMessage, 'pending')
        before.close()
        const legacy = new Database(path)
        if (version === 31) legacy.exec(`
            ALTER TABLE sessions DROP COLUMN queue_control;
            ALTER TABLE messages DROP COLUMN queue_held;
            ALTER TABLE messages DROP COLUMN queue_mode;
        `)
        legacy.exec(`DROP TABLE queue_operations; PRAGMA user_version = ${version}`)
        legacy.close()
        const migrated = open(path)
        expect(migrated.queueControls.get(session.id, 'owner')).toBeNull()
        expect(migrated.messages.getAllMessages(session.id)[0].invokedAt).toBeNull()
        const state: QueueControl = { ...initial, policy: 'held', phase: 'unknown', operationId: 'op', action: 'stop' }
        migrated.queueControls.compareAndSet(session.id, 'owner', null, state)
        const request = { action: 'stop' as const, operationId: 'op', expectedRevision: 0, expectedRuntimeId: 'runtime-1', expectedTurnId: null }
        migrated.queueControls.rememberOperation(session.id, 'owner', request)
        migrated.queueControls.saveMessageSnapshots(session.id, 'owner', [{ localId: 'pending', mode: { model: null }, held: true }])
        migrated.close()
        const restored = open(path)
        expect(restored.sessions.getSession(session.id)?.queueControl).toEqual(state)
        expect(restored.queueControls.getOperation(session.id, 'owner', 'op')).toEqual(request)
        expect(restored.queueControls.getOperation(session.id, 'other', 'op')).toBeUndefined()
        expect(restored.messages.getAllMessages(session.id)[0]).toMatchObject({ queueHeld: true, queueMode: { model: null }, invokedAt: null })
    })
})

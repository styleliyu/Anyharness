import { describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import { PROTOCOL_VERSION } from '@hapi/protocol'
import { registerSessionHandlers } from './handlers/cli/sessionHandlers'
import { registerMachineHandlers } from './handlers/cli/machineHandlers'
import type { CliSocketWithData } from './socketTypes'
import type { Store } from '../store'

function createFakeSocket() {
    const emitter = new EventEmitter()
    const emitted: Array<{ event: string; payload: unknown }> = []
    const socket = {
        id: 'sock-stage3',
        data: { namespace: 'default' },
        on(event: string, listener: (...args: unknown[]) => void) {
            emitter.on(event, listener)
            return socket
        },
        emit(event: string, payload?: unknown) {
            emitted.push({ event, payload })
            return true
        },
        to() {
            return { emit() { return true } }
        },
    } as unknown as CliSocketWithData
    return {
        socket,
        emitted,
        trigger: (event: string, payload: unknown) => emitter.emit(event, payload),
    }
}

describe('v0.16.0 Stage 3 Socket /cli Zod & PROTOCOL_VERSION validation', () => {
    it('rejects malformed session-alive and session-end payloads via Zod', () => {
        const { socket, trigger } = createFakeSocket()
        const aliveCalls: unknown[] = []
        const endCalls: unknown[] = []

        registerSessionHandlers(socket, {
            store: {} as Store,
            resolveSessionAccess: () => ({
                ok: true,
                value: {
                    id: 's1',
                    namespace: 'default',
                    metadata: null,
                } as never,
            }),
            emitAccessError: () => {},
            onSessionAlive: (p) => aliveCalls.push(p),
            onSessionEnd: (p) => endCalls.push(p),
        })

        // Malformed payloads that bypass naive typeof checks:
        trigger('session-alive', { sid: '', time: Date.now() })
        trigger('session-alive', { sid: 's1', time: Number.NaN })
        trigger('session-alive', { sid: 's1', time: Date.now(), thinking: 'yes' })
        trigger('session-alive', { sid: 's1', time: Date.now(), mode: 'bogus' })
        trigger('session-alive', { sid: 's1', time: Date.now(), permissionMode: 'not-a-mode' })
        expect(aliveCalls.length).toBe(0)

        trigger('session-end', { sid: '', time: Date.now() })
        trigger('session-end', { sid: 's1', time: Number.POSITIVE_INFINITY })
        trigger('session-end', { sid: 's1', time: Date.now(), reason: 'bogus-reason' })
        expect(endCalls.length).toBe(0)

        // Valid payloads pass:
        trigger('session-alive', { sid: 's1', time: Date.now(), thinking: true, mode: 'remote', permissionMode: 'default' })
        trigger('session-end', { sid: 's1', time: Date.now(), reason: 'completed' })
        expect(aliveCalls.length).toBe(1)
        expect(endCalls.length).toBe(1)
    })

    it('rejects malformed machine-alive payloads via Zod', () => {
        const { socket, trigger } = createFakeSocket()
        const machineAliveCalls: unknown[] = []

        registerMachineHandlers(socket, {
            store: {} as Store,
            resolveMachineAccess: () => ({
                ok: true,
                value: { id: 'm1', namespace: 'default' } as never,
            }),
            emitAccessError: () => {},
            onMachineAlive: (p) => machineAliveCalls.push(p),
        })

        trigger('machine-alive', { machineId: '', time: Date.now() })
        trigger('machine-alive', { machineId: 'm1', time: Number.NaN })
        trigger('machine-alive', { machineId: 'm1', time: -1 })
        expect(machineAliveCalls.length).toBe(0)

        trigger('machine-alive', { machineId: 'm1', time: Date.now() })
        expect(machineAliveCalls.length).toBe(1)
    })

    it('validates PROTOCOL_VERSION in /cli socket handshake middleware', async () => {
        const { validateCliHandshakeProtocolVersion } = await import('./server')
        expect(validateCliHandshakeProtocolVersion({ protocolVersion: PROTOCOL_VERSION })).toBeNull()
        expect(validateCliHandshakeProtocolVersion({ protocolVersion: PROTOCOL_VERSION + 1 })).toBeInstanceOf(Error)
        expect(validateCliHandshakeProtocolVersion({ protocolVersion: '1' })).toBeInstanceOf(Error)
        expect(validateCliHandshakeProtocolVersion({ protocolVersion: 0 })).toBeInstanceOf(Error)
    })
})

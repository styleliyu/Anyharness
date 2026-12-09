import { z } from 'zod'
import type { StoredMachine, StoredSession } from '../../../store'
import type { RpcRegistry } from '../../rpcRegistry'
import type { CliSocketWithData } from '../../socketTypes'
import type { AccessErrorReason, AccessResult } from './types'

const rpcRegisterSchema = z.object({
    method: z.string().min(1)
})

const rpcUnregisterSchema = z.object({
    method: z.string().min(1)
})

export type RpcHandlersDeps = {
    rpcRegistry: RpcRegistry
    resolveSessionAccess: (sessionId: string, opts?: { fresh?: boolean }) => AccessResult<StoredSession>
    resolveMachineAccess: (machineId: string) => AccessResult<StoredMachine>
    emitAccessError: (scope: 'session' | 'machine', id: string, reason: AccessErrorReason) => void
}

export function registerRpcHandlers(socket: CliSocketWithData, deps: RpcHandlersDeps): void {
    const { rpcRegistry, resolveSessionAccess, resolveMachineAccess, emitAccessError } = deps

    socket.on('rpc-register', (data: unknown) => {
        const parsed = rpcRegisterSchema.safeParse(data)
        if (!parsed.success) {
            return
        }
        const method = parsed.data.method
        const colonIdx = method.indexOf(':')
        if (colonIdx <= 0) {
            return
        }
        const targetId = method.slice(0, colonIdx)
        const sessionAccess = resolveSessionAccess(targetId)
        if (sessionAccess.ok) {
            rpcRegistry.register(socket, method)
            return
        }
        const machineAccess = resolveMachineAccess(targetId)
        if (machineAccess.ok) {
            rpcRegistry.register(socket, method)
            return
        }
        if (sessionAccess.reason === 'access-denied') {
            emitAccessError('session', targetId, 'access-denied')
        } else if (machineAccess.reason === 'access-denied') {
            emitAccessError('machine', targetId, 'access-denied')
        }
    })

    socket.on('rpc-unregister', (data: unknown) => {
        const parsed = rpcUnregisterSchema.safeParse(data)
        if (!parsed.success) {
            return
        }
        rpcRegistry.unregister(socket, parsed.data.method)
    })
}

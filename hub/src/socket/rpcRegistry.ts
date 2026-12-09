import type { Socket } from 'socket.io'

type SocketMethodEntry = {
    namespace: string
    methods: Set<string>
}

export class RpcRegistry {
    private readonly methodToSocketId: Map<string, Map<string, string>> = new Map()
    private readonly socketIdToMethods: Map<string, SocketMethodEntry> = new Map()

    private resolveSocketNamespace(socket: Socket): string | null {
        const ns = (socket.data as { namespace?: unknown } | undefined)?.namespace
        return typeof ns === 'string' && ns.length > 0 ? ns : null
    }

    register(socket: Socket, method: string): void {
        const namespace = this.resolveSocketNamespace(socket)
        if (!namespace || !method) {
            return
        }

        let bucket = this.methodToSocketId.get(namespace)
        if (!bucket) {
            bucket = new Map()
            this.methodToSocketId.set(namespace, bucket)
        }
        bucket.set(method, socket.id)

        const existing = this.socketIdToMethods.get(socket.id)
        if (existing && existing.namespace === namespace) {
            existing.methods.add(method)
        } else {
            this.socketIdToMethods.set(socket.id, { namespace, methods: new Set([method]) })
        }
    }

    unregister(socket: Socket, method: string): void {
        const entry = this.socketIdToMethods.get(socket.id)
        const namespace = entry?.namespace ?? this.resolveSocketNamespace(socket)
        if (namespace) {
            const bucket = this.methodToSocketId.get(namespace)
            if (bucket && bucket.get(method) === socket.id) {
                bucket.delete(method)
                if (bucket.size === 0) {
                    this.methodToSocketId.delete(namespace)
                }
            }
        }

        if (entry) {
            entry.methods.delete(method)
            if (entry.methods.size === 0) {
                this.socketIdToMethods.delete(socket.id)
            }
        }
    }

    unregisterAll(socket: Socket): void {
        const entry = this.socketIdToMethods.get(socket.id)
        if (!entry) {
            return
        }
        const bucket = this.methodToSocketId.get(entry.namespace)
        if (bucket) {
            for (const method of entry.methods) {
                if (bucket.get(method) === socket.id) {
                    bucket.delete(method)
                }
            }
            if (bucket.size === 0) {
                this.methodToSocketId.delete(entry.namespace)
            }
        }
        this.socketIdToMethods.delete(socket.id)
    }

    getSocketIdForMethod(method: string, namespace: string): string | null {
        if (!namespace || !method) {
            return null
        }
        return this.methodToSocketId.get(namespace)?.get(method) ?? null
    }
}

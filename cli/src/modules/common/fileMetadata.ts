import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DirectoryEntry, FileMetadataEntry, ListDirectoryResponse } from '@hapi/protocol/apiTypes'

const METADATA_CONCURRENCY = 16
// Same budget as ripgrep, including time spent waiting for a slot or validating paths.
const METADATA_TIMEOUT_MS = 25_000
let active = 0
const waiting = new Set<() => Promise<void>>()

type MetadataRequest = { connection: AbortSignal; signal: AbortSignal }

export async function withMetadataRequest<T>(
    connection: AbortSignal,
    run: (request: MetadataRequest) => Promise<T>,
    operation: 'File listing' | 'File search' = 'File listing',
): Promise<T> {
    if (connection.aborted) throw new Error(`${operation} canceled`)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`${operation} timed out`)), METADATA_TIMEOUT_MS)
    const cancel = () => {
        clearTimeout(timer)
        controller.abort(new Error(`${operation} canceled`))
    }
    connection.addEventListener('abort', cancel, { once: true })
    try {
        const result = await run({ connection, signal: controller.signal })
        controller.signal.throwIfAborted()
        return result
    } catch (error) {
        controller.signal.throwIfAborted()
        throw error
    } finally {
        clearTimeout(timer)
        connection.removeEventListener('abort', cancel)
        controller.abort()
    }
}

function dispatchMetadata(): void {
    while (active < METADATA_CONCURRENCY && waiting.size) {
        const start = waiting.values().next().value!
        waiting.delete(start)
        active++
        // An aborted caller can return immediately, but the OS call still occupies this slot.
        void start().finally(() => {
            active--
            dispatchMetadata()
        })
    }
}

/** One queue entry per batch. Rejoin at the tail so a large directory cannot starve a small request. */
export function mapFileMetadata<T, U>(
    items: T[],
    inspect: (item: T) => Promise<U>,
    signal?: AbortSignal,
): Promise<U[]> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (items.length === 0) return Promise.resolve([])
    return new Promise((resolve, reject) => {
        const results: U[] = new Array(items.length)
        let next = 0
        let completed = 0
        let settled = false
        function finish() {
            settled = true
            waiting.delete(start)
            signal?.removeEventListener('abort', cancel)
        }
        function fail(error: unknown) {
            if (settled) return
            finish()
            // A stalled inspector should retain only its current item, not the entire directory.
            items = []
            results.length = 0
            reject(error)
        }
        function cancel() {
            fail(signal?.reason)
        }
        async function start(): Promise<void> {
            const index = next++
            if (next < items.length) waiting.add(start)
            try {
                const result = await inspect(items[index])
                if (settled) return
                results[index] = result
                if (++completed === items.length) {
                    finish()
                    resolve(results)
                }
            } catch (error) {
                fail(error)
            }
        }
        signal?.addEventListener('abort', cancel, { once: true })
        waiting.add(start)
        dispatchMetadata()
    })
}

export async function withMetadataSlot<T>(inspect: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const [result] = await mapFileMetadata([undefined], inspect, signal)
    return result
}

/** Search requests can contain aliases. Preserve all original positions, including missing files. */
export async function mapDistinctFilePaths<T extends string | null, U>(
    paths: T[],
    inspect: (path: T) => Promise<U>,
    signal: AbortSignal,
): Promise<U[]> {
    const indices = new Map<T, number>()
    for (const path of paths) {
        if (!indices.has(path)) indices.set(path, indices.size)
    }
    const results = await mapFileMetadata([...indices.keys()], inspect, signal)
    return paths.map(path => results[indices.get(path)!])
}

type FileDetails = Omit<FileMetadataEntry, 'path'>

async function readDetails(path: string, followLinks: boolean): Promise<FileDetails> {
    try {
        const info = await (followLinks ? stat(path) : lstat(path))
        if (info.isSymbolicLink()) return { type: 'other' }
        return {
            type: info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other',
            size: info.size,
            modified: info.mtime.getTime(),
        }
    } catch {
        return {}
    }
}

/** Deduplicate canonical targets only within a single authorized search request. */
export async function statSearchResults(
    paths: string[],
    resolved: (string | null)[],
    signal: AbortSignal,
): Promise<FileMetadataEntry[]> {
    const details = await mapDistinctFilePaths(resolved, async path => path === null ? {} : readDetails(path, true), signal)
    return paths.map((path, i) => ({ path, ...details[i] }))
}

type PendingRead<T> = {
    connection?: AbortSignal
    controller: AbortController
    subscribers: number
    result: Promise<T>
}

/** Each authorized caller has its own deadline. Only the last caller cancels a shared read. */
export function createSharedFileRead<T>() {
    const pending = new Map<string, PendingRead<T>>()
    return (key: string, start: (signal: AbortSignal) => Promise<T>, request?: Partial<MetadataRequest>): Promise<T> => {
        const signal = request?.signal
        if (signal?.aborted) return Promise.reject(signal.reason)
        let read = pending.get(key)
        if (!read || read.connection !== request?.connection) {
            const controller = new AbortController()
            read = {
                connection: request?.connection,
                controller,
                subscribers: 0,
                result: start(controller.signal),
            }
            pending.set(key, read)
        }
        const shared = read
        shared.subscribers++
        return new Promise((resolve, reject) => {
            let settled = false
            function release() {
                if (settled) return
                settled = true
                signal?.removeEventListener('abort', cancel)
                const last = --shared.subscribers === 0
                // A retry after timeout starts fresh, even if later subscribers are still waiting.
                if ((last || signal?.aborted) && pending.get(key) === shared) pending.delete(key)
                if (last) shared.controller.abort()
            }
            function cancel() {
                release()
                reject(signal?.reason)
            }
            signal?.addEventListener('abort', cancel, { once: true })
            shared.result.then(value => {
                release()
                resolve(value)
            }, error => {
                release()
                reject(error)
            })
        })
    }
}

export function createDirectoryReader() {
    const share = createSharedFileRead<ListDirectoryResponse>()
    return (workspace: string, path: string, request?: MetadataRequest) =>
        share(JSON.stringify([workspace, path]), signal => readDirectory(path, signal), request)
}

async function readDirectory(path: string, signal: AbortSignal): Promise<ListDirectoryResponse> {
    const entries = await withMetadataSlot(() => readdir(path, { withFileTypes: true }), signal)
    const rows = await mapFileMetadata(entries, async (entry): Promise<DirectoryEntry> => {
        const { name } = entry
        if (entry.isSymbolicLink()) return { name, type: 'other' }
        const type = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
        const details = await readDetails(join(path, name), false)
        return { name, ...details, type: details.type ?? type }
    }, signal)
    signal.throwIfAborted()
    rows.sort((a, b) => {
        if (a.type === 'directory' && b.type !== 'directory') return -1
        if (a.type !== 'directory' && b.type === 'directory') return 1
        return a.name.localeCompare(b.name)
    })
    return { success: true, entries: rows }
}

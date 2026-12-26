import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { ApiMachineClient } from '@/api/apiMachine'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import type { Machine } from '@/api/types'
import { registerDirectoryHandlers } from './handlers/directories'
import { registerWorkspaceFileHandlers } from './workspaceFileHandlers'
import { mapFileMetadata } from './fileMetadata'

const fs = vi.hoisted(() => ({
    readdir: vi.fn(),
    lstat: vi.fn(),
    stat: vi.fn(),
    realpath: vi.fn(),
}))
vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>(), ...fs }))
vi.mock('socket.io-client', () => ({ io: vi.fn() }))
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }))

const root = tmpdir()
const file = (name: string) => ({
    name, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
})
const details = { ...file('example'), size: 17, mtime: new Date(10) }
const directory = { ...details, isFile: () => false, isDirectory: () => true }
const link = (name: string) => ({ ...file(name), isFile: () => false, isSymbolicLink: () => true })

function deferred<T>() {
    let release!: (value: T) => void
    const result = new Promise<T>(resolve => { release = resolve })
    return { result, release }
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

function setup(archived: boolean) {
    const manager = new RpcHandlerManager({ scopePrefix: 'test' })
    if (archived) {
        registerWorkspaceFileHandlers(manager, {
            resolveForCheck: path => fs.realpath(path),
            isWithinSpawnRoots: () => true,
        })
    } else {
        registerDirectoryHandlers(manager, root)
    }
    const list = () => call(manager, archived ? RPC_METHODS.WorkspaceListDirectory : RPC_METHODS.ListDirectory)
    const inspect = (paths: string[]) => call(manager, archived ? RPC_METHODS.WorkspaceStatFiles : RPC_METHODS.StatFiles, paths)
    return { manager, list, inspect }
}

function machine() {
    const client = new ApiMachineClient('test', { id: 'test' } as Machine, [root])
    const manager = (client as unknown as { rpcHandlerManager: RpcHandlerManager }).rpcHandlerManager
    return { client, manager }
}

async function call(manager: RpcHandlerManager, method: string, paths?: string[], includeHidden = false) {
    const response = await manager.handleRequest({
        method: 'test:' + method,
        params: JSON.stringify({ cwd: root, path: root, paths, includeHidden }),
    })
    return JSON.parse(response)
}

describe('directory listings and metadata cancellation', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        fs.readdir.mockReset().mockResolvedValue([file('fresh')])
        fs.lstat.mockReset().mockResolvedValue(details)
        fs.stat.mockReset().mockResolvedValue(details)
        fs.realpath.mockReset().mockImplementation(async (path: string) => path)
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it.each([false, true])('keeps unreadable entries and links in a directory larger than a stat batch (archived: %s)', async archived => {
        const { list, inspect } = setup(archived)
        const paths = Array.from({ length: 501 }, (_, i) => 'file-' + i)
        const unreadable = '不可读 🌱'
        fs.readdir.mockResolvedValue([
            ...paths.map(file), file(unreadable), { ...directory, name: '仓库 🚀' }, link('链接'),
        ])
        fs.lstat.mockImplementation(async (path: string) => {
            if (path === join(root, unreadable)) throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
            return path === join(root, '仓库 🚀') ? directory : details
        })
        const listing = await list()
        expect(listing.success).toBe(true)
        expect(listing.entries).toHaveLength(504)
        expect(listing.entries[0]).toMatchObject({ name: '仓库 🚀', type: 'directory' })
        expect(listing.entries).toContainEqual({ name: unreadable, type: 'file' })
        expect(listing.entries).toContainEqual({ name: '链接', type: 'other' })
        expect(fs.lstat).not.toHaveBeenCalledWith(join(root, '链接'))
        expect(await inspect(paths)).toMatchObject({ success: false, error: 'Invalid file paths' })
        expect(fs.stat).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each([false, true])('reports a failed directory read and accepts an empty retry (archived: %s)', async archived => {
        const { list } = setup(archived)
        fs.readdir.mockRejectedValueOnce(new Error('EACCES')).mockResolvedValueOnce([])
        expect(await list()).toMatchObject({ success: false, error: expect.any(String) })
        expect(await list()).toEqual({ success: true, entries: [] })
        expect(fs.readdir).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each(['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EIO'])('reports an unavailable session root (%s) without losing per-file fallback', async code => {
        const { inspect } = setup(false)
        const error = Object.assign(new Error(code + ' ' + root), { code })
        fs.realpath.mockRejectedValueOnce(error)
        const result = await inspect(['name'])
        expect(result.success).toBe(false)
        expect(result.error).not.toContain(root)
        if (code === 'EACCES' || code === 'EPERM') expect(result.error).toMatch(/permission denied/i)
        expect(fs.stat).not.toHaveBeenCalled()
        fs.realpath.mockResolvedValueOnce(root).mockRejectedValueOnce(error)
        expect(await inspect(['name', 'other'])).toMatchObject({
            success: true,
            entries: [{ path: 'name' }, { path: 'other', size: 17 }],
        })
        expect(fs.stat).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each([false, true])('does not share an in-flight directory with a reconnect (archived: %s)', async archived => {
        const { manager, list } = setup(archived)
        const original = deferred<ReturnType<typeof file>[]>()
        const replacement = deferred<ReturnType<typeof file>[]>()
        fs.readdir.mockReturnValueOnce(original.result).mockReturnValueOnce(replacement.result)
        const old = Promise.all([list(), list()])
        await tick()
        manager.onSocketDisconnect()
        const fresh = list()
        await tick()
        original.release([file('old')])
        await tick()
        const duplicate = list()
        await tick()
        replacement.release([file('fresh')])
        for (const result of await old) {
            expect(result).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
        }
        for (const result of await Promise.all([fresh, duplicate])) {
            expect(result).toMatchObject({ success: true, entries: [{ name: 'fresh' }] })
        }
        expect(fs.readdir).toHaveBeenCalledTimes(2)
        expect(fs.lstat).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each([false, true])('cancels queued rows but counts unfinished I/O against the limit (archived: %s)', async archived => {
        const { manager, inspect } = setup(archived)
        const pending = deferred<typeof details>()
        fs.stat.mockImplementation(() => pending.result)
        let settled = false
        const old = inspect(Array.from({ length: 40 }, (_, i) => 'old-' + i)).then(value => {
            settled = true
            return value
        })
        await tick()
        manager.onSocketDisconnect()
        const fresh = inspect(['new'])
        await tick()
        const beforeRelease = { settled, calls: fs.stat.mock.calls.length }
        pending.release(details)
        const [oldResult, newResult] = await Promise.all([old, fresh])
        expect(beforeRelease).toEqual({ settled: true, calls: 16 })
        expect(oldResult).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
        expect(newResult).toMatchObject({ success: true, entries: [{ path: 'new', size: 17 }] })
        expect(fs.stat).toHaveBeenCalledTimes(17)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('counts path checking against the deadline and leaves a later directory subscriber alive', async () => {
        const { list } = setup(true)
        const validating = deferred<string>()
        const shared = deferred<ReturnType<typeof file>[]>()
        fs.realpath.mockReturnValueOnce(validating.result)
        fs.readdir.mockReturnValueOnce(shared.result)
        let timedOut = false
        const first = list().then(value => {
            timedOut = true
            return value
        })
        vi.advanceTimersByTime(20_000)
        validating.release(root)
        await tick()
        const second = list()
        await tick()
        vi.advanceTimersByTime(5_000)
        await tick()
        const early = timedOut
        const retry = list()
        await tick()
        shared.release([file('shared')])
        const [a, b, c] = await Promise.all([first, second, retry])
        expect(early).toBe(true)
        expect(a).toMatchObject({ success: false, error: expect.stringMatching(/timed out/i) })
        expect(b).toMatchObject({ success: true, entries: [{ name: 'shared' }] })
        expect(c).toMatchObject({ success: true, entries: [{ name: 'fresh' }] })
        expect(fs.readdir).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('does not return an empty success or start file checks after a path lookup times out', async () => {
        const { inspect } = setup(false)
        const validating = deferred<string>()
        fs.realpath.mockReturnValueOnce(validating.result)
        const result = inspect(['old'])
        vi.advanceTimersByTime(25_000)
        await tick()
        validating.release(root)
        expect(await result).toMatchObject({ success: false, error: expect.stringMatching(/timed out/i) })
        expect(fs.stat).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('drops a timed-out request before its first slot becomes available', async () => {
        const { inspect } = setup(true)
        const pending = deferred<void>()
        const busy = mapFileMetadata(Array.from({ length: 16 }), () => pending.result)
        const result = inspect(['old'])
        vi.advanceTimersByTime(25_000)
        await tick()
        pending.release()
        await busy
        expect(await result).toMatchObject({ success: false, error: expect.stringMatching(/timed out/i) })
        expect(fs.realpath).not.toHaveBeenCalled()
        expect(fs.stat).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('retries the same directory after its last subscriber times out and removes listeners', async () => {
        const { manager, list } = setup(false)
        const signal = manager.fileSearchSignal
        const remove = vi.spyOn(signal, 'removeEventListener')
        const previous = deferred<ReturnType<typeof file>[]>()
        fs.readdir.mockReturnValueOnce(previous.result)
        const first = list()
        await tick()
        vi.advanceTimersByTime(25_000)
        const fresh = list()
        await tick()
        previous.release([file('old')])
        expect(await first).toMatchObject({ success: false, error: expect.stringMatching(/timed out/i) })
        expect(await fresh).toMatchObject({ success: true, entries: [{ name: 'fresh' }] })
        expect(fs.lstat).toHaveBeenCalledTimes(1)
        expect(remove).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('stops before checking the workspace child when disconnected during root resolution', async () => {
        const { manager, list } = setup(true)
        const pending = deferred<string>()
        fs.realpath.mockReturnValueOnce(pending.result)
        const result = list()
        manager.onSocketDisconnect()
        pending.release(root)
        await tick()
        expect(await result).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
        expect(fs.realpath).toHaveBeenCalledTimes(1)
        expect(fs.readdir).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('limits machine directory inspection and drops queued entries on shutdown', async () => {
        const { client, manager } = machine()
        const pending = deferred<typeof details>()
        fs.stat.mockResolvedValueOnce({ isDirectory: () => true }).mockReturnValue(pending.result)
        fs.readdir.mockResolvedValueOnce(Array.from({ length: 70 }, (_, i) => file('file-' + i)))
        const listing = call(manager, RPC_METHODS.ListMachineDirectory)
        await tick()
        client.shutdown()
        await tick()
        pending.release(details)
        expect(await listing).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
        expect(fs.stat).toHaveBeenCalledTimes(17)
        expect(fs.stat).toHaveBeenCalledWith(join(root, 'file-0'))
        expect(vi.getTimerCount()).toBe(0)
    })

    it('keeps machine listing filters independent and classifies Git folders before files', async () => {
        const { client, manager } = machine()
        fs.stat.mockImplementation(async (path: string) => path === root ? directory : details)
        fs.readdir.mockResolvedValue([file('a.txt'), { ...directory, name: 'project' }, file('.hidden')])
        try {
            const [normal, hidden] = await Promise.all([
                call(manager, RPC_METHODS.ListMachineDirectory),
                call(manager, RPC_METHODS.ListMachineDirectory, undefined, true),
            ])
            expect(normal).toMatchObject({ success: true, entries: [
                { name: 'project', type: 'directory', isGitRepo: true },
                { name: 'a.txt', type: 'file', isGitRepo: false, size: 17, modified: 10 },
            ] })
            expect(hidden.entries).toHaveLength(3)
            expect(hidden.entries).toContainEqual(expect.objectContaining({ name: '.hidden' }))
            expect(vi.getTimerCount()).toBe(0)
        } finally {
            client.shutdown()
        }
    })

    it('keeps useful machine rows after an unavailable listing and checks links by their targets', async () => {
        const { client, manager } = machine()
        const alias = join(root, '关联项目 🌱')
        const target = join(root, 'target')
        fs.realpath.mockImplementation(async (path: string) => path === alias ? target : path)
        fs.readdir.mockRejectedValueOnce(new Error('temporary I/O failure')).mockResolvedValueOnce([
            link('关联项目 🌱'), link('已断开的链接'), file('不可读'), file('.隐藏'),
        ]).mockResolvedValueOnce([])
        fs.stat.mockImplementation(async (path: string) => {
            if (path === root || path === target) return directory
            if (path === join(target, '.git')) return details
            throw new Error('unavailable')
        })
        try {
            const list = () => call(manager, RPC_METHODS.ListMachineDirectory)
            expect(await list()).toMatchObject({ success: false, error: expect.any(String) })
            const result = await list()
            expect(result.success).toBe(true)
            expect(result.entries).toHaveLength(3)
            expect(result.entries[0]).toMatchObject({ name: '关联项目 🌱', type: 'directory', isGitRepo: true })
            expect(result.entries).toContainEqual(expect.objectContaining({ name: '已断开的链接', type: 'other' }))
            expect(result.entries).toContainEqual(expect.objectContaining({ name: '不可读', type: 'file' }))
            expect(fs.stat).not.toHaveBeenCalledWith(alias)
            expect(await list()).toEqual({ success: true, entries: [] })
            expect(vi.getTimerCount()).toBe(0)
        } finally {
            client.shutdown()
        }
    })

    it('stops before probing Git when the machine workspace roots change during a directory stat', async () => {
        const { client, manager } = machine()
        vi.spyOn(client, 'updateMachineMetadata').mockResolvedValue()
        const pending = deferred<typeof directory>()
        fs.stat.mockResolvedValueOnce(directory).mockReturnValueOnce(pending.result)
        fs.readdir.mockResolvedValue([{ ...directory, name: 'project' }])
        try {
            const listing = call(manager, RPC_METHODS.ListMachineDirectory)
            await tick()
            await client.updateWorkspaceRoots([join(root, 'new-root')])
            pending.release(directory)
            await tick()
            expect(await listing).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
            expect(fs.stat).toHaveBeenCalledTimes(2)
            expect(vi.getTimerCount()).toBe(0)
        } finally {
            pending.release(directory)
            client.shutdown()
        }
    })
})

import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { mapFileMetadata } from './fileMetadata'
import { registerRipgrepHandlers } from './handlers/ripgrep'
import { registerWorkspaceFileHandlers } from './workspaceFileHandlers'

const { realpath, spawn } = vi.hoisted(() => ({ realpath: vi.fn(), spawn: vi.fn() }))
vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>(), realpath }))
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn }))
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }))

const root = tmpdir()
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

function blockedPath() {
    let finish!: (path: string) => void
    const pending = new Promise<string>(resolve => { finish = resolve })
    return { pending, release: () => finish(root) }
}

function fixture(archived: boolean) {
    const manager = new RpcHandlerManager({ scopePrefix: 'test' })
    if (archived) {
        registerWorkspaceFileHandlers(manager, { resolveForCheck: realpath, isWithinSpawnRoots: () => true })
    } else {
        registerRipgrepHandlers(manager, root)
    }
    const child = Object.assign(new EventEmitter(), {
        pid: 123, exitCode: null, signalCode: null,
        stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true),
    })
    spawn.mockReturnValue(child)
    const search = () => manager.handleRequest({
        method: 'test:' + (archived ? RPC_METHODS.WorkspaceRipgrep : RPC_METHODS.Ripgrep),
        params: JSON.stringify({ cwd: root, args: ['--files'], fileSearch: { query: '', limit: 200 } }),
    }).then(result => JSON.parse(result))
    return { manager, child, search }
}

describe.each([false, true])('file search RPC deadlines (archived: %s)', archived => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        realpath.mockReset().mockResolvedValue(root)
        spawn.mockReset()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('never launches a search after slow path validation has exceeded its budget', async () => {
        const { search } = fixture(archived)
        const path = blockedPath()
        realpath.mockReturnValueOnce(path.pending)
        let settled = false
        const result = search().then(value => { settled = true; return value })
        vi.advanceTimersByTime(25_000)
        await tick()
        const returnedBeforeDisk = settled
        path.release()
        await tick()
        expect(returnedBeforeDisk).toBe(true)
        expect(await result).toMatchObject({ success: false, error: 'File search timed out' })
        expect(spawn).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('uses only the remaining time for ripgrep and closes both pipes', async () => {
        const { child, search } = fixture(archived)
        const path = blockedPath()
        realpath.mockReturnValueOnce(path.pending)
        const result = search()
        vi.advanceTimersByTime(20_000)
        path.release()
        await tick()
        expect(spawn).toHaveBeenCalledOnce()
        vi.advanceTimersByTime(4_999)
        expect(child.kill).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
        expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
        expect(child.stdout.destroyed && child.stderr.destroyed).toBe(true)
        expect(await result).toMatchObject({ success: false, error: 'File search timed out' })
        expect(vi.getTimerCount()).toBe(0)
    })

    it('does not stop a later independently checked subscriber at the first deadline', async () => {
        const { child, search } = fixture(archived)
        const path = blockedPath()
        realpath.mockReturnValueOnce(path.pending)
        const first = search()
        vi.advanceTimersByTime(20_000)
        path.release()
        await tick()
        const second = search()
        await tick()
        expect(realpath).toHaveBeenCalledTimes(2)
        expect(spawn).toHaveBeenCalledOnce()
        vi.advanceTimersByTime(5_000)
        expect(await first).toMatchObject({ success: false, error: 'File search timed out' })
        expect(child.kill).not.toHaveBeenCalled()
        child.stdout.write('file.kt\n')
        child.emit('close', 0)
        expect(await second).toMatchObject({ success: true, stdout: 'file.kt\n' })
        expect(vi.getTimerCount()).toBe(0)
    })

    it('keeps the outstanding disk slot until completion and starts only the reconnected search', async () => {
        const { child, manager, search } = fixture(archived)
        const busy = blockedPath()
        const batch = mapFileMetadata(Array(15).fill(null), () => busy.pending)
        const path = blockedPath()
        realpath.mockReturnValueOnce(path.pending)
        const old = Promise.all([search(), search()])
        manager.onSocketDisconnect()
        const fresh = search()
        await tick()
        const callsBeforeDisk = realpath.mock.calls.length
        path.release()
        await tick()
        busy.release()
        await batch
        await tick()
        child.emit('close', 0)
        expect(callsBeforeDisk).toBe(1)
        expect(realpath).toHaveBeenCalledTimes(2)
        expect(spawn).toHaveBeenCalledOnce()
        for (const value of await old) expect(value).toMatchObject({ success: false, error: 'File search canceled' })
        expect(await fresh).toMatchObject({ success: true })
        expect(vi.getTimerCount()).toBe(0)
    })
})

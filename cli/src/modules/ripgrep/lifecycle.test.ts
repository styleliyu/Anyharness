import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { ApiMachineClient } from '@/api/apiMachine'
import type { Machine } from '@/api/types'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { createRipgrepRunner, registerRipgrepHandlers } from '../common/handlers/ripgrep'
import { registerWorkspaceFileHandlers } from '../common/workspaceFileHandlers'
import { run, runFileSearch } from './index'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))
vi.mock('node:child_process', async original => ({
    ...await original<typeof import('node:child_process')>(),
    spawn: spawnMock,
}))
vi.mock('socket.io-client', () => ({ io: vi.fn() }))

function mockChild() {
    const child = Object.assign(new EventEmitter(), {
        pid: 123,
        exitCode: null,
        signalCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(() => true),
    })
    spawnMock.mockReturnValueOnce(child)
    return child
}

function requestSearch(manager: RpcHandlerManager, method: string, fileSearch = true) {
    return manager.handleRequest({
        method: `test:${method}`,
        params: JSON.stringify({
            cwd: tmpdir(), args: ['--files'],
            ...(fileSearch ? { fileSearch: { query: 'file', limit: 5 } } : {}),
        }),
    }).then(result => JSON.parse(result))
}

describe('ripgrep child lifecycle', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        spawnMock.mockReset()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it.each([true, false])('stops an active session search at socket disconnect (filtered: %s)', async filtered => {
        const manager = new RpcHandlerManager({ scopePrefix: 'test' })
        registerRipgrepHandlers(manager, tmpdir())
        const child = mockChild()
        const result = requestSearch(manager, RPC_METHODS.Ripgrep, filtered)
        await vi.waitFor(() => expect(spawnMock.mock.calls.length).toBe(1))
        manager.onSocketDisconnect()
        try {
            expect(child.kill).toHaveBeenCalledWith('SIGKILL')
            expect(child.stdout.destroyed && child.stderr.destroyed).toBe(true)
            expect(vi.getTimerCount()).toBe(0)
        } finally {
            child.emit('close', null, 'SIGKILL')
        }
        expect(await result).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
    })

    it('does not start a search after disconnect during workspace path resolution', async () => {
        const manager = new RpcHandlerManager({ scopePrefix: 'test' })
        let finish!: (path: string) => void
        const check = new Promise<string>(resolve => { finish = resolve })
        registerWorkspaceFileHandlers(manager, { resolveForCheck: () => check, isWithinSpawnRoots: () => true })
        const child = mockChild()
        const result = requestSearch(manager, RPC_METHODS.WorkspaceRipgrep)
        manager.onSocketDisconnect()
        finish(tmpdir())
        await new Promise<void>(resolve => setImmediate(resolve))
        child.emit('close', 0)
        expect(spawnMock.mock.calls.length).toBe(0)
        expect(await result).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
    })

    it('never shares a canceled search with a reconnect and leaves unrelated RPCs running', async () => {
        const manager = new RpcHandlerManager({ scopePrefix: 'test' })
        let finish!: () => void
        const other = new Promise<void>(resolve => { finish = resolve })
        manager.registerHandler('other', async () => { await other; return { success: true } })
        const unrelated = manager.handleRequest({ method: 'test:other', params: '{}' })
        const runner = createRipgrepRunner()
        const search = () => runner(['--files'], tmpdir(), { query: 'file', limit: 5 }, manager.fileSearchSignal)
        const old = mockChild()
        const previous = Promise.allSettled([search(), search()])
        manager.onSocketDisconnect()
        const fresh = mockChild()
        const signal = manager.fileSearchSignal
        const remove = vi.spyOn(signal, 'removeEventListener')
        const current = search()
        expect((await previous).map(entry => entry.status)).toEqual(['rejected', 'rejected'])
        old.emit('close', null, 'SIGKILL')
        const duplicate = search()
        expect(spawnMock.mock.calls.length).toBe(2)
        expect(old.kill).toHaveBeenCalledOnce()
        fresh.stdout.write('file.txt\n')
        fresh.emit('close', 0)
        expect((await Promise.all([current, duplicate])).map(result => result.stdout)).toEqual(['file.txt\n', 'file.txt\n'])
        expect(remove).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function))
        manager.onSocketDisconnect()
        expect(fresh.kill).not.toHaveBeenCalled()
        finish()
        expect(JSON.parse(await unrelated)).toEqual({ success: true })
    })

    it('forces a still-running process to stop if disconnected after the match limit', async () => {
        const controller = new AbortController()
        const child = mockChild()
        const search = runFileSearch(['--files'], { query: 'file', limit: 1 }, controller.signal)
        child.stdout.write('file.txt\n')
        Object.assign(child, { killed: true })
        controller.abort()
        await expect(search).rejects.toThrow(/canceled/)
        expect(child.kill.mock.calls).toEqual([[], ['SIGKILL']])
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each(['change', 'shutdown'])('cancels a workspace search on %s but keeps it across a roots refresh', async action => {
        const other = join(tmpdir(), 'other-root')
        const client = new ApiMachineClient('test-token', { id: 'test' } as Machine, [tmpdir(), other])
        const manager = (client as unknown as { rpcHandlerManager: RpcHandlerManager }).rpcHandlerManager
        vi.spyOn(client, 'updateMachineMetadata').mockResolvedValue()
        const child = mockChild()
        const result = requestSearch(manager, RPC_METHODS.WorkspaceRipgrep)
        try {
            await vi.waitFor(() => expect(spawnMock.mock.calls.length).toBe(1))
            await client.updateWorkspaceRoots([other, tmpdir(), tmpdir()])
            expect(child.kill).not.toHaveBeenCalled()
            if (action === 'shutdown') client.shutdown()
            else await client.updateWorkspaceRoots([other])
            expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
            expect(vi.getTimerCount()).toBe(0)
        } finally {
            child.emit('close', null, 'SIGKILL')
            client.shutdown()
        }
        expect(await result).toMatchObject({ success: false, error: expect.stringMatching(/cancel/i) })
    })

    it('terminates a stalled search before the Hub timeout and closes its pipes', async () => {
        const child = mockChild()
        const search = runFileSearch(['--files'], { query: 'prefix', limit: 20 })
        child.stdout.write('prefix1.txt\n')
        vi.advanceTimersByTime(29_000)
        await expect(search).rejects.toThrow(/timed out/)
        expect(child.kill).toHaveBeenCalledWith('SIGKILL')
        expect(child.stdout.destroyed).toBe(true)
        expect(child.stderr.destroyed).toBe(true)
        child.emit('close', null, 'SIGKILL')
        expect(vi.getTimerCount()).toBe(0)
    })

    it('retains a complete bounded result when the child is stopped early', async () => {
        const child = mockChild()
        const search = runFileSearch(['--files'], { query: '*.ts', limit: 2 })
        child.stdout.write('one.ts\r\nother.txt\ntwo.ts\nthird.ts\n')
        child.emit('close', null, 'SIGTERM')
        await expect(search).resolves.toEqual({ exitCode: 0, stdout: 'one.ts\ntwo.ts\n', stderr: '' })
        expect(child.kill).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('rejects unexpected signal exits, even with partial results', async () => {
        const child = mockChild()
        const search = runFileSearch(['--files'], { query: 'one', limit: 20 })
        child.stdout.write('one.ts\n')
        child.emit('close', null, 'SIGTERM')
        await expect(search).rejects.toThrow(/unexpectedly/)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('preserves usable matches if another directory in the scan is unreadable', async () => {
        const child = mockChild()
        const search = runFileSearch(['--files'], { query: '*.ts', limit: 5 })
        child.stdout.write('first.ts\n')
        child.stderr.write('directory unavailable')
        child.emit('close', 2)
        await expect(search).resolves.toEqual({ exitCode: 2, stdout: 'first.ts\n', stderr: 'directory unavailable' })
    })

    it('propagates pipe errors and spawn errors without leaving a timer', async () => {
        for (const stream of ['stdout', 'stderr', 'child'] as const) {
            const child = mockChild()
            const search = runFileSearch(['--files'], { query: '', limit: 5 })
            const error = new Error('mock failure')
            if (stream === 'child') child.emit('error', error)
            else child[stream].emit('error', error)
            child.emit('close', 1)
            await expect(search).rejects.toThrow('mock failure')
            expect(vi.getTimerCount()).toBe(0)
        }
    })

    it('decodes split multibyte sequences and bounds diagnostic output', async () => {
        const child = mockChild()
        const result = run(['--files'])
        const bytes = Buffer.from('目录/内容.md\n')
        child.stdout.write(bytes.subarray(0, 2))
        child.stdout.write(bytes.subarray(2))
        child.stderr.write('x'.repeat(80_000))
        child.emit('close', 0)
        const { stdout, stderr } = await result
        expect(stdout).toBe('目录/内容.md\n')
        expect(stderr.length).toBeLessThanOrEqual(16 * 1024)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('stops raw output at the byte limit and reports the error', async () => {
        const child = mockChild()
        const result = run(['--files'])
        const chunk = '文'.repeat(64 * 1024)
        for (let i = 0; i < 54; i++) child.stdout.write(chunk)
        await expect(result).rejects.toThrow(/output exceeded/)
        expect(child.kill).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('refuses invalid search limits before starting a subprocess', async () => {
        for (const limit of [0, 501, NaN]) {
            await expect(runFileSearch(['--files'], { query: 'a', limit })).rejects.toThrow('Invalid file search options')
        }
        expect(spawnMock.mock.calls.length).toBe(0)
    })
})

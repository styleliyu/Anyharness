import { lstat, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { createDirectoryReader, mapFileMetadata } from './fileMetadata'
import { registerDirectoryHandlers } from './handlers/directories'

vi.mock('node:fs/promises', async original => {
    const fs = await original<typeof import('node:fs/promises')>()
    return { ...fs, readdir: vi.fn(fs.readdir), stat: vi.fn(fs.stat), lstat: vi.fn(fs.lstat) }
})

describe('file metadata across requests', () => {
    let root: string | undefined

    afterEach(async () => {
        vi.clearAllMocks()
        if (root) await rm(root, { recursive: true, force: true })
        root = undefined
    })

    it('shares a single concurrency limit across overlapping batches without reordering rows', async () => {
        let peak = 0
        let active = 0
        const inspect = async (index: number) => {
            peak = Math.max(peak, ++active)
            if (index % 2 === 0) await new Promise<void>(resolve => setImmediate(resolve))
            else await Promise.resolve()
            active--
            return index
        }
        const rows = Array.from({ length: 18 }, (_, i) => i)
        const reversed = [...rows].reverse()
        const result = await Promise.all([mapFileMetadata(rows, inspect), mapFileMetadata(reversed, inspect)])
        expect(result).toEqual([rows, reversed])
        expect(peak).toBe(16)
    })

    it('stops requesting rows on a fatal error and releases slots for later requests', async () => {
        const rows = Array.from({ length: 35 }, (_, i) => i)
        const inspect = vi.fn(async (index: number) => {
            if (index === 0) throw new Error('check failed')
            return index
        })
        await expect(mapFileMetadata(rows, inspect)).rejects.toThrow('check failed')
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(inspect.mock.calls.length).toBeLessThanOrEqual(16)
        expect(await mapFileMetadata(rows, async i => i)).toEqual(rows)
    })

    it('gives each waiting request a turn before launching more rows from a large batch', async () => {
        const releases: Array<() => void> = []
        const rows = Array.from({ length: 18 }, (_, i) => i)
        const busy = mapFileMetadata(rows.slice(0, 16), () => new Promise<void>(resolve => releases.push(resolve)))
        const order: string[] = []
        const large = mapFileMetadata(rows, async i => order.push(`large-${i}`))
        const small = mapFileMetadata([0], async () => order.push('small'))
        for (const release of releases) release()
        await Promise.all([busy, large, small])
        expect(order.slice(0, 2)).toEqual(['large-0', 'small'])
    })

    it('shares only overlapping directory reads and retries after an error', async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-metadata-list-'))
        const list = createDirectoryReader()
        const initial = await Promise.all([list(root, root), list(root, root)])
        expect(initial).toEqual([{ success: true, entries: [] }, { success: true, entries: [] }])
        expect(readdir).toHaveBeenCalledTimes(1)
        vi.mocked(readdir).mockRejectedValueOnce(new Error('temporary failure'))
        const failure = await Promise.allSettled([list(root, root), list(root, root)])
        expect(failure.map(r => r.status)).toEqual(['rejected', 'rejected'])
        await writeFile(join(root, 'new.txt'), 'ready')
        expect(await list(root, root)).toMatchObject({ entries: [{ name: 'new.txt', size: 5 }] })
        expect(readdir).toHaveBeenCalledTimes(3)
    })

    it('keeps identical directory reads separate across RPC registrations and workspace roots', async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-metadata-scope-'))
        const first = createDirectoryReader()
        const second = createDirectoryReader()
        await Promise.all([first(root, root), first(tmpdir(), root), second(root, root)])
        expect(readdir).toHaveBeenCalledTimes(3)
    })

    it('omits the target metadata when an entry becomes a link after readdir', async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-metadata-link-'))
        const path = join(root, 'new.txt')
        await writeFile(path, 'ready')
        const info = await lstat(path)
        vi.spyOn(info, 'isSymbolicLink').mockReturnValue(true)
        vi.mocked(lstat).mockResolvedValueOnce(info)
        const list = createDirectoryReader()
        expect(await list(root, root)).toEqual({ success: true, entries: [{ name: 'new.txt', type: 'other' }] })
        expect(stat).not.toHaveBeenCalled()
    })

    it('stats a canonical search result once and returns each caller-supplied spelling in order', async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-metadata-stat-'))
        const path = join(root, '文件.txt')
        await writeFile(path, 'demo')
        const manager = new RpcHandlerManager({ scopePrefix: 'metadata' })
        registerDirectoryHandlers(manager, root)
        const paths = ['文件.txt', 'missing.txt', './文件.txt', path, '文件.txt']
        const read = () => manager.handleRequest({
            method: `metadata:${RPC_METHODS.StatFiles}`,
            params: JSON.stringify({ paths }),
        }).then(result => JSON.parse(result))
        const first = await read()
        expect(first.entries).toMatchObject(paths.map(path => path === 'missing.txt' ? { path } : { path, size: 4 }))
        expect(stat).toHaveBeenCalledTimes(1)
        await writeFile(path, 'changed')
        expect((await read()).entries[0]).toMatchObject({ size: 7 })
        expect(stat).toHaveBeenCalledTimes(2)
    })
})

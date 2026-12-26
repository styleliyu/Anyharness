import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { MachinePathPolicy } from '@/api/machinePathPolicy'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { registerFileHandlers } from './handlers/files'
import { registerWorkspaceFileHandlers } from './workspaceFileHandlers'

vi.mock('node:fs/promises', async original => {
    const fs = await original<typeof import('node:fs/promises')>()
    return { ...fs, open: vi.fn(fs.open) }
})

describe('workspace file snapshots', () => {
    let root: string
    let manager: RpcHandlerManager

    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-file-snapshot-'))
        await writeFile(join(root, 'file.txt'), 'new content')
        manager = new RpcHandlerManager({ scopePrefix: 'snapshot' })
        registerFileHandlers(manager, root)
        registerWorkspaceFileHandlers(manager, new MachinePathPolicy({ workspaceRoots: [root] }))
    })

    afterEach(async () => {
        vi.mocked(open).mockReset()
        await rm(root, { recursive: true, force: true })
    })

    function read(method: string) {
        return manager.handleRequest({
            method: `snapshot:${method}`,
            params: JSON.stringify({ cwd: root, path: 'file.txt' }),
        }).then(response => JSON.parse(response))
    }

    it.each([RPC_METHODS.ReadFile, RPC_METHODS.WorkspaceReadFile])(
        'uses the opened file for both metadata and content after replacement (%s)',
        async method => {
            // Model an atomic save without racing real file locks on Windows.
            const oldPath = join(root, 'previous.txt')
            await writeFile(oldPath, 'old')
            const info = await stat(oldPath)
            const handle = await open(oldPath, 'r')
            vi.mocked(open).mockResolvedValueOnce(handle)
            await expect(read(method)).resolves.toEqual({
                success: true,
                size: 3,
                modified: info.mtime.getTime(),
                content: Buffer.from('old').toString('base64'),
            })
            expect(handle.fd).toBe(-1)
            await expect(read(method)).resolves.toMatchObject({ success: true, size: 11 })
        },
    )

    it('rejects same-size changes during a read and closes the handle', async () => {
        const handle = await open(join(root, 'file.txt'), 'r')
        const info = await handle.stat()
        vi.spyOn(handle, 'stat').mockResolvedValueOnce(Object.assign(info, { mtimeMs: info.mtimeMs - 1000 }))
        vi.mocked(open).mockResolvedValueOnce(handle)
        await expect(read(RPC_METHODS.ReadFile)).resolves.toEqual({
            success: false,
            error: 'File changed while reading',
        })
        expect(handle.fd).toBe(-1)
    })
})

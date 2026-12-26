import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rm, symlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { RpcHandlerManager } from '../../../api/rpc/RpcHandlerManager'
import { createRipgrepRunner, registerRipgrepHandlers } from './ripgrep'

const { runFileSearchMock } = vi.hoisted(() => ({ runFileSearchMock: vi.fn() }))

vi.mock('@/modules/ripgrep/index', () => ({
    run: vi.fn(),
    runFileSearch: runFileSearchMock,
}))

async function createTempDir(prefix: string): Promise<string> {
    const path = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    await mkdir(path, { recursive: true })
    return path
}

describe('file search coalescing', () => {
    it('shares only identical pending searches on the same runner, then starts fresh', async () => {
        runFileSearchMock.mockReset().mockResolvedValue({ exitCode: 0, stdout: 'file.ts\n', stderr: '' })
        const run = createRipgrepRunner()
        const args = ['--files']
        const options = { query: 'file', limit: 10 }
        const duplicates = Array.from({ length: 8 }, () => run([...args], 'root', { ...options }))
        expect(runFileSearchMock).toHaveBeenCalledTimes(1)
        const others = [
            run(args, 'other', options),
            run(['--files', '--', 'src'], 'root', options),
            run(args, 'root', { ...options, query: 'other' }),
            run(args, 'root', { ...options, limit: 20 }),
            createRipgrepRunner()(args, 'root', options),
        ]
        expect(runFileSearchMock).toHaveBeenCalledTimes(6)
        const results = await Promise.all([...duplicates, ...others])
        expect(results.every(result => result.stdout === 'file.ts\n')).toBe(true)
        await run(args, 'root', options)
        expect(runFileSearchMock).toHaveBeenCalledTimes(7)
    })

    it('removes a failed search before retry', async () => {
        runFileSearchMock.mockReset()
            .mockRejectedValueOnce(new Error('search failed'))
            .mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: '' })
        const run = createRipgrepRunner()
        const search = () => run(['--files'], 'root', { query: 'name', limit: 10 })
        expect((await Promise.allSettled([search(), search()])).map(r => r.status)).toEqual(['rejected', 'rejected'])
        await expect(search()).resolves.toMatchObject({ exitCode: 1 })
        expect(runFileSearchMock).toHaveBeenCalledTimes(2)
    })
})

describe('ripgrep RPC handler path containment', () => {
    let rootDir: string
    let outsideDir: string

    beforeEach(async () => {
        rootDir = await createTempDir('hapi-ripgrep-handler')
        outsideDir = await createTempDir('hapi-ripgrep-handler-outside')
        await writeFile(join(outsideDir, 'secret.txt'), 'secret')
        runFileSearchMock.mockReset()
        runFileSearchMock.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' })
    })

    afterEach(async () => {
        if (rootDir) await rm(rootDir, { recursive: true, force: true })
        if (outsideDir) await rm(outsideDir, { recursive: true, force: true })
    })

    it('rejects an explicit directory symlink before spawning ripgrep', async () => {
        try {
            await symlink(outsideDir, join(rootDir, 'linked'), 'junction')
        } catch {
            return
        }

        const rpc = new RpcHandlerManager({ scopePrefix: 'session-test' })
        registerRipgrepHandlers(rpc, rootDir)
        const response = await rpc.handleRequest({
            method: 'session-test:ripgrep',
            params: JSON.stringify({
                args: ['--files', '--', 'linked'],
                cwd: rootDir,
                fileSearch: { query: '', limit: 50 }
            })
        })

        const parsed = JSON.parse(response) as { success: boolean; error?: string }
        expect(parsed.success).toBe(false)
        expect(parsed.error).toBe('Invalid file search path')
        expect(runFileSearchMock).not.toHaveBeenCalled()
    })
})

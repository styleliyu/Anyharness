import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { getBinaryPath } from '@/modules/ripgrep'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { MachinePathPolicy } from '@/api/machinePathPolicy'
import { registerRipgrepHandlers } from './handlers/ripgrep'
import { MAX_WORKSPACE_FILE_BYTES, registerWorkspaceFileHandlers, type WorkspaceFilePathPolicy } from './workspaceFileHandlers'

const execFileAsync = promisify(execFile)

async function callWorkspaceHandler(
    rpc: RpcHandlerManager,
    method: string,
    params: unknown,
): Promise<Record<string, unknown>> {
    const response = await rpc.handleRequest({
        method: `machine-test:${method}`,
        params: JSON.stringify(params),
    })
    return JSON.parse(response) as Record<string, unknown>
}

describe('workspace file RPC handlers', () => {
    let rootDir: string
    let rpc: RpcHandlerManager

    beforeEach(async () => {
        rootDir = await mkdtemp(join(tmpdir(), 'hapi-workspace-file-handler-'))
        await mkdir(join(rootDir, 'src'))
        await writeFile(join(rootDir, 'src', 'index.ts'), 'export const answer = 42\n')
        await writeFile(join(rootDir, '.env.example'), 'EXAMPLE=true\n')

        rpc = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        const pathPolicy = new MachinePathPolicy({ workspaceRoots: [rootDir] })
        registerWorkspaceFileHandlers(rpc, pathPolicy)
    })

    afterEach(async () => {
        await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
    })

    it('registers all read-only workspace operations on the machine scope', () => {
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceReadFile)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceListDirectory)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceStatFiles)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceGitStatus)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceGitDiffNumstat)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceGitDiffFile)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceRipgrep)).toBe(true)
    })

    it('lists, reads, and stats files beneath the requested workspace', async () => {
        const list = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceListDirectory, {
            cwd: rootDir,
            path: '',
        })
        expect(list.success).toBe(true)
        expect((list.entries as Array<{ name: string }>).map((entry) => entry.name).sort()).toEqual([
            '.env.example',
            'src',
        ])

        const read = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
            cwd: rootDir,
            path: 'src/index.ts',
        })
        expect(read).toMatchObject({
            success: true,
            content: Buffer.from('export const answer = 42\n').toString('base64'),
            size: 25,
        })
        expect(read.modified).toEqual(expect.any(Number))

        const stats = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceStatFiles, {
            cwd: rootDir,
            paths: ['src/index.ts', 'missing.ts'],
        })
        expect(stats).toMatchObject({
            success: true,
            entries: [
                { path: 'src/index.ts', size: 25 },
                { path: 'missing.ts' },
            ],
        })
    })

    it('classifies archived-session workspace files and directories for path search', async () => {
        const stats = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceStatFiles, {
            cwd: rootDir,
            paths: ['src/index.ts', 'src', 'missing.ts'],
        })

        expect(stats).toMatchObject({
            success: true,
            entries: [
                { path: 'src/index.ts', type: 'file', size: 25 },
                { path: 'src', type: 'directory' },
                { path: 'missing.ts' },
            ],
        })
    })

    it('checks each distinct search path once and preserves the original spellings and order', async () => {
        const paths = Array.from({ length: 64 }, (_, i) => ['src/index.ts', 'src', './src/index.ts', './src'][i % 4])
        const checks: string[] = []
        let active = 0
        let peak = 0
        const manager = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        registerWorkspaceFileHandlers(manager, {
            resolveForCheck: async path => {
                checks.push(path)
                peak = Math.max(peak, ++active)
                await Promise.resolve()
                active--
                return path
            },
            isWithinSpawnRoots: () => true,
        })

        const result = await callWorkspaceHandler(manager, RPC_METHODS.WorkspaceStatFiles, { cwd: rootDir, paths })
        expect(result.success).toBe(true)
        expect((result.entries as Array<{ path: string }>).map(entry => entry.path)).toEqual(paths)
        expect(checks).toEqual([rootDir, join(rootDir, 'src', 'index.ts'), join(rootDir, 'src')])
        expect(peak).toBeGreaterThan(1)
        expect(peak).toBeLessThanOrEqual(16)
    })

    it('checks access independently for overlapping requests for the same directory', async () => {
        const manager = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        let checks = 0
        registerWorkspaceFileHandlers(manager, {
            resolveForCheck: async path => path,
            isWithinSpawnRoots: path => path === rootDir || ++checks === 1,
        })
        const list = () => callWorkspaceHandler(manager, RPC_METHODS.WorkspaceListDirectory, { cwd: rootDir, path: 'src' })
        const [allowed, denied] = await Promise.all([list(), list()])
        expect(allowed).toMatchObject({ success: true, entries: [{ name: 'index.ts' }] })
        expect(denied).toEqual({ success: false, error: 'Path is outside workspace roots' })
        expect(checks).toBe(2)
    })

    it('reports a failed workspace path check and accepts a later retry', async () => {
        const manager = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        let fail = true
        registerWorkspaceFileHandlers(manager, {
            resolveForCheck: async path => {
                if (fail && path !== rootDir) throw new Error('Workspace lookup failed')
                return path
            },
            isWithinSpawnRoots: () => true,
        })
        const read = () => callWorkspaceHandler(manager, RPC_METHODS.WorkspaceStatFiles, { cwd: rootDir, paths: ['src'] })
        expect(await read()).toEqual({ success: false, error: 'Workspace lookup failed' })
        fail = false
        expect(await read()).toMatchObject({ success: true, entries: [{ path: 'src', type: 'directory' }] })
    })

    it('rejects the whole batch if any search result resolves outside the session', async () => {
        const manager = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        registerWorkspaceFileHandlers(manager, new MachinePathPolicy({ workspaceRoots: [tmpdir()] }))
        const paths = [...Array<string>(25).fill('src/index.ts'), '../outside.ts']
        const result = await callWorkspaceHandler(manager, RPC_METHODS.WorkspaceStatFiles, { cwd: rootDir, paths })
        expect(result).toEqual({ success: false, error: 'Path is outside the session workspace' })
    })

    it('rejects oversized (>10 MiB) and non-regular files before reading them', async () => {
        expect(MAX_WORKSPACE_FILE_BYTES).toBe(10 * 1024 * 1024)
        const oversizedPath = join(rootDir, 'oversized.bin')
        await writeFile(oversizedPath, '')
        await truncate(oversizedPath, MAX_WORKSPACE_FILE_BYTES + 1)

        const oversized = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
            cwd: rootDir,
            path: 'oversized.bin',
        })
        expect(oversized).toEqual({
            success: false,
            error: 'File is too large to display inline',
            code: 'file_too_large',
            size: MAX_WORKSPACE_FILE_BYTES + 1,
            maxBytes: MAX_WORKSPACE_FILE_BYTES,
        })

        const directoryPath = join(rootDir, 'not-a-file')
        await mkdir(directoryPath)
        const directory = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
            cwd: rootDir,
            path: 'not-a-file',
        })
        expect(directory).toEqual({ success: false, error: 'Path is not a regular file', code: 'not_regular_file' })

        if (process.platform !== 'win32') {
            const fifoPath = join(rootDir, 'named-pipe')
            await execFileAsync('mkfifo', [fifoPath])
            const fifo = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
                cwd: rootDir,
                path: 'named-pipe',
            })
            expect(fifo).toEqual({ success: false, error: 'Path is not a regular file', code: 'not_regular_file' })
        }
    })

    it('passes workspace paths to the runner policy without trimming them', async () => {
        const checkedPaths: string[] = []
        const pathPolicy: WorkspaceFilePathPolicy = {
            resolveForCheck: async (path) => {
                checkedPaths.push(path)
                return rootDir
            },
            isWithinSpawnRoots: () => true,
        }
        rpc = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        registerWorkspaceFileHandlers(rpc, pathPolicy)

        const workspacePath = `${rootDir} `
        const result = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceListDirectory, {
            cwd: workspacePath,
            path: '',
        })

        expect(result.success).toBe(true)
        expect(checkedPaths[0]).toBe(workspacePath)
    })

    it('allows valid workspace paths beginning with two dots', async () => {
        await writeFile(join(rootDir, '..notes.txt'), 'notes\n')
        await mkdir(join(rootDir, '..assets'))
        await writeFile(join(rootDir, '..assets', 'file.txt'), 'asset\n')

        const note = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
            cwd: rootDir,
            path: '..notes.txt',
        })
        expect(note).toMatchObject({
            success: true,
            content: Buffer.from('notes\n').toString('base64'),
        })

        const asset = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
            cwd: rootDir,
            path: '..assets/file.txt',
        })
        expect(asset).toMatchObject({
            success: true,
            content: Buffer.from('asset\n').toString('base64'),
        })
    })

    it('rejects workspace roots outside the runner allowlist', async () => {
        const outsideDir = await mkdtemp(join(tmpdir(), 'hapi-workspace-file-outside-'))
        try {
            await writeFile(join(outsideDir, 'secret.txt'), 'secret')
            const result = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
                cwd: outsideDir,
                path: 'secret.txt',
            })
            expect(result).toEqual({ success: false, error: 'Path is outside workspace roots', code: 'outside_workspace' })
        } finally {
            await rm(outsideDir, { recursive: true, force: true })
        }
    })

    it('rejects file paths that escape the session workspace', async () => {
        const outsideFile = join(tmpdir(), `hapi-workspace-file-secret-${Date.now()}.txt`)
        await writeFile(outsideFile, 'secret')
        try {
            rpc = new RpcHandlerManager({ scopePrefix: 'machine-test' })
            registerWorkspaceFileHandlers(rpc, new MachinePathPolicy({ workspaceRoots: [tmpdir()] }))
            const result = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceReadFile, {
                cwd: rootDir,
                path: `../${outsideFile.split(/[\\/]/).pop()}`,
            })
            expect(result).toEqual({ success: false, error: 'Path is outside the session workspace', code: 'outside_workspace' })
        } finally {
            await rm(outsideFile, { force: true })
        }
    })

    it('runs Git against the requested workspace without a session CLI', async () => {
        await execFileAsync('git', ['init', '-q'], { cwd: rootDir })
        await execFileAsync('git', ['add', '.'], { cwd: rootDir })
        await execFileAsync('git', [
            '-c', 'user.name=HAPI test',
            '-c', 'user.email=hapi-test@example.invalid',
            'commit', '-qm', 'initial'
        ], { cwd: rootDir })
        await writeFile(join(rootDir, 'src', 'index.ts'), 'export const answer = 43\n')

        const status = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitStatus, { cwd: rootDir })
        expect(status).toMatchObject({ success: true })
        expect(status.stdout).toContain('src/index.ts')

        const diffNumstat = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitDiffNumstat, {
            cwd: rootDir,
            staged: false,
        })
        expect(diffNumstat).toMatchObject({ success: true })
        expect(diffNumstat.stdout).toContain('src/index.ts')

        const diffFile = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitDiffFile, {
            cwd: rootDir,
            filePath: 'src/index.ts',
            staged: false,
        })
        expect(diffFile).toMatchObject({ success: true })
        expect(diffFile.stdout).toContain('diff --git')
    }, 30_000)

    it.skipIf(!existsSync(getBinaryPath()))('runs ripgrep against the requested workspace without a session CLI', async () => {
        const ripgrep = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceRipgrep, {
            cwd: rootDir,
            args: ['--files'],
            fileSearch: { query: 'src/*.ts', limit: 10 },
        })
        expect(ripgrep).toMatchObject({ success: true })
        expect(String(ripgrep.stdout).replaceAll('\\', '/')).toContain('src/index.ts')
    })

    it.skipIf(!existsSync(getBinaryPath()))('bounds both search routes at 200 matches and sees updated Git ignores after reconnect', async () => {
        await execFileAsync('git', ['init', '-q'], { cwd: rootDir, windowsHide: true })
        const folder = join(rootDir, 'src', '目录 空格')
        await mkdir(folder)
        await Promise.all(Array.from({ length: 205 }, (_, index) =>
            writeFile(join(folder, `part-${String(index).padStart(3, '0')}.kt`), 'fixture')))
        await writeFile(join(folder, 'ignored.kt'), 'ignored')
        await writeFile(join(rootDir, '.gitignore'), 'ignored.kt\n')
        registerRipgrepHandlers(rpc, rootDir)
        const methods = [RPC_METHODS.Ripgrep, RPC_METHODS.WorkspaceRipgrep]
        const search = async (method: string) => {
            const result = await callWorkspaceHandler(rpc, method, {
                cwd: rootDir, args: ['--files'], fileSearch: { query: 'src/目录 空格/*.kt', limit: 200 },
            })
            expect(result).toMatchObject({ success: true, exitCode: 0 })
            return String(result.stdout).trim().replaceAll('\\', '/').split('\n')
        }
        for (const method of methods) {
            const hits = await search(method)
            expect(hits).toHaveLength(200)
            expect(new Set(hits).size).toBe(200)
            expect(hits.every(path => path.startsWith('src/目录 空格/part-'))).toBe(true)
        }
        rpc.onSocketDisconnect()
        await writeFile(join(rootDir, '.gitignore'), 'ignored.kt\npart-1*.kt\n')
        await writeFile(join(folder, 'new.kt'), 'new')
        for (const method of methods) {
            const hits = await search(method)
            expect(hits).toHaveLength(106)
            expect(hits).toContain('src/目录 空格/new.kt')
            expect(hits.some(path => path.includes('part-1') || path.endsWith('ignored.kt'))).toBe(false)
        }
    }, 30_000)

    it.skipIf(!existsSync(getBinaryPath()))('distinguishes a vanished directory from a successful empty search', async () => {
        const result = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceRipgrep, {
            cwd: rootDir,
            args: ['--files', '--', 'deleted'],
            fileSearch: { query: '', limit: 10 },
        })
        expect(result).toMatchObject({ success: false, error: expect.stringContaining('File search failed') })

        const noMatches = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceRipgrep, {
            cwd: rootDir,
            args: ['--files', '--iglob', '*.nonexistent'],
            fileSearch: { query: '*.nonexistent', limit: 10 },
        })
        expect(noMatches).toMatchObject({ success: true, stdout: '' })
    })

    it('keeps Git fallback operations inside a nested session workspace', async () => {
        const workspaceDir = join(rootDir, 'nested-workspace')
        await mkdir(workspaceDir)
        await writeFile(join(rootDir, 'sibling.txt'), 'sibling initial\n')
        await writeFile(join(workspaceDir, 'inside.txt'), 'inside initial\n')

        await execFileAsync('git', ['init', '-q'], { cwd: rootDir })
        await execFileAsync('git', ['add', '.'], { cwd: rootDir })
        await execFileAsync('git', [
            '-c', 'user.name=HAPI test',
            '-c', 'user.email=hapi-test@example.invalid',
            'commit', '-qm', 'initial'
        ], { cwd: rootDir })

        await writeFile(join(rootDir, 'sibling.txt'), 'sibling changed\n')
        await writeFile(join(workspaceDir, 'inside.txt'), 'inside changed\n')

        const status = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitStatus, { cwd: workspaceDir })
        expect(status).toMatchObject({ success: true })
        expect(String(status.stdout)).toContain('inside.txt')
        expect(String(status.stdout)).not.toContain('sibling.txt')

        const unstagedNumstat = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitDiffNumstat, {
            cwd: workspaceDir,
            staged: false,
        })
        expect(unstagedNumstat).toMatchObject({ success: true })
        expect(String(unstagedNumstat.stdout)).toContain('inside.txt')
        expect(String(unstagedNumstat.stdout)).not.toContain('sibling.txt')

        await execFileAsync('git', ['add', join('nested-workspace', 'inside.txt')], { cwd: rootDir })
        await writeFile(join(workspaceDir, 'inside.txt'), 'inside staged and changed\n')
        const stagedNumstat = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitDiffNumstat, {
            cwd: workspaceDir,
            staged: true,
        })
        expect(stagedNumstat).toMatchObject({ success: true })
        expect(String(stagedNumstat.stdout)).toContain('inside.txt')
        expect(String(stagedNumstat.stdout)).not.toContain('sibling.txt')

        const insideDiff = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitDiffFile, {
            cwd: workspaceDir,
            filePath: 'inside.txt',
            staged: false,
        })
        expect(insideDiff).toMatchObject({ success: true })
        expect(String(insideDiff.stdout)).toContain('inside staged and changed')

        for (const filePath of [':(top)sibling.txt', ':(exclude)sibling.txt']) {
            const escapedDiff = await callWorkspaceHandler(rpc, RPC_METHODS.WorkspaceGitDiffFile, {
                cwd: workspaceDir,
                filePath,
                staged: false,
            })
            expect(escapedDiff).toMatchObject({ success: true })
            expect(String(escapedDiff.stdout)).not.toContain('sibling changed')
        }
    }, 30_000)
})

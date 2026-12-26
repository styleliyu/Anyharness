import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CommandResponse } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { MachinePathPolicy } from '@/api/machinePathPolicy'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import renameFixture from '../../../../../shared/fixtures/git/rename.json'
import { registerWorkspaceFileHandlers } from '../workspaceFileHandlers'
import { createGitPreviewReader, registerGitHandlers } from './git'

const exec = promisify(execFile)
const fileName = '文档 [1].md'
const otherName = '文档 1.md'
const renameRequest = {
    filePath: renameFixture.request.path,
    originalPath: renameFixture.request.originalPath,
    staged: renameFixture.request.staged,
}
const endpoints = [
    { scope: 'session', status: RPC_METHODS.GitStatus, stats: RPC_METHODS.GitDiffNumstat, diff: RPC_METHODS.GitDiffFile },
    { scope: 'runner', status: RPC_METHODS.WorkspaceGitStatus, stats: RPC_METHODS.WorkspaceGitDiffNumstat, diff: RPC_METHODS.WorkspaceGitDiffFile },
]

function gitIn(root: string) {
    return (...args: string[]) => exec('git', args, {
        cwd: root,
        windowsHide: true,
        env: { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'empty-config'), GIT_CONFIG_NOSYSTEM: '1' },
    })
}

describe('Git review in a nested workspace', () => {
    let root: string
    let cwd: string
    const rpc = new RpcHandlerManager({ scopePrefix: 'git-preview' })

    async function call(method: string, params = {}): Promise<CommandResponse> {
        return JSON.parse(await rpc.handleRequest({
            method: `git-preview:${method}`,
            params: JSON.stringify({ cwd, ...params }),
        })) as CommandResponse
    }

    async function request(method: string, params = {}): Promise<string> {
        const response = await call(method, params)
        expect(response.success, response.error).toBe(true)
        return response.stdout ?? ''
    }

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-git-preview-'))
        cwd = join(root, '子目录 test')
        await mkdir(cwd)
        const git = gitIn(root)
        await git('init', '-q')
        await git('config', 'core.quotePath', 'true')
        await git('config', 'status.relativePaths', 'false')
        await git('config', 'color.diff', 'always')
        await writeFile(join(root, 'sibling.txt'), 'original\n')
        await writeFile(join(cwd, fileName), 'first\n')
        await writeFile(join(cwd, otherName), 'second\n')
        await mkdir(join(cwd, 'src'))
        await writeFile(join(cwd, renameRequest.originalPath), 'rename me\n')
        await mkdir(join(cwd, 'lib'))
        const original = 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\n'
        await writeFile(join(cwd, 'lib/旧 说明.md'), original)
        await git('add', '.')
        await git('-c', 'user.name=Preview test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
        await rename(join(cwd, renameRequest.originalPath), join(cwd, renameRequest.filePath))
        await rename(join(cwd, 'lib/旧 说明.md'), join(cwd, 'lib/新 说明.md'))
        await writeFile(join(cwd, 'lib/新 说明.md'), original.replace('gamma', 'changed'))
        await writeFile(join(cwd, fileName), 'first\nstaged line\n')
        await git('add', '--all')
        await writeFile(join(cwd, fileName), 'first\nstaged line\nworking line\n')
        await writeFile(join(cwd, otherName), 'second\nadjacent line\n')
        await writeFile(join(cwd, '未跟踪 文件.txt'), 'new\n')
        await writeFile(join(root, 'sibling.txt'), 'changed\n')
        registerGitHandlers(rpc, cwd)
        registerWorkspaceFileHandlers(rpc, new MachinePathPolicy({ workspaceRoots: [cwd] }))
    }, 30_000)

    afterAll(async () => {
        if (root) await rm(root, { recursive: true, force: true })
    })

    it('shares only a pending Git read and rechecks the repository on refresh', async () => {
        const preview = createGitPreviewReader()
        const initial = preview.status(cwd)
        expect(preview.status(cwd)).toBe(initial)
        expect((await initial).success).toBe(true)
        const refresh = preview.status(cwd)
        expect(refresh).not.toBe(initial)
        expect((await refresh).success).toBe(true)
    })

    for (const methods of endpoints) {
        it(`returns usable relative names in porcelain v2 (${methods.scope})`, async () => {
            const status = await request(methods.status)
            expect(status).not.toContain('sibling.txt')
            expect(status).not.toContain('子目录 test/')
            expect(status).toContain(' 文档 [1].md\n')
            expect(status).toContain(renameFixture.status)
            expect(status).toContain('? 未跟踪 文件.txt\n')
        })

        it(`uses the same relative paths for staged and working numstat (${methods.scope})`, async () => {
            const working = await request(methods.stats, { staged: false })
            expect(working.trim().split('\n').sort()).toEqual(['1\t0\t文档 1.md', '1\t0\t文档 [1].md'])
            const staged = await request(methods.stats, { staged: true })
            expect(staged).toContain('1\t0\t文档 [1].md\n')
            expect(staged).toContain(renameFixture.numstat)
        })

        it(`uses a literal file name for each side of a mixed edit (${methods.scope})`, async () => {
            const working = await request(methods.diff, { filePath: fileName, staged: false })
            expect(working).toContain('+working line\n')
            expect(working).not.toContain('adjacent line')
            expect(working).not.toContain('\x1b')
            expect(working).toContain('+++ b/文档 [1].md')
            const staged = await request(methods.diff, { filePath: fileName, staged: true })
            expect(staged).toContain('+staged line\n')
            expect(staged).not.toContain('working line')
        })

        it(`shows a pure rename without replaying the entire file as additions (${methods.scope})`, async () => {
            const patch = await call(methods.diff, renameRequest)
            expect(patch).toEqual(renameFixture.response)
        })

        it(`shows only actual edits after a rename (${methods.scope})`, async () => {
            const patch = await request(methods.diff, {
                filePath: 'lib/新 说明.md', originalPath: 'lib/旧 说明.md', staged: true,
            })
            expect(patch).toContain('rename from lib/旧 说明.md\nrename to lib/新 说明.md\n')
            expect(patch).toContain('-gamma\n+changed\n')
            expect(patch).not.toContain('+alpha')
        })

        it(`rejects stale rename pairs instead of returning unrelated patches (${methods.scope})`, async () => {
            for (const params of [
                { ...renameRequest, originalPath: 'missing.txt' },
                { ...renameRequest, originalPath: fileName },
                { ...renameRequest, originalPath: renameRequest.filePath, filePath: renameRequest.originalPath },
            ]) {
                const result = await call(methods.diff, params)
                expect(result).toMatchObject({ success: false, error: expect.stringContaining('Refresh') })
                expect(result.stdout).toBeUndefined()
            }
        })

        it(`checks the original path before invoking a rename preview (${methods.scope})`, async () => {
            for (const originalPath of ['', null, '../sibling.txt']) {
                const result = await call(methods.diff, { ...renameRequest, originalPath })
                expect(result.success).toBe(false)
                expect(result.error).toMatch(/Invalid Git file diff request|outside/)
                expect(result.stdout).toBeUndefined()
            }
        })
    }

    it('separates edits after a directory rename and rejects the old pair when its destination is reused', async () => {
        const repo = await mkdtemp(join(cwd, 'rename-workflow-'))
        const git = gitIn(repo)
        const from = '旧 目录'
        const to = '新 目录'
        const originalPath = `${from}/${fileName}`
        const filePath = `${to}/${fileName}`
        const original = 'first\nsecond\nthird\noriginal\nfifth\nsixth\nseventh\n'
        await git('init', '-q')
        await mkdir(join(repo, from))
        await writeFile(join(repo, originalPath), original)
        await git('add', '.')
        await git('-c', 'user.name=Preview test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'before move')

        await rename(join(repo, from), join(repo, to))
        await writeFile(join(repo, filePath), original.replace('original', 'staged change'))
        await git('add', '--all')
        await writeFile(join(repo, filePath), original.replace('original', 'working change'))
        const pair = { cwd: repo, originalPath, filePath, staged: true }
        for (const methods of endpoints) {
            const status = await request(methods.status, { cwd: repo })
            expect(status).toContain('2 RM ')
            expect(status).toContain(` ${filePath}\t${originalPath}\n`)
            const staged = await request(methods.diff, pair)
            expect(staged).toContain(`rename from ${originalPath}\nrename to ${filePath}\n`)
            expect(staged).toContain('-original\n+staged change\n')
            expect(staged).not.toContain('working change')
            const working = await request(methods.diff, { cwd: repo, filePath, staged: false })
            expect(working).toContain('-staged change\n+working change\n')
            expect(working).not.toContain('rename from')
        }

        await rename(join(repo, to), join(repo, from))
        await mkdir(join(repo, to))
        await writeFile(join(repo, filePath), 'unrelated replacement\n')
        await git('add', '--all')
        for (const methods of endpoints) {
            const stale = await call(methods.diff, pair)
            expect(stale).toMatchObject({ success: false, error: expect.stringContaining('Refresh') })
            expect(stale.stdout).toBeUndefined()
            const replacement = await request(methods.diff, { cwd: repo, filePath, staged: true })
            expect(replacement).toContain('+unrelated replacement\n')
            expect(replacement).not.toContain('working change')
        }
    }, 30_000)
})

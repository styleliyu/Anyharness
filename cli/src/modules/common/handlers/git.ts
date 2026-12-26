import { execFile, type ExecFileOptions } from 'node:child_process'
import { relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { GitDiffFileRequestSchema, type GitCommandResponse, type GitDiffFileRequest } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { validatePath } from '../pathSecurity'
import { rpcError } from '../rpcResponses'

const execFileAsync = promisify(execFile)

interface GitStatusRequest {
    cwd?: string
    timeout?: number
}

interface GitDiffNumstatRequest {
    cwd?: string
    staged?: boolean
    timeout?: number
}

function resolveCwd(requestedCwd: string | undefined, workingDirectory: string): { cwd: string; error?: string } {
    const cwd = resolve(workingDirectory, requestedCwd ?? '.')
    const validation = validatePath(cwd, workingDirectory)
    if (!validation.valid) {
        return { cwd, error: validation.error ?? 'Invalid working directory' }
    }
    return { cwd }
}

function matchesRenamePatch(cwd: string, patch: string, originalPath: string, filePath: string): boolean {
    if (!patch.startsWith('diff --git ') || /\ndiff --(?:git|cc|combined) /.test(patch)) return false
    const gitPath = (path: string) => relative(cwd, resolve(cwd, path)).split(sep).join('/')
    return patch.includes(`\nrename from ${gitPath(originalPath)}\nrename to ${gitPath(filePath)}\n`)
}

async function runGitCommand(
    args: string[],
    cwd: string,
    timeout: number
): Promise<GitCommandResponse> {
    try {
        const options: ExecFileOptions = {
            cwd,
            timeout,
            windowsHide: process.platform === 'win32'
        }
        const { stdout, stderr } = await execFileAsync('git', args, options)
        return {
            success: true,
            stdout: stdout ? stdout.toString() : '',
            stderr: stderr ? stderr.toString() : '',
            exitCode: 0
        }
    } catch (error) {
        const execError = error as NodeJS.ErrnoException & {
            stdout?: string
            stderr?: string
            code?: number | string
            killed?: boolean
        }

        if (execError.code === 'ETIMEDOUT' || execError.killed) {
            return rpcError('Command timed out', {
                stdout: execError.stdout ? execError.stdout.toString() : '',
                stderr: execError.stderr ? execError.stderr.toString() : '',
                exitCode: typeof execError.code === 'number' ? execError.code : -1
            })
        }

        return rpcError(execError.message || 'Command failed', {
            stdout: execError.stdout ? execError.stdout.toString() : '',
            stderr: execError.stderr ? execError.stderr.toString() : execError.message || 'Command failed',
            exitCode: typeof execError.code === 'number' ? execError.code : 1
        })
    }
}

/** Session and Runner previews must use the same workspace-relative names on all three endpoints. */
export function createGitPreviewReader() {
    const pending = new Map<string, Promise<GitCommandResponse>>()
    const options = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.quotePath=false', '-c', 'status.relativePaths=true']
    function read(cwd: string, args: string[], timeout = 10_000): Promise<GitCommandResponse> {
        const key = JSON.stringify([cwd, args, timeout])
        const existing = pending.get(key)
        if (existing) return existing
        const command = runGitCommand([...options, ...args], cwd, timeout).finally(() => pending.delete(key))
        pending.set(key, command)
        return command
    }

    function diffArgs(staged?: boolean): string[] {
        const args = ['diff', '--relative', '--no-color', '--no-ext-diff', '--no-textconv']
        if (staged) args.push('--cached')
        return args
    }

    return {
        status(cwd: string, timeout?: number) {
            return read(cwd, ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '--', '.'], timeout)
        },
        numstat(cwd: string, staged?: boolean, timeout?: number) {
            return read(cwd, [...diffArgs(staged), '--numstat', '--', '.'], timeout)
        },
        async file(cwd: string, { filePath, originalPath, staged, timeout }: GitDiffFileRequest): Promise<GitCommandResponse> {
            const args = [...diffArgs(staged), '--src-prefix=a/', '--dst-prefix=b/']
            if (originalPath === undefined) return read(cwd, [...args, '--', filePath], timeout)

            // A single pathspec turns the rename into a full addition. A stale pair can instead produce two patches.
            const result = await read(cwd, [...args, '--find-renames', '--', originalPath, filePath], timeout)
            if (!result.success) return rpcError(result.error ?? 'Command failed')
            if (!matchesRenamePatch(cwd, result.stdout ?? '', originalPath, filePath)) {
                return rpcError('Rename changed. Refresh the changes list and try again.')
            }
            return result
        },
    }
}

export function registerGitHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    const preview = createGitPreviewReader()
    rpcHandlerManager.registerHandler<GitStatusRequest, GitCommandResponse>(RPC_METHODS.GitStatus, async (data) => {
        const resolved = resolveCwd(data.cwd, workingDirectory)
        if (resolved.error) {
            return rpcError(resolved.error)
        }
        return preview.status(resolved.cwd, data.timeout)
    })

    rpcHandlerManager.registerHandler<GitDiffNumstatRequest, GitCommandResponse>(RPC_METHODS.GitDiffNumstat, async (data) => {
        const resolved = resolveCwd(data.cwd, workingDirectory)
        if (resolved.error) {
            return rpcError(resolved.error)
        }
        return preview.numstat(resolved.cwd, data.staged, data.timeout)
    })

    rpcHandlerManager.registerHandler<unknown, GitCommandResponse>(RPC_METHODS.GitDiffFile, async (request) => {
        const parsed = GitDiffFileRequestSchema.safeParse(request)
        if (!parsed.success) return rpcError('Invalid Git file diff request')
        const data = parsed.data
        const resolved = resolveCwd(data.cwd, workingDirectory)
        if (resolved.error) {
            return rpcError(resolved.error)
        }
        for (const path of [data.filePath, data.originalPath]) {
            if (path === undefined) continue
            const validation = validatePath(path, resolved.cwd)
            if (!validation.valid) return rpcError(validation.error ?? 'Invalid file path')
        }
        return preview.file(resolved.cwd, data)
    })
}

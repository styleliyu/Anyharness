import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
    MAX_WORKSPACE_FILE_READ_BYTES,
    type CommandResponse,
    type FileReadResponse,
    type ListDirectoryResponse,
    type StatFilesResponse,
    WorkspaceGitDiffFileRequestSchema,
} from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import type { FileSearchOptions } from '@/modules/ripgrep/index'
import { createDirectoryReader, mapDistinctFilePaths, statSearchResults, withMetadataRequest, withMetadataSlot } from './fileMetadata'
import { readWorkspaceFile } from './handlers/files'
import { createGitPreviewReader } from './handlers/git'
import { createRipgrepRunner } from './handlers/ripgrep'
import { getErrorMessage, rpcError } from './rpcResponses'

/**
 * The runner is the authority for resolving and enforcing workspace paths.
 * Keeping this interface small lets the machine client own the policy while
 * these handlers remain focused on read-only file operations.
 */
export type WorkspaceFilePathPolicy = {
    resolveForCheck: (path: string) => Promise<string>
    isWithinSpawnRoots: (path: string) => boolean
}

type WorkspaceReadFileRequest = {
    cwd?: unknown
    path?: unknown
    maxBytes?: unknown
}

type WorkspaceListDirectoryRequest = {
    cwd?: unknown
    path?: unknown
}

type WorkspaceStatFilesRequest = {
    cwd?: unknown
    paths?: unknown
}

type WorkspaceGitStatusRequest = {
    cwd?: unknown
    timeout?: number
}

type WorkspaceGitDiffNumstatRequest = {
    cwd?: unknown
    staged?: boolean
    timeout?: number
}

type WorkspaceRipgrepRequest = {
    cwd?: unknown
    args?: unknown
    fileSearch?: FileSearchOptions
}

type ResolvedWorkspaceCwd = { cwd: string } | { error: string }
type ResolvedWorkspacePath = { cwd: string; path: string } | { error: string }

const OUTSIDE_WORKSPACE_ERROR = 'Path is outside workspace roots'
const OUTSIDE_SESSION_WORKSPACE_ERROR = 'Path is outside the session workspace'
export const MAX_WORKSPACE_FILE_BYTES = MAX_WORKSPACE_FILE_READ_BYTES

function isWithinRoot(root: string, target: string): boolean {
    const child = relative(root, target)
    return child === '' || (child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child))
}

async function resolveWorkspaceCwd(
    pathPolicy: WorkspaceFilePathPolicy,
    value: unknown,
): Promise<ResolvedWorkspaceCwd> {
    const raw = typeof value === 'string' ? value : ''
    if (!raw) {
        return { error: 'Workspace path is required' }
    }

    const cwd = await pathPolicy.resolveForCheck(raw)
    if (!pathPolicy.isWithinSpawnRoots(cwd)) {
        return { error: OUTSIDE_WORKSPACE_ERROR }
    }

    return { cwd }
}

async function resolveWorkspacePath(
    pathPolicy: WorkspaceFilePathPolicy,
    cwdValue: unknown,
    pathValue: unknown,
    options?: { allowEmptyPath?: boolean },
): Promise<ResolvedWorkspacePath> {
    const cwd = await resolveWorkspaceCwd(pathPolicy, cwdValue)
    if ('error' in cwd) {
        return cwd
    }
    return resolvePathInWorkspace(pathPolicy, cwd.cwd, pathValue, options)
}

async function resolvePathInWorkspace(
    pathPolicy: WorkspaceFilePathPolicy,
    cwd: string,
    pathValue: unknown,
    options?: { allowEmptyPath?: boolean },
): Promise<ResolvedWorkspacePath> {
    const rawPath = typeof pathValue === 'string' ? pathValue : ''
    if (!options?.allowEmptyPath && !rawPath) {
        return { error: 'Path is required' }
    }

    const path = await pathPolicy.resolveForCheck(resolve(cwd, rawPath || '.'))
    if (!pathPolicy.isWithinSpawnRoots(path)) {
        return { error: OUTSIDE_WORKSPACE_ERROR }
    }
    if (!isWithinRoot(cwd, path)) {
        return { error: OUTSIDE_SESSION_WORKSPACE_ERROR }
    }

    return { cwd, path }
}

/**
 * Register read-only workspace operations on the machine-scoped runner
 * socket. These are deliberately separate from session-scoped RPCs so an
 * inactive session can still inspect its current workspace while its CLI is
 * no longer connected.
 */
export function registerWorkspaceFileHandlers(
    rpcHandlerManager: RpcHandlerManager,
    pathPolicy: WorkspaceFilePathPolicy,
): void {
    rpcHandlerManager.registerHandler<WorkspaceReadFileRequest, FileReadResponse>(
        RPC_METHODS.WorkspaceReadFile,
        async (data) => {
            const resolved = await resolveWorkspacePath(pathPolicy, data.cwd, data.path)
            if ('error' in resolved) {
                const isOutside = resolved.error === OUTSIDE_WORKSPACE_ERROR || resolved.error === OUTSIDE_SESSION_WORKSPACE_ERROR
                return isOutside
                    ? { success: false, error: resolved.error, code: 'outside_workspace' }
                    : rpcError(resolved.error)
            }

            return readWorkspaceFile(resolved.path, data.maxBytes)
        },
    )

    const listDirectory = createDirectoryReader()
    rpcHandlerManager.registerHandler<WorkspaceListDirectoryRequest, ListDirectoryResponse>(
        RPC_METHODS.WorkspaceListDirectory,
        async (data) => {
            try {
                return await withMetadataRequest(rpcHandlerManager.fileSearchSignal, async request => {
                    const cwd = await withMetadataSlot(() => resolveWorkspaceCwd(pathPolicy, data.cwd), request.signal)
                    if ('error' in cwd) return rpcError(cwd.error)
                    const resolved = await withMetadataSlot(() =>
                        resolvePathInWorkspace(pathPolicy, cwd.cwd, data.path, { allowEmptyPath: true }), request.signal)
                    if ('error' in resolved) return rpcError(resolved.error)
                    return listDirectory(resolved.cwd, resolved.path, request)
                })
            } catch (error) {
                return rpcError(getErrorMessage(error, 'Failed to list directory'))
            }
        },
    )

    rpcHandlerManager.registerHandler<WorkspaceStatFilesRequest, StatFilesResponse>(
        RPC_METHODS.WorkspaceStatFiles,
        async (data) => {
            if (!Array.isArray(data?.paths) || data.paths.length > 500) {
                return rpcError('Invalid file paths')
            }
            if (!data.paths.every((path): path is string => typeof path === 'string')) {
                return rpcError('Invalid file paths')
            }

            const paths = data.paths
            try {
                return await withMetadataRequest(rpcHandlerManager.fileSearchSignal, async ({ signal }) => {
                    const cwd = await withMetadataSlot(() => resolveWorkspaceCwd(pathPolicy, data.cwd), signal)
                    if ('error' in cwd) return rpcError(cwd.error)

                    const resolvedPaths = await mapDistinctFilePaths(
                        paths.map(path => resolve(cwd.cwd, path)),
                        path => pathPolicy.resolveForCheck(path),
                        signal,
                    )
                    for (const path of resolvedPaths) {
                        if (!pathPolicy.isWithinSpawnRoots(path)) return rpcError(OUTSIDE_WORKSPACE_ERROR)
                        if (!isWithinRoot(cwd.cwd, path)) return rpcError(OUTSIDE_SESSION_WORKSPACE_ERROR)
                    }
                    const entries = await statSearchResults(paths, resolvedPaths, signal)
                    return { success: true, entries }
                })
            } catch (error) {
                return rpcError(getErrorMessage(error, 'Failed to inspect files'))
            }
        },
    )

    const preview = createGitPreviewReader()
    rpcHandlerManager.registerHandler<WorkspaceGitStatusRequest, CommandResponse>(
        RPC_METHODS.WorkspaceGitStatus,
        async (data) => {
            const resolved = await resolveWorkspaceCwd(pathPolicy, data.cwd)
            if ('error' in resolved) {
                return rpcError(resolved.error)
            }

            return preview.status(resolved.cwd, data.timeout)
        },
    )

    rpcHandlerManager.registerHandler<WorkspaceGitDiffNumstatRequest, CommandResponse>(
        RPC_METHODS.WorkspaceGitDiffNumstat,
        async (data) => {
            const resolved = await resolveWorkspaceCwd(pathPolicy, data.cwd)
            if ('error' in resolved) {
                return rpcError(resolved.error)
            }

            return preview.numstat(resolved.cwd, data.staged, data.timeout)
        },
    )

    rpcHandlerManager.registerHandler<unknown, CommandResponse>(
        RPC_METHODS.WorkspaceGitDiffFile,
        async (request) => {
            const parsed = WorkspaceGitDiffFileRequestSchema.safeParse(request)
            if (!parsed.success) return rpcError('Invalid Git file diff request')
            const data = parsed.data
            const resolved = await resolveWorkspacePath(pathPolicy, data.cwd, data.filePath)
            if ('error' in resolved) {
                return rpcError(resolved.error)
            }
            if (data.originalPath !== undefined) {
                const original = await resolvePathInWorkspace(pathPolicy, resolved.cwd, data.originalPath)
                if ('error' in original) return rpcError(original.error)
            }
            return preview.file(resolved.cwd, data)
        },
    )

    const runRipgrep = createRipgrepRunner()
    rpcHandlerManager.registerHandler<WorkspaceRipgrepRequest, CommandResponse>(
        RPC_METHODS.WorkspaceRipgrep,
        async (data) => {
            const args = data.args
            if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) {
                return rpcError('Invalid ripgrep arguments')
            }

            try {
                return await withMetadataRequest(rpcHandlerManager.fileSearchSignal, async ({ connection, signal }) => {
                    const resolved = await withMetadataSlot(() => resolveWorkspaceCwd(pathPolicy, data.cwd), signal)
                    if ('error' in resolved) return rpcError(resolved.error)
                    const result = await runRipgrep(args, resolved.cwd, data.fileSearch, connection, signal)
                    return { success: true, ...result }
                }, 'File search')
            } catch (error) {
                return rpcError(getErrorMessage(error, 'Failed to run ripgrep'))
            }
        },
    )
}

import { logger } from '@/ui/logger'
import { readdir, realpath, stat } from 'fs/promises'
import { join, resolve } from 'path'
import type { DirectoryEntry, FileMetadataEntry, ListDirectoryResponse, StatFilesResponse } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { resolveRealPathWithinWorkingDirectory, validatePath } from '../pathSecurity'
import { getErrorMessage, rpcError } from '../rpcResponses'

interface ListDirectoryRequest {
    path: string
}

interface StatFilesRequest {
    paths: string[]
}

export function registerDirectoryHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    rpcHandlerManager.registerHandler<ListDirectoryRequest, ListDirectoryResponse>(RPC_METHODS.ListDirectory, async (data) => {
        logger.debug('List directory request:', data.path)

        const targetPath = data.path || '.'

        const validation = validatePath(targetPath, workingDirectory)
        if (!validation.valid) {
            return rpcError(validation.error ?? 'Invalid directory path')
        }

        try {
            const [realWorkingDirectory, resolvedPath] = await Promise.all([
                realpath(workingDirectory),
                realpath(resolve(workingDirectory, targetPath))
            ])
            const realValidation = validatePath(resolvedPath, realWorkingDirectory)
            if (!realValidation.valid) {
                return rpcError(realValidation.error ?? 'Access denied: resolved path is outside the working directory')
            }
            const entries = await readdir(resolvedPath, { withFileTypes: true })

            const directoryEntries: DirectoryEntry[] = await Promise.all(
                entries.map(async (entry) => {
                    const fullPath = join(resolvedPath, entry.name)
                    let type: 'file' | 'directory' | 'other' = 'other'
                    let size: number | undefined
                    let modified: number | undefined

                    if (entry.isDirectory()) {
                        type = 'directory'
                    } else if (entry.isFile()) {
                        type = 'file'
                    } else if (entry.isSymbolicLink()) {
                        type = 'other'
                    }

                    if (!entry.isSymbolicLink()) {
                        try {
                            const stats = await stat(fullPath)
                            size = stats.size
                            modified = stats.mtime.getTime()
                        } catch (error) {
                            logger.debug(`Failed to stat ${fullPath}:`, error)
                        }
                    }

                    return {
                        name: entry.name,
                        type,
                        size,
                        modified
                    }
                })
            )

            directoryEntries.sort((a, b) => {
                if (a.type === 'directory' && b.type !== 'directory') return -1
                if (a.type !== 'directory' && b.type === 'directory') return 1
                return a.name.localeCompare(b.name)
            })

            return { success: true, entries: directoryEntries }
        } catch (error) {
            logger.debug('Failed to list directory:', error)
            return rpcError(getErrorMessage(error, 'Failed to list directory'))
        }
    })

    rpcHandlerManager.registerHandler<StatFilesRequest, StatFilesResponse>(RPC_METHODS.StatFiles, async (data) => {
        if (!Array.isArray(data.paths) || data.paths.length > 500) {
            return rpcError('Invalid file paths')
        }

        for (const path of data.paths) {
            const validation = validatePath(path, workingDirectory)
            if (!validation.valid) {
                return rpcError(validation.error ?? 'Invalid file path')
            }
        }

        if (data.paths.length === 0) {
            return { success: true, entries: [] }
        }

        const resolvedWorkingDirectory = await realpath(workingDirectory).catch(() => null)
        if (!resolvedWorkingDirectory) {
            return { success: true, entries: data.paths.map((path) => ({ path })) }
        }

        const entries = await Promise.all(data.paths.map(async (path) => {
            try {
                const resolvedPath = await resolveRealPathWithinWorkingDirectory(
                    path,
                    workingDirectory,
                    resolvedWorkingDirectory
                )
                if (!resolvedPath) {
                    return { path }
                }
                const stats = await stat(resolvedPath)
                const type: FileMetadataEntry['type'] = stats.isFile()
                    ? 'file'
                    : stats.isDirectory()
                        ? 'directory'
                        : 'other'
                return {
                    path,
                    type,
                    size: stats.size,
                    modified: stats.mtime.getTime()
                }
            } catch (error) {
                logger.debug(`Failed to stat ${path}:`, error)
                return { path }
            }
        }))

        return { success: true, entries }
    })
}

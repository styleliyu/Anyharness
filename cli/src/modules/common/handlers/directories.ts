import { logger } from '@/ui/logger'
import { realpath } from 'fs/promises'
import { resolve } from 'path'
import type { ListDirectoryResponse, StatFilesResponse } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { resolveRealPathWithinWorkingDirectory, validatePath } from '../pathSecurity'
import { createDirectoryReader, mapDistinctFilePaths, statSearchResults, withMetadataRequest, withMetadataSlot } from '../fileMetadata'
import { getErrorMessage, rpcError } from '../rpcResponses'

interface ListDirectoryRequest {
    path: string
}

interface StatFilesRequest {
    paths: string[]
}

export function registerDirectoryHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    const listDirectory = createDirectoryReader()
    rpcHandlerManager.registerHandler<ListDirectoryRequest, ListDirectoryResponse>(RPC_METHODS.ListDirectory, async (data) => {
        logger.debug('List directory request:', data.path)

        const targetPath = data.path || '.'

        const validation = validatePath(targetPath, workingDirectory)
        if (!validation.valid) {
            return rpcError(validation.error ?? 'Invalid directory path')
        }

        try {
            return await withMetadataRequest(rpcHandlerManager.fileSearchSignal, async request => {
                const target = resolve(workingDirectory, targetPath)
                const root = withMetadataSlot(() => realpath(workingDirectory), request.signal)
                const [realWorkingDirectory, resolvedPath] = await Promise.all([
                    root,
                    target === resolve(workingDirectory) ? root : withMetadataSlot(() => realpath(target), request.signal),
                ])
                const realValidation = validatePath(resolvedPath, realWorkingDirectory)
                if (!realValidation.valid) {
                    return rpcError(realValidation.error ?? 'Access denied: resolved path is outside the working directory')
                }
                return listDirectory(realWorkingDirectory, resolvedPath, request)
            })
        } catch (error) {
            logger.debug('Failed to list directory:', error)
            return rpcError(getErrorMessage(error, 'Failed to list directory'))
        }
    })

    rpcHandlerManager.registerHandler<StatFilesRequest, StatFilesResponse>(RPC_METHODS.StatFiles, async (data) => {
        if (!Array.isArray(data?.paths) || data.paths.length > 500 || !data.paths.every(path => typeof path === 'string')) {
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

        try {
            return await withMetadataRequest(rpcHandlerManager.fileSearchSignal, async ({ signal }) => {
                let resolvedWorkingDirectory: string
                try {
                    resolvedWorkingDirectory = await withMetadataSlot(() => realpath(workingDirectory), signal)
                } catch (error) {
                    signal.throwIfAborted()
                    const code = (error as NodeJS.ErrnoException | null)?.code
                    return rpcError(code === 'EACCES' || code === 'EPERM'
                        ? 'Permission denied while reading the session directory'
                        : 'Session path not available')
                }
                const resolved = await mapDistinctFilePaths(
                    data.paths.map(path => resolve(workingDirectory, path)),
                    path => resolveRealPathWithinWorkingDirectory(path, workingDirectory, resolvedWorkingDirectory),
                    signal,
                )
                const entries = await statSearchResults(data.paths, resolved, signal)
                return { success: true, entries }
            })
        } catch (error) {
            return rpcError(getErrorMessage(error, 'Failed to inspect files'))
        }
    })
}

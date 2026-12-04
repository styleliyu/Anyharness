import { logger } from '@/ui/logger'
import { realpath, stat } from 'fs/promises'
import { isAbsolute, relative, resolve, sep } from 'path'
import {
    MAX_WORKSPACE_FILE_READ_BYTES,
    type FileReadResponse,
    type GeneratedImageResponse
} from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { validatePath } from '../pathSecurity'
import { BoundedFileReadError, getGeneratedImage, readBoundedRegularFile } from '../generatedImages'
import { getErrorMessage, rpcError } from '../rpcResponses'

export const MAX_SESSION_FILE_READ_BYTES = MAX_WORKSPACE_FILE_READ_BYTES

interface ReadFileRequest {
    path: string
    maxBytes?: number
}

type ReadFileResponse = FileReadResponse

interface ReadGeneratedImageRequest {
    id: string
}

type ReadGeneratedImageResponse = GeneratedImageResponse

class OutsideWorkspaceError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'OutsideWorkspaceError'
    }
}

async function resolveReadablePath(path: string, workingDirectory: string): Promise<string> {
    const [realWorkingDirectory, realPath] = await Promise.all([
        realpath(workingDirectory),
        realpath(path),
    ])
    const relativePath = relative(realWorkingDirectory, realPath)
    if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
        throw new OutsideWorkspaceError('Access denied: resolved path is outside the working directory')
    }
    return realPath
}

export function registerFileHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    rpcHandlerManager.registerHandler<ReadFileRequest, ReadFileResponse>(RPC_METHODS.ReadFile, async (data) => {
        logger.debug('Read file request:', data.path)

        const validation = validatePath(data.path, workingDirectory)
        if (!validation.valid) {
            return { success: false, error: validation.error ?? 'Invalid file path', code: 'outside_workspace' }
        }

        try {
            const resolvedPath = await resolveReadablePath(resolve(workingDirectory, data.path), workingDirectory)
            const requestedMaxBytes = typeof data.maxBytes === 'number' && Number.isFinite(data.maxBytes) && data.maxBytes > 0
                ? Math.floor(data.maxBytes)
                : MAX_SESSION_FILE_READ_BYTES
            const maxBytes = Math.min(requestedMaxBytes, MAX_SESSION_FILE_READ_BYTES)
            const buffer = await readBoundedRegularFile(resolvedPath, maxBytes)
            const finalStats = await stat(resolvedPath)
            const content = buffer.toString('base64')
            return {
                success: true,
                content,
                size: finalStats.size,
                modified: finalStats.mtime.getTime()
            }
        } catch (error) {
            logger.debug('Failed to read file:', error)
            if (error instanceof OutsideWorkspaceError) {
                return { success: false, error: error.message, code: 'outside_workspace' }
            }
            if (error instanceof BoundedFileReadError) {
                if (error.code === 'file_too_large') {
                    return {
                        success: false,
                        error: error.message,
                        code: 'file_too_large',
                        size: error.size,
                        maxBytes: error.maxBytes
                    }
                }
                if (error.code === 'not_regular_file') {
                    return { success: false, error: error.message, code: 'not_regular_file' }
                }
            }
            return rpcError(getErrorMessage(error, 'Failed to read file'))
        }
    })

    rpcHandlerManager.registerHandler<ReadGeneratedImageRequest, ReadGeneratedImageResponse>(RPC_METHODS.ReadGeneratedImage, async (data) => {
        logger.debug('Read generated image request:', data.id)

        const image = getGeneratedImage(data.id)
        if (!image) {
            return rpcError('Generated image not found')
        }

        try {
            return {
                success: true,
                content: image.content.toString('base64'),
                mimeType: image.mimeType,
                fileName: image.fileName
            }
        } catch (error) {
            logger.debug('Failed to read generated image:', error)
            return rpcError(getErrorMessage(error, 'Failed to read generated image'))
        }
    })
}

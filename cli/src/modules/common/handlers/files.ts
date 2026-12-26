import { logger } from '@/ui/logger'
import { realpath } from 'fs/promises'
import { isAbsolute, relative, resolve, sep } from 'path'
import {
    MAX_WORKSPACE_FILE_READ_BYTES,
    type FileReadResponse,
    type GeneratedImageResponse
} from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { validatePath } from '../pathSecurity'
import { BoundedFileReadError, getGeneratedImage, readBoundedFileSnapshot } from '../generatedImages'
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

/** The Hub uses size and modification time for its ETag. A save can replace the path while this descriptor is open. */
export async function readWorkspaceFile(resolvedPath: string, requestedMaxBytes: unknown): Promise<FileReadResponse> {
    const maxBytes = typeof requestedMaxBytes === 'number' && Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0
        ? Math.min(Math.floor(requestedMaxBytes), MAX_WORKSPACE_FILE_READ_BYTES)
        : MAX_WORKSPACE_FILE_READ_BYTES
    try {
        const { bytes, modified } = await readBoundedFileSnapshot(resolvedPath, maxBytes)
        return { success: true, content: bytes.toString('base64'), size: bytes.length, modified }
    } catch (error) {
        if (error instanceof BoundedFileReadError) {
            if (error.code === 'file_too_large') {
                return { success: false, error: error.message, code: error.code, size: error.size, maxBytes }
            }
            if (error.code === 'not_regular_file') {
                return { success: false, error: error.message, code: error.code }
            }
        }
        if (error instanceof Error && 'code' in error && error.code === 'EISDIR') {
            return { success: false, error: 'Path is not a regular file', code: 'not_regular_file' }
        }
        return rpcError(getErrorMessage(error, 'Failed to read file'))
    }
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
            return await readWorkspaceFile(resolvedPath, data.maxBytes)
        } catch (error) {
            logger.debug('Failed to read file:', error)
            if (error instanceof OutsideWorkspaceError) {
                return { success: false, error: error.message, code: 'outside_workspace' }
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

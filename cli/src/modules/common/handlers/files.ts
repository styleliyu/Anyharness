import { logger } from '@/ui/logger'
import { readFile, realpath, stat, writeFile } from 'fs/promises'
import { createHash } from 'crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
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

interface WriteFileRequest {
    path: string
    content: string
    expectedHash?: string | null
}

interface WriteFileResponse {
    success: boolean
    hash?: string
    error?: string
}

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

async function resolveWritablePath(path: string, workingDirectory: string): Promise<string> {
    const realWorkingDirectory = await realpath(workingDirectory)
    const absoluteTarget = resolve(workingDirectory, path)
    let canonicalTarget: string
    try {
        canonicalTarget = await realpath(absoluteTarget)
    } catch {
        const missing: string[] = []
        let cursor = absoluteTarget
        canonicalTarget = absoluteTarget
        while (cursor !== dirname(cursor)) {
            missing.unshift(basename(cursor))
            cursor = dirname(cursor)
            try {
                canonicalTarget = join(await realpath(cursor), ...missing)
                break
            } catch {
                // Keep walking up until the nearest existing ancestor.
            }
        }
    }
    const relativePath = relative(realWorkingDirectory, canonicalTarget)
    if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
        throw new OutsideWorkspaceError('Access denied: resolved path is outside the working directory')
    }
    return canonicalTarget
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

    rpcHandlerManager.registerHandler<WriteFileRequest, WriteFileResponse>(RPC_METHODS.WriteFile, async (data) => {
        logger.debug('Write file request:', data.path)

        const validation = validatePath(data.path, workingDirectory)
        if (!validation.valid) {
            return rpcError(validation.error ?? 'Invalid file path')
        }

        try {
            const targetPath = await resolveWritablePath(data.path, workingDirectory)
            if (data.expectedHash !== null && data.expectedHash !== undefined) {
                try {
                    const existingBuffer = await readFile(targetPath)
                    const existingHash = createHash('sha256').update(existingBuffer).digest('hex')

                    if (existingHash !== data.expectedHash) {
                        return rpcError(`File hash mismatch. Expected: ${data.expectedHash}, Actual: ${existingHash}`)
                    }
                } catch (error) {
                    const nodeError = error as NodeJS.ErrnoException
                    if (nodeError.code !== 'ENOENT') {
                        throw error
                    }
                    return rpcError('File does not exist but hash was provided')
                }
            } else {
                try {
                    await stat(targetPath)
                    return rpcError('File already exists but was expected to be new')
                } catch (error) {
                    const nodeError = error as NodeJS.ErrnoException
                    if (nodeError.code !== 'ENOENT') {
                        throw error
                    }
                }
            }

            const buffer = Buffer.from(data.content, 'base64')
            await writeFile(targetPath, buffer)

            const hash = createHash('sha256').update(buffer).digest('hex')

            return { success: true, hash }
        } catch (error) {
            logger.debug('Failed to write file:', error)
            return rpcError(getErrorMessage(error, 'Failed to write file'))
        }
    })
}

import { logger } from '@/ui/logger'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, rename, rm, stat } from 'fs/promises'
import { extname, join, resolve, sep } from 'path'
import { rmSync } from 'node:fs'
import type { DeleteUploadResponse, UploadFileResponse } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { getErrorMessage, rpcError } from '../rpcResponses'
import { getHapiBlobsDir } from '@/constants/uploadPaths'
import { MAX_UPLOAD_BYTES } from '../attachmentLimits'

interface UploadFileRequest {
    sessionId?: string
    filename: string
    content: string  // base64 encoded
    mimeType: string
}

interface DeleteUploadRequest {
    sessionId?: string
    path: string
}

const uploadDirs = new Map<string, string>()
const uploadFileIdentities = new Map<string, Map<string, string>>()
const uploadDirPromises = new Map<string, Promise<string>>()
const uploadDirCleanupRequested = new Set<string>()
const retainedUploadDirs = new Set<string>()
let cleanupRegistered = false
const MAX_FILENAME_COMPONENT_BYTES = 255

export type UploadFileIdentity = { dev: number; ino: number }

function uploadIdentityKey(identity: UploadFileIdentity): string {
    return `${identity.dev}:${identity.ino}`
}

export function isAuthorizedUploadFile(path: string, sessionId: string | undefined, identity: UploadFileIdentity): boolean {
    return uploadFileIdentities.get(getSessionKey(sessionId))?.get(resolve(path)) === uploadIdentityKey(identity)
}

function sanitizeFilename(filename: string): string {
    // Remove path separators; byte-safe length fitting happens after the
    // unique prefix is known so the original extension can be preserved.
    const sanitized = filename
        .replace(/[/\\]/g, '_')
        .replace(/\.\./g, '_')
        .replace(/\s+/g, '_')

    // If filename is empty after sanitization, use a default
    return sanitized || 'upload'
}

function truncateUtf8(text: string, maxBytes: number): string {
    let result = ''
    let bytes = 0
    for (const character of text) {
        const characterBytes = Buffer.byteLength(character)
        if (bytes + characterBytes > maxBytes) break
        result += character
        bytes += characterBytes
    }
    return result
}

function fitFilenameToBytes(filename: string, maxBytes: number): string {
    const extension = extname(filename)
    const extensionBytes = Buffer.byteLength(extension)
    if (extension && extensionBytes <= maxBytes) {
        const stem = filename.slice(0, -extension.length)
        return `${truncateUtf8(stem, maxBytes - extensionBytes)}${extension}`
    }
    return truncateUtf8(filename, maxBytes) || 'upload'
}

function getSessionKey(sessionId?: string): string {
    const trimmed = sessionId?.trim()
    return trimmed ? trimmed : 'unknown'
}

function estimateBase64Bytes(base64: string): number {
    const len = base64.length
    if (len === 0) return 0
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
    return Math.floor((len * 3) / 4) - padding
}

async function getOrCreateUploadDir(sessionId?: string): Promise<string> {
    const sessionKey = getSessionKey(sessionId)
    const existing = uploadDirs.get(sessionKey)
    if (existing) {
        return existing
    }

    const inflight = uploadDirPromises.get(sessionKey)
    if (inflight) {
        return await inflight
    }

    const safeKey = fitFilenameToBytes(sanitizeFilename(sessionKey), 120)
    const creation = (async () => {
        try {
            const blobsDir = getHapiBlobsDir()
            scheduleUploadTtlSweepOnce()
            await mkdir(blobsDir, { recursive: true })
            const dir = await mkdtemp(join(blobsDir, `${safeKey}-`))
            if (uploadDirCleanupRequested.has(sessionKey)) {
                try {
                    await rm(dir, { recursive: true, force: true })
                } catch (error) {
                    logger.debug('Failed to cleanup upload directory after cancel:', error)
                }
                throw new Error('Upload directory cleanup requested')
            }
            uploadDirs.set(sessionKey, dir)
            return dir
        } finally {
            uploadDirPromises.delete(sessionKey)
        }
    })()
    uploadDirPromises.set(sessionKey, creation)
    return await creation
}

export async function cleanupUploadDir(sessionId?: string): Promise<void> {
    const sessionKey = getSessionKey(sessionId)
    retainedUploadDirs.delete(sessionKey)
    uploadDirCleanupRequested.add(sessionKey)

    try {
        const inflight = uploadDirPromises.get(sessionKey)
        if (inflight) {
            try {
                await inflight
            } catch {
                // ignore inflight errors
            }
        }

        const dir = uploadDirs.get(sessionKey)
        uploadDirs.delete(sessionKey)
        uploadFileIdentities.delete(sessionKey)
        uploadDirPromises.delete(sessionKey)

        if (!dir) {
            return
        }

        try {
            await rm(dir, { recursive: true, force: true })
        } catch (error) {
            logger.debug('Failed to cleanup upload directory:', error)
        }
    } finally {
        uploadDirCleanupRequested.delete(sessionKey)
    }
}

/** Pending native input still references these temporary files after suspension.
 * Explicit cleanup still removes them; otherwise normal OS temp cleanup applies. */
export function preserveUploadDirOnExit(sessionId: string): void {
    retainedUploadDirs.add(getSessionKey(sessionId))
}

const DEFAULT_UPLOAD_TTL_MS = 7 * 24 * 60 * 60 * 1000
let ttlSweepScheduled = false

/** Best-effort sweep of expired session folders under the shared hapi-blobs root (v0.10.0 FR-1.4). */
export async function sweepExpiredUploadDirs(maxAgeMs: number = DEFAULT_UPLOAD_TTL_MS): Promise<number> {
    let removed = 0
    try {
        const { readdir, stat } = await import('node:fs/promises')
        const { join } = await import('node:path')
        const root = getHapiBlobsDir()
        const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
        const cutoff = Date.now() - maxAgeMs
        for (const entry of entries) {
            if (!entry.isDirectory()) continue
            const full = join(root, entry.name)
            try {
                const info = await stat(full)
                if (info.mtimeMs < cutoff) {
                    await rm(full, { recursive: true, force: true })
                    removed += 1
                }
            } catch {
                // ignore individual entry races
            }
        }
    } catch {
        // ignore missing base dir
    }
    return removed
}

export function scheduleUploadTtlSweepOnce(): void {
    if (ttlSweepScheduled) return
    ttlSweepScheduled = true
    void sweepExpiredUploadDirs().catch(() => {})
}

function cleanupUploadDirsSync(): void {
    const dirs = Array.from(uploadDirs.entries()).filter(([key]) => !retainedUploadDirs.has(key)).map(([, dir]) => dir)
    uploadDirs.clear()
    uploadFileIdentities.clear()
    uploadDirPromises.clear()
    uploadDirCleanupRequested.clear()
    retainedUploadDirs.clear()

    for (const dir of dirs) {
        try {
            rmSync(dir, { recursive: true, force: true })
        } catch (error) {
            logger.debug('Failed to cleanup upload directory on exit:', error)
        }
    }
}

function normalizeForPrefixCheck(value: string): string {
    return process.platform === 'win32' ? value.toLowerCase() : value
}

export function isPathWithinUploadDir(path: string, sessionId?: string): boolean {
    const sessionKey = getSessionKey(sessionId)
    const resolvedPath = normalizeForPrefixCheck(resolve(path))
    const activeDir = uploadDirs.get(sessionKey)
    if (activeDir) {
        const resolvedDir = normalizeForPrefixCheck(resolve(activeDir))
        const dirPrefix = resolvedDir.endsWith(sep) ? resolvedDir : `${resolvedDir}${sep}`
        return resolvedPath.startsWith(dirPrefix)
    }

    const safeKey = fitFilenameToBytes(sanitizeFilename(sessionKey), 120)
    const resolvedPrefix = normalizeForPrefixCheck(resolve(getHapiBlobsDir(), `${safeKey}-`))
    return resolvedPath.startsWith(resolvedPrefix)
}

const DEFAULT_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000
let orphanSweepStarted = false

/**
 * Asynchronously sweeps expired orphan upload directories (>24h old and not
 * owned by an active session) and stray `.part` temp files under `hapi-blobs/`.
 */
export async function sweepOrphanUploadDirs(
    maxAgeMs: number = DEFAULT_ORPHAN_MAX_AGE_MS,
    blobsDir: string = getHapiBlobsDir()
): Promise<number> {
    let removed = 0
    const now = Date.now()
    const activeDirs = new Set(Array.from(uploadDirs.values()).map((d) => normalizeForPrefixCheck(resolve(d))))
    let entries: string[]
    try {
        entries = await readdir(blobsDir)
    } catch {
        return 0
    }
    for (const name of entries) {
        const full = join(blobsDir, name)
        const normalized = normalizeForPrefixCheck(resolve(full))
        if (activeDirs.has(normalized)) continue
        try {
            const info = await stat(full)
            if (info.isDirectory()) {
                // Sweep stray `.part` files inside older directories too.
                if (now - info.mtimeMs >= maxAgeMs) {
                    await rm(full, { recursive: true, force: true })
                    removed++
                } else {
                    const children = await readdir(full).catch(() => [] as string[])
                    for (const child of children) {
                        if (!child.endsWith('.part')) continue
                        const childFull = join(full, child)
                        const childInfo = await stat(childFull).catch(() => null)
                        if (childInfo && now - childInfo.mtimeMs >= maxAgeMs) {
                            await rm(childFull, { force: true }).catch(() => {})
                            removed++
                        }
                    }
                }
            } else if (name.endsWith('.part') && now - info.mtimeMs >= maxAgeMs) {
                await rm(full, { force: true })
                removed++
            }
        } catch {
            // Best-effort sweep; ignore entries removed concurrently.
        }
    }
    return removed
}

export function registerUploadHandlers(rpcHandlerManager: RpcHandlerManager): void {
    if (!cleanupRegistered) {
        cleanupRegistered = true
        process.once('exit', cleanupUploadDirsSync)
    }
    if (!orphanSweepStarted) {
        orphanSweepStarted = true
        void sweepOrphanUploadDirs().catch(() => {})
    }

    rpcHandlerManager.registerHandler<UploadFileRequest, UploadFileResponse>(RPC_METHODS.UploadFile, async (data) => {
        logger.debug('Upload file request:', data.filename, 'mimeType:', data.mimeType)

        if (!data.filename) {
            return rpcError('Filename is required')
        }

        if (typeof data.content !== 'string') {
            return rpcError('Content is required')
        }

        try {
            const estimatedBytes = estimateBase64Bytes(data.content)
            if (estimatedBytes > MAX_UPLOAD_BYTES) {
                return rpcError('File too large (max 50MB)')
            }

            const dir = await getOrCreateUploadDir(data.sessionId)
            const sanitizedFilename = sanitizeFilename(data.filename)

            // Combine a readable timestamp with a random suffix so concurrent
            // uploads of the same filename remain compatible with exclusive create.
            const timestamp = Date.now()
            const prefix = `${timestamp}-${randomUUID()}-`
            const boundedFilename = fitFilenameToBytes(
                sanitizedFilename,
                MAX_FILENAME_COMPONENT_BYTES - Buffer.byteLength(prefix),
            )
            const uniqueFilename = `${prefix}${boundedFilename}`
            const filePath = join(dir, uniqueFilename)
            const partPath = `${filePath}.${randomUUID().slice(0, 8)}.part`

            // Decode base64 content and write atomically via `.part` + `rename` (RL-7).
            const buffer = data.content.length === 0 ? Buffer.alloc(0) : Buffer.from(data.content, 'base64')
            if (buffer.length > MAX_UPLOAD_BYTES) {
                return rpcError('File too large (max 50MB)')
            }
            const file = await open(partPath, 'wx', 0o600)
            let operationError: unknown
            let info: UploadFileIdentity | null = null
            try {
                await file.writeFile(buffer)
                info = await file.stat()
            } catch (error) {
                operationError = error
            }
            let closeError: unknown
            try {
                await file.close()
            } catch (error) {
                closeError = error
            }
            if (operationError || closeError || !info) {
                await rm(partPath, { force: true }).catch(() => {})
                throw operationError ?? closeError ?? new Error('Failed to stat uploaded file')
            }
            try {
                await rename(partPath, filePath)
            } catch (renameError) {
                await rm(partPath, { force: true }).catch(() => {})
                throw renameError
            }
            const files = uploadFileIdentities.get(getSessionKey(data.sessionId)) ?? new Map<string, string>()
            files.set(resolve(filePath), uploadIdentityKey(info))
            uploadFileIdentities.set(getSessionKey(data.sessionId), files)

            logger.debug('File uploaded successfully:', filePath)
            return { success: true, path: filePath }
        } catch (error) {
            logger.debug('Failed to upload file:', error)
            return rpcError(getErrorMessage(error, 'Failed to upload file'))
        }
    })

    rpcHandlerManager.registerHandler<DeleteUploadRequest, DeleteUploadResponse>(RPC_METHODS.DeleteUpload, async (data) => {
        const path = data?.path?.trim()
        if (!path) {
            return rpcError('Path is required')
        }

        if (!isPathWithinUploadDir(path, data.sessionId)) {
            return rpcError('Invalid upload path')
        }

        try {
            await rm(path, { force: true })
            uploadFileIdentities.get(getSessionKey(data.sessionId))?.delete(resolve(path))
            return { success: true }
        } catch (error) {
            logger.debug('Failed to delete upload file:', error)
            return rpcError(getErrorMessage(error, 'Failed to delete upload file'))
        }
    })
}

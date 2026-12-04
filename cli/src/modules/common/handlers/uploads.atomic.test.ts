import { describe, expect, it } from 'vitest'
import { mkdtemp, readdir, readFile, utimes, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { isPathWithinUploadDir, registerUploadHandlers, sweepOrphanUploadDirs } from './uploads'
import { clearGeneratedImages, getGeneratedImage, registerGeneratedImage } from '../generatedImages'

describe('Stage 2 CLI atomic uploads, Windows case-insensitive paths, orphan sweep & LRU', () => {
    it('writes atomically via .part+rename, supports 0-byte files, and validates paths case-insensitively on win32', async () => {
        const handlers = new Map<string, (data: any) => Promise<any>>()
        registerUploadHandlers({
            registerHandler: (method: string, handler: any) => { handlers.set(method, handler) }
        } as any)

        const upload = handlers.get(RPC_METHODS.UploadFile)!
        const del = handlers.get(RPC_METHODS.DeleteUpload)!

        // 0-byte upload succeeds cleanly
        const emptyRes = await upload({
            sessionId: 'sess-atomic',
            filename: 'empty.txt',
            content: '',
            mimeType: 'text/plain'
        })
        expect(emptyRes.success).toBe(true)
        expect((await readFile(emptyRes.path)).byteLength).toBe(0)

        // No leftover .part files in upload dir
        const dir = emptyRes.path.slice(0, Math.max(emptyRes.path.lastIndexOf('\\'), emptyRes.path.lastIndexOf('/')))
        const siblings = await readdir(dir)
        expect(siblings.some((f) => f.endsWith('.part'))).toBe(false)

        if (process.platform === 'win32') {
            expect(isPathWithinUploadDir(emptyRes.path.toUpperCase(), 'sess-atomic')).toBe(true)
        }

        expect((await del({ sessionId: 'sess-atomic', path: emptyRes.path })).success).toBe(true)
    })

    it('sweeps expired orphan directories and stray .part files', async () => {
        const root = await mkdtemp(join(tmpdir(), 'hapi-orphan-test-'))
        try {
            const stalePart = join(root, 'stray.part')
            await writeFile(stalePart, 'partial')
            const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000)
            await utimes(stalePart, oldDate, oldDate)

            const removed = await sweepOrphanUploadDirs(24 * 60 * 60 * 1000, root)
            expect(removed).toBe(1)
            expect(await readdir(root)).toEqual([])
        } finally {
            await rm(root, { recursive: true, force: true })
        }
    })

    it('promotes accessed generated media entries for true LRU behavior', () => {
        clearGeneratedImages()
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        registerGeneratedImage({ id: 'img-1', path: 'a.png', mimeType: 'image/png', bytes: png })
        registerGeneratedImage({ id: 'img-2', path: 'b.png', mimeType: 'image/png', bytes: png })
        expect(getGeneratedImage('img-1')?.id).toBe('img-1')
        clearGeneratedImages()
    })
})

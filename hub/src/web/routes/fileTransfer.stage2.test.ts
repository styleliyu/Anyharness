import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { createGitRoutes } from './git'
import { createSessionsRoutes } from './sessions'
import { applyDefaultWsCompression } from '../wsCompression'
import type { WebAppEnv } from '../middleware/auth'

describe('Stage 2 Hub multipart upload, file ETag/304 & wsCompression threshold', () => {
    it('disables default permessage-deflate for frames > 256 KiB', () => {
        const calls: Array<{ size: number; compress?: boolean }> = []
        const ws = {
            send(data: string | Bun.BufferSource, compress?: boolean) {
                const size = typeof data === 'string' ? data.length : data.byteLength
                calls.push({ size, compress })
                return size
            }
        }
        applyDefaultWsCompression(ws)
        ws.send('small-frame')
        ws.send('x'.repeat(300 * 1024))
        ws.send('x'.repeat(300 * 1024), true)

        expect(calls[0]!.compress).toBe(true)
        expect(calls[1]!.compress).toBe(false)
        expect(calls[2]!.compress).toBe(true)
    })

    it('returns ETag and 304 Not Modified on GET /sessions/:id/file', async () => {
        const session = {
            id: 's1',
            namespace: 'default',
            active: true,
            metadata: { path: '/repo', host: 'h' }
        }
        const engine: any = {
            resolveSessionAccess: () => ({ ok: true, session }),
            getSession: () => session,
            readSessionFile: async () => ({
                success: true,
                content: Buffer.from('hello world').toString('base64'),
                size: 11,
                modified: 1700000000000
            })
        }
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/', createGitRoutes(() => engine))

        const res1 = await app.request('/sessions/s1/file?path=README.md')
        expect(res1.status).toBe(200)
        const etag = res1.headers.get('etag')
        expect(etag).toBeTruthy()

        const res2 = await app.request('/sessions/s1/file?path=README.md', {
            headers: { 'If-None-Match': etag! }
        })
        expect(res2.status).toBe(304)
    })

    it('accepts multipart binary uploads and rejects empty files', async () => {
        const received: Array<{ filename: string; content: string; mimeType: string }> = []
        const session = {
            id: 's1',
            namespace: 'default',
            active: true,
            metadata: { path: '/repo', host: 'h' }
        }
        const engine: any = {
            resolveSessionAccess: () => ({ ok: true, session }),
            getSession: () => session,
            uploadFile: async (_sid: string, filename: string, content: string, mimeType: string) => {
                received.push({ filename, content, mimeType })
                return { success: true, path: `/tmp/${filename}` }
            }
        }
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/', createSessionsRoutes(() => engine))

        const form = new FormData()
        form.append('filename', 'hello.bin')
        form.append('mimeType', 'application/octet-stream')
        form.append('file', new File([new Uint8Array([1, 2, 3, 4])], 'hello.bin', { type: 'application/octet-stream' }))

        const res = await app.request('/sessions/s1/upload', { method: 'POST', body: form })
        expect(res.status).toBe(200)
        expect(received.length).toBe(1)
        expect(received[0]!.filename).toBe('hello.bin')
        expect(Buffer.from(received[0]!.content, 'base64')).toEqual(Buffer.from([1, 2, 3, 4]))

        // 0-byte multipart file
        const emptyForm = new FormData()
        emptyForm.append('file', new File([], 'empty.txt', { type: 'text/plain' }))
        const resEmpty = await app.request('/sessions/s1/upload', { method: 'POST', body: emptyForm })
        expect(resEmpty.status).toBe(400)
        expect(await resEmpty.json()).toMatchObject({ success: false, code: 'empty_file' })
    })
})

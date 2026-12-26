import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUpdateRoutes } from './updates'

describe('Stage 3 · createUpdateRoutes (/.well-known/anyharness-update.json)', () => {
    test('serves valid v1 manifest including optional builtAt and notes', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-upd-route-'))
        try {
            const payload = Buffer.from('APK_BINARY_V14')
            const sha256 = createHash('sha256').update(payload).digest('hex')
            writeFileSync(join(dir, 'android.apk'), payload)
            writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
                updateProtocol: 1,
                packageName: 'run.hapi.companion',
                versionName: '0.14.0',
                versionCode: 14,
                size: payload.length,
                sha256,
                buildType: 'debug',
                taskProtocol: 1,
                apkPath: '/anyharness/android.apk',
                builtAt: '2026-12-06T06:00:00.000Z',
                notes: '同版本 SHA-256 指纹热更测试'
            }))

            const app = createUpdateRoutes(dir)
            const res = await app.request('/.well-known/anyharness-update.json')
            expect(res.status).toBe(200)
            const body = await res.json() as Record<string, unknown>
            expect(body.available).toBe(true)
            expect(body.versionName).toBe('0.14.0')
            expect(body.builtAt).toBe('2026-12-06T06:00:00.000Z')
            expect(body.notes).toBe('同版本 SHA-256 指纹热更测试')

            const headApk = await app.request('/anyharness/android.apk', { method: 'HEAD' })
            expect(headApk.status).toBe(200)
            expect(headApk.headers.get('content-length')).toBe(String(payload.length))
            const page = await app.request('/anyharness/update')
            const html = await page.text()
            expect(page.status).toBe(200)
            expect(page.headers.get('content-type')).toContain('text/html')
            expect(page.headers.get('cache-control')).toBe('no-store')
            expect(page.headers.get('referrer-policy')).toBe('no-referrer')
            expect(page.headers.get('content-security-policy')).toContain("default-src 'none'")
            expect(html).toContain('id="download" href="/anyharness/android.apk"')
            expect(html).toContain('v0.14.0')
            expect(html).toContain('本机测试版')
            expect(html).toContain('同版本 SHA-256 指纹热更测试')
            expect(html).not.toContain('<script')
            const details = html.split('<details id="verification">')
            expect(details).toHaveLength(2)
            expect(details[0]).not.toContain(sha256)
            expect(details[0]).not.toContain('版本码')
            expect(details[1]).toContain(sha256)
            expect(details[1]).toContain('/.well-known/anyharness-update.json')
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    test('returns available=false when manifest violates strict schema or size mismatches', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-upd-bad-'))
        try {
            writeFileSync(join(dir, 'android.apk'), Buffer.from('SHORT'))
            writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
                updateProtocol: 1,
                packageName: 'run.hapi.companion',
                versionName: '0.14.0',
                versionCode: 14,
                size: 9999,
                sha256: 'a'.repeat(64),
                buildType: 'debug',
                taskProtocol: 1,
                apkPath: '/anyharness/android.apk',
                builtAt: 'not-an-iso-timestamp'
            }))

            const app = createUpdateRoutes(dir)
            const res = await app.request('/.well-known/anyharness-update.json')
            expect(res.status).toBe(200)
            const body = await res.json() as Record<string, unknown>
            expect(body.available).toBe(false)
            const html = await (await app.request('/anyharness/update')).text()
            expect(html).not.toContain('/anyharness/android.apk')
            expect(html).not.toContain('id="verification"')
            expect(html).toContain('id="retry" href="/anyharness/update"')
            expect((await app.request('/anyharness/android.apk')).status).toBe(404)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    test('refresh reflects a newly available installer and escapes computer-provided version notes', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-install-page-'))
        try {
            const app = createUpdateRoutes(dir)
            const page = async () => (await app.request('/anyharness/update')).text()
            expect(await page()).toContain('重新检查')
            const payload = Buffer.alloc(2048, 7)
            const manifest = {
                updateProtocol: 1, packageName: 'run.hapi.companion', versionName: 'Test <beta>',
                versionCode: 21, taskProtocol: 1, apkPath: '/anyharness/android.apk',
                buildType: 'release', size: payload.length, sha256: createHash('sha256').update(payload).digest('hex')
            }
            const publish = (notes?: string) => writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, notes }))
            publish('   ')
            expect(await page()).not.toContain('id="download"')
            writeFileSync(join(dir, 'android.apk'), payload)
            const ready = await page()
            expect(ready).not.toContain('id="release-notes"')
            expect(ready).toContain('发行版')
            expect(ready).toContain('2 KB')
            expect(ready).toContain('Test &lt;beta&gt;')
            expect(ready).not.toContain('id="retry"')
            publish('核对任务 & 进度\n<span>第二行</span>')
            const withNotes = await page()
            expect(withNotes).toContain('核对任务 &amp; 进度\n&lt;span&gt;第二行&lt;/span&gt;')
            expect(withNotes).not.toContain('<span>第二行')
            writeFileSync(join(dir, 'android.apk'), payload.subarray(1))
            expect(await page()).not.toContain('id="download"')
            const partial = await app.request('/anyharness/android.apk', { headers: { Range: 'bytes=0-1' } })
            expect(partial.status).toBe(404)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

const apkPath = '/anyharness/android.apk'
const apkBytes = Buffer.from('504b0304ff007f808182', 'hex')

async function withApk(run: (
    app: ReturnType<typeof createUpdateRoutes>,
    publish: (bytes: Buffer) => string
) => Promise<void>) {
    const directory = mkdtempSync(join(tmpdir(), 'anyharness-apk-range-'))
    try {
        const publish = (bytes: Buffer) => {
            const sha256 = createHash('sha256').update(bytes).digest('hex')
            writeFileSync(join(directory, 'android.apk'), bytes)
            writeFileSync(join(directory, 'manifest.json'), JSON.stringify({
                updateProtocol: 1, packageName: 'run.hapi.companion', versionName: '0.20.0',
                versionCode: 20, size: bytes.length, sha256, buildType: 'release', taskProtocol: 1, apkPath
            }))
            return `"${sha256}"`
        }
        await run(createUpdateRoutes(directory), publish)
    } finally {
        rmSync(directory, { recursive: true, force: true })
    }
}

describe('Companion APK byte ranges', () => {
    test('Bun sends each requested slice once and preserves complete HTTP fallbacks', () => withApk(async (app, publish) => {
        const etag = publish(apkBytes)
        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, development: false, fetch: app.fetch })
        try {
            const url = new URL(apkPath, server.url)
            const request = (range: string, validator: string, method = 'GET') => fetch(url, {
                method, headers: { Range: range, 'If-Range': validator },
                redirect: 'error', signal: AbortSignal.timeout(3000)
            })
            for (const [range, validator, status, contentRange, bytes] of [
                ['bytes=0-2', etag, 206, 'bytes 0-2/10', apkBytes.subarray(0, 3)],
                ['bytes=3-', etag, 206, 'bytes 3-9/10', apkBytes.subarray(3)],
                ['bytes=-2', etag, 206, 'bytes 8-9/10', apkBytes.subarray(8)],
                ['bytes=10-', etag, 416, 'bytes */10', Buffer.alloc(0)],
                ['bytes=3-', '"previous"', 200, null, apkBytes],
                ['bytes=0-1,5-7', etag, 200, null, apkBytes]
            ] as const) {
                const res = await request(range, validator)
                const body = Buffer.from(await res.arrayBuffer())
                expect(res.status).toBe(status)
                expect(res.headers.get('etag')).toBe(etag)
                expect(res.headers.get('accept-ranges')).toBe('bytes')
                expect(res.headers.get('content-range')).toBe(contentRange)
                expect(res.headers.get('content-length')).toBe(String(bytes.length))
                expect(body).toEqual(bytes)
            }
            const head = await request('bytes=1-2', etag, 'HEAD')
            expect(head.status).toBe(200)
            expect(head.headers.get('content-length')).toBe('10')
            expect(head.headers.get('content-range')).toBeNull()
            expect((await head.arrayBuffer()).byteLength).toBe(0)
        } finally {
            await server.stop(true)
        }
    }))

    test('serves exact binary slices with the same strong validator as the full APK', () => withApk(async (app, publish) => {
        const etag = publish(apkBytes)
        const full = await app.request(apkPath)
        expect(full.status).toBe(200)
        expect(full.headers.get('etag')).toBe(etag)
        expect(full.headers.get('accept-ranges')).toBe('bytes')
        expect(full.headers.get('content-length')).toBe('10')
        expect(full.headers.get('content-range')).toBeNull()
        expect(Buffer.from(await full.arrayBuffer())).toEqual(apkBytes)

        for (const [range, start, end] of [
            ['bytes=0-0', 0, 0], ['bytes=2-6', 2, 6], ['bytes=8-', 8, 9],
            ['bytes=-3', 7, 9], ['bytes=-99', 0, 9], ['Bytes=0005-999', 5, 9],
            [`bytes=4-${'9'.repeat(400)}`, 4, 9]
        ] as const) {
            const res = await app.request(apkPath, { headers: { Range: range } })
            expect(res.status).toBe(206)
            expect(res.headers.get('accept-ranges')).toBe('bytes')
            expect(res.headers.get('etag')).toBe(etag)
            expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive')
            expect(res.headers.get('content-disposition')).toBe('attachment; filename="AnyHarness-Android.apk"')
            expect(res.headers.get('cache-control')).toBe('no-store')
            expect(res.headers.get('x-content-type-options')).toBe('nosniff')
            expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/10`)
            expect(res.headers.get('content-length')).toBe(String(end - start + 1))
            expect(Buffer.from(await res.arrayBuffer())).toEqual(apkBytes.subarray(start, end + 1))
        }
    }))

    test('resumes only the matching artifact even when a replacement has the same size and version', () => withApk(async (app, publish) => {
        const initial = publish(apkBytes)
        const get = (range: string, ifRange: string) => app.request(apkPath, {
            headers: { Range: range, 'If-Range': ifRange }
        })
        const resumed = await get('bytes=4-', initial)
        expect(resumed.status).toBe(206)
        expect(resumed.headers.get('content-range')).toBe('bytes 4-9/10')
        expect(Buffer.concat([apkBytes.subarray(0, 4), Buffer.from(await resumed.arrayBuffer())])).toEqual(apkBytes)

        const next = Buffer.from(apkBytes).reverse()
        const current = publish(next)
        for (const validator of [initial, `W/${current}`, 'Wed, 21 Oct 2015 07:28:00 GMT', '*']) {
            const res = await get('bytes=4-', validator)
            expect(res.status).toBe(200)
            expect(res.headers.get('etag')).toBe(current)
            expect(res.headers.get('content-range')).toBeNull()
            expect(Buffer.from(await res.arrayBuffer())).toEqual(next)
        }
        const stale = await get('bytes=10-', initial)
        expect(stale.status).toBe(200)
        expect(Buffer.from(await stale.arrayBuffer())).toEqual(next)
    }))

    test('reports the current length for unsatisfiable single ranges without an attachment', () => withApk(async (app, publish) => {
        const etag = publish(apkBytes)
        for (const range of ['bytes=10-', 'bytes=80-90', 'bytes=-0', 'bytes=5-2', `bytes=${'9'.repeat(400)}-`]) {
            const res = await app.request(apkPath, { headers: { Range: range, 'If-Range': etag } })
            expect(res.status).toBe(416)
            expect(res.headers.get('accept-ranges')).toBe('bytes')
            expect(res.headers.get('etag')).toBe(etag)
            expect(res.headers.get('content-range')).toBe('bytes */10')
            expect(res.headers.get('content-length')).toBe('0')
            expect(res.headers.get('content-disposition')).toBeNull()
            expect((await res.arrayBuffer()).byteLength).toBe(0)
        }
    }))

    test('ignores ranges on HEAD and falls back to the whole APK for unsupported syntax', () => withApk(async (app, publish) => {
        const etag = publish(apkBytes)
        const head = await app.request(apkPath, { method: 'HEAD', headers: { Range: 'bytes=3-5', 'If-Range': etag } })
        expect(head.status).toBe(200)
        expect(head.headers.get('accept-ranges')).toBe('bytes')
        expect(head.headers.get('etag')).toBe(etag)
        expect(head.headers.get('content-length')).toBe('10')
        expect(head.headers.get('content-range')).toBeNull()
        expect((await head.arrayBuffer()).byteLength).toBe(0)
        for (const range of ['bytes=0-1,5-9', 'other=1-3', 'bytes=-', 'bytes=1.5-3']) {
            const res = await app.request(apkPath, { headers: { Range: range } })
            expect(res.status).toBe(200)
            expect(res.headers.get('content-range')).toBeNull()
            expect(Buffer.from(await res.arrayBuffer())).toEqual(apkBytes)
        }
    }))

    test('missing or invalid packages stay unavailable even when a range is requested', () => withApk(async (app, publish) => {
        const get = () => app.request(apkPath, { headers: { Range: 'bytes=0-1' } })
        expect((await get()).status).toBe(404)
        publish(Buffer.alloc(0))
        const res = await get()
        expect(res.status).toBe(404)
        expect(res.headers.has('etag')).toBe(false)
        expect(res.headers.has('content-range')).toBe(false)
        expect(await res.json()).toEqual({ error: 'Companion APK unavailable' })
    }))
})

import { Hono } from 'hono'
import { join } from 'node:path'
import { z } from 'zod'
import { updatePage } from '../updatePage'

const Manifest = z.object({
    updateProtocol: z.literal(1),
    packageName: z.literal('run.hapi.companion'),
    versionName: z.string().min(1).max(80),
    versionCode: z.number().int().positive(),
    size: z.number().int().positive().max(512 * 1024 * 1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    buildType: z.enum(['debug', 'release']),
    taskProtocol: z.number().int().positive(),
    apkPath: z.literal('/anyharness/android.apk'),
    builtAt: z.string().datetime().optional(),
    notes: z.string().max(500).optional()
}).strict()

function singleByteRange(value: string | undefined, size: number): { start: number, end: number } | 'unsatisfiable' | null {
    const match = value?.match(/^bytes=(\d*)-(\d*)$/i)
    // Ignore unknown units, malformed syntax and multi-part requests.
    if (!match || (!match[1] && !match[2])) return null
    const [, first, last] = match
    const start = first ? Number(first) : Math.max(0, size - Number(last))
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1
    return start > end ? 'unsatisfiable' : { start, end }
}

/** Deliberately outside task auth/version negotiation; the directory is computer-owned. */
export function createUpdateRoutes(directory = process.env.ANYHARNESS_UPDATE_DIR) {
    const app = new Hono()
    async function available() {
        if (!directory) return null
        try {
            const manifest = Manifest.parse(await Bun.file(join(directory, 'manifest.json')).json())
            const apk = Bun.file(join(directory, 'android.apk'))
            return await apk.exists() && apk.size === manifest.size ? { manifest, apk } : null
        } catch { return null }
    }
    app.get('/.well-known/anyharness-update.json', async c => {
        c.header('Cache-Control', 'no-store')
        const update = await available()
        return c.json(update ? { available: true, ...update.manifest } : {
            available: false, updateProtocol: 1, reason: '电脑尚未配置可下载的配套 APK，请在电脑完成构建或安装配套版本。'
        })
    })
    app.on(['GET', 'HEAD'], '/anyharness/android.apk', async c => {
        const update = await available()
        if (!update) return c.json({ error: 'Companion APK unavailable' }, 404)
        const { size, sha256 } = update.manifest
        const etag = `"${sha256}"`
        const headers = {
            'Accept-Ranges': 'bytes',
            'ETag': etag,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
        }
        const range = c.req.header('Range')
        const ifRange = c.req.header('If-Range')
        const part = c.req.method === 'GET' && (ifRange === undefined || ifRange === etag)
            ? singleByteRange(range, size)
            : null
        if (part === 'unsatisfiable') {
            return new Response(null, {
                status: 416,
                headers: { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' }
            })
        }
        const download = {
            ...headers,
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Disposition': 'attachment; filename="AnyHarness-Android.apk"',
            'Content-Length': String(part ? part.end - part.start + 1 : size)
        }
        if (part) {
            const { start, end } = part
            return new Response(update.apk.slice(start, end + 1), {
                status: 206,
                headers: { ...download, 'Content-Range': `bytes ${start}-${end}/${size}` }
            })
        }
        // Avoid a second native range calculation when we chose a full response.
        const body = c.req.method === 'HEAD' ? null : range ? update.apk.stream() : update.apk
        return new Response(body, { headers: download })
    })
    app.get('/anyharness/update', async c => {
        c.header('Cache-Control', 'no-store')
        c.header('Referrer-Policy', 'no-referrer')
        c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        const update = await available()
        return c.html(updatePage(update?.manifest ?? null))
    })
    return app
}

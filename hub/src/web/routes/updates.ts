import { Hono } from 'hono'
import { join } from 'node:path'
import { z } from 'zod'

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
        return new Response(c.req.method === 'HEAD' ? null : update.apk, { headers: {
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Length': String(update.manifest.size),
            'Content-Disposition': 'attachment; filename="AnyHarness-Android.apk"',
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
        } })
    })
    app.get('/anyharness/update', c => {
        c.header('Cache-Control', 'no-store')
        c.header('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
        return c.html(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AnyHarness 手机更新</title><style>body{font:18px system-ui;max-width:640px;margin:48px auto;padding:24px;line-height:1.7}a{display:block;margin:24px 0}</style>
<h1>AnyHarness 手机更新</h1><p id="status">正在读取电脑提供的配套版本…</p><a id="download" hidden href="/anyharness/android.apk">下载配套 APK</a>
<p>此入口无需配对，任务协议不匹配时仍可使用。请确认这是你的电脑地址。安装需由你确认，且安装包必须与现有应用使用相同签名；取消安装不会更新应用。首次安装只应使用可信电脑提供的包。</p>
<script>fetch('/.well-known/anyharness-update.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()}).then(m=>{document.getElementById('status').textContent=m.available?'配套版本 '+m.versionName+'（'+m.versionCode+'） · '+(m.buildType==='debug'?'本机测试构建':'发行构建')+' · '+Math.ceil(m.size/1024/1024)+' MB':m.reason;document.getElementById('download').hidden=!m.available}).catch(()=>document.getElementById('status').textContent='无法取得版本信息，请确认电脑连接服务仍在运行。')</script></html>`)
    })
    return app
}

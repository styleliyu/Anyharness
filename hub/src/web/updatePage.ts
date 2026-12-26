type InstallerInfo = {
    versionName: string
    versionCode: number
    buildType: 'debug' | 'release'
    size: number
    sha256: string
    notes?: string
}

function sizeLabel(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const style = `
:root {
    color-scheme: light dark;
    --paper: #f7f6f1; --card: #fff; --ink: #202c29; --subtle: #586761; --rule: #dedfd8;
    --accent: #ac4326; --on-accent: #fff; --wash: #f8eae4; --sage: #27674e;
}
@media (prefers-color-scheme: dark) {
    :root {
        --paper: #191b1a; --card: #242725; --ink: #f2f1ec; --subtle: #bfc7c1; --rule: #404641;
        --accent: #efb193; --on-accent: #342013; --wash: #48322a; --sage: #a3d0bb;
    }
}
* { box-sizing: border-box }
body {
    margin: 0; padding: clamp(18px, 6vw, 56px) 16px; background: var(--paper); color: var(--ink);
    font: 1rem/1.65 system-ui, "Microsoft YaHei", sans-serif; overflow-wrap: anywhere;
}
main { max-width: 32rem; margin: 0 auto }
header, .primary, .brand { display: flex; align-items: center; gap: 9px }
header { justify-content: space-between; padding: 0 3px 20px }
.brand { font-size: 1.2rem; font-weight: 750; letter-spacing: -.03em }
.brand svg, .brand b { color: var(--accent) }
header small { font-size: .9rem; color: var(--subtle) }
svg { flex: none; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 2 }
article {
    border: 1px solid var(--rule); background: var(--card); padding: clamp(18px, 5vw, 32px);
    border-radius: 22px; box-shadow: 0 7px 28px #14251d07;
}
h1, h2, p { margin: 0 }
h1 { font-size: clamp(1.45rem, 6vw, 1.9rem); letter-spacing: -.025em; line-height: 1.35 }
h2 { font-size: 1rem; margin-bottom: 6px }
p { color: var(--subtle); font-size: .94rem }
.tag { color: var(--sage); font-size: .88rem; font-weight: 650; margin-bottom: 6px }
.meta { margin-top: 7px; font-variant-numeric: tabular-nums }
.meta span { white-space: nowrap }
.primary {
    justify-content: center; min-height: 52px; padding: 12px 16px; margin: 22px 0 12px;
    border-radius: 13px; background: var(--accent); color: var(--on-accent); font-weight: 650;
    text-decoration: none; text-align: center;
}
.primary:active { opacity: .85 }
a:focus-visible, summary:focus-visible { outline: 3px solid var(--sage); outline-offset: 4px }
.notice { padding: 12px 14px; margin-top: 16px; border-radius: 12px; background: var(--wash); color: var(--ink) }
section { margin-top: 22px; border-top: 1px solid var(--rule); padding-top: 18px }
#release-notes p { color: var(--ink); white-space: pre-line; text-wrap: pretty }
details { margin: 14px 6px; font-size: .9rem; color: var(--subtle) }
summary { cursor: pointer; padding: 10px 0; font-weight: 600 }
dl { margin: 0 0 8px }
dt { margin-top: 6px; font-size: .84rem }
dd { margin: 1px 0; color: var(--ink); user-select: all }
code { font: .85rem/1.6 ui-monospace, monospace }
details a { display: inline-block; color: var(--accent); padding: 8px 0 }
@media (forced-colors: active) { .primary { border: 1px solid ButtonText } }
`

const downloadIcon = `<svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 3v12m-5-5 5 5 5-5M4 16v3q0 2 2 2h12q2 0 2-2v-3"/>
</svg>`

function ready(info: InstallerInfo): string {
    const notes = info.notes?.trim()
    return `<article>
        <p class="tag">电脑配套版本</p>
        <h1>安装 Android 版</h1>
        <p class="meta">v${Bun.escapeHTML(info.versionName)} · <span>${sizeLabel(info.size)}</span> · ${info.buildType === 'debug' ? '本机测试版' : '发行版'}</p>
        <a class="primary" id="download" href="/anyharness/android.apk" download="AnyHarness-Android.apk">${downloadIcon}下载 Android 安装包</a>
        <p>请确认浏览器中的地址来自你信任的电脑。</p>
        ${notes ? `<section id="release-notes"><h2>本次更新</h2><p>${Bun.escapeHTML(notes)}</p></section>` : ''}
        <section>
            <h2>下载后怎么安装</h2>
            <p>打开下载的 APK，按提示确认安装。首次使用时，用手机扫描电脑「连接与设备」中的配对码。</p>
            <p class="notice">请直接覆盖旧版。签名不一致时，先核对安装包来源。卸载会清除本机草稿和备注。</p>
        </section>
    </article>
    <details id="verification">
        <summary>核对版本与文件</summary>
        <dl>
            <dt>版本码</dt><dd>${info.versionCode}</dd>
            <dt>文件大小</dt><dd>${info.size} 字节</dd>
            <dt>电脑提供的 SHA-256</dt><dd><code>${Bun.escapeHTML(info.sha256)}</code></dd>
        </dl>
        <a href="/.well-known/anyharness-update.json">查看版本清单</a>
    </details>`
}

const unavailable = `<article>
    <p class="tag">Android 安装包</p>
    <h1>电脑还没准备好安装包</h1>
    <p class="meta">请在电脑端的「设置」里检查手机安装包。安装或更新配套版本后，再回来刷新。</p>
    <a class="primary" id="retry" href="/anyharness/update">重新检查</a>
    <p>获取安装包无需先配对手机。</p>
</article>`

export function updatePage(info: InstallerInfo | null): string {
    return `<!doctype html>
<html lang="zh-CN">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>AnyHarness 手机更新</title>
    <style>${style}</style>
</head>
<body>
    <main>
        <header>
            <div class="brand"><svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/></svg><span>AnyHarness<b>.</b></span></div>
            <small>手机更新</small>
        </header>
        ${info ? ready(info) : unavailable}
    </main>
</body>
</html>`
}

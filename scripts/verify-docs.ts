import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { posix as path } from 'node:path'

export function checkDocs(files: string[], version: string, read: (path: string) => string) {
    const catalog = new Set(files)
    for (const file of files) {
        for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) catalog.add(dir)
    }
    const pages = files.filter(file => file.endsWith('.md') && (
        !file.startsWith('docs/anyharness/') ||
        /^docs\/anyharness\/[^/]+\.md$/.test(file) ||
        file.startsWith('docs/anyharness/design/') ||
        file.startsWith('docs/anyharness/versions/v' + version + '/')
    ))
    const parsed = new Map<string, { html: string, anchors: Set<string> }>()
    function page(file: string) {
        const cached = parsed.get(file)
        if (cached) return cached
        const html = Bun.markdown.html(read(file))
        const anchors = new Set<string>()
        for (const [, body] of html.matchAll(/<h[1-6]\b[^>]*>(.*?)<\/h[1-6]>/gs)) {
            const slug = body.replace(/<[^>]*>|&(?:amp|lt|gt|quot|#39);/g, '').trim().toLowerCase()
                .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-')
            let unique = slug
            for (let i = 1; anchors.has(unique); i++) unique = slug + '-' + i
            anchors.add(unique)
        }
        for (const [, id] of html.matchAll(/<[^>]*\s(?:id|name)=["']([^"']+)["']/g)) anchors.add(id)
        const result = { html, anchors }
        parsed.set(file, result)
        return result
    }

    let links = 0
    const errors: string[] = []
    for (const file of pages) {
        const references = page(file).html.matchAll(/<(?:a|img)\b[^>]*?\s(?:href|src)=["']([^"']+)["']/gi)
        for (const [, raw] of references) {
            if (/^(?:https?:|mailto:|data:|\/\/)/i.test(raw)) continue
            links++
            const [location, fragment] = raw.split('#', 2)
            try {
                const local = decodeURIComponent(location.split('?')[0])
                const dest = local ? path.join(path.dirname(file), local).replace(/\/$/, '') : file
                if (!catalog.has(dest) || (fragment && dest.endsWith('.md') &&
                    !page(dest).anchors.has(decodeURIComponent(fragment)))) {
                    errors.push(file + ' → ' + raw)
                }
            } catch (error) {
                if (!(error instanceof URIError)) throw error
                errors.push(file + ' → ' + raw)
            }
        }
    }
    return { pages: pages.length, links, errors }
}

if (import.meta.main) {
    const read = (file: string) => readFileSync(file, 'utf8')
    const version = JSON.parse(read('desktop/package.json')).version
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        { encoding: 'utf8' }).split('\0').filter(file => file && existsSync(file))
    const report = checkDocs(files, version, read)
    console.log('当前文档 %d 份，本地引用 %d 处，问题 %d 处', report.pages, report.links, report.errors.length)
    for (const error of report.errors) console.error(error)
    if (report.errors.length) process.exitCode = 1
}

import { expect, test } from 'bun:test'
import { checkDocs } from './verify-docs'

function scan(body: string) {
    const pages: Record<string, string> = {
        'README.md': body,
        'docs/anyharness/versions/v2/guide.md': '# 入门 · 安装\n## 配对\n## 配对\n<a id="rl-all"></a>',
        'docs/anyharness/versions/v1/guide.md': '# 历史\n[旧文件](removed.md)',
        'src/main.ts': '',
        'images/a b.png': ''
    }
    return checkDocs(Object.keys(pages), '2', file => pages[file])
}

test('checks the active guides, directories, anchor links and images without crawling history', () => {
    const current = 'docs/anyharness/versions/v2/guide.md'
    expect(scan([
        '[目录](src/)', '[源码](src/main.ts)', '[旧版](docs/anyharness/versions/v1/guide.md#历史)',
        '[设计](' + current + '#rl-all)', '[配对](' + current + '#配对-1)',
        '<img src="images/a%20b.png">', '[外链](https://example.invalid/)', '`[例](bad.md)`'
    ].join('\n\n'))).toEqual({ pages: 2, links: 6, errors: [] })
})

test('reports case mismatches, missing images, broken anchors and malformed URLs', () => {
    const report = scan('[入口](src/Main.ts) ![图](gone.png) [标题](#missing) [文件](bad%XX)')
    expect(report.errors).toHaveLength(4)
    expect(report.errors[0]).toBe('README.md → src/Main.ts')
})

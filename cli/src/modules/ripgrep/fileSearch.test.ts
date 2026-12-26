import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { toSearchGlob } from '@hapi/protocol'
import { getBinaryPath, matchesFileSearchPath, runFileSearch, selectFileSearchPaths } from './index'

it.skipIf(!existsSync(getBinaryPath()))('matches parent directories without overriding Git ignores or exposing hidden files', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'hapi-file-search-'))
    vi.stubEnv('RIPGREP_CONFIG_PATH', undefined)
    try {
        await promisify(execFile)('git', ['init', '-q'], { cwd, windowsHide: true })
        await mkdir(join(cwd, '匹配 目录'))
        await writeFile(join(cwd, '匹配 目录', 'App [1].kt'), 'test')
        await writeFile(join(cwd, '匹配 目录', 'binary.dat'), Buffer.from([0, 1, 2]))
        await writeFile(join(cwd, '配套-匹配.kt'), 'test')
        await writeFile(join(cwd, '.hidden-匹配.kt'), 'hidden')
        await writeFile(join(cwd, 'ignored-匹配.kt'), 'ignored')
        await writeFile(join(cwd, '.gitignore'), 'ignored-匹配.kt\n')

        const search = async (query: string, limit = 200) => {
            const result = await runFileSearch(['--files', '--iglob', toSearchGlob(query)], { cwd, query, limit })
            return result.stdout.replaceAll('\\', '/').split('\n').filter(Boolean).sort()
        }
        const visible = ['匹配 目录/App [1].kt', '匹配 目录/binary.dat', '配套-匹配.kt'].sort()
        expect(await search('匹配')).toEqual(visible)
        expect(await search('app [1]')).toEqual(['匹配 目录/App [1].kt'])
        expect(await search('ignored-匹配')).toEqual([])
        const first = await search('匹配', 1)
        expect(first).toHaveLength(1)
        expect(visible).toContain(first[0])
        const custom = await runFileSearch(['--files', '--iglob', '*.dat'], { cwd, query: '匹配', limit: 200 })
        expect(custom.stdout.trim().replaceAll('\\', '/')).toBe('匹配 目录/binary.dat')
    } finally {
        vi.unstubAllEnvs()
        await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
    }
}, 30_000)

it('keeps literal and wildcard file matching aligned with the shared path rules', () => {
    const paths = ['文件夹/App [1].kt', 'dir\\Hello.ts', 'Case/hello.ts', '🧭/İtem.txt', 'one+two.ts']
    for (const query of ['', '  ', '  APP [1] ', 'hello', 'i̇tem', '🧭', '+', 'dir/', 'dir\\', '*.ts', '?/İtem.txt']) {
        const expected = paths.filter(path => matchesFileSearchPath(path, query))
        expect(selectFileSearchPaths(paths, query, 200)).toEqual(expected)
    }
})

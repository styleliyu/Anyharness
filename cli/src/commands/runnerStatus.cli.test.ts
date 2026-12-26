import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { testTempEnv, TEST_OWNED_MARKER_KEY } from '@/test/integrationEnv'

const cliRoot = fileURLToPath(new URL('../../', import.meta.url))
const entrypoint = join(cliRoot, 'src', 'index.ts')

function runStatus(home: string, options: string[]) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.env.HAPI_BUN_EXEC ?? 'bun', [entrypoint, 'runner', 'status', ...options], {
            cwd: cliRoot,
            windowsHide: true,
            timeout: 60_000,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                PATH: process.env.PATH,
                SYSTEMROOT: process.env.SYSTEMROOT,
                PATHEXT: process.env.PATHEXT,
                HOME: home,
                USERPROFILE: home,
                ...testTempEnv(home),
                HAPI_HOME: home,
                ANYHARNESS_DESKTOP_HOME: join(home, 'desktop'),
                DB_PATH: join(home, 'fixture.db'),
                HAPI_API_URL: 'http://127.0.0.1:1',
                CLI_API_TOKEN: 'private-fixture',
                HAPI_EXTRA_HEADERS_JSON: '{}',
                HAPI_ANDROID_PUSH: 'off',
                NO_COLOR: '1',
                [TEST_OWNED_MARKER_KEY]: process.env.HAPI_HOME
            }
        })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
        child.once('error', reject)
        child.once('close', code => {
            resolve({ code, stdout: stdout.replaceAll('\r\n', '\n'), stderr: stderr.replaceAll('\r\n', '\n') })
        })
    })
}

it.each([
    { name: 'missing state', options: ['--json'], corrupt: false, code: 0, stdout: '{"status":"stopped"}\n', stderr: '' },
    { name: 'corrupt state', options: ['--json', '--details'], corrupt: true, code: 0, stdout: '{"status":"unknown"}\n', stderr: '' },
    { name: 'duplicate option', options: ['--json', '--json'], corrupt: true, code: 1, stdout: '', stderr: 'Usage: hapi runner status [--json] [--details]\n' },
    { name: 'corrupt state in text mode', options: [], corrupt: true, code: 0, stdout: null, stderr: '' }
])('runner status CLI keeps output streams separate for $name', async ({ options, corrupt, code, stdout, stderr }) => {
    const home = await mkdtemp(join(tmpdir(), 'private-status-'))
    const file = join(home, 'runner.state.json')
    const broken = '{"pid": "private-value"'
    try {
        if (corrupt) await writeFile(file, broken)
        const result = await runStatus(home, options)
        expect(result.code).toBe(code)
        expect(result.stderr).toBe(stderr)
        if (stdout === null) {
            expect(result.stdout).toContain('Could not confirm runner status')
            expect(result.stdout).not.toMatch(/not running|private-|runner\.state\.json|SyntaxError/)
        } else {
            expect(result.stdout).toBe(stdout)
        }
        if (corrupt) expect(await readFile(file, 'utf8')).toBe(broken)
    } finally {
        await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
}, 75_000)

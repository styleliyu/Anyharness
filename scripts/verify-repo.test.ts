import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { electronTestEnvironment, withVerificationRuntime } from './verify-anyharness'
import { checkDesktopHiddenSmoke, desktopSmokeTimeoutMs, testSummaries, typecheckTargets } from './verify-repo'

test('only full verification adds the scripts project, including its entry points and tests', () => {
    const fast = typecheckTargets(false)
    expect(fast.map(target => target.name)).toEqual(['shared', 'cli', 'hub'])
    const project = { name: 'scripts', config: 'scripts/tsconfig.verify.json' }
    expect(typecheckTargets(true)).toEqual([...fast, project])
    const file = path.resolve(import.meta.dir, '..', project.config)
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(config.extends).toBe('../tsconfig.base.json')
    expect(config.compilerOptions.noEmit).toBe(true)
    const patterns: Bun.Glob[] = config.include.map((pattern: string) => new Bun.Glob(pattern))
    for (const name of fs.readdirSync(path.dirname(file))) {
        if (/^(?:verify-|deliver-local|android-test-results).*\.ts$/.test(name)) {
            expect(patterns.some(pattern => pattern.match(name)), name).toBe(true)
        }
    }
})

test('preserves CLI runner boundaries even when progress lines contain test counts', () => {
    const output = [
        'Test Files  2 passed (2)', '  Tests  \x1b[32m42 passed\x1b[0m | 1 skipped (43)',
        '  4 pass', '  1 skip', '  2 todo', '  0 fail', ' 17 expect() calls',
        'Ran 7 tests across 2 files. [3.71s]'
    ].join('\r\n')
    expect(testSummaries(output)).toEqual(['Vitest 42 passed, 1 skipped', 'Bun 4 passed, 1 skipped, 2 todo'])
})

test('does not turn failed, incomplete or unrelated output into a successful test total', () => {
    expect(testSummaries('private fixture text\nTests 234 passed (235)')).toEqual([])
    expect(testSummaries('Tests 1 failed | 20 passed (21)')).toEqual([])
    expect(testSummaries('2 pass\nRan 4 tests across 1 file.')).toEqual([])
    expect(testSummaries('BUILD SUCCESSFUL in 5s')).toEqual([])
    expect(testSummaries('1 pass\n0 fail\nRan 1 test across 1 file. [4.00ms]')).toEqual(['Bun 1 passed'])
})

test('hidden smoke prefers the selected temporary drive, isolates the profile and leaves other runs untouched', () =>
    withVerificationRuntime(async ({ scratch: parent }) => {
        const keep = path.join(parent, 'verify-anyharness-other')
        fs.mkdirSync(keep)
        const siblings = fs.readdirSync(parent).sort()
        const inherited = {
            TEMP: parent, TMP: parent, TMPDIR: parent, Tmp: 'stale',
            PATH: 'keep', HAPI_HOME: 'outside', db_path: 'outside', CLI_API_TOKEN: 'outside',
            ANYHARNESS_DESKTOP_HOME: 'outside', HAPI_ANDROID_PUSH: 'fcm', ELECTRON_RUN_AS_NODE: '1',
            ELECTRON_OVERRIDE_DIST_PATH: 'outside', NODE_OPTIONS: 'outside'
        }
        let root = ''
        const result = await checkDesktopHiddenSmoke({
            executable: 'fake-electron', env: inherited,
            launch(file, args, { scratch, env }) {
                root = scratch
                expect(path.dirname(scratch)).toBe(parent)
                const desktop = path.join(scratch, 'desktop')
                const temp = path.join(scratch, 'tmp')
                expect(file).toBe('fake-electron')
                expect(args).toEqual([path.resolve(import.meta.dir, '../desktop'), '--hidden-test'])
                expect(env).toEqual({
                    PATH: 'keep', TEMP: temp, TMP: temp, TMPDIR: temp,
                    ANYHARNESS_DESKTOP_HOME: desktop,
                    HAPI_HOME: path.join(scratch, 'hub'),
                    DB_PATH: path.join(scratch, 'database', 'hapi.db'),
                    HAPI_ANDROID_PUSH: 'off', HAPI_IOS_PUSH: 'off'
                })
                expect(fs.readdirSync(scratch).sort()).toEqual(['database', 'desktop', 'hub', 'tmp'])
                const effective = electronTestEnvironment({ scratch, env })
                expect(effective.LOCALAPPDATA).toBe(path.join(scratch, 'profile/local'))
                expect(effective.TEMP).toBe(temp)
                fs.writeFileSync(path.join(temp, 'transient'), 'temporary')
                fs.mkdirSync(path.join(desktop, 'hub'), { recursive: true })
                fs.writeFileSync(path.join(desktop, 'hub/settings.json'), '{}')
                return { closed: Promise.resolve(0), async stop() { throw new Error('Unexpected stop') } }
            }
        })
        expect(result).toContain('exited 0')
        expect(inherited.TEMP).toBe(parent)
        expect(inherited.HAPI_HOME).toBe('outside')
        expect(fs.existsSync(root)).toBe(false)
        expect(fs.readdirSync(parent).sort()).toEqual(siblings)
    }))

test('only Windows gets a five-minute budget for the hidden app to close naturally', () => {
    expect(desktopSmokeTimeoutMs('win32')).toBe(300_000)
    expect(desktopSmokeTimeoutMs('linux')).toBe(60_000)
    expect(desktopSmokeTimeoutMs('darwin')).toBe(60_000)
})

test('an explicit timeout still fails after initialization even if cleanup makes the app exit zero', async () => {
    for (const failedStop of [false, true]) {
        const stopped: string[] = []
        await expect(checkDesktopHiddenSmoke({
            executable: 'fake-electron', timeoutMs: 5,
            launch(_file, _args, { scratch }) {
                fs.mkdirSync(path.join(scratch, 'desktop/hub'), { recursive: true })
                fs.writeFileSync(path.join(scratch, 'desktop/hub/settings.json'), '{}')
                let finish!: (code: number) => void
                return {
                    closed: new Promise<number>(resolve => { finish = resolve }),
                    async stop() {
                        if (fs.existsSync(scratch)) stopped.push(scratch)
                        if (failedStop) throw new Error('unverified ownership')
                        finish(0)
                    }
                }
            }
        })).rejects.toThrow(failedStop ? 'process cleanup unconfirmed' : 'timed out after 5ms')
        expect(stopped).toHaveLength(1)
        expect(fs.existsSync(stopped[0])).toBe(false)
    }
})

test('an unsuccessful exit, missing desktop initialization or spawn failure cannot pass the smoke', async () => {
    for (const status of [0, 1, null, 'spawn error'] as const) {
        let root = ''
        await expect(checkDesktopHiddenSmoke({
            executable: 'fake-electron',
            launch(_file, _args, { scratch }) {
                root = scratch
                if (status === 'spawn error') throw new Error(status)
                return { closed: Promise.resolve(status), async stop() { throw new Error('Unexpected stop') } }
            }
        })).rejects.toThrow(status === 0 ? 'without initializing' : status === 'spawn error' ? status : `exited ${status}`)
        expect(root).not.toBe('')
        expect(fs.existsSync(root)).toBe(false)
    }
})

test('a replaced directory is preserved and its cleanup error never erases the original smoke failure', () =>
    withVerificationRuntime(async ({ scratch: parent }) => {
        let keep = ''
        const result = checkDesktopHiddenSmoke({
            executable: 'fake-electron',
            env: { TEMP: parent, TMP: parent, TMPDIR: parent },
            launch(_file, _args, { scratch }) {
                expect(path.dirname(fs.realpathSync(scratch))).toBe(parent)
                fs.renameSync(scratch, path.join(parent, 'moved'))
                fs.mkdirSync(scratch)
                keep = path.join(scratch, 'keep')
                fs.writeFileSync(keep, 'unrelated')
                return { closed: Promise.resolve(5), async stop() {} }
            }
        })
        const failure = await result.catch(error => error)
        expect(failure).toBeInstanceOf(AggregateError)
        expect(failure.errors[0].message).toContain('Electron --hidden-test exited 5')
        expect(failure.errors[1].message).toContain('replaced')
        expect(fs.readFileSync(keep, 'utf8')).toBe('unrelated')
    }))

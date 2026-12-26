import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const REPO_ROOT = path.resolve(import.meta.dir, '..')

interface CheckResult {
    name: string
    ok: boolean
    detail: string
    durationMs: number
}

const args = new Set(process.argv.slice(2))
const isFast = args.has('--fast')
const isFull = args.has('--full') || !isFast
const runAndroid = args.has('--android')
const allowArtifacts = args.has('--allow-artifacts')
const fixturesVerified = args.has('--fixtures-verified')

function runCmd(
    cmd: string,
    cmdArgs: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}
): { status: number; stdout: string; stderr: string; timedOut: boolean } {
    const result = spawnSync(cmd, cmdArgs, {
        cwd: options.cwd ?? REPO_ROOT,
        env: options.env ?? process.env,
        encoding: 'utf8',
        timeout: options.timeoutMs,
        maxBuffer: 12 * 1024 * 1024,
        windowsHide: true
    })
    const timedOut = Boolean(result.error && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT')
    const status = timedOut ? 124 : (result.status ?? 1)
    return {
        status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? (result.error ? result.error.message : ''),
        timedOut
    }
}

function resolveTscPath(): string {
    const candidates = [
        path.join(REPO_ROOT, 'shared', 'package.json'),
        path.join(REPO_ROOT, 'cli', 'package.json'),
        path.join(REPO_ROOT, 'hub', 'package.json'),
        path.join(REPO_ROOT, 'package.json')
    ]
    for (const pkgJson of candidates) {
        if (!fs.existsSync(pkgJson)) continue
        try {
            const req = createRequire(pkgJson)
            return req.resolve('typescript/bin/tsc')
        } catch {
            // Try next workspace package
        }
    }
    throw new Error('Unable to resolve typescript/bin/tsc from workspace packages')
}

function runCheck(name: string, fn: () => string): CheckResult
function runCheck(name: string, fn: () => Promise<string>): Promise<CheckResult>
function runCheck(name: string, fn: () => string | Promise<string>): CheckResult | Promise<CheckResult> {
    const start = Date.now()
    const finish = (ok: boolean, detail: string) => {
        const durationMs = Date.now() - start
        console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} (${durationMs}ms) - ${detail}`)
        return { name, ok, detail, durationMs }
    }
    const failed = (error: unknown) => finish(false, error instanceof Error ? error.message : String(error))
    try {
        const result = fn()
        return typeof result === 'string' ? finish(true, result) : result.then(detail => finish(true, detail), failed)
    } catch (error) {
        return failed(error)
    }
}

function checkNoGitRemote(): string {
    const res = runCmd('git', ['remote', '-v'])
    if (res.status !== 0) {
        throw new Error(`git remote failed (${res.status}): ${res.stderr.trim()}`)
    }
    const lines = res.stdout.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    if (lines.length === 0) {
        return 'no git remotes configured'
    }
    const allowedOrigin = 'https://github.com/styleliyu/Anyharness.git'
    for (const line of lines) {
        if (!line.startsWith(`origin\t${allowedOrigin} `) && !line.startsWith(`origin ${allowedOrigin} `)) {
            throw new Error(`Unexpected git remote entry: ${line}`)
        }
    }
    return `origin verified (${allowedOrigin})`
}

function checkNoDeadCursorrules(): string {
    const deadPath = path.join(REPO_ROOT, 'cli', '.cursorrules')
    if (fs.existsSync(deadPath)) {
        throw new Error('Dead file cli/.cursorrules still exists')
    }
    return 'cli/.cursorrules absent'
}

function checkVersionParity(): string {
    const desktopPkg = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'desktop', 'package.json'), 'utf8')
    ) as { version?: string }
    const desktopVersion = desktopPkg.version?.trim()
    if (!desktopVersion) {
        throw new Error('desktop/package.json missing version')
    }

    const gradle = fs.readFileSync(
        path.join(REPO_ROOT, 'android', 'app', 'build.gradle.kts'),
        'utf8'
    )
    const versionNameMatch = gradle.match(/versionName\s*=\s*[\s\S]*?\.orElse\("([^"]+)"\)/)
    const versionCodeMatch = gradle.match(/versionCode\s*=\s*[\s\S]*?\.orElse\((\d+)\)/)
    if (!versionNameMatch) {
        throw new Error('Could not parse Android default versionName from android/app/build.gradle.kts')
    }
    if (!versionCodeMatch) {
        throw new Error('Could not parse Android default versionCode from android/app/build.gradle.kts')
    }

    const androidVersionName = versionNameMatch[1]
    const androidVersionCode = Number(versionCodeMatch[1])
    if (desktopVersion !== androidVersionName) {
        throw new Error(
            `Version mismatch: desktop=${desktopVersion} vs android=${androidVersionName}`
        )
    }
    if (!Number.isInteger(androidVersionCode) || androidVersionCode <= 0) {
        throw new Error(`Invalid Android versionCode: ${versionCodeMatch[1]}`)
    }
    return `desktop=${desktopVersion}, android=${androidVersionName} (versionCode=${androidVersionCode})`
}

function findBlockmaps(dir: string): string[] {
    if (!fs.existsSync(dir)) return []
    const hits: string[] = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.blockmap')) {
            hits.push(path.relative(REPO_ROOT, path.join(dir, entry.name)))
        }
    }
    return hits
}

function checkCleanArtifacts(): string {
    if (allowArtifacts) {
        return 'skipped (--allow-artifacts)'
    }
    const forbiddenDirs = [
        path.join('desktop', '.runtime'),
        path.join('desktop', 'dist'),
        path.join('cli', 'dist-exe')
    ]
    const found: string[] = []
    for (const rel of forbiddenDirs) {
        if (fs.existsSync(path.join(REPO_ROOT, rel))) {
            found.push(rel)
        }
    }
    found.push(...findBlockmaps(REPO_ROOT))
    found.push(...findBlockmaps(path.join(REPO_ROOT, 'desktop')))
    if (found.length > 0) {
        throw new Error(`Residual build artifacts detected: ${found.join(', ')}`)
    }
    return 'no residual desktop/.runtime, desktop/dist, cli/dist-exe, or .blockmap'
}

function checkFixturesGuard(): string {
    if (fixturesVerified) {
        return 'acknowledged (--fixtures-verified)'
    }
    const res = runCmd('git', ['status', '--porcelain', '--', 'shared/fixtures'])
    if (res.status !== 0) {
        throw new Error(`git status failed: ${res.stderr.trim()}`)
    }
    const changed = res.stdout.trim()
    if (changed.length > 0) {
        throw new Error(
            `RL-16-4 violation: shared/fixtures modified without --fixtures-verified:\n${changed}`
        )
    }
    return 'shared/fixtures clean'
}

function checkAgentsMdLinks(): string {
    const agentsPath = path.join(REPO_ROOT, 'AGENTS.md')
    const content = fs.readFileSync(agentsPath, 'utf8')
    const linkRe = /\[[^\]]+\]\(([^)\s]+)\)/g
    const missing: string[] = []
    let checked = 0

    for (const match of content.matchAll(linkRe)) {
        const rawTarget = match[1]
        if (
            rawTarget.startsWith('http://') ||
            rawTarget.startsWith('https://') ||
            rawTarget.startsWith('file://') ||
            rawTarget.startsWith('mailto:') ||
            rawTarget.startsWith('#')
        ) {
            continue
        }
        const [relPath] = rawTarget.split('#')
        if (!relPath) continue
        checked += 1
        const resolved = path.resolve(REPO_ROOT, relPath)
        if (!fs.existsSync(resolved)) {
            missing.push(relPath)
        }
    }

    if (missing.length > 0) {
        throw new Error(`Broken local links in AGENTS.md: ${missing.join(', ')}`)
    }
    return `${checked} local links verified`
}

export function typecheckTargets(full: boolean) {
    const targets = ['shared', 'cli', 'hub'].map(name => ({ name, config: `${name}/tsconfig.json` }))
    if (full) targets.push({ name: 'scripts', config: 'scripts/tsconfig.verify.json' })
    return targets
}

function checkProjectTypes(tscPath: string, config: string): string {
    const res = runCmd(process.execPath, [tscPath, '--noEmit', '-p', path.join(REPO_ROOT, config)])
    if (res.status !== 0) {
        const output = (res.stdout + '\n' + res.stderr).trim()
        throw new Error(`${config} tsc failed (${res.status}):\n${output.slice(0, 2000)}`)
    }
    return `${config} 0 errors`
}

// Keep counts from different runners separate. Only report complete, internally
// consistent summaries, never per-file progress lines or arbitrary test output.
export function testSummaries(output: string): string[] {
    const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map(line => line.trim())
    const summaries: string[] = []
    for (let i = 0; i < lines.length; i++) {
        const bun = /^Ran (\d+) tests? across \d+ files?\./.exec(lines[i])
        const vitest = /^Tests\s+([\d\s|a-z]+)\s+\((\d+)\)$/.exec(lines[i])
        if (!bun && !vitest) continue
        const counts: Record<string, number> = {}
        const fields = bun ? lines.slice(Math.max(0, i - 8), i) : vitest![1].split('|')
        for (const field of fields) {
            const match = /^(\d+) (pass(?:ed)?|skip(?:ped)?|fail(?:ed)?|todo)$/.exec(field.trim())
            if (match) counts[match[2].replace(/ped$|ed$/, '')] = Number(match[1])
        }
        const total = Number(bun ? bun[1] : vitest![2])
        if (!Number.isSafeInteger(total) || total <= 0 || counts.fail ||
            Object.values(counts).reduce((a, b) => a + b, 0) !== total) continue
        const summary = [`${bun ? 'Bun' : 'Vitest'} ${counts.pass ?? 0} passed`]
        if (counts.skip) summary.push(`${counts.skip} skipped`)
        if (counts.todo) summary.push(`${counts.todo} todo`)
        summaries.push(summary.join(', '))
    }
    return summaries
}

function checkSubprocessCommand(label: string, cmd: string, cmdArgs: string[], cwd = REPO_ROOT): string {
    const res = runCmd(cmd, cmdArgs, { cwd })
    if (res.status !== 0) {
        const output = (res.stdout + '\n' + res.stderr).trim()
        throw new Error(`${label} failed (${res.status}):\n${output.slice(-2000)}`)
    }
    const summaries = testSummaries(res.stdout + '\n' + res.stderr)
    return summaries.length ? summaries.join(' + ') : `${label} passed`
}

function desktopElectron(desktop: string): string {
    const local = createRequire(path.join(desktop, 'package.json'))
    const dir = path.dirname(local.resolve('electron/package.json'))
    const dist = path.join(dir, 'dist')
    // The package entry can use an external override or download a runtime.
    // Verify the workspace installation directly instead.
    const name = fs.readFileSync(path.join(dir, 'path.txt'), 'utf8').trim()
    const executable = path.resolve(dist, name)
    if (!executable.startsWith(dist + path.sep) || !fs.statSync(executable, { throwIfNoEntry: false })?.isFile()) {
        throw new Error('Missing workspace Electron binary')
    }
    return executable
}

type SmokeOptions = {
    executable?: string
    launch?: typeof import('./verify-anyharness').launchElectron
    env?: NodeJS.ProcessEnv
    timeoutMs?: number
}

export function desktopSmokeTimeoutMs(platform: NodeJS.Platform): number {
    // Under load on Windows, navigation and a clean Chromium shutdown can each take minutes.
    return platform === 'win32' ? 300_000 : 60_000
}

export async function checkDesktopHiddenSmoke(options: SmokeOptions = {}): Promise<string> {
    const desktop = path.join(REPO_ROOT, 'desktop')
    const executable = options.executable ?? desktopElectron(desktop)
    const { launchElectron, withVerificationRuntime } = await import('./verify-anyharness')
    const launch = options.launch ?? launchElectron
    const inherited = { ...(options.env ?? process.env) }
    for (const key of Object.keys(inherited)) {
        if (/^(?:ANYHARNESS_|ELECTRON_|NODE_OPTIONS$)/i.test(key)) delete inherited[key]
    }
    let failure: unknown
    try {
        await withVerificationRuntime(async runtime => {
            const database = path.join(runtime.scratch, 'database')
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                fs.mkdirSync(database)
                runtime.env.DB_PATH = path.join(database, 'hapi.db')
                const app = launch(executable, [desktop, '--hidden-test'], runtime)
                const timeout = options.timeoutMs ?? desktopSmokeTimeoutMs(process.platform)
                const status = await Promise.race([app.closed, new Promise<'timeout'>(done => {
                    timer = setTimeout(() => done('timeout'), timeout)
                })])
                if (status === 'timeout') {
                    const message = `Electron --hidden-test timed out after ${timeout}ms`
                    try {
                        await app.stop()
                    } catch (error) {
                        throw new Error(`${message}, process cleanup unconfirmed`, { cause: error })
                    }
                    throw new Error(message)
                }
                if (status !== 0) throw new Error(`Electron --hidden-test exited ${status}`)
                if (!fs.existsSync(path.join(runtime.scratch, 'desktop/hub/settings.json'))) {
                    throw new Error('Electron exited without initializing the isolated desktop')
                }
            } catch (error) {
                failure = error
                throw error
            } finally {
                clearTimeout(timer)
            }
        }, inherited)
    } catch (error) {
        if (failure && failure !== error) {
            throw new AggregateError([failure, error], 'Desktop smoke and directory cleanup both failed')
        }
        throw error
    }
    return 'isolated Electron --hidden-test exited 0'
}

async function main(): Promise<void> {
    const results: CheckResult[] = []

    results.push(runCheck('no-git-remote', checkNoGitRemote))
    results.push(runCheck('no-dead-cursorrules', checkNoDeadCursorrules))
    results.push(runCheck('version-parity', checkVersionParity))
    results.push(runCheck('clean-artifacts', checkCleanArtifacts))
    results.push(runCheck('fixtures-guard', checkFixturesGuard))
    results.push(runCheck('agents-md-links', checkAgentsMdLinks))

    let tscPath: string | null = null
    const tscResolve = runCheck('resolve-tsc', () => {
        tscPath = resolveTscPath()
        return path.relative(REPO_ROOT, tscPath)
    })
    results.push(tscResolve)

    if (tscPath) {
        const resolvedTsc = tscPath
        for (const { name, config } of typecheckTargets(isFull)) {
            results.push(runCheck(`tsc:${name}`, () => checkProjectTypes(resolvedTsc, config)))
        }
    }

    if (isFull) {
        results.push(runCheck('test:deliver-local', () => checkSubprocessCommand('test:deliver-local', 'bun', ['test', './scripts/deliver-local.test.ts'])))
        results.push(runCheck('test:verification', () => checkSubprocessCommand('test:verification', 'bun', [
            'test', './scripts/verify-anyharness.test.ts', './scripts/verify-emulator.test.ts',
            './scripts/verify-android-backup.test.ts', './scripts/android-test-results.test.ts',
            './scripts/verify-delivery.test.ts', './scripts/verify-repo.test.ts'
        ])))
        results.push(runCheck('test:shared', () => checkSubprocessCommand('test:shared', 'bun', ['run', 'test:shared'])))
        results.push(runCheck('test:hub', () => checkSubprocessCommand('test:hub', 'bun', ['run', 'test:hub'])))
        results.push(runCheck('desktop:test', () => checkSubprocessCommand('desktop:test', 'bun', ['run', 'desktop:test'])))
        results.push(runCheck('cli:test:win', () => checkSubprocessCommand('cli:test:win', 'bun', ['run', '--cwd', 'cli', 'test:win'])))
        results.push(await runCheck('desktop:hidden-smoke', checkDesktopHiddenSmoke))
    }

    if (runAndroid) {
        const androidDir = path.join(REPO_ROOT, 'android')
        const gradleArgs = ['--no-configuration-cache', ':core:protocol:test']
        const onWindows = process.platform === 'win32'
        const gradlew = onWindows ? (process.env.ComSpec ?? 'cmd.exe') : path.join(androidDir, 'gradlew')
        const args = onWindows ? ['/d', '/c', '.\\gradlew.bat', ...gradleArgs] : gradleArgs
        results.push(
            runCheck('android:core:protocol:test', () =>
                checkSubprocessCommand(
                    'android:core:protocol:test',
                    gradlew,
                    args,
                    androidDir
                )
            )
        )
    }

    const failed = results.filter(result => !result.ok).length

    console.log(`\nSummary: ${results.length - failed}/${results.length} checks passed (mode=${isFull ? 'full' : 'fast'}${runAndroid ? '+android' : ''})`)
    process.exitCode = failed === 0 ? 0 : 1
}

if (import.meta.main) await main()

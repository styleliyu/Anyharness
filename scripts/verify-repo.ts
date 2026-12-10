import fs from 'node:fs'
import os from 'node:os'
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

function runCheck(name: string, fn: () => string): CheckResult {
    const start = Date.now()
    try {
        const detail = fn()
        return { name, ok: true, detail, durationMs: Date.now() - start }
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        return { name, ok: false, detail, durationMs: Date.now() - start }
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

function checkPackageTypecheck(tscPath: string, pkg: string): string {
    const tsconfig = path.join(REPO_ROOT, pkg, 'tsconfig.json')
    const res = runCmd(process.execPath, [tscPath, '--noEmit', '-p', tsconfig])
    if (res.status !== 0) {
        const output = (res.stdout + '\n' + res.stderr).trim()
        throw new Error(`${pkg} tsc failed (${res.status}):\n${output.slice(0, 2000)}`)
    }
    return `${pkg}/tsconfig.json 0 errors`
}

function checkSubprocessCommand(label: string, cmd: string, cmdArgs: string[], cwd = REPO_ROOT): string {
    const res = runCmd(cmd, cmdArgs, { cwd })
    if (res.status !== 0) {
        const output = (res.stdout + '\n' + res.stderr).trim()
        throw new Error(`${label} failed (${res.status}):\n${output.slice(-2000)}`)
    }
    return `${label} passed`
}

function checkDesktopHiddenSmoke(): string {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-verify-desktop-'))
    try {
        const res = runCmd('node', ['desktop/scripts/dev.cjs', '--hidden-test'], {
            env: {
                ...process.env,
                ANYHARNESS_DESKTOP_HOME: tempHome
            },
            timeoutMs: 20_000
        })
        if (res.timedOut) {
            throw new Error('Electron --hidden-test timed out after 20s')
        }
        if (res.status !== 0) {
            const output = (res.stdout + '\n' + res.stderr).trim()
            throw new Error(`Electron --hidden-test exited ${res.status}:\n${output.slice(-1500)}`)
        }
        return 'isolated Electron --hidden-test exited 0'
    } finally {
        fs.rmSync(tempHome, { recursive: true, force: true })
        if (fs.existsSync(tempHome)) {
            throw new Error(`Failed to clean temp ANYHARNESS_DESKTOP_HOME: ${tempHome}`)
        }
    }
}

function main(): void {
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
        for (const pkg of ['shared', 'cli', 'hub']) {
            results.push(runCheck(`tsc:${pkg}`, () => checkPackageTypecheck(resolvedTsc, pkg)))
        }
    }

    if (isFull) {
        results.push(runCheck('test:deliver-local', () => checkSubprocessCommand('test:deliver-local', 'bun', ['test', './scripts/deliver-local.test.ts'])))
        results.push(runCheck('test:shared', () => checkSubprocessCommand('test:shared', 'bun', ['run', 'test:shared'])))
        results.push(runCheck('test:hub', () => checkSubprocessCommand('test:hub', 'bun', ['run', 'test:hub'])))
        results.push(runCheck('desktop:test', () => checkSubprocessCommand('desktop:test', 'bun', ['run', 'desktop:test'])))
        results.push(runCheck('cli:test:win', () => checkSubprocessCommand('cli:test:win', 'bun', ['run', '--cwd', 'cli', 'test:win'])))
        results.push(runCheck('desktop:hidden-smoke', checkDesktopHiddenSmoke))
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

    let failed = 0
    for (const r of results) {
        const badge = r.ok ? 'PASS' : 'FAIL'
        console.log(`[${badge}] ${r.name} (${r.durationMs}ms) - ${r.detail}`)
        if (!r.ok) failed += 1
    }

    console.log(`\nSummary: ${results.length - failed}/${results.length} checks passed (mode=${isFull ? 'full' : 'fast'}${runAndroid ? '+android' : ''})`)
    process.exit(failed === 0 ? 0 : 1)
}

main()

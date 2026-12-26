import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const usage = 'bun run --silent verify:emulator --serial emulator-PORT --avd NAME [--install] [--class PACKAGE.CLASS[,PACKAGE.CLASS]]'
const runner = 'run.hapi.companion.test/androidx.test.runner.AndroidJUnitRunner'
const apkDir = resolve(import.meta.dir, '../android/app/build/outputs/apk')
const app = resolve(apkDir, 'debug/app-debug.apk')
const tests = resolve(apkDir, 'androidTest/debug/app-debug-androidTest.apk')
const identityTimeout = 15_000
const diagnosisTimeout = 5_000
const installTimeout = 10 * 60_000
const testTimeout = 60 * 60_000

const targetHint = '请启动专用模拟器，核对同一实例的 --serial 和 --avd。'
const installHint = '请在 android 目录用 Gradle Wrapper 构建 :app:assembleDebug 和 :app:assembleDebugAndroidTest，再加 --install 重试。'
const classHint = '请核对 --class 的完整测试类名和方法名，并确认已安装当前版本的测试 APK。'

class CheckFailed extends Error {
    constructor(message: string, readonly hint?: string) { super(message) }
}

export function emulatorFailureSummary(error: unknown): string {
    return error instanceof CheckFailed
        ? [error.message, error.hint].filter(Boolean).join('\n')
        : 'Android verification failed'
}

export function parseDeviceArgs(args: string[]) {
    const values = new Map<string, string>()
    for (let i = 0; i < args.length; i++) {
        const key = args[i]
        if (values.has(key) || !['--serial', '--avd', '--install', '--class'].includes(key)) throw new CheckFailed(usage)
        const value = key === '--install' ? 'yes' : args[++i]
        if (!value || value.startsWith('--')) throw new CheckFailed(usage)
        values.set(key, value)
    }
    const serial = values.get('--serial')
    const avd = values.get('--avd')
    const classes = values.get('--class')
    const port = Number(serial?.slice('emulator-'.length))
    if (!serial || !/^emulator-\d{1,5}$/.test(serial) || port < 1 || port > 65535 || !avd || !/^[\w.-]+$/.test(avd)) {
        throw new CheckFailed(usage, targetHint)
    }
    if (classes && !classes.split(',').every(name =>
        /^app\.hapi\.companion\.(?:[a-zA-Z_]\w*\.)*[a-zA-Z_]\w*Test(?:#\w+)?$/.test(name)
    )) throw new CheckFailed(usage, classHint)
    return { serial, avd, classes, install: values.has('--install') }
}

type AdbReply = string | { failed: string }
type Step = 'AVD check' | 'Boot check' | 'Debug APK installation' | 'Test APK installation' | 'Android instrumentation' | 'Exit check'

function adb(args: string[], timeout: number): AdbReply {
    const result = spawnSync('adb', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout })
    if (result.error) throw result.error
    if (result.status !== 0) return { failed: result.stderr + '\n' + result.stdout }
    return result.stdout
}

const installHints = new Map([
    ['INSTALL_FAILED_INSUFFICIENT_STORAGE', '请确认专用模拟器有足够的内部存储空间。'],
    ['INSTALL_FAILED_UPDATE_INCOMPATIBLE', '已安装的包与当前签名不兼容。请使用相同签名的构建或另一台专用模拟器。'],
    ['INSTALL_FAILED_VERSION_DOWNGRADE', '已安装版本较新。请换用版本码不低于当前版本的构建。'],
    ['INSTALL_FAILED_OLDER_SDK', '模拟器系统版本过低。请使用满足应用最低版本要求的专用模拟器。'],
    ['INSTALL_FAILED_NO_MATCHING_ABIS', '请使用与 APK 支持的架构相符的专用模拟器。'],
    ['INSTALL_FAILED_INVALID_APK', installHint],
    ['INSTALL_PARSE_FAILED_NO_CERTIFICATES', '请重新构建并确认两个 APK 均已签名。']
])

function testHint(output: string): string | undefined {
    if (/Unable to find instrumentation info|No instrumentation found/i.test(output)) return installHint
    if (/^OK \(0 tests?\)|Could not find class for:|No tests found matching/im.test(output)) return classHint
    if (/^INSTRUMENTATION_RESULT: shortMsg=Process crashed/im.test(output)) {
        return '测试进程异常退出。请确认模拟器已稳定启动，再用 --class 单独复跑。'
    }
    return undefined
}

function adbFailure(step: Step, output = '', code?: string) {
    const installing = step === 'Debug APK installation' || step === 'Test APK installation'
    const runningTests = step === 'Android instrumentation'
    if (code === 'ENOENT') return new CheckFailed('adb not found', '请将 Android SDK 的 platform-tools 目录加入 PATH。')
    if (code === 'ETIMEDOUT') {
        const next = runningTests ? '界面测试等待超过 60 分钟。本轮未通过，请确认模拟器空闲后用 --class 分组复跑。'
            : installing ? '当前 APK 安装等待超过 10 分钟。请确认模拟器响应正常、存储空间充足后再试。'
            : targetHint
        return new CheckFailed(`${step} timed out`, next)
    }
    if (/\bdevice offline\b/i.test(output)) return new CheckFailed(`${step} failed`, '专用模拟器已离线，请等待恢复连接后再试。')
    if (/\bdevice ['"][^\r\n]+['"] not found|no devices\/emulators found/i.test(output)) {
        return new CheckFailed('Emulator not found', targetHint)
    }
    if (installing) {
        const reason = output.match(/\bINSTALL_(?:PARSE_)?FAILED_[A-Z_]+\b/)?.[0]
        const known = reason && installHints.get(reason)
        if (known) return new CheckFailed(`${step} failed (${reason})`, known)
        return new CheckFailed(`${step} failed`, installHint)
    }
    if (runningTests) return new CheckFailed(`${step} failed`, testHint(output) ?? '请确认模拟器在线，必要时用 --class 分组复跑。')
    return new CheckFailed(`${step} failed`, targetHint)
}

function testResult(report: string): string {
    // Android can return adb exit code 0 for failed assertions and empty suites.
    const success = /^OK \((\d{1,8}) (tests?)\)[ \t]*$/m.exec(report)
    const failure = /^(FAILURES!!!|INSTRUMENTATION_(?:FAILED|ABORTED)|INSTRUMENTATION_RESULT: shortMsg=)/m.exec(report)
    const count = /^Tests run: (\d{1,8}), +Failures: (\d{1,8})\b/m.exec(report)
    const first = /^[ \t]*\d+\) (\w{1,160})\((app\.hapi\.companion\.[\w.]{1,180}Test)\)[ \t]*$/m.exec(report)
    const consistent = !count || (count[1] === success?.[1] && Number(count[2]) === 0)
    if (success && Number(success[1]) > 0 && !failure && consistent && !first) return success[0].trim()
    const details = [
        failure?.[1].replace(/=$/, '') ?? (success?.[1] === '0' ? 'Zero tests' : 'Missing test success'),
        count && `Tests run: ${count[1]}, Failures: ${count[2]}`,
        first && `${first[2]}#${first[1]}`
    ]
    const hint = testHint(report) ?? (first ? '可用 --class 单独复跑上面的失败用例。' : undefined)
    throw new CheckFailed(details.filter(Boolean).join(' · '), hint)
}

function latestExit(dump: string): string | undefined {
    const latest = dump.split(/ApplicationExitInfo #\d+:/, 3)[1]
    if (!latest || !/\bprocess=run\.hapi\.companion(?=\s|$)/.test(latest)) return
    const reason = /\breason=(\d{1,3})(?=\s|$)(?:\s+\((ANR|CRASH|CRASH_NATIVE|LOW_MEMORY)\))?/.exec(latest)
    if (!reason) return
    return `Latest app exit (may predate this run): reason=${reason[1]}${reason[2] ? ' (' + reason[2] + ')' : ''}`
}

export function instrument(
    options: ReturnType<typeof parseDeviceArgs>,
    execute = adb,
    hasFile = existsSync,
    progress: (message: string) => void = () => {},
): string {
    const { serial, avd, classes, install } = options
    const device = (step: Step, timeout: number, ...args: string[]) => {
        let result: AdbReply
        try {
            result = execute(['-s', serial, ...args], timeout)
        } catch (error) {
            throw adbFailure(step, '', (error as NodeJS.ErrnoException | undefined)?.code)
        }
        if (typeof result !== 'string') throw adbFailure(step, result.failed)
        return result.trim()
    }
    const requireTarget = (timeout = identityTimeout) => {
        const identity = device('AVD check', timeout, 'emu', 'avd', 'name').split(/\r?\n/).map(line => line.trim())
        if (identity[0] !== avd || identity[1] !== 'OK') throw new CheckFailed('AVD name mismatch', targetHint)
        if (device('Boot check', timeout, 'shell', 'getprop', 'sys.boot_completed') !== '1') {
            throw new CheckFailed('Emulator has not finished booting', '请等专用模拟器进入桌面后再运行测试。')
        }
    }
    if (install) {
        if (!hasFile(app)) throw new CheckFailed('Build missing (debug APK)', installHint)
        if (!hasFile(tests)) throw new CheckFailed('Build missing (test APK)', installHint)
        for (const args of [['-r', app], ['-r', '-t', tests]]) {
            requireTarget()
            const isTest = args.includes('-t')
            const step = isTest ? 'Test APK installation' : 'Debug APK installation'
            progress(isTest ? 'Installing test APK' : 'Installing debug APK')
            const installed = device(step, installTimeout, 'install', '--no-streaming', ...args)
            if (!/^Success[ \t]*$/m.test(installed) || /\bFailure\s*\[/.test(installed)) throw adbFailure(step, installed)
        }
    }
    requireTarget()
    const selection = classes ? ['-e', 'class', classes] : []
    progress('Running Android tests')
    try {
        return testResult(device('Android instrumentation', testTimeout, 'shell', 'am', 'instrument', '-w', ...selection, runner))
    } catch (error) {
        if (!(error instanceof CheckFailed)) throw error
        let hint: string | undefined
        try {
            requireTarget(diagnosisTimeout)
            hint = latestExit(device('Exit check', diagnosisTimeout, 'shell', 'dumpsys', 'activity', 'exit-info', 'run.hapi.companion'))
        } catch {
            // An offline or replaced emulator must not obscure the original failure.
        }
        if (hint) throw new CheckFailed(`${error.message}\n${hint}`, error.hint)
        throw error
    }
}

if (import.meta.main) {
    const args = process.argv.slice(2)
    try {
        if (args.length === 1 && args[0] === '--help') console.log(usage)
        else console.log(instrument(parseDeviceArgs(args), adb, existsSync, console.log))
    } catch (error) {
        console.error(emulatorFailureSummary(error))
        process.exitCode = 1
    }
}

import { expect, test } from 'bun:test'
import { emulatorFailureSummary, instrument, parseDeviceArgs } from './verify-emulator'

const target = ['--serial', 'emulator-5572', '--avd', 'AnyHarness_Test']
const name = 'app.hapi.companion.feature.home.HomeScreenTest'
const ok = 'Time: 3.7\r\n\r\nOK (2 tests)\r\n'
const privateText = 'never-print-private-content'
const recent = [
    'ApplicationExitInfo #0:',
    '    process=run.hapi.companion reason=6 (ANR) subreason=0 (UNKNOWN)',
    '    status=0 description=' + privateText,
    'ApplicationExitInfo #1: process=run.hapi.companion reason=4 (CRASH)'
].join('\n')

function summary(action: () => void) {
    try {
        action()
    } catch (error) {
        const message = emulatorFailureSummary(error)
        expect(message).not.toContain(privateText)
        return message
    }
    throw new Error('Expected the verification to fail')
}

function emulator(answer = ok, exits = '') {
    const calls: string[][] = []
    const limits: number[] = []
    return {
        calls,
        limits,
        run(args: string[], limit: number) {
            calls.push(args)
            limits.push(limit)
            expect(args.slice(0, 2)).toEqual(['-s', target[1]])
            if (args[2] === 'emu') return 'AnyHarness_Test\r\nOK\r\n'
            if (args[3] === 'getprop') return '1\n'
            if (args[2] === 'install') return 'Performing Push Install\nSuccess\n'
            if (args[3] === 'dumpsys') return exits
            return answer
        }
    }
}

test('requires one explicit emulator, a named AVD and valid test selectors', () => {
    for (const args of [
        [], ['--serial', 'emulator-5572'], ['--serial', 'phone', '--avd', 'AnyHarness_Test'],
        [...target, '--serial', 'emulator-5574'], [...target, '--wipe'], [...target, '--class'],
        [...target, '--class', name + ';echo'], [...target, '--class', 'other.ExampleTest'],
        ['--serial', 'emulator-0', '--avd', 'Test'], ['--serial', 'emulator-65536', '--avd', 'Test']
    ]) expect(() => parseDeviceArgs(args)).toThrow()
})

test('installs only on request and rechecks the same emulator for both packages and the test', () => {
    const mock = emulator(privateText + '\n' + ok)
    const progress: string[] = []
    const classes = name + ',' + name + '#example'
    expect(instrument(parseDeviceArgs([...target, '--install', '--class', classes]), mock.run, () => true,
        message => progress.push(message))).toBe('OK (2 tests)')
    expect(progress).toEqual(['Installing debug APK', 'Installing test APK', 'Running Android tests'])
    expect(mock.calls.map(args => args[2])).toEqual(['emu', 'shell', 'install', 'emu', 'shell', 'install', 'emu', 'shell', 'shell'])
    expect(mock.calls[2].slice(3, -1)).toEqual(['--no-streaming', '-r'])
    expect(mock.calls[5].slice(3, -1)).toEqual(['--no-streaming', '-r', '-t'])
    expect(mock.calls[8].slice(3, -1)).toEqual(['am', 'instrument', '-w', '-e', 'class', classes])
    expect(mock.limits[2]).toBe(600_000)
    expect(mock.limits[8]).toBe(3_600_000)
})

test('a missing artifact or a different AVD cannot start the install', () => {
    const mock = emulator()
    const options = parseDeviceArgs([...target, '--install'])
    expect(() => instrument(options, mock.run, () => false)).toThrow('Build')
    expect(mock.calls).toHaveLength(0)
    expect(() => instrument({ ...options, avd: 'Wrong' }, mock.run, () => true)).toThrow('mismatch')
    expect(mock.calls).toHaveLength(1)
    expect(() => instrument(options, (args, timeout) => args[2] === 'emu' ? mock.run(args, timeout) : '0', () => true)).toThrow('booting')
})

test('failed assertions report counts, the first app test and only the latest app exit hint', () => {
    const mock = emulator([
        '1) checkScreen(' + name + ')', privateText, '2) anotherFailure(' + name + ')',
        'FAILURES!!!', 'Tests run: 12,  Failures: 2', privateText
    ].join('\r\n'), recent)
    expect(() => instrument(parseDeviceArgs(target), mock.run)).toThrow(
        new Error('FAILURES!!! · Tests run: 12, Failures: 2 · ' + name + '#checkScreen\nLatest app exit (may predate this run): reason=6 (ANR)')
    )
    expect(mock.calls.slice(3).map(args => args.slice(2))).toEqual([
        ['emu', 'avd', 'name'], ['shell', 'getprop', 'sys.boot_completed'],
        ['shell', 'dumpsys', 'activity', 'exit-info', 'run.hapi.companion']
    ])
    expect(mock.limits.slice(3)).toEqual([5000, 5000, 5000])
})

test('never queries exit history after a device change, failed identity check or incomplete boot', () => {
    for (const failAt of ['avd', 'boot', 'offline']) {
        const mock = emulator('INSTRUMENTATION_FAILED: ' + privateText, recent)
        const run = (args: string[], limit: number) => {
            const value = mock.run(args, limit)
            if (mock.calls.length === 4 && failAt === 'offline') throw new Error(privateText)
            if (mock.calls.length === 4 && failAt === 'avd') return 'Other\r\nOK\r\n'
            if (mock.calls.length === 5 && failAt === 'boot') return '0'
            return value
        }
        expect(() => instrument(parseDeviceArgs(target), run)).toThrow(new Error('INSTRUMENTATION_FAILED'))
        expect(mock.calls.some(args => args.includes('dumpsys'))).toBe(false)
    }
})

test('ignores unknown or unrelated exit records and never falls back to an older crash', () => {
    for (const dump of [privateText, recent.replace('companion ', 'companion.test '), recent.replace('reason=6', 'reason=bad')]) {
        const mock = emulator('INSTRUMENTATION_RESULT: shortMsg=' + privateText, dump)
        expect(() => instrument(parseDeviceArgs(target), mock.run)).toThrow(new Error('INSTRUMENTATION_RESULT: shortMsg'))
    }
    const mock = emulator('INSTRUMENTATION_ABORTED: ' + privateText, recent.replace('ANR', privateText))
    expect(() => instrument(parseDeviceArgs(target), mock.run)).toThrow(
        new Error('INSTRUMENTATION_ABORTED\nLatest app exit (may predate this run): reason=6')
    )
})

test('timeouts and install failures never surface adb output, paths or script arguments', () => {
    const mock = emulator()
    const timedOut = (args: string[], limit: number) => {
        if (args[3] === 'am' || args[3] === 'dumpsys') throw Object.assign(new Error(privateText), { code: 'ETIMEDOUT' })
        return mock.run(args, limit)
    }
    expect(() => instrument(parseDeviceArgs(target), timedOut)).toThrow(new Error('Android instrumentation timed out'))
    const install = parseDeviceArgs([...target, '--install'])
    for (const failure of [() => privateText, () => { throw new Error(privateText) }]) {
        expect(() => instrument(install, (args, limit) => args[2] === 'install' ? failure() : mock.run(args, limit), () => true))
            .toThrow(new Error('Debug APK installation failed'))
    }
})

test('target failures offer a specific next step without choosing a different emulator', () => {
    const options = parseDeviceArgs([...target, '--install'])
    for (const [reply, hint] of [
        ['adb: device offline', '离线'], [`error: device '${privateText}' not found`, '--serial'],
        ['unexpected response', '--avd']
    ]) {
        const calls: string[][] = []
        const message = summary(() => instrument(options, args => {
            calls.push(args)
            return { failed: reply }
        }, () => true))
        expect(calls).toEqual([['-s', target[1], 'emu', 'avd', 'name']])
        expect(message).toContain(hint)
    }
    expect(summary(() => instrument(options, () => {
        throw Object.assign(new Error(privateText), { code: 'ENOENT' })
    }, () => true))).toContain('platform-tools')
    expect(summary(() => instrument(options, () => 'Wrong\nOK', () => true))).toContain('--avd')
    expect(summary(() => instrument(options, args => args[2] === 'emu' ? 'AnyHarness_Test\nOK' : '0', () => true)))
        .toContain('进入桌面')
    expect(emulatorFailureSummary(new Error(privateText))).toBe('Android verification failed')
})

test('missing build and install errors distinguish the two packages and stop before instrumentation', () => {
    const options = parseDeviceArgs([...target, '--install'])
    const missing = emulator()
    expect(summary(() => instrument(options, missing.run, () => false))).toContain('debug APK')
    expect(summary(() => instrument(options, missing.run, file => String(file).endsWith('app-debug.apk')))).toContain('test APK')
    expect(missing.calls).toHaveLength(0)
    for (const [code, hint] of [
        ['INSTALL_FAILED_INSUFFICIENT_STORAGE', '内部存储空间'], ['INSTALL_FAILED_UPDATE_INCOMPATIBLE', '相同签名'],
        ['INSTALL_FAILED_VERSION_DOWNGRADE', '版本码'], ['INSTALL_FAILED_NO_MATCHING_ABIS', '架构'],
        ['INSTALL_FAILED_OLDER_SDK', '最低版本'], ['INSTALL_FAILED_INVALID_APK', ':app:assembleDebug'],
        ['INSTALL_PARSE_FAILED_NO_CERTIFICATES', '签名'], ['INSTALL_FAILED_UNKNOWN_PRIVATE', '--install']
    ]) {
        const mock = emulator()
        const message = summary(() => instrument(options, (args, limit) => {
            const success = mock.run(args, limit)
            return args.includes('-t') ? { failed: `adb: failed to install ${privateText}: Failure [${code}]` } : success
        }, () => true))
        expect(message).toContain('Test APK installation failed')
        expect(message).toContain(hint)
        expect(message).not.toContain('UNKNOWN_PRIVATE')
        expect(mock.calls.some(args => args.includes('instrument'))).toBe(false)
    }
    const mock = emulator()
    const mixed = summary(() => instrument(options, (args, limit) => args[2] === 'install'
        ? 'Success\nFailure [INSTALL_FAILED_VERSION_DOWNGRADE]' : mock.run(args, limit), () => true))
    expect(mixed).toContain('Debug APK installation failed')
    expect(mixed).toContain('版本码')
})

test('timeouts name the stalled step, distinguish install from test limits and keep the first error', () => {
    const options = parseDeviceArgs([...target, '--install'])
    const cases = [
        { arg: 'emu', label: 'AVD check', hint: '--serial' },
        { arg: 'getprop', label: 'Boot check', hint: '--avd' },
        { arg: 'install', label: 'Debug APK installation', hint: '10 分钟' },
        { arg: '-t', label: 'Test APK installation', hint: '10 分钟' },
        { arg: 'instrument', label: 'Android instrumentation', hint: '60 分钟' }
    ]
    for (const { arg, label, hint } of cases) {
        const mock = emulator(ok, recent)
        const message = summary(() => instrument(options, (args, limit) => {
            if (args.includes(arg)) throw Object.assign(new Error(privateText), { code: 'ETIMEDOUT' })
            return mock.run(args, limit)
        }, () => true))
        expect(message).toContain(label + ' timed out')
        expect(message).toContain(hint)
        if (arg === 'instrument') {
            expect(message).toContain('may predate this run')
            expect(message).toContain('--class')
        }
    }
})

test('runner missing, empty selection and a crash give distinct guidance with no adb text', () => {
    const options = parseDeviceArgs(target)
    for (const [report, hint] of [
        ['INSTRUMENTATION_FAILED: Unable to find instrumentation info for: ' + privateText, '--install'],
        ['OK (0 tests)', '--class'],
        ['INSTRUMENTATION_RESULT: shortMsg=Process crashed. ' + privateText, '异常退出']
    ]) expect(summary(() => instrument(options, emulator(report).run))).toContain(hint)
    const mock = emulator()
    expect(summary(() => instrument(options, (args, limit) => args.includes('instrument')
        ? { failed: 'Unable to find instrumentation info for: ' + privateText } : mock.run(args, limit))))
        .toContain('--install')
})

test('reports failures, crashes and zero tests regardless of adb exit status', () => {
    const options = parseDeviceArgs(target)
    for (const report of [
        '', 'OK (0 tests)', 'FAILURES!!!', ok + 'INSTRUMENTATION_RESULT: shortMsg=Process crashed.',
        'INSTRUMENTATION_FAILED: test\n' + ok, 'Tests run: 2, Failures: 1\n' + ok, 'Tests run: 0, Failures: 0\n' + ok
    ]) {
        expect(() => instrument(options, emulator(report).run)).toThrow()
    }
    expect(instrument(options, emulator('Tests run: 2, Failures: 0\n' + ok).run)).toBe('OK (2 tests)')
    const mock = emulator('OK (1 test)')
    expect(instrument(options, mock.run)).toBe('OK (1 test)')
    expect(mock.calls.some(args => args[2] === 'install')).toBe(false)
})

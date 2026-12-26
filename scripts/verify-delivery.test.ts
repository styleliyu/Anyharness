import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PROTOCOL_VERSION } from '../shared/src/version'
import { parseDeliveryArgs, verifyDelivery } from './verify-delivery'

const scratch: string[] = []
afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function peSample(x64: boolean): Buffer {
    const file = Buffer.alloc(1024)
    file.write('MZ')
    file.writeUInt32LE(128, 0x3c)
    file.write('PE', 128)
    file.writeUInt16LE(x64 ? 0x8664 : 0x014c, 132)
    file.writeUInt16LE(1, 134)
    file.writeUInt16LE(x64 ? 240 : 224, 148)
    file.writeUInt16LE(2, 150)
    file.writeUInt16LE(x64 ? 0x20b : 0x10b, 152)
    return file
}

function run(root: string, target: string, ...args: string[]) {
    return Bun.spawnSync([
        process.execPath, 'run', '--silent', 'verify:delivery', '--root', root, '--target', target, ...args
    ], { cwd: dirname(import.meta.dir), timeout: 15_000, windowsHide: true })
}

function fixture() {
    const base = mkdtempSync(join(tmpdir(), 'ah-verify-delivery-'))
    scratch.push(base)
    const root = join(base, '测试 project')
    const target = join(base, '安装 Desktop')
    const output = join(root, 'android/app/build/outputs/apk/debug')
    const resources = join(target, 'resources')
    const archive = join(base, 'AnyHarnessDesktop-Delivery/v1.2.3')
    for (const path of ['desktop', 'android/app/build/outputs/apk/debug']) mkdirSync(join(root, path), { recursive: true })
    for (const path of ['backend', 'runtime', 'updates']) mkdirSync(join(resources, path), { recursive: true })
    mkdirSync(archive, { recursive: true })
    const put = (path: string, value: string | object) => {
        writeFileSync(path, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
        return path
    }
    const version = { versionName: '1.2.3', versionCode: 17 }
    const outputInfo = { ...version, outputFile: 'app-debug.apk' }
    const packageName = 'run.hapi.companion'
    const metadata = { applicationId: packageName, variantName: 'debug', elements: [outputInfo] }
    const bytes = Buffer.alloc(256 * 1024 + 13, 42)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const manifest = {
        packageName, ...version, size: bytes.length, sha256, buildType: 'debug', taskProtocol: PROTOCOL_VERSION,
        updateProtocol: 1, apkPath: '/anyharness/android.apk', notes: 'unpublished fixture notes'
    }
    const paths = {
        source: put(join(output, 'app-debug.apk'), bytes),
        embedded: put(join(resources, 'updates/android.apk'), bytes),
        archived: put(join(archive, 'app-debug.apk'), bytes),
        setup: put(join(archive, 'AnyHarness-Setup-1.2.3.exe'), peSample(false)),
        desktop: put(join(root, 'desktop/package.json'), { version: version.versionName }),
        gradle: put(join(root, 'android/app/build.gradle.kts'),
            'versionName = providers.gradleProperty("name").orElse("1.2.3").get()\nversionCode = providers.gradleProperty("code").orElse(17).get()'),
        metadata: put(join(output, 'output-metadata.json'), metadata),
        manifest: put(join(resources, 'updates/manifest.json'), manifest),
        installed: put(join(resources, 'runtime/versions.json'), { anyharness: version.versionName }),
        app: put(join(target, 'AnyHarness.exe'), peSample(true)),
        ui: put(join(resources, 'app.asar'), 'ui'),
        backend: put(join(resources, 'backend/hapi.exe'), 'backend')
    }
    return { base, root, target, paths, put, metadata, outputInfo, manifest, bytes, sha256 }
}

test('local verification reads a custom release without changing any of its files', () => {
    const { base, root, target, paths, bytes, sha256 } = fixture()
    const snapshot = () => readdirSync(base, { recursive: true, encoding: 'utf8' })
        .sort().map(name => [name, statSync(join(base, name)).mtimeMs])
    const before = snapshot()
    const { version, size, ...report } = verifyDelivery(parseDeliveryArgs(['--target', target, '--root', root]))
    expect(version).toEqual({ name: '1.2.3', code: 17 })
    expect(size).toBe(bytes.length)
    expect(report).toEqual({
        sha256, installerSha256: createHash('sha256').update(peSample(false)).digest('hex'),
        sourceApk: paths.source, embeddedApk: paths.embedded, archivedApk: paths.archived, setup: paths.setup
    })
    expect(snapshot()).toEqual(before)
})

test('the command accepts only read-only directory options and never falls back to a different path', () => {
    expect(parseDeliveryArgs([])).toEqual({})
    expect(parseDeliveryArgs(['--json', '--target', 'portable'])).toEqual({ json: true, target: 'portable' })
    for (const args of [
        ['--root'], ['--target', ''], ['--root', '--target'], ['--install'], ['--hot'],
        ['--target', 'one', '--target', 'two'], ['--json', '--json']
    ]) expect(() => parseDeliveryArgs(args)).toThrow('verify:delivery')
})

test('the package command reports the verified paths and exits nonzero on a broken release', () => {
    const { root, target, paths, sha256 } = fixture()
    const success = run(root, target)
    expect(success.exitCode, success.stderr.toString()).toBe(0)
    const output = success.stdout.toString()
    for (const value of ['1.2.3', sha256, paths.source, paths.embedded, paths.archived, paths.setup]) expect(output).toContain(value)
    expect(output).not.toContain('unpublished fixture notes')
    expect(output).not.toContain('ANYHARNESS_UPDATE_NOTES')
    writeFileSync(paths.archived, '')
    const failure = run(root, target)
    expect(failure.exitCode).toBe(1)
    expect(failure.stderr.toString()).toContain('交付核对失败')
    expect(failure.stdout.toString()).not.toContain('已安装')
}, 45_000)

test('missing and blank OTA notes yield an actionable warning without failing either receipt', () => {
    const { root, target, paths, put, manifest } = fixture()
    put(paths.manifest, { ...manifest, notes: undefined })
    const human = run(root, target)
    expect(human.exitCode, human.stderr.toString()).toBe(0)
    expect(human.stdout.toString()).toContain('手机端没有可显示的更新说明')
    expect(human.stdout.toString()).toContain('ANYHARNESS_UPDATE_NOTES')
    put(paths.manifest, { ...manifest, notes: ' \n\t　' })
    const json = run(root, target, '--json')
    expect(json.exitCode, json.stderr.toString()).toBe(0)
    const line = json.stdout.toString().trim()
    expect(line.split(/\r?\n/)).toHaveLength(1)
    expect(JSON.parse(line)).toMatchObject({ ok: true, warnings: ['missing_update_notes'] })
    expect(line).not.toContain('ah-verify-delivery-')
    expect(json.stderr.toString()).toBe('')
}, 45_000)

test('OTA notes respect the Hub string limit before trimming and never leak malformed content', () => {
    const { root, target, paths, put, manifest } = fixture()
    const limit = '📱'.repeat(250)
    put(paths.manifest, { ...manifest, notes: limit })
    expect(verifyDelivery({ root, target }).warnings).toBeUndefined()
    for (const notes of [limit + ' ', null, 123, [manifest.notes], { private: target }]) {
        put(paths.manifest, { ...manifest, notes })
        expect(() => verifyDelivery({ root, target })).toThrow('OTA 更新说明')
    }
    const failed = run(root, target, '--json')
    expect(failed.exitCode).toBe(1)
    expect(failed.stdout.toString().trim()).toBe('{"ok":false,"error":"delivery_check_failed"}')
    expect(failed.stderr.toString()).toBe('')
}, 30_000)

test('JSON receipts emit one line with verified digests and no paths, raw errors or release notes', () => {
    const { root, target, bytes, sha256, paths, put } = fixture()
    const setup = Buffer.concat([peSample(false), bytes])
    put(paths.setup, setup)
    const result = run(root, target, '--json')
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    const line = result.stdout.toString().trim()
    expect(line.split(/\r?\n/)).toHaveLength(1)
    expect(JSON.parse(line)).toEqual({
        ok: true, version: '1.2.3', versionCode: 17, apkSha256: sha256, apkSize: bytes.length,
        installerSha256: createHash('sha256').update(setup).digest('hex'),
        versionsMatch: true, apksMatch: true, windowsPe: true
    })
    expect(result.stderr.toString()).toBe('')
    put(paths.setup, 'not an executable')
    const failed = run(root, target, '--json')
    expect(failed.exitCode).toBe(1)
    expect(failed.stdout.toString().trim()).toBe('{"ok":false,"error":"delivery_check_failed"}')
    expect(failed.stderr.toString()).toBe('')
}, 45_000)

test('the installed program and archived installer both need plausible executable PE headers', () => {
    const { root, target, paths, put } = fixture()
    const corrupt: ((bytes: Buffer) => void)[] = [
        bytes => bytes.write('??'),
        bytes => bytes.writeUInt32LE(32, 0x3c),
        bytes => bytes.writeUInt32LE(0xffffffff, 0x3c),
        bytes => bytes.write('junk', 128),
        bytes => bytes.writeUInt16LE(0, 132),
        bytes => bytes.writeUInt16LE(0, 134),
        bytes => bytes.writeUInt16LE(99, 134),
        bytes => bytes.writeUInt16LE(0, 148),
        bytes => bytes.writeUInt16LE(0, 150),
        bytes => bytes.writeUInt16LE(0x2002, 150),
        bytes => bytes.writeUInt16LE(0, 152)
    ]
    for (const file of [paths.app, paths.setup]) {
        const original = readFileSync(file)
        put(file, 'MZ')
        expect(() => verifyDelivery({ root, target })).toThrow('PE')
        for (const breakHeader of corrupt) {
            const invalid = Buffer.from(original)
            breakHeader(invalid)
            put(file, invalid)
            expect(() => verifyDelivery({ root, target })).toThrow('PE')
        }
        put(file, original)
    }
})

test('each source, installed and archived file must exist and be nonempty, even with a stale setup present', () => {
    const { root, target, paths } = fixture()
    writeFileSync(join(dirname(paths.setup), 'AnyHarness-Setup-1.2.2.exe'), 'stale')
    for (const file of Object.values(paths)) {
        renameSync(file, file + '.held')
        expect(() => verifyDelivery({ root, target })).toThrow('文件缺失')
        writeFileSync(file, '')
        expect(() => verifyDelivery({ root, target })).toThrow('文件缺失')
        renameSync(file + '.held', file)
    }
})

test('source, installed and Android build versions must all match the declared debug output', () => {
    const { root, target, paths, put, metadata, outputInfo } = fixture()
    const verify = () => verifyDelivery({ root, target })
    for (const [file, payload, expected] of [
        [paths.desktop, { version: '1.2.2' }, '源版本'],
        [paths.gradle, 'versionName = "invalid"', '源版本'],
        [paths.installed, { anyharness: '1.2.2' }, '已安装']
    ] as const) {
        const original = readFileSync(file)
        put(file, payload)
        expect(verify).toThrow(expected)
        put(file, original)
    }
    for (const change of [
        { applicationId: 'other' }, { variantName: 'release' }, { elements: null },
        { elements: [outputInfo, outputInfo] }, { elements: [{ ...outputInfo, outputFile: '../other.apk' }] },
        { elements: [{ ...outputInfo, versionCode: '17' }] }, { elements: [{ ...outputInfo, versionName: '1.2.2' }] }
    ]) {
        put(paths.metadata, { ...metadata, ...change })
        expect(verify).toThrow('Android 构建信息')
    }
})

test('stale OTA versions, protocol, download paths, sizes and mismatched hashes cannot pass', () => {
    const { root, target, paths, put, manifest } = fixture()
    for (const patch of [
        { versionName: '1.2.2' }, { versionCode: 18 }, { packageName: 'other' }, { updateProtocol: 0 },
        { taskProtocol: -1 }, { apkPath: '/other.apk' }, { buildType: 'release' }, { size: 0 }, { sha256: '0'.repeat(64) }
    ]) {
        put(paths.manifest, { ...manifest, ...patch })
        expect(() => verifyDelivery({ root, target })).toThrow(/OTA/)
    }
    put(paths.manifest, '{"notes": "private text"')
    expect(() => verifyDelivery({ root, target })).toThrow('JSON')
})

test('same-size substitutions at any APK location and changes beyond the first chunk are detected', () => {
    const { root, target, paths, bytes, put } = fixture()
    const changed = Buffer.from(bytes)
    changed[changed.length - 1] ^= 1
    for (const file of [paths.source, paths.embedded, paths.archived]) {
        put(file, changed)
        expect(() => verifyDelivery({ root, target })).toThrow(/APK/)
        put(file, bytes)
    }
})

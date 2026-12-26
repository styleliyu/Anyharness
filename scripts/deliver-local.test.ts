import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
    activateInstall, deliveryPreview, readReleaseVersion, verifyMediumIntegrity, verifyOta, withDeliveryLock, withDeliveryWorkspace
} from './deliver-local'

const scratch: string[] = []
const childTimeoutMs = 30_000
const fixtureTimeoutMs = childTimeoutMs + 15_000

function runFixture(command: string[], cwd: string, env: NodeJS.ProcessEnv) {
    const child = Bun.spawnSync(command, { cwd, env, timeout: childTimeoutMs, killSignal: 'SIGKILL', windowsHide: true })
    if (child.exitedDueToTimeout) throw new Error(`${basename(command[0])} fixture timed out after ${childTimeoutMs}ms`)
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    return child.stdout.toString()
}

function temp(): string {
    const dir = mkdtempSync(join(tmpdir(), 'anyharness-delivery-test-'))
    scratch.push(dir)
    return dir
}

afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('full and hot previews report the install volume and planned artifacts without creating missing paths', () => {
    const root = temp()
    const parent = join(root, 'not-created', 'tools')
    const install = join(parent, 'AnyHarnessDesktop')
    const version = { name: '1.2.3', code: 42 }
    const archive = join(parent, 'AnyHarnessDesktop-Delivery', 'v1.2.3')
    const full = deliveryPreview(install, version, false)
    expect(full).toContain('完整交付')
    expect(full).toContain(join('android', 'app/build/outputs/apk/debug/app-debug.apk'))
    expect(full).toContain(join(archive, 'app-debug.apk'))
    expect(full).toContain(join(archive, 'AnyHarness-Setup-1.2.3.exe'))
    expect(full).toContain(join(parent, 'anyharness-deliver-随机名', 'tmp'))
    expect(full).toMatch(/临时盘 .+ 当前可用约 \d+\.\d{2} GiB/)
    expect(full).toContain('未发现交付锁')
    const hot = deliveryPreview(install, version, true)
    expect(hot).toContain('同版本本地刷新')
    expect(hot).toContain('本次不生成 Windows 安装包')
    expect(hot).not.toContain('AnyHarness-Setup-')
    expect(hot).toContain(join(archive, 'app-debug.apk'))
    expect(readdirSync(root)).toEqual([])
})

test('delivery preview distinguishes recovery from a conflicting install and preserves all previous files', () => {
    const parent = temp()
    const install = join(parent, 'AnyHarnessDesktop')
    const version = { name: '1.2.3', code: 42 }
    const lock = `${install}.delivery-lock`
    const previous = `${install}.previous`
    const pending = `${install}.pending`
    writeFileSync(lock, 'private lock contents')
    for (const dir of [previous, pending]) {
        mkdirSync(dir)
        writeFileSync(join(dir, 'marker'), dir)
    }
    const recover = deliveryPreview(install, version, true)
    expect(recover).toContain(`发现交付锁 ${lock}`)
    expect(recover).not.toContain('private lock contents')
    expect(recover).toContain(`先尝试从 ${previous} 恢复`)
    expect(recover).toContain(`发现暂存目录 ${pending}`)
    expect(existsSync(install)).toBe(false)
    mkdirSync(install)
    const conflict = deliveryPreview(install, version, false)
    expect(conflict).toContain(`旧安装 ${previous} 同时存在`)
    expect(conflict).toContain('正式交付会停止')
    expect(conflict).not.toContain('未发现交付锁')
    expect(readFileSync(lock, 'utf8')).toBe('private lock contents')
    expect(readdirSync(install)).toEqual([])
    for (const dir of [previous, pending]) expect(readFileSync(join(dir, 'marker'), 'utf8')).toBe(dir)
})

test('delivery uses private install-volume paths for every child and leaves unrelated packages alone', async () => {
    const parent = temp()
    const install = join(parent, 'AnyHarnessDesktop')
    const shared = temp()
    const oldPackage = join(shared, 'AnyHarness-desktop-package')
    const oldScratch = join(parent, 'anyharness-deliver-unrelated')
    for (const dir of [oldPackage, oldScratch]) {
        mkdirSync(dir)
        writeFileSync(join(dir, 'keep'), 'other run')
    }
    const inherited = {
        ...process.env, TEMP: shared, Tmp: shared, tmpDir: shared, Hapi_home: shared,
        DB_PATH: join(shared, 'live.db'), db_path: join(shared, 'other.db'), ANYHARNESS_DESKTOP_HOME: shared,
        ANYHARNESS_PACKAGE_OUTPUT: oldPackage
    }
    await withDeliveryWorkspace(install, async env => {
        const scratch = dirname(env.TEMP)
        expect(dirname(scratch)).toBe(parent)
        expect(basename(scratch)).toStartWith('anyharness-deliver-')
        expect(env.TMP).toBe(env.TEMP)
        expect(env.TMPDIR).toBe(env.TEMP)
        expect(env.HAPI_HOME).toBe(join(scratch, 'hub'))
        expect(env.ANYHARNESS_DESKTOP_HOME).toBe(join(scratch, 'desktop'))
        expect(readdirSync(scratch).sort()).toEqual(['desktop', 'hub', 'tmp'])
        expect(Object.keys(env).filter(key => key.toUpperCase() === 'DB_PATH')).toEqual([])
        expect(env.Tmp).toBeUndefined()
        expect(env.ANYHARNESS_PACKAGE_OUTPUT).toBeUndefined()
        const output = runFixture(['node', '-e',
            'process.stdout.write(JSON.stringify([require("node:os").tmpdir(), process.env.DB_PATH]))'
        ], scratch, env)
        expect(JSON.parse(output)).toEqual([env.TEMP, null])
        mkdirSync(join(env.TEMP, 'AnyHarness-desktop-package', 'win-unpacked'), { recursive: true })
    }, inherited)
    expect(inherited.TEMP).toBe(shared)
    expect(inherited.DB_PATH).toBe(join(shared, 'live.db'))
    expect(readdirSync(parent)).toEqual([basename(oldScratch)])
    for (const dir of [oldPackage, oldScratch]) expect(readFileSync(join(dir, 'keep'), 'utf8')).toBe('other run')
}, fixtureTimeoutMs)

test('a scratch allocation failure releases the acquired lock before any delivery begins', async () => {
    const parent = temp()
    const install = join(parent, 'AnyHarnessDesktop')
    const lock = `${install}.delivery-lock`
    await expect(withDeliveryLock(install, async dir => {
        expect(readFileSync(lock, 'utf8')).toBe(String(process.pid))
        mkdtempSync(join(dir, 'missing-parent', 'anyharness-deliver-'))
    })).rejects.toThrow(/ENOENT/)
    expect(existsSync(lock)).toBe(false)
    await withDeliveryWorkspace(install, async () => { expect(existsSync(lock)).toBe(true) })
    expect(readdirSync(parent)).toEqual([])
})

test('a concurrent run cannot steal a lock and interrupted delivery removes only its own files', async () => {
    const parent = temp()
    const install = join(parent, 'AnyHarnessDesktop')
    const lock = `${install}.delivery-lock`
    await expect(withDeliveryWorkspace(install, async env => {
        writeFileSync(join(env.TEMP, 'partial'), 'interrupted')
        await expect(withDeliveryWorkspace(install, async () => {})).rejects.toThrow(/EEXIST/)
        expect(existsSync(lock)).toBe(true)
        expect(existsSync(join(env.TEMP, 'partial'))).toBe(true)
        throw new Error('build interrupted')
    })).rejects.toThrow('build interrupted')
    expect(readdirSync(parent)).toEqual([])
    await expect(withDeliveryWorkspace('relative', async () => {})).rejects.toThrow(/absolute/)
})

test('rejects release version mismatches before packaging', () => {
    const gradle = 'versionName = providers.gradleProperty("hapiVersionName").orElse("0.16.0").get()\nversionCode = providers.gradleProperty("code").map { it.toInt() }.orElse(17).get()'
    expect(readReleaseVersion('0.16.0', gradle)).toEqual({ name: '0.16.0', code: 17 })
    expect(() => readReleaseVersion('0.15.1', gradle)).toThrow(/version/i)
})

test('rejects a stale or substituted embedded APK', () => {
    const root = temp()
    const apk = join(root, 'app-debug.apk')
    const ota = join(root, 'updates')
    mkdirSync(ota)
    const bytes = 'packaged APK bytes'
    writeFileSync(apk, bytes)
    writeFileSync(join(ota, 'android.apk'), bytes)
    writeFileSync(join(ota, 'manifest.json'), JSON.stringify({
        packageName: 'run.hapi.companion', versionName: '0.16.0', versionCode: 17,
        size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    }))
    verifyOta(apk, ota, { name: '0.16.0', code: 17 })
    expect(() => verifyOta(apk, ota, { name: '0.16.0', code: 18 })).toThrow(/OTA/i)
    writeFileSync(join(ota, 'android.apk'), 'unexpected APK')
    expect(() => verifyOta(apk, ota, { name: '0.16.0', code: 17 })).toThrow(/OTA/i)
})

test('restores the previous install if final activation fails', async () => {
    const root = temp()
    const install = join(root, 'AnyHarnessDesktop')
    const staged = `${install}.pending`
    for (const dir of [install, staged]) mkdirSync(dir)
    writeFileSync(join(install, 'AnyHarness.exe'), 'previous')
    writeFileSync(join(staged, 'AnyHarness.exe'), 'new')

    await expect(activateInstall(install, async () => { throw new Error('unable to refresh shortcut') }))
        .rejects.toThrow('unable to refresh shortcut')
    expect(readFileSync(join(install, 'AnyHarness.exe'), 'utf8')).toBe('previous')
    expect(existsSync(`${install}.previous`)).toBe(false)
})

test('hot UI rebuild preserves installed production dependencies', async () => {
    const desktopRequire = createRequire(join(import.meta.dir, '../desktop/package.json'))
    const builderRequire = createRequire(desktopRequire.resolve('electron-builder/package.json'))
    const asar = createRequire(builderRequire.resolve('app-builder-lib/package.json'))('@electron/asar')
    const install = join(temp(), 'AnyHarnessDesktop')
    const fixture = temp()
    const resources = join(install, 'resources')
    const archive = join(resources, 'app.asar')
    mkdirSync(resources, { recursive: true })
    mkdirSync(join(fixture, 'node_modules', 'pngjs'), { recursive: true })
    const marker = '{"name":"pngjs","version":"5.0.0"}'
    writeFileSync(join(fixture, 'node_modules', 'pngjs', 'package.json'), marker)
    writeFileSync(join(fixture, 'package.json'), readFileSync(join(import.meta.dir, '../desktop/package.json')))
    await asar.createPackage(fixture, archive)

    await withDeliveryWorkspace(install, async env => {
        runFixture([process.execPath, 'run', 'desktop/scripts/hot-sync.ts', '--ui', '--target', install],
            join(import.meta.dir, '..'), env)
        expect(readdirSync(env.TEMP)).toEqual([])
    })
    expect(asar.extractFile(archive, join('node_modules', 'pngjs', 'package.json')).toString()).toBe(marker)
    expect(asar.extractFile(archive, join('src', 'ui', 'index.html'))).toEqual(readFileSync(join(import.meta.dir, '../desktop/src/ui/index.html')))
}, fixtureTimeoutMs)

test.skipIf(process.platform !== 'win32')('checks effective Medium integrity on real files and rejects an unreadable path', async () => {
    const dir = temp()
    const artifact = join(dir, 'AnyHarness.exe')
    writeFileSync(artifact, 'artifact')
    await expect(verifyMediumIntegrity([dir, artifact])).resolves.toBeUndefined()
    await expect(verifyMediumIntegrity([join(dir, 'missing.exe')])).rejects.toThrow(/powershell/i)
}, 60_000)

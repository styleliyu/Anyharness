import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activateInstall, readReleaseVersion, verifyMediumIntegrity, verifyOta } from './deliver-local'

const scratch: string[] = []
function temp(): string {
    const dir = mkdtempSync(join(tmpdir(), 'anyharness-delivery-test-'))
    scratch.push(dir)
    return dir
}

afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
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
    const install = temp()
    const fixture = temp()
    const resources = join(install, 'resources')
    const archive = join(resources, 'app.asar')
    mkdirSync(resources)
    mkdirSync(join(fixture, 'node_modules', 'pngjs'), { recursive: true })
    const marker = '{"name":"pngjs","version":"5.0.0"}'
    writeFileSync(join(fixture, 'node_modules', 'pngjs', 'package.json'), marker)
    writeFileSync(join(fixture, 'package.json'), readFileSync(join(import.meta.dir, '../desktop/package.json')))
    await asar.createPackage(fixture, archive)

    const result = Bun.spawnSync([process.execPath, 'run', 'desktop/scripts/hot-sync.ts', '--ui', '--target', install], {
        cwd: join(import.meta.dir, '..'),
        env: { ...process.env, TEMP: fixture, TMP: fixture }
    })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    expect(asar.extractFile(archive, join('node_modules', 'pngjs', 'package.json')).toString()).toBe(marker)
    expect(asar.extractFile(archive, join('src', 'ui', 'index.html'))).toEqual(readFileSync(join(import.meta.dir, '../desktop/src/ui/index.html')))
})

test.skipIf(process.platform !== 'win32')('checks effective Medium integrity on real files and rejects an unreadable path', async () => {
    const dir = temp()
    const artifact = join(dir, 'AnyHarness.exe')
    writeFileSync(artifact, 'artifact')
    await expect(verifyMediumIntegrity([dir, artifact])).resolves.toBeUndefined()
    await expect(verifyMediumIntegrity([join(dir, 'missing.exe')])).rejects.toThrow(/powershell/i)
}, 20_000)

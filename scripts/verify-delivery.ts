import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { PROTOCOL_VERSION } from '../shared/src/version'
import { deliveryFileDigest, readReleaseVersion, verifyOtaFiles } from './deliver-local'

type DeliveryOptions = { root?: string; target?: string; json?: boolean }
const usage = 'bun run verify:delivery [--root 项目目录] [--target 桌面端安装目录] [--json]'

export function parseDeliveryArgs(args: string[]): DeliveryOptions {
    const options: DeliveryOptions = {}
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--json' && !options.json) {
            options.json = true
            continue
        }
        const key = args[i] === '--root' ? 'root' : args[i] === '--target' ? 'target' : null
        const value = args[++i]
        if (!key || options[key] || !value?.trim() || value.startsWith('--')) throw new Error(usage)
        options[key] = value
    }
    return options
}

function requireFile(file: string): number {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || !stat.size) throw new Error(`文件缺失、为空或不是普通文件　${file}`)
    return stat.size
}

function readJson(file: string): Record<string, unknown> {
    requireFile(file)
    try {
        const value = JSON.parse(readFileSync(file, 'utf8'))
        if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
        // Avoid printing parts of a malformed manifest or its release notes.
    }
    throw new Error(`无法读取有效的 JSON 对象　${file}`)
}

function requireWindowsExecutable(file: string): void {
    const size = requireFile(file)
    const invalid = new Error(`Windows PE 文件头无效　${file}`)
    const header = Buffer.alloc(64)
    const fd = openSync(file, 'r')
    try {
        if (readSync(fd, header, 0, 64, 0) !== 64 || header.readUInt16LE(0) !== 0x5a4d) throw invalid
        const offset = header.readUInt32LE(0x3c)
        // Read the PE signature, COFF header and optional-header magic only.
        if (offset < 64 || offset + 26 > size || readSync(fd, header, 0, 26, offset) !== 26
            || header.readUInt32LE(0) !== 0x4550) throw invalid
        const machine = header.readUInt16LE(4)
        const sections = header.readUInt16LE(6)
        const optionalSize = header.readUInt16LE(20)
        const flags = header.readUInt16LE(22)
        const magic = header.readUInt16LE(24)
        const pe32 = machine === 0x014c && magic === 0x10b && optionalSize >= 96
        const pe64 = (machine === 0x8664 || machine === 0xaa64) && magic === 0x20b && optionalSize >= 112
        const executable = (flags & 0x0002) !== 0 && (flags & 0x2000) === 0
        if ((!pe32 && !pe64) || !executable || !sections || offset + 24 + optionalSize + sections * 40 > size) throw invalid
    } finally {
        closeSync(fd)
    }
}

export function verifyDelivery(options: DeliveryOptions = {}) {
    const root = resolve(options.root ?? join(import.meta.dir, '..'))
    const target = resolve(options.target ?? 'D:/Tools/AnyHarnessDesktop')
    if ([root, target].some(path => /^[\\/]{2}/.test(path))) throw new Error('只支持本地目录')
    const desktop = readJson(join(root, 'desktop/package.json'))
    const gradle = join(root, 'android/app/build.gradle.kts')
    requireFile(gradle)
    let version: ReturnType<typeof readReleaseVersion>
    try {
        version = readReleaseVersion(desktop.version, readFileSync(gradle, 'utf8'))
    } catch {
        throw new Error('Windows 与 Android 源版本不一致或版本号无效')
    }

    const output = join(root, 'android/app/build/outputs/apk/debug')
    const sourceApk = join(output, 'app-debug.apk')
    const size = requireFile(sourceApk)
    const metadata = readJson(join(output, 'output-metadata.json'))
    const matches = Array.isArray(metadata.elements)
        ? metadata.elements.filter(entry => entry?.outputFile === 'app-debug.apk')
        : []
    if (metadata.applicationId !== 'run.hapi.companion' || metadata.variantName !== 'debug' || matches.length !== 1
        || matches[0].versionName !== version.name || matches[0].versionCode !== version.code) {
        throw new Error('Android 构建信息与包名、版本或 debug APK 文件名不一致')
    }

    const resources = join(target, 'resources')
    const installed = readJson(join(resources, 'runtime/versions.json'))
    if (installed.anyharness !== version.name) throw new Error('已安装的 Windows 版本与源版本不一致')
    requireWindowsExecutable(join(target, 'AnyHarness.exe'))
    requireFile(join(resources, 'app.asar'))
    requireFile(join(resources, 'backend/hapi.exe'))

    const updates = join(resources, 'updates')
    const embeddedApk = join(updates, 'android.apk')
    requireFile(join(updates, 'manifest.json'))
    const archive = join(dirname(target), 'AnyHarnessDesktop-Delivery', `v${version.name}`)
    const setup = join(archive, `AnyHarness-Setup-${version.name}.exe`)
    const archivedApk = join(archive, 'app-debug.apk')
    requireWindowsExecutable(setup)
    if (requireFile(archivedApk) !== size || requireFile(embeddedApk) !== size) {
        throw new Error('构建、归档、内置 APK 或 OTA 清单中的文件大小不一致')
    }
    let ota: ReturnType<typeof verifyOtaFiles>
    try {
        ota = verifyOtaFiles(sourceApk, updates, version)
    } catch (error) {
        if (error instanceof SyntaxError) throw new Error('OTA 清单不是有效的 JSON')
        throw new Error('OTA 包名、版本或内置 APK 内容与构建不一致')
    }
    const { manifest, sha256 } = ota
    if (manifest.updateProtocol !== 1 || manifest.taskProtocol !== PROTOCOL_VERSION
        || manifest.buildType !== 'debug' || manifest.apkPath !== '/anyharness/android.apk') {
        throw new Error('OTA 清单中的协议、构建类型或下载路径不匹配')
    }
    const { notes } = manifest
    // The Hub rejects the entire manifest when optional notes violate the wire format.
    if (notes !== undefined && (typeof notes !== 'string' || notes.length > 500)) {
        throw new Error('OTA 更新说明须为不超过 500 个 UTF-16 代码单元的文本，否则手机无法下载更新包')
    }
    const archived = deliveryFileDigest(archivedApk)
    if (archived.size !== size || ota.size !== size || archived.sha256 !== sha256) {
        throw new Error('归档 APK 与 OTA 清单的大小或 SHA-256 不一致')
    }
    const installerSha256 = deliveryFileDigest(setup).sha256
    return {
        version, size, sha256, installerSha256, sourceApk, embeddedApk, archivedApk, setup,
        ...(notes?.trim() ? {} : { warnings: ['missing_update_notes'] })
    }
}

if (import.meta.main) {
    const args = process.argv.slice(2)
    try {
        if (args.length === 1 && args[0] === '--help') console.log(usage)
        else {
            const options = parseDeliveryArgs(args)
            const report = verifyDelivery(options)
            if (options.json) {
                console.log(JSON.stringify({
                    ok: true, version: report.version.name, versionCode: report.version.code,
                    apkSha256: report.sha256, apkSize: report.size, installerSha256: report.installerSha256,
                    versionsMatch: true, apksMatch: true, windowsPe: true, warnings: report.warnings
                }))
            } else {
                console.log(`Android OTA ${report.version.name} (${report.version.code}) SHA-256 ${report.sha256}`)
                console.log(`AnyHarness Windows ${report.version.name} 已安装，桌面程序、界面资源、后端与安装包均存在`)
                console.log(`Android ${report.version.name}（版本码 ${report.version.code}）构建、归档与内置更新包一致，每份 ${report.size} 字节`)
                console.log(`当前构建　${report.sourceApk}\n版本归档　${report.archivedApk}\n本地更新包　${report.embeddedApk}\n安装包　${report.setup}`)
                if (report.warnings?.includes('missing_update_notes')) {
                    console.log('提示　手机端没有可显示的更新说明，可在下次打包时设置 ANYHARNESS_UPDATE_NOTES。')
                }
            }
        }
    } catch (error) {
        if (args.includes('--json')) console.log(JSON.stringify({ ok: false, error: 'delivery_check_failed' }))
        else console.error('交付核对失败　' + (error instanceof Error ? error.message : '无法读取本地交付文件'))
        process.exitCode = 1
    }
}

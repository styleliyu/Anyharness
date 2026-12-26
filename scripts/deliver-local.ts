import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
    closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync,
    readFileSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, win32 } from 'node:path'

type ReleaseVersion = { name: string; code: number }
type DeliveryEnv = NodeJS.ProcessEnv & {
    TEMP: string
    TMP: string
    TMPDIR: string
    HAPI_HOME: string
    ANYHARNESS_DESKTOP_HOME: string
    ANYHARNESS_ANDROID_APK: string
}

const root = resolve(import.meta.dir, '..')
const target = 'D:\\Tools\\AnyHarnessDesktop'
const android = join(root, 'android')
const apk = join(android, 'app/build/outputs/apk/debug/app-debug.apk')
const backend = join(root, 'cli/dist-exe/bun-windows-x64/hapi.exe')
const scratchPrefix = 'anyharness-deliver-'

function activationPaths(install: string) {
    return { pending: `${install}.pending`, previous: `${install}.previous`, lock: `${install}.delivery-lock` }
}

function releasePaths(install: string, version: ReleaseVersion) {
    const layout = isAbsolute(install) ? { dirname, join, parse } : win32
    const parent = layout.dirname(install)
    const archive = layout.join(parent, 'AnyHarnessDesktop-Delivery', `v${version.name}`)
    const setup = `AnyHarness-Setup-${version.name}.exe`
    return {
        parent, archive, setup, archivedSetup: layout.join(archive, setup), archivedApk: layout.join(archive, 'app-debug.apk'),
        temp: layout.join(parent, scratchPrefix + '随机名', 'tmp'), volume: layout.parse(parent).root
    }
}

function temporarySpace(parent: string, volume: string): string {
    if (isAbsolute(parent)) {
        try {
            let dir = parent
            while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir)
            const resolved = realpathSync(dir)
            const { bavail, bsize } = statfsSync(resolved, { bigint: true })
            if (bavail >= 0n && bsize > 0n) {
                const gib = Number(bavail * bsize) / 1024 ** 3
                return `临时盘 ${parse(resolved).root} 当前可用约 ${gib.toFixed(2)} GiB`
            }
        } catch {
            // An absent or unreadable installation drive must not block the path preview.
        }
    }
    return `临时盘 ${volume} 可用空间暂时无法读取`
}

export function deliveryPreview(install: string, version: ReleaseVersion, hot: boolean): string {
    const { parent, temp, volume, archivedSetup, archivedApk } = releasePaths(install, version)
    const lines = [
        hot ? `只读预览 · 同版本本地刷新，需已安装 ${version.name}` : '只读预览 · 完整交付',
        `Android 调试 APK  ${apk}`,
        `Android 安装包归档  ${archivedApk}`,
        hot ? '本次不生成 Windows 安装包' : `Windows 安装包归档  ${archivedSetup}`,
        `临时目录  ${temp}`,
        temporarySpace(parent, volume)
    ]
    const { lock, pending, previous } = activationPaths(install)
    const found = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })
    try {
        if (!isAbsolute(install)) return [...lines, '请在 Windows 上核对交付锁与安装状态。'].join('\n')
        const warnings = []
        if (found(lock)) warnings.push(`发现交付锁 ${lock}，请确认是否仍有交付任务在运行。`)
        if (found(previous)) warnings.push(found(install)
            ? `当前安装与旧安装 ${previous} 同时存在，正式交付会停止，请先核对。`
            : `当前安装缺失，正式交付会先尝试从 ${previous} 恢复。`)
        if (found(pending)) warnings.push(`发现暂存目录 ${pending}，正式交付会尝试清理。`)
        lines.push(...(warnings.length ? warnings : ['未发现交付锁或待处理的安装目录。']))
    } catch {
        lines.push('暂时无法核对交付锁与安装状态。')
    }
    return lines.join('\n')
}

export function readReleaseVersion(desktopVersion: unknown, gradle: string): ReleaseVersion {
    const name = gradle.match(/versionName\s*=.*?\.orElse\("([\w.-]+)"\)/)?.[1]
    const code = Number(gradle.match(/versionCode\s*=[\s\S]*?\.orElse\((\d+)\)/)?.[1])
    if (!name || !/^\d+\.\d+\.\d+$/.test(name) || name !== desktopVersion || !Number.isSafeInteger(code) || code < 1) {
        throw new Error(`Release version mismatch or invalid version: Desktop ${desktopVersion}, Android ${name} (${code})`)
    }
    return { name, code }
}

export function deliveryFileDigest(file: string): { size: number; sha256: string } {
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(256 * 1024)
    const fd = openSync(file, 'r')
    let size = 0
    try {
        for (;;) {
            const length = readSync(fd, chunk, 0, chunk.length, null)
            if (length === 0) break
            size += length
            hash.update(chunk.subarray(0, length))
        }
    } finally {
        closeSync(fd)
    }
    return { size, sha256: hash.digest('hex') }
}

function fileHash(file: string): string {
    return deliveryFileDigest(file).sha256
}

export function verifyOtaFiles(source: string, updates: string, version: ReleaseVersion) {
    const manifest: Record<string, unknown> = JSON.parse(readFileSync(join(updates, 'manifest.json'), 'utf8'))
    const embedded = deliveryFileDigest(join(updates, 'android.apk'))
    const build = deliveryFileDigest(source)
    if (!embedded.size || manifest?.packageName !== 'run.hapi.companion' || manifest.versionName !== version.name
        || manifest.versionCode !== version.code || manifest.sha256 !== embedded.sha256 || manifest.size !== embedded.size
        || build.size !== embedded.size || build.sha256 !== embedded.sha256) {
        throw new Error('OTA manifest or embedded APK does not match the requested release and source APK')
    }
    return { ...embedded, manifest }
}

export function verifyOta(source: string, updates: string, version: ReleaseVersion): void {
    const { sha256 } = verifyOtaFiles(source, updates, version)
    console.log(`Android OTA ${version.name} (${version.code}) SHA-256 ${sha256}`)
}

function removeGenerated(parent: string, path: string): void {
    if (!existsSync(path)) return
    const rel = relative(realpathSync(parent), realpathSync(path))
    if (!rel || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)
        || lstatSync(path).isSymbolicLink()) {
        throw new Error(`Generated path leaves ${parent}: ${path}`)
    }
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}

export async function activateInstall(install: string, finalize: () => Promise<void>): Promise<void> {
    const { pending, previous } = activationPaths(install)
    if (existsSync(previous)) throw new Error(`Previous install still needs recovery: ${previous}`)
    for (const dir of [pending, install]) {
        if (existsSync(dir) && (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink())) {
            throw new Error(`Install path must be a real directory: ${dir}`)
        }
    }
    if (existsSync(install)) renameSync(install, previous)
    let installed = false
    try {
        renameSync(pending, install)
        installed = true
        await finalize()
    } catch (error) {
        if (installed) renameSync(install, pending)
        if (existsSync(previous)) renameSync(previous, install)
        throw error
    }
    removeGenerated(dirname(install), previous)
}

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
    return new Promise((ok, fail) => {
        const child = spawn(command, args, { cwd, env, stdio: 'inherit', windowsHide: true })
        child.once('error', fail)
        child.once('exit', (code, signal) => {
            if (code === 0) ok()
            else fail(new Error(`${basename(command)} ${args[0]} exited ${code ?? signal}`))
        })
    })
}

async function runPowerShell(script: string, env: NodeJS.ProcessEnv): Promise<void> {
    const command = `$ErrorActionPreference = 'Stop'\ntry {\n${script}\n} catch {\n[Console]::Error.WriteLine($_.Exception.Message)\nexit 1\n}`
    const child = Bun.spawn(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
        cwd: root, env, stdout: 'pipe', stderr: 'pipe', windowsHide: true,
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    if (code !== 0) throw new Error(`powershell.exe exited ${code}: ${stderr.trim()}`)
    if (stdout.trim()) console.log(stdout.trim())
}

export async function verifyMediumIntegrity(paths: string[], env = process.env): Promise<void> {
    const script = `
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class AnyHarnessFileLabel {
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    static extern uint GetNamedSecurityInfo(string path, int type, uint flags, IntPtr owner,
        IntPtr group, IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetAce(IntPtr acl, uint index, out IntPtr ace);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr pointer);

    public static bool IsMedium(string path) {
        const int fileObject = 1;
        const uint labelSecurityInformation = 0x10;
        const byte mandatoryLabelAce = 0x11;
        IntPtr acl, descriptor;
        uint error = GetNamedSecurityInfo(path, fileObject, labelSecurityInformation,
            IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out acl, out descriptor);
        if (error != 0) throw new Win32Exception((int)error);
        try {
            if (acl == IntPtr.Zero) return true;
            uint count = (ushort)Marshal.ReadInt16(acl, 4);
            for (uint index = 0; index < count; index++) {
                IntPtr ace;
                if (!GetAce(acl, index, out ace)) throw new Win32Exception(Marshal.GetLastWin32Error());
                if (Marshal.ReadByte(ace) == mandatoryLabelAce &&
                    new SecurityIdentifier(IntPtr.Add(ace, 8)).Value != "S-1-16-8192") return false;
            }
            return true;
        } finally { LocalFree(descriptor); }
    }
}
'@
foreach ($artifactPath in (ConvertFrom-Json $env:ANYHARNESS_DELIVERY_LABEL_PATHS)) {
    if (-not [AnyHarnessFileLabel]::IsMedium($artifactPath)) { throw "Unexpected integrity label for $artifactPath" }
    Write-Output "Effective Medium integrity: $artifactPath"
}`
    await runPowerShell(script, {
        ...env, ANYHARNESS_DELIVERY_LABEL_PATHS: JSON.stringify(paths)
    })
}

async function refreshShortcut(editorEnv: NodeJS.ProcessEnv): Promise<void> {
    const script = `
        $desktopPath = [Environment]::GetFolderPath('DesktopDirectory')
        $linkPath = Join-Path $desktopPath 'AnyHarness.lnk'
        $tempPath = Join-Path $desktopPath (([Guid]::NewGuid().ToString('N')) + '.lnk')
        try {
            $shell = New-Object -ComObject WScript.Shell
            $link = $shell.CreateShortcut($tempPath)
            $link.TargetPath = Join-Path $env:ANYHARNESS_DELIVERY_TARGET 'AnyHarness.exe'
            $link.WorkingDirectory = $env:ANYHARNESS_DELIVERY_TARGET
            $link.IconLocation = $link.TargetPath + ',0'
            $link.Save()
            Move-Item -LiteralPath $tempPath -Destination $linkPath -Force
        } finally {
            if (Test-Path -LiteralPath $tempPath) { Remove-Item -LiteralPath $tempPath }
        }`
    await runPowerShell(script, {
        ...editorEnv, ANYHARNESS_DELIVERY_TARGET: target
    })
}

function cleanArtifacts(): void {
    for (const rel of ['desktop/.runtime', 'desktop/dist', 'cli/dist-exe']) removeGenerated(root, join(root, rel))
    for (const dir of [root, join(root, 'desktop')]) {
        for (const file of readdirSync(dir, { withFileTypes: true })) {
            if (file.isFile() && file.name.endsWith('.blockmap')) rmSync(join(dir, file.name))
        }
    }
}

export async function withDeliveryLock(install: string, action: (parent: string) => Promise<void>): Promise<void> {
    if (!isAbsolute(install)) throw new Error('Delivery requires an absolute install path')
    const parent = dirname(install)
    mkdirSync(parent, { recursive: true })
    const { lock } = activationPaths(install)
    const handle = openSync(lock, 'wx')
    try {
        try {
            writeFileSync(handle, String(process.pid))
        } finally {
            closeSync(handle)
        }
        await action(parent)
    } finally {
        rmSync(lock)
    }
}

export async function withDeliveryWorkspace(
    install: string,
    action: (env: DeliveryEnv) => Promise<void>,
    inherited: NodeJS.ProcessEnv = process.env
): Promise<void> {
    await withDeliveryLock(install, async parent => {
        const scratch = mkdtempSync(join(parent, scratchPrefix))
        try {
            const temp = join(scratch, 'tmp')
            const paths = {
                TEMP: temp, TMP: temp, TMPDIR: temp,
                HAPI_HOME: join(scratch, 'hub'),
                ANYHARNESS_DESKTOP_HOME: join(scratch, 'desktop'),
                ANYHARNESS_ANDROID_APK: apk
            }
            for (const dir of [temp, paths.HAPI_HOME, paths.ANYHARNESS_DESKTOP_HOME]) mkdirSync(dir)
            // Windows treats differently cased environment keys as aliases.
            const env = { ...inherited }
            const isolated = new Set(['DB_PATH', 'ANYHARNESS_PACKAGE_OUTPUT', ...Object.keys(paths)])
            for (const key of Object.keys(env)) if (isolated.has(key.toUpperCase())) delete env[key]
            await action({ ...env, ...paths })
        } finally {
            removeGenerated(parent, scratch)
        }
    })
}

async function main(argv: string[]): Promise<void> {
    if (argv.some(arg => arg !== '--hot' && arg !== '--dry-run')) throw new Error('Usage: bun run deliver [--hot] [--dry-run]')
    const hot = argv.includes('--hot')
    const version = readReleaseVersion(
        JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version,
        readFileSync(join(android, 'app/build.gradle.kts'), 'utf8')
    )
    console.log(`AnyHarness ${version.name} (${version.code}), ${hot ? 'hot' : 'full'} delivery to ${target}`)
    if (argv.includes('--dry-run')) {
        console.log(deliveryPreview(target, version, hot))
        return
    }
    if (process.platform !== 'win32') throw new Error('Local delivery requires Windows')
    await withDeliveryWorkspace(target, env => deliver(version, hot, env))
}

async function deliver(version: ReleaseVersion, hot: boolean, env: DeliveryEnv): Promise<void> {
    const { pending, previous } = activationPaths(target)
    const { parent, archive, setup, archivedSetup, archivedApk } = releasePaths(target, version)
    try {
        if (existsSync(previous)) {
            if (existsSync(target)) throw new Error(`Review interrupted activation before continuing: ${previous}`)
            renameSync(previous, target)
        }
        removeGenerated(parent, pending)
        cleanArtifacts()
        await run(process.execPath, ['run', 'verify', '--full', '--android'], root, env)
        await run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', '.\\gradlew.bat', '--no-configuration-cache', ':app:assembleDebug'], android, env)

        if (hot) {
            const installed = JSON.parse(readFileSync(join(target, 'resources/runtime/versions.json'), 'utf8'))
            if (installed.anyharness !== version.name) throw new Error('Hot delivery requires the installed desktop version to match. Run bun run deliver first.')
            cpSync(target, pending, { recursive: true, errorOnExist: true, force: false })
            await run(process.execPath, ['run', 'scripts/prepare.ts'], join(root, 'desktop'), env)
            await run(process.execPath, ['run', 'desktop/scripts/hot-sync.ts', '--all', '--skip-build', '--target', pending], root, env)
        } else {
            const output = join(env.TEMP, 'AnyHarness-desktop-package')
            await run(process.execPath, ['run', 'desktop:package'], root, { ...env, ANYHARNESS_PACKAGE_OUTPUT: output })
            cpSync(join(output, 'win-unpacked'), pending, { recursive: true, errorOnExist: true, force: false })
        }
        const resources = join(pending, 'resources')
        const installedBackend = join(resources, 'backend/hapi.exe')
        if (!existsSync(join(pending, 'AnyHarness.exe')) || !existsSync(join(resources, 'app.asar'))
            || fileHash(installedBackend) !== fileHash(backend)) {
            throw new Error('Staged desktop package does not match the built backend or is incomplete')
        }
        verifyOta(apk, join(resources, 'updates'), version)
        const stagedExe = join(pending, 'AnyHarness.exe')
        try {
            await run('icacls.exe', [pending, '/setintegritylevel', '(OI)(CI)M'], root, env)
            await run('icacls.exe', [stagedExe, '/setintegritylevel', 'M'], root, env)
        } catch {
            console.log('Explicit label unavailable. Checking effective file integrity before activation.')
        }
        await verifyMediumIntegrity([pending, stagedExe, installedBackend], env)
        mkdirSync(archive, { recursive: true })
        if (!hot) copyFileSync(join(root, 'desktop/dist', setup), archivedSetup)
        copyFileSync(apk, archivedApk)
        await activateInstall(target, () => refreshShortcut(env))
        verifyOta(apk, join(target, 'resources/updates'), version)
        console.log(`Windows: ${join(target, 'AnyHarness.exe')}\nAndroid: ${apk}\nArchive: ${archive}`)
    } finally {
        removeGenerated(parent, pending)
        cleanArtifacts()
    }
}

if (import.meta.main) await main(process.argv.slice(2))

import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
    closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync,
    readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

type ReleaseVersion = { name: string; code: number }

const root = resolve(import.meta.dir, '..')
const target = 'D:\\Tools\\AnyHarnessDesktop'
const android = join(root, 'android')
const apk = join(android, 'app/build/outputs/apk/debug/app-debug.apk')
const backend = join(root, 'cli/dist-exe/bun-windows-x64/hapi.exe')

export function readReleaseVersion(desktopVersion: unknown, gradle: string): ReleaseVersion {
    const name = gradle.match(/versionName\s*=.*?\.orElse\("([\w.-]+)"\)/)?.[1]
    const code = Number(gradle.match(/versionCode\s*=[\s\S]*?\.orElse\((\d+)\)/)?.[1])
    if (!name || !/^\d+\.\d+\.\d+$/.test(name) || name !== desktopVersion || !Number.isSafeInteger(code) || code < 1) {
        throw new Error(`Release version mismatch or invalid version: Desktop ${desktopVersion}, Android ${name} (${code})`)
    }
    return { name, code }
}

function fileHash(file: string): string {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
}

export function verifyOta(source: string, updates: string, version: ReleaseVersion): void {
    const manifest = JSON.parse(readFileSync(join(updates, 'manifest.json'), 'utf8'))
    const embedded = readFileSync(join(updates, 'android.apk'))
    const sha256 = createHash('sha256').update(embedded).digest('hex')
    if (manifest.packageName !== 'run.hapi.companion' || manifest.versionName !== version.name
        || manifest.versionCode !== version.code || manifest.sha256 !== sha256
        || manifest.size !== embedded.length || sha256 !== fileHash(source)) {
        throw new Error('OTA manifest or embedded APK does not match the requested release and source APK')
    }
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
    const pending = `${install}.pending`
    const previous = `${install}.previous`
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
    removeGenerated(tmpdir(), join(tmpdir(), 'AnyHarness-desktop-package'))
}

async function main(argv: string[]): Promise<void> {
    if (argv.some(arg => arg !== '--hot' && arg !== '--dry-run')) throw new Error('Usage: bun run deliver [--hot] [--dry-run]')
    const hot = argv.includes('--hot')
    const version = readReleaseVersion(
        JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version,
        readFileSync(join(android, 'app/build.gradle.kts'), 'utf8')
    )
    console.log(`AnyHarness ${version.name} (${version.code}), ${hot ? 'hot' : 'full'} delivery to ${target}`)
    if (argv.includes('--dry-run')) return
    if (process.platform !== 'win32') throw new Error('Local delivery requires Windows')

    const parent = dirname(target)
    const pending = `${target}.pending`
    const previous = `${target}.previous`
    const lock = `${target}.delivery-lock`
    const archive = join(parent, 'AnyHarnessDesktop-Delivery', `v${version.name}`)
    mkdirSync(parent, { recursive: true })
    const handle = openSync(lock, 'wx')
    writeFileSync(handle, String(process.pid))
    closeSync(handle)
    const scratch = mkdtempSync(join(tmpdir(), 'anyharness-deliver-'))
    const env = {
        ...process.env,
        HAPI_HOME: join(scratch, 'hub'),
        ANYHARNESS_DESKTOP_HOME: join(scratch, 'desktop'),
        ANYHARNESS_ANDROID_APK: apk,
    }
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
            await run(process.execPath, ['run', 'desktop:package'], root, { ...env, TEMP: scratch, TMP: scratch })
            cpSync(join(scratch, 'AnyHarness-desktop-package', 'win-unpacked'), pending, { recursive: true, errorOnExist: true, force: false })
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
        if (!hot) {
            const setup = `AnyHarness-Setup-${version.name}.exe`
            copyFileSync(join(root, 'desktop/dist', setup), join(archive, setup))
        }
        copyFileSync(apk, join(archive, 'app-debug.apk'))
        await activateInstall(target, () => refreshShortcut(env))
        verifyOta(apk, join(target, 'resources/updates'), version)
        console.log(`Windows: ${join(target, 'AnyHarness.exe')}\nAndroid: ${apk}\nArchive: ${archive}`)
    } finally {
        try {
            removeGenerated(parent, pending)
            cleanArtifacts()
            removeGenerated(tmpdir(), scratch)
        } finally {
            rmSync(lock)
        }
    }
}

if (import.meta.main) await main(process.argv.slice(2))

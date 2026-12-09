import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, cpSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { PROTOCOL_VERSION } from '../../shared/src/index'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
    sha256File,
    atomicCopyFile,
    atomicPublishAndroidUpdate,
} = require('../src/services/hotSwapBackend.cjs') as {
    sha256File: (filePath: string) => { size: number; sha256: string }
    atomicCopyFile: (src: string, dest: string) => void
    atomicPublishAndroidUpdate: (opts: {
        targetUpdatesDir: string
        apkPath: string
        taskProtocol: number
        notes?: string
    }) => Record<string, unknown>
}

const root = resolve(import.meta.dir, '../..')

function parseArgs(argv: string[]) {
    let targetDir = 'D:\\Tools\\AnyHarnessDesktop'
    let backend = false
    let ui = false
    let apk = false
    let skipBuild = false
    let notes = ''

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i]
        if (arg === '--backend') backend = true
        else if (arg === '--ui') ui = true
        else if (arg === '--apk') apk = true
        else if (arg === '--all') { backend = true; ui = true; apk = true }
        else if (arg === '--skip-build') skipBuild = true
        else if (arg === '--target' && argv[i + 1]) { targetDir = argv[++i]! }
        else if (arg === '--notes' && argv[i + 1]) { notes = argv[++i]! }
    }
    if (!backend && !ui && !apk) {
        backend = true
    }
    return { targetDir: resolve(targetDir), backend, ui, apk, skipBuild, notes }
}

function runChecked(command: string, args: string[], cwd: string) {
    const res = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
    if (res.status !== 0) {
        throw new Error(`Command failed (${res.status}): ${command} ${args.join(' ')}`)
    }
}

async function syncBackend(targetDir: string, skipBuild: boolean) {
    const started = Date.now()
    if (!skipBuild) {
        console.log('[hot-sync] Building hapi.exe (cli build:exe)...')
        runChecked('bun', ['run', '--cwd', 'cli', 'build:exe'], root)
    }
    const builtExe = join(root, 'cli/dist-exe/bun-windows-x64/hapi.exe')
    if (!existsSync(builtExe)) {
        throw new Error(`Built hapi.exe not found at ${builtExe}`)
    }
    const targetExe = join(targetDir, 'resources', 'backend', 'hapi.exe')
    const bakExe = `${targetExe}.bak`
    const tmpExe = `${targetExe}.tmp`
    const meta = sha256File(builtExe)

    let backedUp = false
    try {
        mkdirSync(join(targetDir, 'resources', 'backend'), { recursive: true })
        atomicCopyFile(builtExe, tmpExe)
        if (existsSync(targetExe)) {
            if (existsSync(bakExe)) unlinkSync(bakExe)
            renameSync(targetExe, bakExe)
            backedUp = true
        }
        renameSync(tmpExe, targetExe)
        console.log(`[hot-sync] Backend updated in ${((Date.now() - started) / 1000).toFixed(1)}s -> ${targetExe} (sha256=${meta.sha256.slice(0, 12)})`)
    } catch (error) {
        try { if (existsSync(tmpExe)) unlinkSync(tmpExe) } catch { /* ignore */ }
        if (backedUp && !existsSync(targetExe) && existsSync(bakExe)) {
            try { renameSync(bakExe, targetExe) } catch { /* ignore */ }
        }
        // If target hapi.exe is locked by a running AnyHarness Desktop instance, stage it cleanly
        const stagingDir = join(targetDir, 'resources', 'backend', 'staging')
        mkdirSync(stagingDir, { recursive: true })
        const stagedPath = join(stagingDir, 'hapi.exe')
        atomicCopyFile(builtExe, stagedPath)
        console.warn(`[hot-sync] Target hapi.exe appears locked (${error instanceof Error ? error.message : String(error)}).`)
        console.warn(`[hot-sync] Staged verified binary to ${stagedPath} (sha256=${meta.sha256}); trigger Desktop hot-swap or restart service to activate.`)
    }
}

async function syncUi(targetDir: string) {
    const started = Date.now()
    const targetAsar = join(targetDir, 'resources', 'app.asar')
    const stageRoot = join(root, 'desktop', '.runtime', 'hot-ui-stage')
    rmSync(stageRoot, { recursive: true, force: true })
    mkdirSync(stageRoot, { recursive: true })
    cpSync(join(root, 'desktop', 'src'), join(stageRoot, 'src'), {
        recursive: true,
        filter: (src) => !/\.test\.[cm]?[jt]s$/i.test(src),
    })
    cpSync(join(root, 'desktop', 'package.json'), join(stageRoot, 'package.json'))
    // Only bundle production dependency `qrcode` (never copy 250MB electron devDependencies).
    const qrcodeCandidates = [
        join(root, 'desktop', 'node_modules', 'qrcode'),
        join(root, 'node_modules', 'qrcode'),
    ]
    const qrcodeSrc = qrcodeCandidates.find((p) => existsSync(p))
    if (qrcodeSrc) {
        mkdirSync(join(stageRoot, 'node_modules'), { recursive: true })
        cpSync(qrcodeSrc, join(stageRoot, 'node_modules', 'qrcode'), { recursive: true, dereference: true })
    }

    const tmpAsar = `${targetAsar}.tmp`
    const bakAsar = `${targetAsar}.bak`
    let backedUp = false
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const asar = require('@electron/asar') as { createPackage: (src: string, dest: string) => Promise<void> }
        await asar.createPackage(stageRoot, tmpAsar)
        if (existsSync(targetAsar)) {
            if (existsSync(bakAsar)) unlinkSync(bakAsar)
            renameSync(targetAsar, bakAsar)
            backedUp = true
        }
        renameSync(tmpAsar, targetAsar)
        console.log(`[hot-sync] Desktop UI app.asar updated in ${((Date.now() - started) / 1000).toFixed(1)}s -> ${targetAsar}`)
    } catch (error) {
        if (backedUp && !existsSync(targetAsar) && existsSync(bakAsar)) {
            try { renameSync(bakAsar, targetAsar) } catch { /* ignore */ }
        }
        throw error
    } finally {
        rmSync(stageRoot, { recursive: true, force: true })
        try { if (existsSync(tmpAsar)) unlinkSync(tmpAsar) } catch { /* ignore */ }
    }
}

function syncApk(targetDir: string, notes: string) {
    const started = Date.now()
    const apkPath = resolve(process.env.ANYHARNESS_ANDROID_APK ?? join(root, 'android/app/build/outputs/apk/debug/app-debug.apk'))
    const updatesDir = join(targetDir, 'resources', 'updates')
    const manifest = atomicPublishAndroidUpdate({
        targetUpdatesDir: updatesDir,
        apkPath,
        taskProtocol: PROTOCOL_VERSION,
        notes,
    })
    console.log(
        `[hot-sync] Android APK & manifest updated in ${((Date.now() - started) / 1000).toFixed(1)}s -> ${updatesDir} `
        + `(v${manifest.versionName} code=${manifest.versionCode} sha256=${String(manifest.sha256).slice(0, 12)})`
    )
}

async function main() {
    const opts = parseArgs(process.argv.slice(2))
    console.log(`[hot-sync] Target: ${opts.targetDir}`)
    if (opts.backend) await syncBackend(opts.targetDir, opts.skipBuild)
    if (opts.ui) await syncUi(opts.targetDir)
    if (opts.apk) syncApk(opts.targetDir, opts.notes)
}

main().catch((error) => {
    console.error('[hot-sync] Failed:', error instanceof Error ? error.message : String(error))
    process.exit(1)
})

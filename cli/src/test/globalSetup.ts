import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import { spawn, execSync } from 'node:child_process'
import type { TestProject } from 'vitest/node'
import { reapTestOwnedProcesses } from './auditTestProcesses'
import { TEST_OWNED_MARKER_KEY, testTempEnv } from './integrationEnv'

async function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer()
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address() as net.AddressInfo
            server.close(() => resolve(addr.port))
        })
        server.on('error', reject)
    })
}

async function waitForHub(baseUrl: string, assertRunning: () => void, timeoutMs = 15_000): Promise<void> {
    const healthUrl = `${baseUrl}/health`
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        assertRunning()
        try {
            const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1000) })
            await res.body?.cancel()
            if (res.ok) return
        } catch {
            // not ready yet — connection refused or timeout
        }
        await new Promise(resolve => setTimeout(resolve, 200))
    }
    throw new Error(`Hub did not become ready within ${timeoutMs}ms`)
}

function findBunExec(): string {
    const cmd = process.platform === 'win32' ? 'where bun' : 'command -v bun'
    const p = execSync(cmd, { encoding: 'utf8' })
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(Boolean)
    if (!p) throw new Error('[globalSetup] bun executable not found')
    return p
}

export default async function setup(project: TestProject) {
    const port = await getFreePort()
    const token = randomBytes(20).toString('base64url')
    const bunExec = findBunExec()
    const tmpHome = mkdtempSync(join(tmpdir(), 'hapi-test-'))
    const baseUrl = `http://127.0.0.1:${port}`

    // Use a minimal env whitelist to prevent shell credentials (DB_PATH,
    // TELEGRAM_BOT_TOKEN, ELEVENLABS_API_KEY, etc.) from leaking into the
    // test hub and triggering real notifications or opening a production DB.
    const hubEnv: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...testTempEnv(tmpHome),
        ...(process.env.BUN_INSTALL ? { BUN_INSTALL: process.env.BUN_INSTALL } : {}),
        HAPI_HOME: tmpHome,
        DB_PATH: join(tmpHome, 'hapi.db'),
        HAPI_LISTEN_PORT: String(port),
        HAPI_LISTEN_HOST: '127.0.0.1',
        HAPI_PUBLIC_URL: baseUrl,
        CLI_API_TOKEN: token,
        TELEGRAM_NOTIFICATION: 'false',
        SERVERCHAN_NOTIFICATION: 'false',
    }

    const hubEntry = join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../hub/src/index.ts'
    )

    let stopHub: (() => Promise<void>) | undefined
    const teardown = async () => {
        try {
            await stopHub?.()
        } finally {
            await cleanTestHome(tmpHome)
        }
    }
    try {
        const hub = spawn(bunExec, ['run', hubEntry], { env: hubEnv, stdio: 'ignore' })
        let hubError: Error | undefined
        hub.on('error', (error) => { hubError = error })
        const closed = new Promise<void>((resolve) => hub.once('close', () => resolve()))
        const running = () => hub.pid !== undefined && hub.exitCode === null && hub.signalCode === null
        const assertRunning = () => {
            if (hubError) throw hubError
            if (!running()) throw new Error(`[globalSetup] Hub stopped during startup (${hub.exitCode ?? hub.signalCode})`)
        }
        stopHub = async () => {
            if (running()) hub.kill()
            let timeout: ReturnType<typeof setTimeout> | undefined
            try {
                await Promise.race([closed, new Promise<never>((_, reject) => {
                    timeout = setTimeout(() => reject(new Error('[globalSetup] Hub did not close within 5s')), 5_000)
                })])
            } finally {
                clearTimeout(timeout)
            }
        }
        await waitForHub(baseUrl, assertRunning)
        assertRunning()
        project.provide('hapiTestHub', { port, token, tmpHome, bunExec })
        return async () => {
            await teardown()
            const audit = process.platform === 'win32' ? 'Windows 未审计进程树' : '已核查带测试标记的进程'
            console.log(`[globalSetup] 测试 Hub 直属进程已关闭，临时目录已删除，${audit}`)
        }
    } catch (error) {
        try {
            await teardown()
        } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], '[globalSetup] Hub startup and cleanup both failed', { cause: error })
        }
        throw error
    }
}

async function cleanTestHome(tmpHome: string) {
    // Final audit: test children carry `HAPI_TEST_MARKER=<tmpHome>` in their
    // environment (see integrationEnv.ts). Anything still alive after the
    // suites ran is a test-owned leak — reap it, then fail the run with
    // PID/command diagnostics if something could not be reaped. The temp home
    // is always removed so a leak cannot also accumulate DB rows on disk.
    let auditError: Error | null = null
    if (process.platform !== 'win32') {
        try {
            const leftovers = await reapTestOwnedProcesses(`${TEST_OWNED_MARKER_KEY}=${tmpHome}`)
            if (leftovers.length > 0) {
                const detail = leftovers
                    .map((p) => `  pid=${p.pid} ppid=${p.ppid} rss=${p.rssKb}KB ${p.command}`)
                    .join('\n')
                auditError = new Error(
                    `[globalSetup] ${leftovers.length} test-owned process(es) survived teardown:\n${detail}`
                )
            }
        } catch (error) {
            // A failed process-table scan must fail the run, never pass as a
            // "clean" audit.
            auditError = error instanceof Error ? error : new Error(String(error))
        }
    }
    // Windows can hold SQLite handles briefly after the Hub has closed.
    await rm(tmpHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    if (auditError) {
        throw auditError
    }
}

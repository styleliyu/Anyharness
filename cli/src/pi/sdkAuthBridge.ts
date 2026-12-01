import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { configuration } from '@/configuration'
import { PI_AUTH_WORKER_SOURCE } from './sdkAuthWorkerSource'
import { HarnessAuthStateSchema, type HarnessAuthState } from '@hapi/protocol'

/** One SDK worker per runner; credential payloads never go through logging. */
export class PiSdkAuthBridge {
    private child: ChildProcessWithoutNullStreams | null = null
    private starting: Promise<void> | null = null
    private readonly pending = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

    constructor(private readonly machineId: string, private readonly onState: (state: HarnessAuthState) => void = () => {}) {}

    private async start(): Promise<void> {
        if (this.starting) return this.starting
        this.starting = this.startWorker().catch(error => { this.starting = null; throw error })
        return this.starting
    }

    private async startWorker(): Promise<void> {
        const node = process.env.HAPI_PI_NODE_PATH
        const sdk = process.env.HAPI_PI_SDK_ENTRY
        if (!node || !sdk || !existsSync(node) || !existsSync(sdk)) throw new Error('pi_sdk_not_configured')
        const directory = join(configuration.happyHomeDir, 'runtime', 'pi-1.4.0')
        const worker = join(directory, 'auth-worker.mjs')
        await mkdir(directory, { recursive: true })
        const temporary = `${worker}.${randomUUID()}.tmp`
        await writeFile(temporary, PI_AUTH_WORKER_SOURCE, 'utf8')
        await rename(temporary, worker)
        const env: NodeJS.ProcessEnv = {}
        for (const key of ['PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
            if (process.env[key] !== undefined) env[key] = process.env[key]
        }
        Object.assign(env, { HAPI_PI_SDK_ENTRY: sdk, HAPI_PI_AUTH_ROOT: join(configuration.happyHomeDir, 'private', 'pi', 'connections'), HAPI_PI_DEVICE_ID: this.machineId })
        const child = spawn(node, [worker], { cwd: dirname(sdk), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
        this.child = child
        await new Promise<void>((resolve, reject) => {
            let ready = false
            let buffer = ''
            const startupTimer = setTimeout(() => {
                reject(new Error('pi_sdk_start_timeout'))
                child.kill()
            }, 30_000)
            const failed = () => {
                clearTimeout(startupTimer)
                this.starting = null
                this.child = null
                if (!ready) reject(new Error('pi_sdk_unavailable'))
                for (const pending of this.pending.values()) {
                    clearTimeout(pending.timer)
                    pending.reject(new Error('pi_sdk_disconnected'))
                }
                this.pending.clear()
            }
            child.once('error', failed)
            child.once('close', failed)
            // SDK errors can contain credential material. Do not forward stderr.
            child.stderr.resume()
            child.stdout.setEncoding('utf8')
            child.stdout.on('data', (chunk: string) => {
                buffer += chunk
                let index: number
                while ((index = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, index)
                    buffer = buffer.slice(index + 1)
                    let message: { ready?: boolean; id?: string; result?: Record<string, unknown>; error?: string; event?: string; data?: unknown }
                    try { message = JSON.parse(line) } catch { continue }
                    if (message.event === 'auth-state') {
                        const state = HarnessAuthStateSchema.safeParse(message.data)
                        if (state.success) this.onState(state.data)
                        continue
                    }
                    if (message.ready === true && !ready) {
                        ready = true
                        clearTimeout(startupTimer)
                        resolve()
                        continue
                    }
                    const pending = message.id ? this.pending.get(message.id) : undefined
                    if (!pending || !message.id) continue
                    clearTimeout(pending.timer)
                    this.pending.delete(message.id)
                    if (message.error) pending.reject(new Error(message.error))
                    else pending.resolve(message.result ?? {})
                }
            })
        })
    }

    async request(action: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
        await this.start()
        const child = this.child
        if (!child || child.stdin.destroyed) throw new Error('pi_sdk_disconnected')
        const id = randomUUID()
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error('pi_sdk_outcome_unknown'))
            }, 30_000)
            this.pending.set(id, { resolve, reject, timer })
            child.stdin.write(JSON.stringify({ id, action, input }) + '\n', error => {
                if (!error) return
                const pending = this.pending.get(id)
                if (!pending) return
                clearTimeout(pending.timer)
                this.pending.delete(id)
                reject(new Error('pi_sdk_disconnected'))
            })
        })
    }

    close(): void {
        this.child?.stdin.end()
        this.child = null
        this.starting = null
    }
}

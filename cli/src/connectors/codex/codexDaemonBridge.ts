import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
    CodexAppServerClient,
    compareCodexVersion,
    parseCodexVersion,
    resolveCodexAppServerCommand,
} from '@/codex/codexAppServerClient'
import { resolveSelectedCodexCommand } from '@/codex/utils/codexExecutable'
import { ConnectorAntiEchoCache } from '@/connectors/registry'
import type { ConnectorTransportSlot, TransportProbeResult } from '@/connectors/types'
import { execFileHidden } from '@/utils/safeSpawn'

export const DEFAULT_CODEX_DAEMON_PROBE_TIMEOUT_MS = 500
export const ANYHARNESS_CODEX_CLIENT_INFO = {
    name: 'anyharness',
    title: 'AnyHarness',
    version: '0.13.0',
} as const
export const ANYHARNESS_CODEX_ORIGINATOR = 'anyharness'

export interface CodexDaemonVersionProbe {
    running: boolean
    cliVersion: string | null
    daemonVersion: string | null
    versionMatched: boolean
    controlSocket: string | null
    command: string
    latencyMs: number
    reason?: string
}

export interface CodexWorkspaceRegistrationCheck {
    cwd: string
    registered: boolean
    stateFileExists: boolean
    registeredRoots: string[]
    hint?: string
}

/**
 * Parse strict single-line JSON output from `codex app-server daemon version` (FR-2.1 / Pitfall #8).
 */
export function parseCodexDaemonVersionJson(stdout: string): {
    cliVersion: string | null
    daemonVersion: string | null
    controlSocket: string | null
    running: boolean
} | null {
    const trimmed = stdout.trim()
    if (!trimmed) return null
    const firstNonEmptyLine = trimmed.split(/\r?\n/).map(l => l.trim()).find(Boolean)
    if (!firstNonEmptyLine || !firstNonEmptyLine.startsWith('{')) return null
    try {
        const parsed = JSON.parse(firstNonEmptyLine) as Record<string, unknown>
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

        const pickStr = (...keys: string[]): string | null => {
            for (const key of keys) {
                const val = parsed[key]
                if (typeof val === 'string' && val.trim()) return val.trim()
            }
            return null
        }

        const cliVersion = pickStr('cli_version', 'cliVersion', 'local_version', 'localVersion', 'client_version')
        const daemonVersion = pickStr(
            'daemon_version',
            'daemonVersion',
            'server_version',
            'serverVersion',
            'app_server_version',
            'appServerVersion',
            'running_version',
            'runningVersion'
        )
        const controlSocket = pickStr('control_socket', 'controlSocket', 'socket_path', 'socketPath', 'endpoint')
        const explicitRunning = typeof parsed.running === 'boolean' ? parsed.running : undefined
        const running = explicitRunning ?? Boolean(daemonVersion)

        return { cliVersion, daemonVersion, controlSocket, running }
    } catch {
        return null
    }
}

export function isCodexVersionCompatible(cliVersion: string | null, daemonVersion: string | null): boolean {
    if (!cliVersion || !daemonVersion) return false
    const a = parseCodexVersion(cliVersion)
    const b = parseCodexVersion(daemonVersion)
    if (!a || !b) return cliVersion.trim() === daemonVersion.trim()
    return compareCodexVersion(a, b) === 0
}

export type ExecDaemonVersionFn = (
    command: string,
    args: readonly string[],
    timeoutMs: number
) => Promise<{ ok: boolean; stdout: string; stderr: string }>

const defaultExecDaemonVersion: ExecDaemonVersionFn = (command, args, timeoutMs) =>
    new Promise((resolve) => {
        execFileHidden(
            command,
            args,
            { encoding: 'utf8', timeout: timeoutMs },
            (error, stdout, stderr) => {
                resolve({
                    ok: !error,
                    stdout: String(stdout ?? ''),
                    stderr: String(stderr ?? (error?.message ?? '')),
                })
            }
        )
    })

/**
 * Probe `codex app-server daemon version` strictly via `safeSpawn` (RL-8) within <= 500ms (NFR-4).
 */
export async function probeCodexDaemonVersion(options: {
    command?: string
    timeoutMs?: number
    execFn?: ExecDaemonVersionFn
} = {}): Promise<CodexDaemonVersionProbe> {
    const start = Date.now()
    const rawCommand = options.command || resolveCodexAppServerCommand()
    const resolved = resolveSelectedCodexCommand(rawCommand)
    const timeoutMs = options.timeoutMs ?? DEFAULT_CODEX_DAEMON_PROBE_TIMEOUT_MS
    const execFn = options.execFn ?? defaultExecDaemonVersion

    const res = await execFn(resolved.command, [...resolved.args, 'app-server', 'daemon', 'version'], timeoutMs)
    const latencyMs = Date.now() - start

    if (!res.ok) {
        return {
            running: false,
            cliVersion: null,
            daemonVersion: null,
            versionMatched: false,
            controlSocket: null,
            command: rawCommand,
            latencyMs,
            reason: res.stderr.trim() || 'Codex shared daemon is not running',
        }
    }

    const parsed = parseCodexDaemonVersionJson(res.stdout)
    if (!parsed) {
        return {
            running: false,
            cliVersion: null,
            daemonVersion: null,
            versionMatched: false,
            controlSocket: null,
            command: rawCommand,
            latencyMs,
            reason: 'codex app-server daemon version did not return single-line JSON',
        }
    }

    const versionMatched = parsed.running && isCodexVersionCompatible(parsed.cliVersion, parsed.daemonVersion)
    return {
        running: parsed.running,
        cliVersion: parsed.cliVersion,
        daemonVersion: parsed.daemonVersion,
        versionMatched,
        controlSocket: parsed.controlSocket,
        command: rawCommand,
        latencyMs,
        reason: !parsed.running
            ? 'Codex shared daemon not running'
            : versionMatched
                ? undefined
                : `CLI (${parsed.cliVersion ?? 'unknown'}) 与运行中 Daemon (${parsed.daemonVersion ?? 'unknown'}) 版本不一致，自动回落独立 app-server`,
    }
}

function normalizePathForCompare(rawPath: string): string {
    return rawPath
        .trim()
        .replace(/^\\\\\?\\/, '')
        .replaceAll('/', '\\')
        .replace(/\\+$/, '')
        .toLowerCase()
}

function isSameOrWithinPath(target: string, root: string): boolean {
    const a = normalizePathForCompare(target)
    const b = normalizePathForCompare(root)
    if (!a || !b) return false
    return a === b || a.startsWith(`${b}\\`)
}

/**
 * RL-6: Strictly READ-ONLY check against `~/.codex/.codex-global-state.json`.
 * Never writes, locks, or modifies Codex Desktop's state file.
 */
export function checkCodexWorkspaceRegistered(
    cwd: string,
    options: { codexHome?: string; stateFilePath?: string } = {}
): CodexWorkspaceRegistrationCheck {
    const codexHome = options.codexHome || process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
    const stateFile = options.stateFilePath || join(codexHome, '.codex-global-state.json')
    if (!existsSync(stateFile)) {
        return {
            cwd,
            registered: false,
            stateFileExists: false,
            registeredRoots: [],
            hint: '未检测到 Codex Desktop 全局状态文件；手机端仍可正常对话。',
        }
    }

    const roots = new Set<string>()
    try {
        const parsed = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>
        if (parsed && typeof parsed === 'object') {
            for (const [key, value] of Object.entries(parsed)) {
                if (
                    key === 'electron-saved-workspace-roots'
                    || key === 'active-workspace-roots'
                    || key.startsWith('electron-owner-value:electron-saved-workspace-roots:')
                    || key.startsWith('electron-owner-value:active-workspace-roots:')
                ) {
                    if (Array.isArray(value)) {
                        for (const item of value) {
                            if (typeof item === 'string' && item.trim()) roots.add(item.trim())
                        }
                    }
                } else if (key === 'local-projects' && value && typeof value === 'object') {
                    for (const proj of Object.values(value as Record<string, unknown>)) {
                        if (proj && typeof proj === 'object') {
                            const rec = proj as Record<string, unknown>
                            for (const field of ['path', 'rootPath', 'cwd', 'workspaceRoot']) {
                                if (typeof rec[field] === 'string' && rec[field].trim()) {
                                    roots.add(rec[field].trim())
                                }
                            }
                        }
                    }
                }
            }
        }
    } catch {
        return {
            cwd,
            registered: false,
            stateFileExists: true,
            registeredRoots: [],
            hint: '读取 Codex Desktop 状态文件失败（只读保护），已跳过工作区登记检测。',
        }
    }

    const registeredRoots = Array.from(roots)
    const registered = registeredRoots.some(root => isSameOrWithinPath(cwd, root))
    return {
        cwd,
        registered,
        stateFileExists: true,
        registeredRoots,
        ...(registered
            ? {}
            : {
                hint: '该目录尚未在 Codex Desktop 中登记为项目；手机端仍可继续运行，如需在 Codex 桌面侧栏显示请在桌面端打开该目录。',
            }),
    }
}

export interface CodexBridgeConnectResult {
    client: CodexAppServerClient
    mode: 'shared-daemon' | 'standalone-app-server'
    bridgeChannel: 'desktop-bridge' | 'cli-headless'
    bridgeTarget?: string
    fallbackUsed: boolean
    probe: CodexDaemonVersionProbe
    workspaceCheck?: CodexWorkspaceRegistrationCheck
}

/**
 * Codex Desktop shared `app-server daemon` bridge (v0.12.0 Stage 2).
 * Plugs into `ConnectorRegistry` slot #1 (`shared-daemon`) and eliminates
 * `thread-writer-locks` conflicts when Codex Desktop is running.
 */
export class CodexDaemonBridge {
    readonly antiEcho = new ConnectorAntiEchoCache()
    private readonly probeFn: (timeoutMs: number) => Promise<CodexDaemonVersionProbe>
    private readonly createClient: (opts: {
        cwd?: string
        transportMode: 'standalone' | 'daemon-proxy'
        originator: string
        codexCommand?: string
    }) => CodexAppServerClient

    constructor(options: {
        command?: string
        execFn?: ExecDaemonVersionFn
        createClient?: (opts: {
            cwd?: string
            transportMode: 'standalone' | 'daemon-proxy'
            originator: string
            codexCommand?: string
        }) => CodexAppServerClient
    } = {}) {
        this.probeFn = (timeoutMs) => probeCodexDaemonVersion({
            command: options.command,
            timeoutMs,
            execFn: options.execFn,
        })
        this.createClient = options.createClient ?? ((opts) => new CodexAppServerClient(opts))
    }

    /** Expose slot #1 for ConnectorRegistry (`shared-daemon`, priority 1). */
    createTransportSlot(): ConnectorTransportSlot {
        return {
            kind: 'shared-daemon',
            priority: 1,
            probe: async (timeoutMs: number): Promise<TransportProbeResult> => {
                const probe = await this.probeFn(timeoutMs)
                return {
                    available: probe.running && probe.versionMatched,
                    installed: Boolean(probe.command),
                    loggedIn: probe.running,
                    desktopRunning: probe.running,
                    latencyMs: probe.latencyMs,
                    target: 'codex-daemon',
                    reason: probe.reason,
                }
            },
        }
    }

    /**
     * Attach to running Codex Desktop shared daemon via `codex app-server proxy` when
     * healthy & version-matched; smoothly fall back to standalone `app-server` otherwise.
     */
    async connectWithFallback(options: {
        cwd?: string
        codexHome?: string
        timeoutMs?: number
    } = {}): Promise<CodexBridgeConnectResult> {
        const probe = await this.probeFn(options.timeoutMs ?? DEFAULT_CODEX_DAEMON_PROBE_TIMEOUT_MS)
        const workspaceCheck = options.cwd
            ? checkCodexWorkspaceRegistered(options.cwd, { codexHome: options.codexHome })
            : undefined

        if (probe.running && probe.versionMatched) {
            const proxyClient = this.createClient({
                cwd: options.cwd,
                transportMode: 'daemon-proxy',
                originator: ANYHARNESS_CODEX_ORIGINATOR,
                codexCommand: probe.command,
            })
            try {
                await proxyClient.connect()
                return {
                    client: proxyClient,
                    mode: 'shared-daemon',
                    bridgeChannel: 'desktop-bridge',
                    bridgeTarget: 'codex-daemon',
                    fallbackUsed: false,
                    probe,
                    workspaceCheck,
                }
            } catch {
                await proxyClient.disconnect().catch(() => {})
                // Fall through cleanly to standalone app-server
            }
        }

        const standaloneClient = this.createClient({
            cwd: options.cwd,
            transportMode: 'standalone',
            originator: ANYHARNESS_CODEX_ORIGINATOR,
            codexCommand: probe.command,
        })
        await standaloneClient.connect()
        return {
            client: standaloneClient,
            mode: 'standalone-app-server',
            bridgeChannel: 'cli-headless',
            fallbackUsed: true,
            probe,
            workspaceCheck,
        }
    }
}

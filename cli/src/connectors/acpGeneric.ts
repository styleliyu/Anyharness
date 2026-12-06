import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
    BUILTIN_CONNECTOR_MANIFESTS,
    CustomAcpAgentConfigSchema,
    CustomAcpAgentsFileSchema,
    buildCustomAcpManifest,
    type AgentConnectorManifest,
    type ConnectorCapabilityFlags,
    type CustomAcpAgentConfig,
} from '@hapi/protocol'
import { AcpSdkBackend } from '@/agent/backends/acp/AcpSdkBackend'
import type {
    AgentConnector,
    ConnectorConfigPatch,
    ConnectorNativeUsageResult,
    ConnectorRealtimeEvent,
    TransportProbeResult,
} from './types'

const BUILTIN_IDS = new Set(BUILTIN_CONNECTOR_MANIFESTS.map(m => m.id))

export function getCustomAcpConfigPath(homeDir: string = homedir()): string {
    return join(homeDir, '.anyharness', 'custom-acp-agents.json')
}

export function loadCustomAcpAgents(configPath: string = getCustomAcpConfigPath()): CustomAcpAgentConfig[] {
    if (!existsSync(configPath)) return []
    try {
        const raw = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
        const parsed = CustomAcpAgentsFileSchema.safeParse(raw)
        if (!parsed.success) return []
        // Enforce RL-2: never allow custom ACP config to override builtin primary connectors (e.g. codex).
        return parsed.data.agents.filter(agent => !BUILTIN_IDS.has(agent.id))
    } catch {
        return []
    }
}

export function saveCustomAcpAgents(
    agents: readonly CustomAcpAgentConfig[],
    configPath: string = getCustomAcpConfigPath()
): CustomAcpAgentConfig[] {
    const validated: CustomAcpAgentConfig[] = []
    const seen = new Set<string>()
    for (const item of agents) {
        const parsed = CustomAcpAgentConfigSchema.parse(item)
        if (BUILTIN_IDS.has(parsed.id)) {
            throw new Error(`不允许覆盖内置主力连接器 "${parsed.id}"（RL-2：主力保持原生协议不降级为 ACP）`)
        }
        if (seen.has(parsed.id)) continue
        seen.add(parsed.id)
        validated.push(parsed)
    }

    const dir = dirname(configPath)
    mkdirSync(dir, { recursive: true })
    const tmpPath = `${configPath}.tmp-${process.pid}-${Date.now()}`
    const payload = JSON.stringify({ version: 1, agents: validated }, null, 2)
    writeFileSync(tmpPath, payload, 'utf8')
    renameSync(tmpPath, configPath)
    return validated
}

export function upsertCustomAcpAgent(
    agent: CustomAcpAgentConfig,
    configPath: string = getCustomAcpConfigPath()
): CustomAcpAgentConfig[] {
    const parsed = CustomAcpAgentConfigSchema.parse(agent)
    if (BUILTIN_IDS.has(parsed.id)) {
        throw new Error(`不允许覆盖内置主力连接器 "${parsed.id}"（RL-2：主力保持原生协议不降级为 ACP）`)
    }
    const existing = loadCustomAcpAgents(configPath).filter(item => item.id !== parsed.id)
    return saveCustomAcpAgents([...existing, parsed], configPath)
}

export function removeCustomAcpAgent(
    id: string,
    configPath: string = getCustomAcpConfigPath()
): CustomAcpAgentConfig[] {
    const existing = loadCustomAcpAgents(configPath).filter(item => item.id !== id)
    return saveCustomAcpAgents(existing, configPath)
}

/**
 * Pitfall #6 mitigation (1): ACP adapters often omit token usage completely.
 * Never fabricate `0` tokens when usage is missing; mark status as `unavailable`.
 */
export function normalizeAcpUsageReport(rawUsage: {
    inputTokens?: number | null
    outputTokens?: number | null
    cacheReadTokens?: number | null
    cacheCreationTokens?: number | null
    contextWindowTokens?: number | null
} | null | undefined): ConnectorNativeUsageResult {
    if (!rawUsage) {
        return { status: 'unavailable', reason: 'ACP adapter did not report token usage' }
    }
    const input = typeof rawUsage.inputTokens === 'number' && Number.isFinite(rawUsage.inputTokens) ? rawUsage.inputTokens : null
    const output = typeof rawUsage.outputTokens === 'number' && Number.isFinite(rawUsage.outputTokens) ? rawUsage.outputTokens : null
    if (input === null && output === null) {
        return { status: 'unavailable', reason: 'ACP adapter reported empty token fields' }
    }
    return {
        status: 'available',
        inputTokens: Math.max(0, input ?? 0),
        outputTokens: Math.max(0, output ?? 0),
        cacheReadTokens: typeof rawUsage.cacheReadTokens === 'number' ? Math.max(0, rawUsage.cacheReadTokens) : 0,
        cacheCreationTokens: typeof rawUsage.cacheCreationTokens === 'number' ? Math.max(0, rawUsage.cacheCreationTokens) : 0,
        contextWindowTokens: typeof rawUsage.contextWindowTokens === 'number' ? rawUsage.contextWindowTokens : null,
    }
}

const RATE_LIMIT_PATTERNS = [
    /\b429\b/i,
    /rate[\s_-]*limit/i,
    /too\s+many\s+requests/i,
    /quota\s+exceeded/i,
    /usage\s+limit/i,
    /5\s*h(?:our)?s?\s*(?:limit|window|cap)/i,
    /频率受限|配额已用尽|达到限额/,
]

/**
 * Pitfall #6 mitigation (2): Many ACP adapters collapse HTTP 429 / quota errors into
 * generic JSON-RPC `-32603` Internal Error. Match rate-limit copy to emit a structured
 * `rate_limit_hit` event so mobile can display the 5h continue-resume micro-capsule.
 */
export function detectAcpRateLimitFromError(
    sessionId: string,
    error: { code?: number | string; message?: string } | Error | string,
    now: number = Date.now()
): Extract<ConnectorRealtimeEvent, { type: 'rate_limit_hit' }> | null {
    const code = typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: number | string }).code
        : undefined
    const message = typeof error === 'string'
        ? error
        : error instanceof Error
            ? error.message
            : typeof error?.message === 'string'
                ? error.message
                : ''

    if (!message) return null
    const isRateLimited = RATE_LIMIT_PATTERNS.some(pattern => pattern.test(message))
    if (!isRateLimited) return null

    // Only accept generic -32603 or HTTP 429 or untyped error when message matches rate limit copy
    const retryMatch = message.match(/retry[\s_-]*after[:\s]+(\d+)\s*(s|sec|seconds|m|min|minutes)?/i)
    let retryAfterSeconds: number | undefined
    if (retryMatch) {
        const value = Number.parseInt(retryMatch[1]!, 10)
        if (Number.isFinite(value) && value > 0) {
            const unit = (retryMatch[2] || 's').toLowerCase()
            retryAfterSeconds = unit.startsWith('m') ? value * 60 : value
        }
    }
    const windowHint = /5\s*h/i.test(message) ? '5h' : undefined

    return {
        type: 'rate_limit_hit',
        sessionId,
        code: code ?? -32603,
        message,
        retryAfterSeconds,
        windowHint,
        timestamp: now,
    }
}

/**
 * Pitfall #6 mitigation (3): ACP `session/load` frequently omits the active model/mode.
 * Merge observed values with the host's last recorded configuration so UI controls stay coherent.
 */
export function resolveAcpSessionConfigFallback(
    observedFromLoad: ConnectorConfigPatch | null | undefined,
    hostRecorded: ConnectorConfigPatch | null | undefined
): ConnectorConfigPatch {
    return {
        model: observedFromLoad?.model ?? hostRecorded?.model ?? null,
        effort: observedFromLoad?.effort ?? hostRecorded?.effort ?? null,
        permissionMode: observedFromLoad?.permissionMode ?? hostRecorded?.permissionMode ?? null,
        executionMode: observedFromLoad?.executionMode ?? hostRecorded?.executionMode ?? null,
        sandbox: observedFromLoad?.sandbox ?? hostRecorded?.sandbox ?? null,
    }
}

export interface AcpGenericConnectorOptions {
    config: CustomAcpAgentConfig
    probeCommand?: (command: string, timeoutMs: number) => Promise<boolean>
}

/**
 * Generic configurable ACP connector for 4th..Nth CLI vendors (FR-0.3).
 * Reuses existing `AcpSdkBackend` (`@agentclientprotocol/sdk`) without reinventing a private protocol.
 */
export class AcpGenericConnector implements AgentConnector {
    readonly manifest: AgentConnectorManifest
    readonly transports
    private readonly config: CustomAcpAgentConfig
    private readonly lastKnownConfig = new Map<string, ConnectorConfigPatch>()

    constructor(options: AcpGenericConnectorOptions) {
        this.config = CustomAcpAgentConfigSchema.parse(options.config)
        if (BUILTIN_IDS.has(this.config.id)) {
            throw new Error(`Custom ACP agent id "${this.config.id}" conflicts with builtin connector`)
        }
        this.manifest = buildCustomAcpManifest(this.config)
        const probeFn = options.probeCommand ?? defaultCommandExistsProbe
        this.transports = [
            {
                kind: 'acp-stdio' as const,
                priority: 2,
                probe: async (timeoutMs: number): Promise<TransportProbeResult> => {
                    const start = Date.now()
                    const exists = await probeFn(this.config.command, timeoutMs)
                    return {
                        available: exists,
                        installed: exists,
                        loggedIn: exists,
                        desktopRunning: false,
                        latencyMs: Date.now() - start,
                        reason: exists ? undefined : `未找到命令 ${this.config.command}`,
                    }
                },
            },
        ]
    }

    getCapabilities(): ConnectorCapabilityFlags {
        return this.manifest.capabilities
    }

    /** Create an AcpSdkBackend instance wired to this custom ACP agent's command/args/env. */
    createBackend(cwd: string): AcpSdkBackend {
        return new AcpSdkBackend({
            command: this.config.command,
            args: this.config.args,
            env: this.config.env,
            spawnCwd: cwd,
            acpModelSwitchViaConfigOption: true,
        })
    }

    recordHostConfig(sessionId: string, patch: ConnectorConfigPatch): void {
        const prev = this.lastKnownConfig.get(sessionId) ?? {}
        this.lastKnownConfig.set(sessionId, { ...prev, ...patch })
    }

    resolveLoadedSessionConfig(
        sessionId: string,
        observed?: ConnectorConfigPatch | null
    ): ConnectorConfigPatch {
        const resolved = resolveAcpSessionConfigFallback(observed, this.lastKnownConfig.get(sessionId))
        this.lastKnownConfig.set(sessionId, resolved)
        return resolved
    }

    async readNativeUsage(): Promise<ConnectorNativeUsageResult> {
        return normalizeAcpUsageReport(null)
    }
}

async function defaultCommandExistsProbe(command: string): Promise<boolean> {
    if (!command.trim()) return false
    if (existsSync(command)) return true
    const pathEnv = process.env.PATH ?? ''
    const sep = process.platform === 'win32' ? ';' : ':'
    const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
    for (const dir of pathEnv.split(sep).filter(Boolean)) {
        for (const ext of exts) {
            if (existsSync(join(dir, `${command}${ext}`))) return true
        }
    }
    return false
}

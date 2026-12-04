import { spawn } from 'node:child_process'
import {
    AGY_EFFORT_LEVELS,
    AGY_EXECUTION_MODES,
    AGY_EXECUTION_MODE_LABELS,
    CODEX_COLLABORATION_MODES,
    CODEX_COLLABORATION_MODE_LABELS,
    getAgyModelChoices,
    getPermissionModeOptionsForFlavor,
    isSteeringSupportedForFlavor,
    type CapabilityAuthStatus,
    type CapabilityMcpServer,
    type CapabilityModelOption,
    type CapabilityPlugin,
    type CodexDeviceAuthResponse,
    type SessionCapabilitiesCatalog,
    type SessionCapabilitiesResponse
} from '@hapi/protocol'
import { getAgentLaunchCommand } from '@/agent/agentLaunchCommand'
import { listAgyModels } from './agyModels'
import { listCodexModels } from './codexModels'
import { listDshModelsForMachine } from './dshModels'

const CLI_PROBE_TIMEOUT_MS = 5_000
const EXTENSIONS_CACHE_TTL_MS = 2 * 60_000
const DEVICE_AUTH_TIMEOUT_MS = 12_000

/** Shared TTL cache helper eliminating duplicated per-flavor probe cache templates. */
export function createTtlCache<T>(ttlMs: number) {
    let entry: { value: T; fetchedAt: number } | null = null
    let inflight: Promise<T> | null = null

    return {
        async get(loader: () => Promise<T>, options?: { refresh?: boolean }): Promise<T> {
            const now = Date.now()
            if (!options?.refresh && entry && now - entry.fetchedAt >= 0 && now - entry.fetchedAt < ttlMs) {
                return entry.value
            }
            if (inflight && !options?.refresh) {
                return await inflight
            }
            const pending = loader().then((value) => {
                entry = { value, fetchedAt: Date.now() }
                return value
            }).finally(() => {
                if (inflight === pending) inflight = null
            })
            inflight = pending
            return await pending
        },
        reset(): void {
            entry = null
            inflight = null
        }
    }
}

function buildCleanAgyEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, GEMINI_FORCE_FILE_STORAGE: 'true' }
    for (const key of Object.keys(env)) {
        if (key.startsWith('SSH_')) delete env[key]
    }
    return env
}

function runReadOnlyCliCommand(
    command: string,
    args: string[],
    options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv }
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string }> {
    const timeoutMs = options?.timeoutMs ?? CLI_PROBE_TIMEOUT_MS
    return new Promise((resolve) => {
        let stdout = ''
        let stderr = ''
        let settled = false
        let child: ReturnType<typeof spawn>
        try {
            child = spawn(command, args, {
                stdio: ['ignore', 'pipe', 'pipe'],
                env: options?.env ?? process.env,
                windowsHide: process.platform === 'win32'
            })
        } catch (error) {
            resolve({ ok: false, code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
            return
        }

        const timer = setTimeout(() => {
            if (settled) return
            settled = true
            try { child.kill('SIGTERM') } catch { /* ignore */ }
            resolve({ ok: false, code: null, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs}ms`.trim() })
        }, timeoutMs)

        child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
        child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
        child.on('error', (err) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve({ ok: false, code: null, stdout, stderr: err.message })
        })
        child.on('exit', (code) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve({ ok: code === 0, code, stdout, stderr })
        })
    })
}

export function parseAgyMcpListOutput(output: string): CapabilityMcpServer[] {
    const clean = output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '\n')
    const servers: CapabilityMcpServer[] = []
    for (const rawLine of clean.split('\n')) {
        const line = rawLine.trim()
        if (!line || /^NAME\s+TYPE\s+STATUS/i.test(line) || /^[-=]+$/.test(line)) continue
        const match = /^([A-Za-z0-9._:/-]+)\s+(stdio|http|sse|streamable-http|remote)\s+(enabled|disabled|connected|disconnected|error)/i.exec(line)
        if (!match) continue
        servers.push({
            name: match[1]!,
            type: match[2]!.toLowerCase(),
            status: match[3]!.toLowerCase()
        })
    }
    return servers
}

export function parseAgyPluginListOutput(output: string): CapabilityPlugin[] {
    const clean = output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '\n')
    const plugins: CapabilityPlugin[] = []
    let current: CapabilityPlugin | null = null
    for (const rawLine of clean.split('\n')) {
        const line = rawLine.trim()
        if (!line || /^Installed plugins:/i.test(line)) continue
        const itemMatch = /^-\s+([A-Za-z0-9._:/-]+)\s*\(([^)]+)\)/.exec(line)
        if (itemMatch) {
            const parts = itemMatch[2]!.split(',').map((s) => s.trim()).filter(Boolean)
            const status = parts[0]?.toLowerCase() || 'enabled'
            const version = parts[1]
            current = { name: itemMatch[1]!, status, ...(version ? { version } : {}) }
            plugins.push(current)
            continue
        }
        if (current) {
            const sourceMatch = /^Source:\s*(.+)$/i.exec(line)
            if (sourceMatch) {
                current.source = sourceMatch[1]!.trim()
                continue
            }
            const compMatch = /^Components:\s*(.+)$/i.exec(line)
            if (compMatch) {
                current.components = compMatch[1]!.trim()
            }
        }
    }
    return plugins
}

export function parseCodexLoginStatusOutput(output: string, exitCode: number | null): CapabilityAuthStatus {
    const clean = output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()
    const loggedIn = exitCode === 0 && /logged in/i.test(clean) && !/not logged in/i.test(clean)
    return {
        ok: loggedIn,
        provider: 'OpenAI / Codex',
        hint: loggedIn
            ? clean.split('\n')[0]?.trim()
            : (clean.split('\n')[0]?.trim() || 'Codex 未登录，可通过设备码或电脑终端执行 codex login 登录'),
        supportsDeviceAuth: true
    }
}

export function parseCodexDeviceAuthOutput(output: string): { verificationUrl?: string; userCode?: string } {
    const clean = output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    const urlMatch = /(https:\/\/[^\s"'<>]+)/i.exec(clean)
    const codeMatch = /\b([A-Z0-9]{4,6}-[A-Z0-9]{4,6})\b/.exec(clean)
        ?? /(?:code|enter)[:\s]+([A-Z0-9-]{6,16})/i.exec(clean)
    return {
        verificationUrl: urlMatch?.[1],
        userCode: codeMatch?.[1]
    }
}

const agyExtensionsCache = createTtlCache<{ mcpServers: CapabilityMcpServer[]; plugins: CapabilityPlugin[] }>(EXTENSIONS_CACHE_TTL_MS)
const codexAuthCache = createTtlCache<CapabilityAuthStatus>(EXTENSIONS_CACHE_TTL_MS)
const codexMcpCache = createTtlCache<CapabilityMcpServer[]>(EXTENSIONS_CACHE_TTL_MS)

export function parseCodexMcpListOutput(output: string): CapabilityMcpServer[] {
    const clean = output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '\n')
    const servers: CapabilityMcpServer[] = []
    for (const rawLine of clean.split('\n')) {
        const line = rawLine.trim()
        if (!line || /^name\s+/i.test(line) || /^no\s+mcp/i.test(line) || /^[-=]+$/.test(line)) continue
        const cols = line.split(/\s{2,}|\t+/)
        const name = cols[0]?.trim()
        if (!name || !/^[A-Za-z0-9._:/-]+$/.test(name)) continue
        const status = cols.find((c) => /^(enabled|disabled|configured|active|inactive)$/i.test(c.trim()))?.trim().toLowerCase() ?? 'configured'
        servers.push({ name, status })
    }
    return servers
}

async function probeCodexMcpServers(options?: { refresh?: boolean }): Promise<CapabilityMcpServer[]> {
    return codexMcpCache.get(async () => {
        const codexCmd = getAgentLaunchCommand('codex')
        const res = await runReadOnlyCliCommand(codexCmd, ['mcp', 'list'])
        if (!res.ok) return []
        return parseCodexMcpListOutput(res.stdout)
    }, options)
}

async function probeAgyExtensions(options?: { refresh?: boolean }) {
    return agyExtensionsCache.get(async () => {
        const agyCmd = getAgentLaunchCommand('agy')
        const env = buildCleanAgyEnv()
        const [mcpRes, pluginRes] = await Promise.all([
            runReadOnlyCliCommand(agyCmd, ['mcp', 'list'], { env }),
            runReadOnlyCliCommand(agyCmd, ['plugin', 'list'], { env })
        ])
        return {
            mcpServers: parseAgyMcpListOutput(mcpRes.stdout + '\n' + mcpRes.stderr),
            plugins: parseAgyPluginListOutput(pluginRes.stdout + '\n' + pluginRes.stderr)
        }
    }, options)
}

async function probeCodexAuthStatus(options?: { refresh?: boolean }): Promise<CapabilityAuthStatus> {
    return codexAuthCache.get(async () => {
        const codexCmd = getAgentLaunchCommand('codex')
        const res = await runReadOnlyCliCommand(codexCmd, ['login', 'status'])
        return parseCodexLoginStatusOutput(`${res.stdout}\n${res.stderr}`, res.code)
    }, options)
}

/**
 * Controlled `codex login --device-auth` helper (RL-2 compliant: never reads or
 * writes raw credential files; only captures the one-time verification URL and
 * user code emitted by Codex CLI to stdout/stderr).
 */
export async function startCodexDeviceAuth(): Promise<CodexDeviceAuthResponse> {
    const codexCmd = getAgentLaunchCommand('codex')
    return new Promise((resolve) => {
        let combined = ''
        let settled = false
        let child: ReturnType<typeof spawn>
        try {
            child = spawn(codexCmd, ['login', '--device-auth'], {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: process.platform === 'win32'
            })
        } catch (error) {
            resolve({ success: false, error: error instanceof Error ? error.message : String(error) })
            return
        }

        const finish = (response: CodexDeviceAuthResponse) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve(response)
        }

        const inspect = () => {
            const parsed = parseCodexDeviceAuthOutput(combined)
            if (parsed.verificationUrl && parsed.userCode) {
                // Keep child detached/running in background briefly or let user complete login
                child.unref?.()
                finish({
                    success: true,
                    verificationUrl: parsed.verificationUrl,
                    userCode: parsed.userCode,
                    message: '请在浏览器打开验证链接并输入一次性设备码完成 Codex 登录'
                })
            }
        }

        const timer = setTimeout(() => {
            const parsed = parseCodexDeviceAuthOutput(combined)
            if (parsed.verificationUrl || parsed.userCode) {
                finish({
                    success: true,
                    verificationUrl: parsed.verificationUrl,
                    userCode: parsed.userCode,
                    message: '请在浏览器完成 Codex 设备登录'
                })
                return
            }
            try { child.kill('SIGTERM') } catch { /* ignore */ }
            finish({
                success: false,
                error: combined.trim().slice(0, 240) || '等待 Codex 设备码超时，请在电脑终端执行 codex login --device-auth'
            })
        }, DEVICE_AUTH_TIMEOUT_MS)

        child.stdout?.on('data', (chunk: Buffer) => {
            combined += chunk.toString()
            inspect()
        })
        child.stderr?.on('data', (chunk: Buffer) => {
            combined += chunk.toString()
            inspect()
        })
        child.on('error', (err) => {
            finish({ success: false, error: err.message })
        })
        child.on('exit', (code) => {
            const parsed = parseCodexDeviceAuthOutput(combined)
            if (parsed.verificationUrl || parsed.userCode) {
                finish({
                    success: true,
                    verificationUrl: parsed.verificationUrl,
                    userCode: parsed.userCode
                })
                return
            }
            if (code === 0 && /logged in/i.test(combined)) {
                finish({ success: true, message: 'Codex 已处于登录状态' })
                return
            }
            finish({
                success: false,
                error: combined.trim().slice(0, 240) || `codex login --device-auth exited with code ${code ?? 'unknown'}`
            })
        })
    })
}

export async function getAgyCapabilities(options?: {
    refresh?: boolean
    currentModel?: string | null
    currentEffort?: string | null
    currentExecutionMode?: string | null
    sandboxEnabled?: boolean
}): Promise<SessionCapabilitiesResponse> {
    const [modelsRes, extensions] = await Promise.all([
        listAgyModels({ refresh: options?.refresh }),
        probeAgyExtensions({ refresh: options?.refresh })
    ])
    const choices = getAgyModelChoices(modelsRes.availableModels ?? [])
    const models: CapabilityModelOption[] = choices.map((choice) => ({
        id: choice.modelId,
        label: choice.name,
        ...(choice.supportedEfforts.length > 0 ? { effortLevels: [...choice.supportedEfforts] } : {})
    }))

    const authOk = modelsRes.success && !modelsRes.error
    const catalog: SessionCapabilitiesCatalog = {
        flavor: 'agy',
        models,
        effortLevels: [...AGY_EFFORT_LEVELS],
        executionModes: AGY_EXECUTION_MODES.map((id) => ({ id, label: AGY_EXECUTION_MODE_LABELS[id] })),
        permissionModes: getPermissionModeOptionsForFlavor('agy'),
        sandboxSupported: true,
        supportsSteer: isSteeringSupportedForFlavor('agy'),
        supportsFileMentions: true,
        extensions: {
            mcpServers: extensions.mcpServers,
            plugins: extensions.plugins,
            authStatus: {
                ok: authOk,
                provider: 'Google (Antigravity)',
                ...(modelsRes.error ? { hint: '认证已失效，请在电脑终端运行 agy 重新登录 Google 账号' } : { hint: '已通过本机 Antigravity 认证' }),
                supportsDeviceAuth: false
            }
        },
        currentModel: options?.currentModel ?? null,
        currentEffort: options?.currentEffort ?? null,
        currentExecutionMode: options?.currentExecutionMode ?? 'accept-edits',
        sandboxEnabled: options?.sandboxEnabled ?? false,
        fetchedAt: Date.now()
    }
    return {
        success: true,
        capabilities: catalog,
        ...(modelsRes.error ? { error: modelsRes.error } : {})
    }
}

export async function getCodexCapabilities(options?: {
    refresh?: boolean
    liveModels?: Array<{ id: string; displayName: string; isDefault?: boolean; supportedReasoningEfforts?: string[] }>
    currentModel?: string | null
    currentEffort?: string | null
    currentExecutionMode?: string | null
}): Promise<SessionCapabilitiesResponse> {
    let codexError: string | undefined
    const [rawModels, authStatus, mcpServers] = await Promise.all([
        options?.liveModels
            ? Promise.resolve(options.liveModels)
            : listCodexModels(false).catch((error) => {
                codexError = error instanceof Error ? error.message : String(error)
                return []
            }),
        probeCodexAuthStatus({ refresh: options?.refresh }),
        probeCodexMcpServers({ refresh: options?.refresh })
    ])

    const models: CapabilityModelOption[] = rawModels.map((m) => ({
        id: m.id,
        label: m.displayName || m.id,
        isDefault: Boolean(m.isDefault),
        ...(m.supportedReasoningEfforts && m.supportedReasoningEfforts.length > 0
            ? { effortLevels: [...m.supportedReasoningEfforts] }
            : {})
    }))

    const effortSet = new Set<string>()
    for (const m of models) {
        for (const level of m.effortLevels ?? []) effortSet.add(level)
    }

    const catalog: SessionCapabilitiesCatalog = {
        flavor: 'codex',
        models,
        effortLevels: [...effortSet],
        executionModes: CODEX_COLLABORATION_MODES.map((id) => ({ id, label: CODEX_COLLABORATION_MODE_LABELS[id] })),
        permissionModes: getPermissionModeOptionsForFlavor('codex'),
        sandboxSupported: false,
        supportsSteer: isSteeringSupportedForFlavor('codex'),
        supportsFileMentions: true,
        extensions: {
            mcpServers,
            plugins: [],
            authStatus
        },
        currentModel: options?.currentModel ?? null,
        currentEffort: options?.currentEffort ?? null,
        currentExecutionMode: options?.currentExecutionMode ?? 'default',
        sandboxEnabled: false,
        fetchedAt: Date.now()
    }
    return {
        success: true,
        capabilities: catalog,
        ...(codexError ? { error: codexError } : {})
    }
}

export async function getDshCapabilities(options?: {
    availableModels?: Array<{ modelId: string; name?: string }>
    currentModelId?: string | null
    currentEffort?: string | null
    effortOptions?: Array<{ value: string; name?: string }>
    configOptions?: Array<{ id: string; category?: string; currentValue?: string; options: Array<{ value: string; name?: string }> }>
}): Promise<SessionCapabilitiesResponse> {
    let availableModels = options?.availableModels
    let currentModelId = options?.currentModelId ?? null
    let effortOptions = options?.effortOptions ?? []
    let currentEffort = options?.currentEffort ?? null
    let error: string | undefined

    if (!availableModels) {
        const res = await listDshModelsForMachine()
        if (res.success && res.availableModels) {
            availableModels = res.availableModels
            currentModelId = res.currentModelId ?? null
            effortOptions = res.effortOptions ?? []
            currentEffort = res.currentEffort ?? null
        } else {
            error = res.error
        }
    }

    const models: CapabilityModelOption[] = (availableModels ?? []).map((m) => ({
        id: m.modelId,
        label: m.name || m.modelId,
        isDefault: m.modelId === currentModelId
    }))

    const modeOption = options?.configOptions?.find((opt) => opt.category === 'mode' || opt.id === 'mode')
    const executionModes = modeOption
        ? modeOption.options.map((opt) => ({ id: opt.value, label: opt.name || opt.value }))
        : []

    const catalog: SessionCapabilitiesCatalog = {
        flavor: 'dsh',
        models,
        effortLevels: effortOptions.map((opt) => opt.value).filter((v) => v.length > 0),
        executionModes,
        permissionModes: getPermissionModeOptionsForFlavor('dsh'),
        sandboxSupported: false,
        supportsSteer: isSteeringSupportedForFlavor('dsh'),
        supportsFileMentions: true,
        currentModel: currentModelId,
        currentEffort,
        currentExecutionMode: modeOption?.currentValue ?? null,
        sandboxEnabled: false,
        fetchedAt: Date.now()
    }

    return {
        success: !error || models.length > 0,
        capabilities: catalog,
        ...(error ? { error } : {})
    }
}

export async function getMachineAgentCapabilities(flavor: string, options?: { refresh?: boolean }): Promise<SessionCapabilitiesResponse> {
    if (flavor === 'agy') {
        return await getAgyCapabilities({ refresh: options?.refresh })
    }
    if (flavor === 'codex') {
        return await getCodexCapabilities({ refresh: options?.refresh })
    }
    if (flavor === 'dsh') {
        return await getDshCapabilities()
    }
    return {
        success: true,
        capabilities: {
            flavor,
            models: [],
            effortLevels: [],
            executionModes: [],
            permissionModes: getPermissionModeOptionsForFlavor(flavor),
            sandboxSupported: false,
            supportsSteer: isSteeringSupportedForFlavor(flavor),
            supportsFileMentions: true,
            fetchedAt: Date.now()
        }
    }
}

export function _resetAgentCapabilitiesCachesForTests(): void {
    agyExtensionsCache.reset()
    codexAuthCache.reset()
    codexMcpCache.reset()
}

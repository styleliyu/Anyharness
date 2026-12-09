import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { QuotaWindowSnapshot, UsageSummaryBucket, UsageSummaryResponse } from '@hapi/protocol/apiTypes'
import { readCustomAcpAgentsFromDisk } from '../web/routes/connectors'

export type NativeUsageRange = 'today' | '7d' | '30d' | 'all'

export interface DshBillingSnapshot {
    lastBalance: number | null
    todayUsage: number | null
    recent7dUsage?: number | null
    totalInputTokens: number
    totalOutputTokens: number
    currency: 'CNY'
    updatedAt: number | null
}

export interface NativeUsageSummaryResponse extends UsageSummaryResponse {
    sourceMode: 'native'
    dshBilling?: DshBillingSnapshot | null
    contextWindowByAgent?: Record<string, number>
    quotaWindows?: QuotaWindowSnapshot[]
}

export interface NativeUsageRecord {
    sessionKey?: string
    timestamp: number
    agent: 'codex' | 'agy' | 'dsh'
    model: string | null
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheCreationTokens: number
    contextWindowTokens?: number | null
}

export interface NativeUsageScanOptions {
    codexHome?: string
    agyHomes?: readonly string[]
    dshHomes?: readonly string[]
    customAcpConfigPath?: string
}

interface CachedQuotaSnapshot {
    timestamp: number
    windows: QuotaWindowSnapshot[]
}

interface CachedFileUsage {
    mtimeMs: number
    records: NativeUsageRecord[]
    latestContextWindow: number | null
    latestQuota?: CachedQuotaSnapshot | null
}

const fileUsageCache = new Map<string, CachedFileUsage>()
const MAX_FILE_USAGE_CACHE_ENTRIES = 512
const liveStreamingUsage: NativeUsageRecord[] = []
const MAX_LIVE_STREAMING_USAGE = 2000

function setFileUsageCacheEntry(file: string, entry: CachedFileUsage): void {
    if (fileUsageCache.has(file)) {
        fileUsageCache.delete(file)
    }
    fileUsageCache.set(file, entry)
    while (fileUsageCache.size > MAX_FILE_USAGE_CACHE_ENTRIES) {
        const oldest = fileUsageCache.keys().next().value
        if (oldest === undefined) break
        fileUsageCache.delete(oldest)
    }
}

export function clearNativeUsageCache(): void {
    fileUsageCache.clear()
    liveStreamingUsage.length = 0
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function asNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asNonNegInt(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function firstInt(rec: Record<string, unknown>, ...keys: string[]): number {
    for (const key of keys) {
        const v = rec[key]
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v)
    }
    return 0
}

function parseTimestamp(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        const ms = value < 1_000_000_000_000 ? value * 1000 : value
        return Math.round(ms)
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value.trim())
        if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed)
    }
    return Math.round(fallback)
}

function normalizeRange(raw?: string | null): NativeUsageRange {
    if (raw === 'today' || raw === '7d' || raw === '30d' || raw === 'all') return raw
    return '7d'
}

function formatDayKey(timestamp: number, timeZone: string): string {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(new Date(timestamp))
        const y = parts.find(p => p.type === 'year')?.value ?? '1970'
        const m = parts.find(p => p.type === 'month')?.value ?? '01'
        const d = parts.find(p => p.type === 'day')?.value ?? '01'
        return `${y}-${m}-${d}`
    } catch {
        return new Date(timestamp).toISOString().slice(0, 10)
    }
}

function rangeCutoffMs(range: NativeUsageRange, now: number, timeZone: string): number {
    if (range === 'all') return 0
    if (range === 'today') {
        // Approximate start of today in requested timezone using 24h window matched by day key
        const todayKey = formatDayKey(now, timeZone)
        let cursor = now
        for (let h = 0; h < 26; h += 1) {
            const candidate = now - h * 3_600_000
            if (formatDayKey(candidate, timeZone) !== todayKey) {
                return candidate + 3_600_000
            }
            cursor = candidate
        }
        return cursor
    }
    const days = range === '30d' ? 30 : 7
    return now - days * 86_400_000
}

/**
 * Record live streaming usage events (primarily DSH ACP `usage` updates and
 * live AGY/Codex turns before disk flush) into bounded in-memory telemetry.
 */
export function recordLiveUsageEvent(
    flavor: string | null | undefined,
    content: unknown,
    now: number = Date.now()
): void {
    if (flavor !== 'dsh' && flavor !== 'agy' && flavor !== 'codex') return
    const envelope = asRecord(content)
    if (envelope?.role !== 'agent') return
    const payload = asRecord(envelope.content)
    const data = asRecord(payload?.data)
    if (!data) return
    if (data.type !== 'usage' && data.type !== 'token_count') return
    const info = asRecord(data.info) ?? data
    const last = asRecord(info.last)
        ?? asRecord(info.last_token_usage)
        ?? asRecord(info.lastTokenUsage)
        ?? asRecord(info.total)
        ?? asRecord(info.total_token_usage)
        ?? info
    const inputTokens = firstInt(last, 'inputTokens', 'input_tokens')
    const outputTokens = firstInt(last, 'outputTokens', 'output_tokens')
    const cacheReadTokens = firstInt(last, 'cachedInputTokens', 'cached_input_tokens', 'cacheReadTokens', 'cache_read_input_tokens')
    const cacheCreationTokens = firstInt(last, 'cacheWriteInputTokens', 'cache_write_input_tokens', 'cacheCreationTokens', 'cache_creation_input_tokens')
    if (inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens <= 0) return

    const contextWindowTokens = asNumber(
        info.modelContextWindow
        ?? info.model_context_window
        ?? info.contextWindowTokens
        ?? info.context_window
        ?? data.contextWindowTokens
    )
    const model = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : null
    liveStreamingUsage.push({
        timestamp: now,
        agent: flavor,
        model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheCreationTokens,
        contextWindowTokens: contextWindowTokens && contextWindowTokens > 0 ? Math.floor(contextWindowTokens) : null
    })
    if (liveStreamingUsage.length > MAX_LIVE_STREAMING_USAGE) {
        liveStreamingUsage.splice(0, liveStreamingUsage.length - MAX_LIVE_STREAMING_USAGE)
    }
}

async function collectFilesRecursive(root: string, predicate: (name: string) => boolean, maxDepth = 4, depth = 0): Promise<string[]> {
    if (depth > maxDepth || !existsSync(root)) return []
    const results: string[] = []
    try {
        const entries = await readdir(root, { withFileTypes: true })
        for (const entry of entries) {
            const full = join(root, entry.name)
            if (entry.isFile() && predicate(entry.name)) {
                results.push(full)
            } else if (entry.isDirectory()) {
                const nested = await collectFilesRecursive(full, predicate, maxDepth, depth + 1)
                for (const item of nested) results.push(item)
            }
        }
    } catch { /* ignore unreadable dirs */ }
    return results
}

function formatQuotaWindowLabel(windowMinutes: number, slot: 'primary' | 'secondary'): string {
    if (windowMinutes >= 10080 && windowMinutes % 1440 === 0) {
        const days = Math.round(windowMinutes / 1440)
        return days === 7 ? '本周额度' : `${days} 天额度`
    }
    if (windowMinutes >= 60 && windowMinutes % 60 === 0) {
        return `${Math.round(windowMinutes / 60)} 小时额度`
    }
    if (windowMinutes > 0) {
        return `${windowMinutes} 分钟额度`
    }
    return slot === 'primary' ? '5 小时额度' : '本周额度'
}

function parseCodexRateLimits(rawRateLimits: unknown, timestamp: number): CachedQuotaSnapshot | null {
    const rl = asRecord(rawRateLimits)
    if (!rl) return null
    const planType = typeof rl.plan_type === 'string' && rl.plan_type.trim() ? rl.plan_type.trim() : null
    const windows: QuotaWindowSnapshot[] = []
    for (const slot of ['primary', 'secondary'] as const) {
        const win = asRecord(rl[slot])
        if (!win) continue
        const usedPercent = asNumber(win.used_percent)
        const windowMinutes = asNumber(win.window_minutes)
        if (usedPercent === null || windowMinutes === null || windowMinutes <= 0) continue
        const resetsAtRaw = asNumber(win.resets_at)
        const resetsAt = resetsAtRaw && resetsAtRaw > 0 ? parseTimestamp(resetsAtRaw, 0) : null
        windows.push({
            agent: 'codex',
            label: formatQuotaWindowLabel(Math.round(windowMinutes), slot),
            usedPercent: Math.max(0, Math.min(100, usedPercent)),
            windowMinutes: Math.round(windowMinutes),
            resetsAt,
            planType,
        })
    }
    if (windows.length === 0) return null
    return { timestamp, windows }
}

async function extractCodexFileUsage(file: string): Promise<CachedFileUsage | null> {
    let mtimeMs = 0
    try { mtimeMs = (await stat(file)).mtimeMs } catch { return null }
    const cached = fileUsageCache.get(file)
    if (cached && cached.mtimeMs === mtimeMs) return cached

    let raw: string
    try { raw = await readFile(file, 'utf8') } catch { return null }

    const records: NativeUsageRecord[] = []
    let latestContextWindow: number | null = null
    let latestQuota: CachedQuotaSnapshot | null = null
    let activeModel: string | null = null
    let prevTotalInput = 0
    let prevTotalOutput = 0
    let prevTotalCacheRead = 0

    for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue
        if (!line.includes('token_count') && !line.includes('turn_context') && !line.includes('session_meta')) continue
        let obj: Record<string, unknown> | null = null
        try { obj = asRecord(JSON.parse(line)) } catch { continue }
        if (!obj) continue
        const payload = asRecord(obj.payload)
        if (!payload) continue

        if (obj.type === 'turn_context' || obj.type === 'session_meta') {
            if (typeof payload.model === 'string' && payload.model.trim()) {
                activeModel = payload.model.trim()
            }
            continue
        }

        if (obj.type === 'event_msg' && payload.type === 'token_count') {
            const eventTs = parseTimestamp(obj.timestamp, mtimeMs)
            const parsedQuota = parseCodexRateLimits(payload.rate_limits, eventTs)
            if (parsedQuota && (!latestQuota || parsedQuota.timestamp >= latestQuota.timestamp)) {
                latestQuota = parsedQuota
            }

            const info = asRecord(payload.info)
            if (!info) continue
            const ctxWin = asNumber(info.model_context_window)
            if (ctxWin && ctxWin > 0) latestContextWindow = Math.floor(ctxWin)

            const last = asRecord(info.last_token_usage)
            const total = asRecord(info.total_token_usage)
            let inputTokens = 0
            let outputTokens = 0
            let cacheReadTokens = 0

            if (total) {
                const tIn = firstInt(total, 'input_tokens')
                const tOut = firstInt(total, 'output_tokens')
                const tCache = firstInt(total, 'cached_input_tokens')
                inputTokens = Math.max(0, tIn - prevTotalInput)
                outputTokens = Math.max(0, tOut - prevTotalOutput)
                cacheReadTokens = Math.max(0, tCache - prevTotalCacheRead)
                prevTotalInput = Math.max(prevTotalInput, tIn)
                prevTotalOutput = Math.max(prevTotalOutput, tOut)
                prevTotalCacheRead = Math.max(prevTotalCacheRead, tCache)
            } else if (last) {
                inputTokens = firstInt(last, 'input_tokens')
                outputTokens = firstInt(last, 'output_tokens')
                cacheReadTokens = firstInt(last, 'cached_input_tokens')
            }

            if (inputTokens + outputTokens + cacheReadTokens > 0) {
                records.push({
                    sessionKey: file,
                    timestamp: eventTs,
                    agent: 'codex',
                    model: activeModel,
                    inputTokens,
                    outputTokens,
                    cacheReadTokens,
                    cacheCreationTokens: 0,
                    contextWindowTokens: latestContextWindow
                })
            }
        }
    }

    const entry: CachedFileUsage = { mtimeMs, records, latestContextWindow, latestQuota }
    setFileUsageCacheEntry(file, entry)
    return entry
}

async function extractAgyFileUsage(file: string): Promise<CachedFileUsage | null> {
    let mtimeMs = 0
    try { mtimeMs = (await stat(file)).mtimeMs } catch { return null }
    const cached = fileUsageCache.get(file)
    if (cached && cached.mtimeMs === mtimeMs) return cached

    let raw: string
    try { raw = await readFile(file, 'utf8') } catch { return null }

    const records: NativeUsageRecord[] = []
    let latestContextWindow: number | null = null

    for (const line of raw.split(/\r?\n/)) {
        if (!line.includes('PLANNER_RESPONSE')) continue
        let obj: Record<string, unknown> | null = null
        try { obj = asRecord(JSON.parse(line)) } catch { continue }
        if (!obj || obj.type !== 'PLANNER_RESPONSE') continue

        const usage = asRecord(obj.usage) ?? obj
        const uncachedInputTokens = firstInt(usage, 'input_tokens', 'inputTokens')
        const outputTokens = firstInt(usage, 'output_tokens', 'outputTokens')
        const cacheReadTokens = firstInt(usage, 'cache_read_tokens', 'cache_read_input_tokens', 'cacheReadTokens')
        const cacheCreationTokens = firstInt(usage, 'cache_creation_tokens', 'cache_creation_input_tokens', 'cacheCreationTokens')
        // AGY transcript input_tokens excludes cache_read_tokens & cache_creation_tokens;
        // normalize to inclusive inputTokens (matching Codex/DSH/Anthropic inclusive semantics) so
        // totalTokens & cacheHitRate (0..100%) are mathematically consistent across all agents.
        const inputTokens = uncachedInputTokens + cacheReadTokens + cacheCreationTokens
        const ctxWin = asNumber(usage.context_window ?? usage.contextWindowTokens ?? obj.context_window)
        if (ctxWin && ctxWin > 0) latestContextWindow = Math.floor(ctxWin)
        if (inputTokens + outputTokens <= 0) continue

        const model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null
        records.push({
            sessionKey: file,
            timestamp: parseTimestamp(obj.created_at, mtimeMs),
            agent: 'agy',
            model,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheCreationTokens,
            contextWindowTokens: latestContextWindow
        })
    }

    const entry: CachedFileUsage = { mtimeMs, records, latestContextWindow }
    setFileUsageCacheEntry(file, entry)
    return entry
}

async function readDshBilling(dshHomes: readonly string[]): Promise<{ billing: DshBillingSnapshot | null; records: NativeUsageRecord[] }> {
    let billing: DshBillingSnapshot | null = null
    const records: NativeUsageRecord[] = []

    for (const dshHome of dshHomes) {
        const usageFile = join(dshHome, '.dshw-usage.json')
        if (!existsSync(usageFile)) continue
        try {
            const st = await stat(usageFile)
            const raw = JSON.parse(await readFile(usageFile, 'utf8')) as unknown
            const obj = asRecord(raw)
            if (!obj) continue
            const lastBalance = asNumber(obj.lastBalance ?? obj.balance)
            const todayUsage = asNumber(obj.todayUsage ?? obj.todayCost ?? obj.todaySpend)
            const totalInput = firstInt(obj, 'totalInputTokens', 'inputTokens', 'input_tokens')
            const totalOutput = firstInt(obj, 'totalOutputTokens', 'outputTokens', 'output_tokens')
            const updatedAt = parseTimestamp(obj.updatedAt ?? obj.timestamp, st.mtimeMs)

            let recent7dUsage: number | null = null
            const historyObj = asRecord(obj.history)
            if (historyObj) {
                const cutoff7d = Date.now() - 7 * 86_400_000
                let sum = 0
                let matchedAny = false
                for (const [dayKey, rawCost] of Object.entries(historyObj)) {
                    const cost = asNumber(rawCost)
                    const dayTs = Date.parse(`${dayKey}T12:00:00Z`)
                    if (cost !== null && Number.isFinite(dayTs) && dayTs >= cutoff7d) {
                        sum += cost
                        matchedAny = true
                    }
                }
                if (matchedAny) {
                    recent7dUsage = Math.round(sum * 100) / 100
                }
            }

            if (!billing || (updatedAt > (billing.updatedAt ?? 0))) {
                billing = {
                    lastBalance,
                    todayUsage,
                    recent7dUsage,
                    totalInputTokens: totalInput,
                    totalOutputTokens: totalOutput,
                    currency: 'CNY',
                    updatedAt
                }
            }

            // Optional daily history entries inside .dshw-usage.json
            const daily = asRecord(obj.daily ?? obj.byDay)
            if (daily) {
                for (const [dayKey, dayVal] of Object.entries(daily)) {
                    const dayObj = asRecord(dayVal)
                    if (!dayObj) continue
                    const ts = Date.parse(`${dayKey}T12:00:00Z`)
                    if (!Number.isFinite(ts)) continue
                    const inTok = firstInt(dayObj, 'inputTokens', 'input_tokens')
                    const outTok = firstInt(dayObj, 'outputTokens', 'output_tokens')
                    const cacheTok = firstInt(dayObj, 'cacheReadTokens', 'cache_read_tokens')
                    if (inTok + outTok + cacheTok > 0) {
                        records.push({
                            timestamp: ts,
                            agent: 'dsh',
                            model: typeof dayObj.model === 'string' ? dayObj.model : null,
                            inputTokens: inTok,
                            outputTokens: outTok,
                            cacheReadTokens: cacheTok,
                            cacheCreationTokens: 0
                        })
                    }
                }
            } else if (totalInput + totalOutput > 0) {
                records.push({
                    timestamp: updatedAt,
                    agent: 'dsh',
                    model: null,
                    inputTokens: totalInput,
                    outputTokens: totalOutput,
                    cacheReadTokens: 0,
                    cacheCreationTokens: 0
                })
            }
        } catch { /* ignore malformed usage json */ }
    }

    return { billing, records }
}

function emptyBucket(key: string): UsageSummaryBucket {
    return {
        key,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalTokens: 0,
        uncachedTokens: 0,
        requests: 0
    }
}

function accumulateBucket(map: Map<string, UsageSummaryBucket>, key: string, rec: NativeUsageRecord): void {
    const bucket = map.get(key) ?? emptyBucket(key)
    bucket.inputTokens += rec.inputTokens
    bucket.outputTokens += rec.outputTokens
    bucket.cacheReadTokens += rec.cacheReadTokens
    bucket.cacheCreationTokens += rec.cacheCreationTokens
    bucket.totalTokens += rec.inputTokens + rec.outputTokens
    bucket.uncachedTokens += Math.max(0, rec.inputTokens - rec.cacheReadTokens) + rec.outputTokens
    bucket.requests += 1
    map.set(key, bucket)
}

/**
 * Asynchronous read-only native Token & DSH balance aggregator (v0.11.0 FR-1.2).
 * Replaces SQLite `usage_events` table scanning with mtime-cached native extraction.
 */
export async function getNativeUsageSummary(
    rangeRaw?: string | null,
    timeZone: string = 'UTC',
    options: NativeUsageScanOptions = {}
): Promise<NativeUsageSummaryResponse> {
    const range = normalizeRange(rangeRaw)
    const now = Date.now()
    const cutoffMs = rangeCutoffMs(range, now, timeZone)
    const home = homedir()

    const codexHome = options.codexHome?.trim() || process.env.CODEX_HOME?.trim() || join(home, '.codex')
    const agyHomes = options.agyHomes ?? [
        join(home, '.gemini', 'antigravity'),
        join(home, '.gemini', 'antigravity-cli')
    ]
    const userDsh = join(home, '.dsh')
    const envDsh = process.env.DSH_HOME?.trim()
    const dshHomes = options.dshHomes ?? (
        envDsh && envDsh.toLowerCase() !== userDsh.toLowerCase()
            ? [userDsh, envDsh]
            : [userDsh]
    )

    const allRecords: NativeUsageRecord[] = []
    const contextWindowByAgent: Record<string, number> = {}
    let latestCodexQuota: CachedQuotaSnapshot | null = null

    // 1. Codex native .jsonl
    const codexFiles = await collectFilesRecursive(join(codexHome, 'sessions'), name => name.endsWith('.jsonl'), 4)
    for (const file of codexFiles) {
        const extracted = await extractCodexFileUsage(file)
        if (!extracted) continue
        if (extracted.latestContextWindow) {
            contextWindowByAgent.codex = extracted.latestContextWindow
        }
        if (extracted.latestQuota && (!latestCodexQuota || extracted.latestQuota.timestamp >= latestCodexQuota.timestamp)) {
            latestCodexQuota = extracted.latestQuota
        }
        for (const rec of extracted.records) allRecords.push(rec)
    }

    // 2. AGY native transcript.jsonl
    for (const agyHome of agyHomes) {
        const brainDir = join(agyHome, 'brain')
        if (!existsSync(brainDir)) continue
        try {
            const entries = await readdir(brainDir, { withFileTypes: true })
            for (const entry of entries) {
                if (!entry.isDirectory()) continue
                const transcriptPath = join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl')
                if (!existsSync(transcriptPath)) continue
                const extracted = await extractAgyFileUsage(transcriptPath)
                if (!extracted) continue
                if (extracted.latestContextWindow) {
                    contextWindowByAgent.agy = extracted.latestContextWindow
                }
                for (const rec of extracted.records) allRecords.push(rec)
            }
        } catch { /* ignore */ }
    }

    // 3. DSH ~/.dsh/.dshw-usage.json + live ACP streaming events
    const dshData = await readDshBilling(dshHomes)
    for (const rec of dshData.records) allRecords.push(rec)
    for (const live of liveStreamingUsage) {
        if (live.contextWindowTokens && live.contextWindowTokens > 0) {
            contextWindowByAgent[live.agent] = live.contextWindowTokens
        }
        // Always include live DSH ACP stream records (since .zstd files don't store usage)
        if (live.agent === 'dsh') {
            allRecords.push(live)
        }
    }

    const totals = emptyBucket('totals')
    const sessionKeys = new Set<string>()
    const byDayMap = new Map<string, UsageSummaryBucket>()
    const byAgentMap = new Map<string, UsageSummaryBucket>()
    const byModelMap = new Map<string, UsageSummaryBucket>()
    const todayKey = formatDayKey(now, timeZone)

    for (const rec of allRecords) {
        if (range === 'today') {
            if (formatDayKey(rec.timestamp, timeZone) !== todayKey) continue
        } else if (cutoffMs > 0 && rec.timestamp < cutoffMs) {
            continue
        }
        totals.inputTokens += rec.inputTokens
        totals.outputTokens += rec.outputTokens
        totals.cacheReadTokens += rec.cacheReadTokens
        totals.cacheCreationTokens += rec.cacheCreationTokens
        totals.totalTokens += rec.inputTokens + rec.outputTokens
        totals.uncachedTokens += Math.max(0, rec.inputTokens - rec.cacheReadTokens) + rec.outputTokens
        totals.requests += 1
        sessionKeys.add(rec.sessionKey ?? `${rec.agent}:${formatDayKey(rec.timestamp, timeZone)}`)

        accumulateBucket(byDayMap, formatDayKey(rec.timestamp, timeZone), rec)
        accumulateBucket(byAgentMap, rec.agent, rec)
        if (rec.model) {
            accumulateBucket(byModelMap, rec.model, rec)
        }
    }

    const daily = Array.from(byDayMap.values()).sort((a, b) => a.key.localeCompare(b.key))
    const byAgent = Array.from(byAgentMap.values()).sort((a, b) => b.totalTokens - a.totalTokens)
    const byModel = Array.from(byModelMap.values()).sort((a, b) => b.totalTokens - a.totalTokens)
    const reportedAgentKeys = new Set(byAgent.map(b => b.key))
    const unreportedAgents = readCustomAcpAgentsFromDisk(options.customAcpConfigPath)
        .filter(cfg => (cfg.usageReporting ?? 'unavailable') === 'unavailable' && !reportedAgentKeys.has(cfg.id))
        .map(cfg => cfg.id)

    return {
        range: {
            from: cutoffMs > 0 ? cutoffMs : null,
            to: now
        },
        totals: {
            inputTokens: totals.inputTokens,
            outputTokens: totals.outputTokens,
            cacheReadTokens: totals.cacheReadTokens,
            cacheCreationTokens: totals.cacheCreationTokens,
            totalTokens: totals.totalTokens,
            uncachedTokens: totals.uncachedTokens,
            requests: totals.requests,
            sessions: sessionKeys.size
        },
        daily,
        byAgent,
        byModel,
        updatedAt: now,
        sourceMode: 'native',
        dshBilling: dshData.billing,
        contextWindowByAgent,
        ...(latestCodexQuota && latestCodexQuota.windows.length > 0 ? { quotaWindows: latestCodexQuota.windows } : {}),
        ...(unreportedAgents.length > 0 ? { unreportedAgents } : {})
    }
}

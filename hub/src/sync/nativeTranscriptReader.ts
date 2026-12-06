import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { zstdDecompress } from 'node:zlib'
import {
    AGENT_MESSAGE_PAYLOAD_TYPE,
    sanitizeAgyUserText,
    sanitizeCodexAssistantText,
    sanitizeDshUserText,
    type LocalAgentSessionFlavor,
    type Metadata,
    type Session
} from '@hapi/protocol'
import type { LiveStreamBuffer, TranscriptMessage } from './liveStreamBuffer'

const zstdDecompressAsync = promisify(zstdDecompress)

const DEFAULT_CACHE_MAX_ENTRIES = 20
const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_SEARCH_BUDGET_MS = 1_500

export interface NativeTranscriptPageCursor {
    at: number
    seq: number
}

export interface NativeTranscriptPageOptions {
    limit: number
    before?: NativeTranscriptPageCursor | null
    after?: NativeTranscriptPageCursor | null
    until?: NativeTranscriptPageCursor | null
    epoch?: number | null
}

export interface NativeTranscriptPageResult {
    messages: TranscriptMessage[]
    hasMore: boolean
    nextBefore: NativeTranscriptPageCursor | null
    nextAfter: NativeTranscriptPageCursor | null
    epoch: number
    source: 'native' | 'live-buffer' | 'sqlite-fallback'
}

export interface NativeFullOutputResult {
    found: boolean
    content: string | null
    stepIndex?: number
    sourceFile?: string
}

export interface NativeTranscriptSearchHit {
    sessionId: string
    snippet: string
    role: 'user' | 'agent'
    createdAt: number
    localId: string
}

export interface NativeTranscriptSearchResult {
    hits: NativeTranscriptSearchHit[]
    scannedCount: number
    totalCandidates: number
    timedOut: boolean
    scannedScope: string
}

interface CachedTranscript {
    key: string
    mtimeMs: number
    expiresAt: number
    messages: TranscriptMessage[]
    sourceFile: string
}

export interface NativeTranscriptReaderOptions {
    maxEntries?: number
    ttlMs?: number
    codexHome?: string
    agyHomes?: readonly string[]
    dshHomes?: readonly string[]
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function asNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function parseIsoOrEpochMs(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value < 1_000_000_000_000 ? value * 1000 : value
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value.trim())
        if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
    return fallback
}

function encodeDshProjectDir(cwd: string): string {
    const normalized = cwd.replace(/[:\\/]+/g, '-').replace(/^-+|-+$/g, '')
    return `--${normalized}--`
}

function extractDshContentParts(value: unknown): { text: string; reasoning: string } {
    if (typeof value === 'string') return { text: value.trim(), reasoning: '' }
    if (!Array.isArray(value)) return { text: '', reasoning: '' }
    const textParts: string[] = []
    const reasoningParts: string[] = []
    for (const part of value) {
        if (typeof part === 'string') {
            textParts.push(part)
            continue
        }
        const rec = asRecord(part)
        if (!rec) continue
        if (rec.type === 'text' && typeof rec.text === 'string') textParts.push(rec.text)
        else if ((rec.type === 'reasoning' || rec.type === 'thinking') && typeof rec.text === 'string') reasoningParts.push(rec.text)
    }
    return { text: textParts.join('\n').trim(), reasoning: reasoningParts.join('\n').trim() }
}

function parseDshJsonArg(raw: unknown): unknown {
    if (typeof raw !== 'string') return raw
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return raw
    try { return JSON.parse(trimmed) } catch { return raw }
}

function extractSearchableText(content: unknown): { role: 'user' | 'agent'; text: string } | null {
    const envelope = asRecord(content)
    if (!envelope) return null
    const role = envelope.role === 'user' ? 'user' : envelope.role === 'agent' ? 'agent' : null
    if (!role) return null
    const body = asRecord(envelope.content)
    if (!body) return null
    if (role === 'user' && typeof body.text === 'string') {
        return { role: 'user', text: body.text }
    }
    const data = asRecord(body.data)
    if (!data) return null
    const text = asNonEmptyString(data.content) ?? asNonEmptyString(data.message) ?? asNonEmptyString(data.text)
    if (text) return { role: 'agent', text }
    return null
}

function buildSnippet(text: string, queryLower: string, maxLen = 140): string {
    const clean = text.replace(/\s+/g, ' ').trim()
    const idx = clean.toLowerCase().indexOf(queryLower)
    if (idx < 0) return clean.slice(0, maxLen)
    const start = Math.max(0, idx - 40)
    const end = Math.min(clean.length, start + maxLen)
    const prefix = start > 0 ? '…' : ''
    const suffix = end < clean.length ? '…' : ''
    return `${prefix}${clean.slice(start, end)}${suffix}`
}

function nativeIdOf(metadata: Metadata | null | undefined, flavor: LocalAgentSessionFlavor): string | null {
    if (!metadata) return null
    const raw = flavor === 'agy'
        ? metadata.agySessionId
        : flavor === 'codex'
            ? metadata.codexSessionId
            : metadata.dshSessionId
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

/**
 * Asynchronous, read-only native transcript reader with bounded LRU caching
 * (default 20 sessions / 60s TTL), deterministic `local:<flavor>:<id>:<step>`
 * IDs, AGY `transcript_full.jsonl` on-demand expansion, and time-bounded
 * recent-file full-text search (RL-3 / RL-4 / RL-6).
 */
export class NativeTranscriptReader {
    private readonly cache = new Map<string, CachedTranscript>()
    private readonly maxEntries: number
    private readonly ttlMs: number
    private readonly codexHome: string
    private readonly agyHomes: readonly string[]
    private readonly dshHomes: readonly string[]
    private cacheHits = 0
    private cacheMisses = 0
    private fallbackReads = 0

    constructor(options: NativeTranscriptReaderOptions = {}) {
        this.maxEntries = options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES
        this.ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS
        const home = homedir()
        this.codexHome = options.codexHome?.trim() || process.env.CODEX_HOME?.trim() || join(home, '.codex')
        this.agyHomes = options.agyHomes ?? [
            join(home, '.gemini', 'antigravity'),
            join(home, '.gemini', 'antigravity-cli')
        ]
        const userDsh = join(home, '.dsh')
        const envDsh = process.env.DSH_HOME?.trim()
        this.dshHomes = options.dshHomes ?? (
            envDsh && envDsh.toLowerCase() !== userDsh.toLowerCase()
                ? [userDsh, envDsh]
                : [userDsh]
        )
    }

    getStats() {
        return {
            cachedSessions: this.cache.size,
            maxEntries: this.maxEntries,
            cacheHits: this.cacheHits,
            cacheMisses: this.cacheMisses,
            fallbackReads: this.fallbackReads
        }
    }

    clearCache(): void {
        this.cache.clear()
    }

    recordFallbackRead(): void {
        this.fallbackReads += 1
    }

    async resolveNativeFile(session: Session): Promise<{ flavor: LocalAgentSessionFlavor; nativeId: string; file: string } | null> {
        const flavor = session.metadata?.flavor
        if (flavor !== 'agy' && flavor !== 'codex' && flavor !== 'dsh') return null
        const nativeId = nativeIdOf(session.metadata, flavor)
        if (!nativeId) return null

        const mirrorFile = session.metadata?.localSessionMirror?.file
        if (mirrorFile && existsSync(mirrorFile) && !mirrorFile.endsWith('.db')) {
            return { flavor, nativeId, file: mirrorFile }
        }

        if (flavor === 'agy') {
            for (const agyHome of this.agyHomes) {
                const candidate = join(agyHome, 'brain', nativeId, '.system_generated', 'logs', 'transcript.jsonl')
                if (existsSync(candidate)) {
                    return { flavor, nativeId, file: candidate }
                }
            }
            return null
        }

        if (flavor === 'dsh') {
            const cwd = session.metadata?.path?.trim() || null
            for (const dshHome of this.dshHomes) {
                const sessionsRoot = join(dshHome, 'sessions')
                if (!existsSync(sessionsRoot)) continue
                if (cwd) {
                    const direct = join(sessionsRoot, encodeDshProjectDir(cwd), nativeId, 'session.v4.jsonl.zstd')
                    if (existsSync(direct)) return { flavor, nativeId, file: direct }
                }
                try {
                    const dirs = await readdir(sessionsRoot, { withFileTypes: true })
                    for (const entry of dirs) {
                        if (!entry.isDirectory()) continue
                        const candidate = join(sessionsRoot, entry.name, nativeId, 'session.v4.jsonl.zstd')
                        if (existsSync(candidate)) return { flavor, nativeId, file: candidate }
                    }
                } catch { /* ignore */ }
            }
            return null
        }

        // Codex: walk ~/.codex/sessions/**/rollout-*<nativeId>*.jsonl
        const codexSessionsDir = join(this.codexHome, 'sessions')
        const found = await this.findCodexFileById(codexSessionsDir, nativeId)
        return found ? { flavor: 'codex', nativeId, file: found } : null
    }

    private async findCodexFileById(root: string, nativeId: string, depth = 0): Promise<string | null> {
        if (depth > 4 || !existsSync(root)) return null
        try {
            const entries = await readdir(root, { withFileTypes: true })
            // Scan newest year/month/day dirs first
            const sorted = entries.slice().sort((a, b) => b.name.localeCompare(a.name))
            for (const entry of sorted) {
                const full = join(root, entry.name)
                if (entry.isFile() && entry.name.endsWith('.jsonl') && entry.name.includes(nativeId)) {
                    return full
                }
                if (entry.isDirectory()) {
                    const nested = await this.findCodexFileById(full, nativeId, depth + 1)
                    if (nested) return nested
                }
            }
        } catch { /* ignore */ }
        return null
    }

    async readTranscriptMessages(
        flavor: LocalAgentSessionFlavor,
        nativeId: string,
        file: string,
        now: number = Date.now()
    ): Promise<{ messages: TranscriptMessage[]; mtimeMs: number } | null> {
        let mtimeMs = 0
        try {
            mtimeMs = (await stat(file)).mtimeMs
        } catch {
            return null
        }

        const key = `${flavor}:${nativeId}`
        const cached = this.cache.get(key)
        if (cached && cached.mtimeMs === mtimeMs && cached.expiresAt > now) {
            this.cacheHits += 1
            // LRU touch
            this.cache.delete(key)
            this.cache.set(key, cached)
            return { messages: cached.messages, mtimeMs }
        }

        this.cacheMisses += 1
        const parsed = flavor === 'agy'
            ? await this.parseAgyTranscript(nativeId, file)
            : flavor === 'dsh'
                ? await this.parseDshTranscript(nativeId, file)
                : await this.parseCodexTranscript(nativeId, file)

        if (this.cache.size >= this.maxEntries) {
            const oldestKey = this.cache.keys().next().value
            if (oldestKey) this.cache.delete(oldestKey)
        }
        this.cache.set(key, {
            key,
            mtimeMs,
            expiresAt: now + this.ttlMs,
            messages: parsed,
            sourceFile: file
        })
        return { messages: parsed, mtimeMs }
    }

    async getMessagesPage(
        session: Session,
        options: NativeTranscriptPageOptions,
        deps: {
            liveStreamBuffer?: LiveStreamBuffer | null
            controlPlanePending?: TranscriptMessage[]
            sqliteFallback?: () => NativeTranscriptPageResult
        } = {}
    ): Promise<NativeTranscriptPageResult | null> {
        const resolved = await this.resolveNativeFile(session)
        let baseMessages: TranscriptMessage[] = []
        let source: NativeTranscriptPageResult['source'] = 'native'

        if (resolved) {
            const loaded = await this.readTranscriptMessages(resolved.flavor, resolved.nativeId, resolved.file)
            if (loaded) {
                baseMessages = loaded.messages
                deps.liveStreamBuffer?.markDiskConfirmed(session.id, resolved.nativeId, loaded.mtimeMs)
            }
        }

        const liveMessages = deps.liveStreamBuffer?.getAll(session.id) ?? []
        const pendingMessages = deps.controlPlanePending ?? []

        // If native file is absent AND live buffer is empty, fall back to legacy SQLite rows (RL-6).
        if (baseMessages.length === 0 && liveMessages.length === 0) {
            if (deps.sqliteFallback) {
                this.fallbackReads += 1
                return { ...deps.sqliteFallback(), source: 'sqlite-fallback' }
            }
            return null
        }

        if (baseMessages.length === 0 && liveMessages.length > 0) {
            source = 'live-buffer'
        }

        // Merge: native base -> live buffer -> uninvoked control-plane queued rows (deduped by localId)
        let combined = deps.liveStreamBuffer
            ? deps.liveStreamBuffer.mergeWithBase(session.id, baseMessages)
            : baseMessages.slice()

        if (pendingMessages.length > 0) {
            const seenLocalIds = new Set(combined.map(m => m.localId).filter((id): id is string => Boolean(id)))
            let maxSeq = combined.reduce((acc, m) => Math.max(acc, m.seq), 0)
            for (const row of pendingMessages) {
                if (row.localId && seenLocalIds.has(row.localId)) continue
                maxSeq += 1
                combined.push({ ...row, seq: Math.max(maxSeq, row.seq) })
                if (row.localId) seenLocalIds.add(row.localId)
            }
        }

        return paginateMessages(combined, options, source)
    }

    /**
     * On-demand AGY full-output expansion (FR-1.1 / Dark Pitfall #2):
     * reads only the matching `step_index` line from sibling `transcript_full.jsonl`.
     */
    async readAgyFullOutput(session: Session, target: { stepIndex?: number; localId?: string }): Promise<NativeFullOutputResult> {
        const resolved = await this.resolveNativeFile(session)
        if (!resolved || resolved.flavor !== 'agy') {
            return { found: false, content: null }
        }
        const fullPath = join(dirname(resolved.file), 'transcript_full.jsonl')
        if (!existsSync(fullPath)) {
            return { found: false, content: null, sourceFile: fullPath }
        }
        let targetStep = target.stepIndex
        if (targetStep === undefined && target.localId) {
            const match = /:(\d+)$/.exec(target.localId)
            if (match) targetStep = Number(match[1])
        }
        if (targetStep === undefined || !Number.isFinite(targetStep)) {
            return { found: false, content: null, sourceFile: fullPath }
        }

        try {
            const raw = await readFile(fullPath, 'utf8')
            const lines = raw.split(/\r?\n/)
            for (let i = 0; i < lines.length; i += 1) {
                const line = lines[i]?.trim()
                if (!line) continue
                try {
                    const entry = asRecord(JSON.parse(line))
                    if (!entry) continue
                    const step = typeof entry.step_index === 'number' ? entry.step_index : i
                    if (step === targetStep) {
                        const content = typeof entry.content === 'string'
                            ? entry.content
                            : JSON.stringify(entry, null, 2)
                        return { found: true, content, stepIndex: step, sourceFile: fullPath }
                    }
                } catch { /* skip malformed line */ }
            }
        } catch { /* ignore read errors */ }
        return { found: false, content: null, sourceFile: fullPath }
    }

    /**
     * Layer-2 time-bounded (≤ 1.5s) async scan across recent active native files
     * for cross-directory full-text search (FR-1.1 / RL-3).
     */
    async searchRecentNativeTranscripts(
        sessions: Session[],
        query: string,
        options: { budgetMs?: number; maxFiles?: number; maxHits?: number } = {}
    ): Promise<NativeTranscriptSearchResult> {
        const trimmed = query.trim().toLowerCase()
        const budgetMs = options.budgetMs ?? DEFAULT_SEARCH_BUDGET_MS
        const maxFiles = options.maxFiles ?? 25
        const maxHits = options.maxHits ?? 40
        const candidates = sessions
            .filter(s => {
                const f = s.metadata?.flavor
                return f === 'agy' || f === 'codex' || f === 'dsh'
            })
            .slice()
            .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
            .slice(0, maxFiles)

        if (!trimmed || candidates.length === 0) {
            return {
                hits: [],
                scannedCount: 0,
                totalCandidates: candidates.length,
                timedOut: false,
                scannedScope: `已扫描 0 个近期原生会话`
            }
        }

        const deadline = Date.now() + budgetMs
        const hits: NativeTranscriptSearchHit[] = []
        let scannedCount = 0
        let timedOut = false

        for (const session of candidates) {
            if (Date.now() >= deadline || hits.length >= maxHits) {
                timedOut = Date.now() >= deadline
                break
            }
            const resolved = await this.resolveNativeFile(session)
            if (!resolved) continue
            const loaded = await this.readTranscriptMessages(resolved.flavor, resolved.nativeId, resolved.file)
            if (!loaded) continue
            scannedCount += 1

            // Search newest messages first for relevant snippets
            for (let i = loaded.messages.length - 1; i >= 0; i -= 1) {
                const msg = loaded.messages[i]!
                const extracted = extractSearchableText(msg.content)
                if (!extracted) continue
                if (extracted.text.toLowerCase().includes(trimmed)) {
                    hits.push({
                        sessionId: session.id,
                        snippet: buildSnippet(extracted.text, trimmed),
                        role: extracted.role,
                        createdAt: msg.createdAt,
                        localId: msg.localId ?? msg.id
                    })
                    break // 1 top snippet per session keeps cross-session search crisp
                }
            }
        }

        const scannedScope = timedOut
            ? `已匹配标题/目录，并限时扫描最近 ${scannedCount}/${candidates.length} 个原生会话正文`
            : `已匹配标题/目录，并扫描最近 ${scannedCount} 个原生会话正文`

        return { hits, scannedCount, totalCandidates: candidates.length, timedOut, scannedScope }
    }

    private async parseAgyTranscript(conversationId: string, transcriptPath: string): Promise<TranscriptMessage[]> {
        let raw: string
        try {
            raw = await readFile(transcriptPath, 'utf8')
        } catch {
            return []
        }

        const messages: TranscriptMessage[] = []
        let pendingToolCalls: Array<{ name: string; args: Record<string, unknown> }> = []
        const lines = raw.split(/\r?\n/).filter(Boolean)
        let seq = 0

        for (let index = 0; index < lines.length; index += 1) {
            let entry: Record<string, unknown> | null = null
            try { entry = asRecord(JSON.parse(lines[index]!)) } catch { continue }
            if (!entry) continue
            const type = asNonEmptyString(entry.type)
            if (!type) continue
            const stepIndex = typeof entry.step_index === 'number' ? entry.step_index : index
            const createdAt = parseIsoOrEpochMs(entry.created_at, Date.now() - (lines.length - index) * 1000)
            const content = typeof entry.content === 'string' ? entry.content : ''
            const localId = `local:agy:${conversationId}:${stepIndex}`

            if (type === 'USER_INPUT') {
                const text = sanitizeAgyUserText(content)
                if (!text) continue
                pendingToolCalls = []
                seq += 1
                messages.push({
                    id: localId,
                    seq,
                    localId,
                    createdAt,
                    invokedAt: createdAt,
                    content: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'cli' } }
                })
                continue
            }

            if (type === 'PLANNER_RESPONSE') {
                if (Array.isArray(entry.tool_calls)) {
                    pendingToolCalls = entry.tool_calls
                        .map(item => asRecord(item))
                        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item.name === 'string'))
                        .map(item => ({ name: String(item.name), args: asRecord(item.args) ?? {} }))
                } else {
                    pendingToolCalls = []
                }
                if (content.trim()) {
                    seq += 1
                    messages.push({
                        id: localId,
                        seq,
                        localId,
                        createdAt,
                        invokedAt: null,
                        content: {
                            role: 'agent',
                            content: {
                                type: 'output',
                                data: {
                                    type: 'agy_message',
                                    content,
                                    model: asNonEmptyString(entry.model) ?? undefined
                                }
                            },
                            meta: { sentFrom: 'cli' }
                        }
                    })
                }
                continue
            }

            if (type === 'CONVERSATION_HISTORY' || type === 'CHECKPOINT') continue

            const pairedCall = pendingToolCalls.shift()
            const truncatedFields = Array.isArray(entry.truncated_fields)
                ? entry.truncated_fields.filter((f): f is string => typeof f === 'string')
                : []
            seq += 1
            messages.push({
                id: localId,
                seq,
                localId,
                createdAt,
                invokedAt: null,
                content: {
                    role: 'agent',
                    content: {
                        type: 'output',
                        data: {
                            type: 'agy_tool_action',
                            name: type,
                            content,
                            toolUseId: `${conversationId}:${stepIndex}`,
                            toolName: pairedCall?.name,
                            input: pairedCall?.args,
                            ...(truncatedFields.length > 0 ? { truncated: true, truncatedFields, stepIndex } : {})
                        }
                    },
                    meta: { sentFrom: 'cli' }
                }
            })
        }

        return messages
    }

    private async parseDshTranscript(sessionId: string, zstdFile: string): Promise<TranscriptMessage[]> {
        let decoded: string
        try {
            const compressed = await readFile(zstdFile)
            decoded = Buffer.from(await zstdDecompressAsync(compressed)).toString('utf8')
        } catch {
            return []
        }

        const messages: TranscriptMessage[] = []
        const lines = decoded.split(/\r?\n/).filter(Boolean)
        let seq = 0

        for (let index = 0; index < lines.length; index += 1) {
            let record: Record<string, unknown> | null = null
            try { record = asRecord(JSON.parse(lines[index]!)) } catch { continue }
            if (!record) continue
            const type = asNonEmptyString(record.type)
            const data = asRecord(record.data)
            if (!type || !data) continue
            const nativeSeq = typeof record.seq === 'number' ? record.seq : index
            const createdAt = parseIsoOrEpochMs(record.time, Date.now() - (lines.length - index) * 1000)

            if (type === 'user/message') {
                const { text: rawText } = extractDshContentParts(data.content)
                const text = sanitizeDshUserText(rawText)
                if (!text) continue
                const localId = `local:dsh:${sessionId}:${nativeSeq}`
                seq += 1
                messages.push({
                    id: localId,
                    seq,
                    localId,
                    createdAt,
                    invokedAt: createdAt,
                    content: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'cli' } }
                })
                continue
            }

            if (type === 'assistant/message') {
                const msgObj = asRecord(data.message)
                const { text, reasoning } = extractDshContentParts(msgObj?.content)
                if (reasoning) {
                    const localId = `local:dsh:${sessionId}:${nativeSeq}:reasoning`
                    seq += 1
                    messages.push({
                        id: localId,
                        seq,
                        localId,
                        createdAt,
                        invokedAt: null,
                        content: {
                            role: 'agent',
                            content: { type: AGENT_MESSAGE_PAYLOAD_TYPE, data: { type: 'reasoning', message: reasoning, id: `${sessionId}:${nativeSeq}:reasoning` } },
                            meta: { sentFrom: 'cli' }
                        }
                    })
                }
                if (text) {
                    const localId = `local:dsh:${sessionId}:${nativeSeq}`
                    seq += 1
                    messages.push({
                        id: localId,
                        seq,
                        localId,
                        createdAt,
                        invokedAt: null,
                        content: {
                            role: 'agent',
                            content: { type: AGENT_MESSAGE_PAYLOAD_TYPE, data: { type: 'message', message: text, id: `${sessionId}:${nativeSeq}` } },
                            meta: { sentFrom: 'cli' }
                        }
                    })
                }
                continue
            }

            if (type === 'tool/call') {
                const callId = asNonEmptyString(data.callId)
                const name = asNonEmptyString(data.name)
                if (!callId || !name) continue
                const localId = `local:dsh:${sessionId}:${nativeSeq}`
                seq += 1
                messages.push({
                    id: localId,
                    seq,
                    localId,
                    createdAt,
                    invokedAt: null,
                    content: {
                        role: 'agent',
                        content: {
                            type: AGENT_MESSAGE_PAYLOAD_TYPE,
                            data: { type: 'tool-call', name, callId, input: parseDshJsonArg(data.arguments), id: `${sessionId}:${nativeSeq}` }
                        },
                        meta: { sentFrom: 'cli' }
                    }
                })
                continue
            }

            if (type === 'tool/result') {
                const msgObj = asRecord(data.message)
                const callId = asNonEmptyString(msgObj?.toolCallId) ?? asNonEmptyString(asRecord(msgObj?.source)?.callId)
                if (!callId) continue
                const { text } = extractDshContentParts(msgObj?.content)
                const localId = `local:dsh:${sessionId}:${nativeSeq}`
                seq += 1
                messages.push({
                    id: localId,
                    seq,
                    localId,
                    createdAt,
                    invokedAt: null,
                    content: {
                        role: 'agent',
                        content: {
                            type: AGENT_MESSAGE_PAYLOAD_TYPE,
                            data: { type: 'tool-call-result', callId, output: text || msgObj?.content || '', id: `${sessionId}:${nativeSeq}` }
                        },
                        meta: { sentFrom: 'cli' }
                    }
                })
            }
        }

        return messages
    }

    private async parseCodexTranscript(sessionId: string, jsonlFile: string): Promise<TranscriptMessage[]> {
        let raw: string
        try {
            raw = await readFile(jsonlFile, 'utf8')
        } catch {
            return []
        }

        const messages: TranscriptMessage[] = []
        const lines = raw.split(/\r?\n/).filter(Boolean)
        let seq = 0

        let lastUserText: string | null = null
        for (let index = 0; index < lines.length; index += 1) {
            let record: Record<string, unknown> | null = null
            try { record = asRecord(JSON.parse(lines[index]!)) } catch { continue }
            if (!record) continue
            const createdAt = parseIsoOrEpochMs(record.timestamp, Date.now() - (lines.length - index) * 1000)
            const payload = asRecord(record.payload)
            if (record.type === 'event_msg' && payload?.type === 'user_message') {
                const text = typeof payload.message === 'string' ? payload.message.trim() : ''
                if (!text || text === lastUserText) continue
                lastUserText = text
                const localId = `local:codex:${sessionId}:${index}`
                seq += 1
                messages.push({
                    id: localId,
                    seq,
                    localId,
                    createdAt,
                    invokedAt: createdAt,
                    content: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'cli' } }
                })
                continue
            }
            if (record.type === 'response_item' && payload?.type === 'message') {
                const role = payload.role
                const contentItems = Array.isArray(payload.content) ? payload.content : []
                const textParts: string[] = []
                for (const item of contentItems) {
                    const rec = asRecord(item)
                    if (!rec) continue
                    if (typeof rec.text === 'string' && rec.text.trim()) textParts.push(rec.text.trim())
                }
                const rawText = textParts.join('\n').trim()
                if (!rawText) continue
                const localId = `local:codex:${sessionId}:${index}`
                if (role === 'user') {
                    if (rawText === lastUserText) continue
                    lastUserText = rawText
                    seq += 1
                    messages.push({
                        id: localId,
                        seq,
                        localId,
                        createdAt,
                        invokedAt: createdAt,
                        content: { role: 'user', content: { type: 'text', text: rawText }, meta: { sentFrom: 'cli' } }
                    })
                } else if (role === 'assistant') {
                    const text = sanitizeCodexAssistantText(rawText)
                    if (!text) continue
                    lastUserText = null
                    seq += 1
                    messages.push({
                        id: localId,
                        seq,
                        localId,
                        createdAt,
                        invokedAt: null,
                        content: {
                            role: 'agent',
                            content: { type: 'codex', data: { type: 'message', message: text } },
                            meta: { sentFrom: 'cli' }
                        }
                    })
                }
            }
        }

        return messages
    }
}

export function paginateMessages(
    allMessages: TranscriptMessage[],
    options: NativeTranscriptPageOptions,
    source: NativeTranscriptPageResult['source']
): NativeTranscriptPageResult {
    const limit = Math.max(1, Math.min(200, options.limit || 50))
    const sorted = allMessages.slice().sort((a, b) => a.seq - b.seq)
    const epoch = 0

    if (options.after) {
        const afterSeq = options.after.seq
        const untilSeq = options.until?.seq ?? Number.POSITIVE_INFINITY
        const filtered = sorted.filter(m => m.seq > afterSeq && m.seq <= untilSeq)
        const page = filtered.slice(0, limit)
        const hasMore = filtered.length > page.length
        const last = page.at(-1)
        return {
            messages: page,
            hasMore,
            nextBefore: null,
            nextAfter: hasMore && last ? { at: last.createdAt, seq: last.seq } : null,
            epoch,
            source
        }
    }

    const beforeSeq = options.before?.seq ?? Number.POSITIVE_INFINITY
    const filtered = sorted.filter(m => m.seq < beforeSeq)
    const startIdx = Math.max(0, filtered.length - limit)
    const page = filtered.slice(startIdx)
    const hasMore = startIdx > 0
    const first = page[0]
    return {
        messages: page,
        hasMore,
        nextBefore: hasMore && first ? { at: first.createdAt, seq: first.seq } : null,
        nextAfter: null,
        epoch,
        source
    }
}

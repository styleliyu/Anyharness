import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { zstdDecompress } from 'node:zlib'

const zstdDecompressAsync = promisify(zstdDecompress)
import {
    AGENT_MESSAGE_PAYLOAD_TYPE,
    sanitizeAgyUserText,
    sanitizeDshUserText,
    type LocalAgentImportedMessage,
    type LocalAgentSessionFlavor,
    type LocalAgentSessionOrigin,
    type LocalAgentSessionSummary
} from '@hapi/protocol'
import {
    listLocalCodexSessionSummaries,
    listLocalCodexSessionsWithMessagesByIds,
    type LocalCodexSessionSummary
} from './codexSessions'

const DEFAULT_LOCAL_SESSION_LIMIT = 100
const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type LocalAgentSessionsScanOptions = {
    flavors?: readonly LocalAgentSessionFlavor[]
    limit?: number
    codexHome?: string
    agyHomes?: readonly string[]
    dshHomes?: readonly string[]
    activeDshHome?: string
}

type CacheEntry<T> = {
    fingerprint: string
    value: T
}

const agyDbCache = new Map<string, CacheEntry<LocalAgentSessionSummary[]>>()
const dshHomeCache = new Map<string, CacheEntry<LocalAgentSessionSummary[]>>()
const codexRootCache = new Map<string, CacheEntry<LocalAgentSessionSummary[]>>()
const dshZstdMetaCache = new Map<string, CacheEntry<{
    cwd: string | null
    title: string | null
    lastUserMessage: string | null
    isSubagent: boolean
    hasUserMessage: boolean
}>>()

export function clearLocalAgentSessionsCache(): void {
    agyDbCache.clear()
    dshHomeCache.clear()
    codexRootCache.clear()
    dshZstdMetaCache.clear()
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function asNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function truncateText(value: string, maxLength: number): string {
    const clean = value.replace(/\s+/g, ' ').trim()
    return clean.length > maxLength ? `${clean.slice(0, maxLength - 1)}…` : clean
}

async function statFingerprint(paths: readonly string[]): Promise<string> {
    const parts: string[] = []
    for (const file of paths) {
        try {
            const st = await stat(file)
            parts.push(`${file}:${st.mtimeMs}:${st.size}`)
        } catch {
            parts.push(`${file}:missing`)
        }
    }
    return parts.join('|')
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

function decodeWorkspaceUri(uri: string): string | null {
    const trimmed = uri.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('file://')) {
        try {
            const fsPath = fileURLToPath(trimmed)
            return normalizeWindowsDrive(fsPath)
        } catch {
            try {
                const decoded = decodeURIComponent(trimmed.replace(/^file:\/\/\//i, ''))
                if (/^[a-zA-Z]:[\\/]/.test(decoded)) {
                    return normalizeWindowsDrive(decoded.replaceAll('/', '\\'))
                }
                return decoded.startsWith('/') ? decoded : `/${decoded}`
            } catch {
                return null
            }
        }
    }
    return normalizeWindowsDrive(trimmed)
}

function normalizeWindowsDrive(rawPath: string): string {
    if (/^[a-z]:[\\/]/.test(rawPath)) {
        return rawPath[0].toUpperCase() + rawPath.slice(1)
    }
    return rawPath
}

function defaultAgyHomes(): string[] {
    const home = homedir()
    return [
        join(home, '.gemini', 'antigravity'),
        join(home, '.gemini', 'antigravity-cli')
    ]
}

function defaultDshHomes(): string[] {
    const home = homedir()
    const userDsh = join(home, '.dsh')
    const envDsh = process.env.DSH_HOME?.trim()
    const homes = [userDsh]
    if (envDsh && envDsh.toLowerCase() !== userDsh.toLowerCase()) {
        homes.push(envDsh)
    }
    return homes
}

function classifyCodexOrigin(session: LocalCodexSessionSummary): LocalAgentSessionOrigin {
    const combined = `${session.originator ?? ''} ${session.source ?? ''} ${session.threadSource ?? ''}`.toLowerCase()
    if (/desktop|gui|vscode|electron|app\b/.test(combined)) {
        return 'local-gui'
    }
    return 'local-cli'
}

async function scanCodexLocalSessions(limit: number, codexHomeOverride?: string): Promise<LocalAgentSessionSummary[]> {
    const codexHome = codexHomeOverride?.trim() || process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
    const sessionsDir = join(codexHome, 'sessions')
    const indexFile = join(codexHome, 'session_index.jsonl')
    if (!existsSync(sessionsDir)) return []

    // Fingerprint top-level sessions dir, latest year/month/day subdirs, and session_index.jsonl
    const probePaths = [sessionsDir, indexFile]
    try {
        const entries = await readdir(sessionsDir, { withFileTypes: true })
        for (const entry of entries.slice(-4)) {
            const p = join(sessionsDir, entry.name)
            probePaths.push(p)
        }
    } catch { /* ignore */ }
    const fingerprint = `${limit}:${await statFingerprint(probePaths)}`
    const cached = codexRootCache.get(codexHome)
    if (cached && cached.fingerprint === fingerprint) {
        return cached.value
    }

    const previousEnv = process.env.CODEX_HOME
    if (codexHomeOverride) process.env.CODEX_HOME = codexHomeOverride
    let summaries: LocalCodexSessionSummary[]
    try {
        summaries = listLocalCodexSessionSummaries(limit)
    } finally {
        if (codexHomeOverride) {
            if (previousEnv === undefined) delete process.env.CODEX_HOME
            else process.env.CODEX_HOME = previousEnv
        }
    }

    const mapped: LocalAgentSessionSummary[] = summaries
        .filter((item) => Boolean(item.cwd && item.id))
        .map((item) => ({
            flavor: 'codex',
            nativeSessionId: item.id,
            title: item.title,
            lastUserMessage: item.lastUserMessage ?? null,
            cwd: item.cwd ? normalizeWindowsDrive(item.cwd) : null,
            file: item.file,
            modifiedAt: item.modifiedAt,
            origin: classifyCodexOrigin(item),
            resumable: true
        }))

    codexRootCache.set(codexHome, { fingerprint, value: mapped })
    return mapped
}

async function scanSingleAgyHome(agyHome: string, limit: number): Promise<LocalAgentSessionSummary[]> {
    const dbPath = join(agyHome, 'conversation_summaries.db')
    if (!existsSync(dbPath)) return []

    const fingerprint = `${limit}:${await statFingerprint([dbPath, `${dbPath}-wal`])}`
    const cached = agyDbCache.get(agyHome)
    if (cached && cached.fingerprint === fingerprint) {
        return cached.value
    }

    const results: LocalAgentSessionSummary[] = []
    let db: import('bun:sqlite').Database | null = null
    try {
        const { Database } = await import('bun:sqlite')
        db = new Database(dbPath, { readonly: true })
        const archivedIds = new Set<string>()
        try {
            const archivedRows = db.query(
                'SELECT conversation_id FROM conversations_fts GROUP BY conversation_id HAVING MIN(COALESCE(archived, 0)) = 1'
            ).all() as Array<{ conversation_id?: unknown }>
            for (const row of archivedRows) {
                if (typeof row.conversation_id === 'string' && row.conversation_id) {
                    archivedIds.add(row.conversation_id)
                }
            }
        } catch {
            // Older or simplified DBs may not have conversations_fts
        }

        const homeHasEntityStorage = existsSync(join(agyHome, 'conversations'))
            || existsSync(join(agyHome, 'brain'))
        const homeIsCli = basename(agyHome).toLowerCase().includes('cli')

        const rows = db.query(`
            SELECT conversation_id, title, preview, step_count, last_modified_time,
                   workspace_uris, parent_conversation_id, killed, app_data_dir
            FROM conversation_summaries
            WHERE (parent_conversation_id IS NULL OR parent_conversation_id = '')
              AND (killed IS NULL OR killed = 0)
              AND step_count > 0
            ORDER BY last_modified_time DESC
            LIMIT ?
        `).all(limit * 2) as Array<Record<string, unknown>>

        for (const row of rows) {
            const conversationId = asNonEmptyString(row.conversation_id)
            if (!conversationId || !CANONICAL_UUID_RE.test(conversationId)) continue
            if (archivedIds.has(conversationId)) continue

            const hasLocalEntity = existsSync(join(agyHome, 'conversations', `${conversationId}.db`))
                || existsSync(join(agyHome, 'conversations', `${conversationId}.pb`))
                || existsSync(join(agyHome, 'brain', conversationId))
            // Skip ghost index entries in a real AGY home that have no local entity files (prevents CLI sessions being mislabeled as local-gui).
            if (homeHasEntityStorage && !hasLocalEntity) continue

            let cwd: string | null = null
            if (typeof row.workspace_uris === 'string' && row.workspace_uris.trim()) {
                try {
                    const parsed = JSON.parse(row.workspace_uris) as unknown
                    if (Array.isArray(parsed)) {
                        for (const uri of parsed) {
                            if (typeof uri !== 'string') continue
                            const decoded = decodeWorkspaceUri(uri)
                            if (decoded) {
                                cwd = decoded
                                break
                            }
                        }
                    }
                } catch {
                    // ignore malformed URI json
                }
            }
            const isScratch = !cwd
            const transcriptPath = join(agyHome, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl')
            const file = existsSync(transcriptPath) ? transcriptPath : dbPath
            let modifiedAt = parseIsoOrEpochMs(row.last_modified_time, 0)
            if (!modifiedAt && existsSync(file)) {
                try { modifiedAt = (await stat(file)).mtimeMs } catch { modifiedAt = Date.now() }
            }

            const cleanedTitle = asNonEmptyString(sanitizeAgyUserText(asNonEmptyString(row.title) ?? ''))
            const cleanedPreview = asNonEmptyString(sanitizeAgyUserText(asNonEmptyString(row.preview) ?? ''))
            const rawTitle = cleanedTitle
                ?? cleanedPreview
                ?? (cwd ? basename(cwd) : null)
                ?? `自由对话 ${conversationId.slice(0, 8)}`
            const preview = cleanedPreview
            const appDataDir = asNonEmptyString(row.app_data_dir) ?? basename(agyHome)
            const origin: LocalAgentSessionOrigin = (homeIsCli || appDataDir.toLowerCase().includes('cli')) ? 'local-cli' : 'local-gui'

            results.push({
                flavor: 'agy',
                nativeSessionId: conversationId,
                title: truncateText(rawTitle, 80),
                lastUserMessage: preview && preview !== rawTitle ? truncateText(preview, 140) : null,
                cwd,
                file,
                modifiedAt: modifiedAt || Date.now(),
                origin,
                resumable: true,
                workspaceKind: isScratch ? 'scratch' : 'project'
            })
            if (results.length >= limit) break
        }
    } catch {
        return []
    } finally {
        try { db?.close() } catch { /* ignore */ }
    }

    agyDbCache.set(agyHome, { fingerprint, value: results })
    return results
}

function encodeDshProjectDir(cwd: string): string {
    const normalized = cwd.replace(/[:\\/]+/g, '-').replace(/^-+|-+$/g, '')
    return `--${normalized}--`
}

async function findDshSessionFile(dshHome: string, sessionId: string, cwd: string | null): Promise<string | null> {
    const sessionsRoot = join(dshHome, 'sessions')
    if (!existsSync(sessionsRoot)) return null

    if (cwd) {
        const direct = join(sessionsRoot, encodeDshProjectDir(cwd), sessionId, 'session.v4.jsonl.zstd')
        if (existsSync(direct)) return direct
    }

    try {
        for (const projectEntry of await readdir(sessionsRoot, { withFileTypes: true })) {
            if (!projectEntry.isDirectory()) continue
            const candidate = join(sessionsRoot, projectEntry.name, sessionId, 'session.v4.jsonl.zstd')
            if (existsSync(candidate)) return candidate
        }
    } catch {
        return null
    }
    return null
}

async function peekDshSessionMeta(zstdFile: string): Promise<{
    cwd: string | null
    title: string | null
    lastUserMessage: string | null
    isSubagent: boolean
    hasUserMessage: boolean
}> {
    try {
        const st = await stat(zstdFile)
        const fp = `${st.mtimeMs}:${st.size}`
        const cached = dshZstdMetaCache.get(zstdFile)
        if (cached && cached.fingerprint === fp) {
            return cached.value
        }
        const compressed = await readFile(zstdFile)
        const decoded = Buffer.from(await zstdDecompressAsync(compressed)).toString('utf8')
        let cwd: string | null = null
        let title: string | null = null
        let lastUserMessage: string | null = null
        let isSubagent = false
        let hasUserMessage = false
        for (const line of decoded.split(/\r?\n/)) {
            if (!line.trim()) continue
            try {
                const record = asRecord(JSON.parse(line))
                const type = asNonEmptyString(record?.type)
                const data = asRecord(record?.data)
                if (!cwd) {
                    cwd = asNonEmptyString(data?.cwd)
                        ?? asNonEmptyString(data?.workspacePath)
                        ?? asNonEmptyString(data?.workingDirectory)
                        ?? asNonEmptyString(asRecord(data?.identity)?.cwd)
                        ?? asNonEmptyString(asRecord(data?.workspace)?.path)
                        ?? asNonEmptyString(record?.cwd)
                }
                if (!type || !data) continue
                if (type === 'subagent/descriptor') isSubagent = true
                if (type === 'session/title') {
                    const t = asNonEmptyString(data.title)
                    if (t) title = t
                }
                if (type === 'user/message') {
                    const { text: rawText } = extractDshContentParts(data.content)
                    const text = sanitizeDshUserText(rawText)
                    if (text) {
                        hasUserMessage = true
                        lastUserMessage = text
                        if (!title) title = text
                    }
                }
            } catch { /* ignore */ }
        }
        const value = { cwd, title, lastUserMessage, isSubagent, hasUserMessage }
        dshZstdMetaCache.set(zstdFile, { fingerprint: fp, value })
        return value
    } catch {
        return { cwd: null, title: null, lastUserMessage: null, isSubagent: false, hasUserMessage: false }
    }
}

async function scanSingleDshHome(dshHome: string, limit: number, activeDshHome: string): Promise<LocalAgentSessionSummary[]> {
    const storagesDir = join(dshHome, 'storages')
    const sessionsRoot = join(dshHome, 'sessions')
    const workspaceFile = join(storagesDir, 'workspace.json')
    const projCacheFile = join(storagesDir, 'session_projcache.json')
    const projCacheShardsDir = join(storagesDir, 'session_projcache', 'sessions')
    if (!existsSync(projCacheFile) && !existsSync(projCacheShardsDir) && !existsSync(workspaceFile) && !existsSync(sessionsRoot)) return []

    const fingerprint = `${limit}:${activeDshHome.toLowerCase()}:${await statFingerprint([workspaceFile, projCacheFile, projCacheShardsDir, sessionsRoot])}`
    const cached = dshHomeCache.get(dshHome)
    if (cached && cached.fingerprint === fingerprint) {
        return cached.value
    }

    const archivedIds = new Set<string>()
    const guiSessionCwds = new Map<string, string>()
    const cwdByEncodedDir = new Map<string, string>()
    if (existsSync(workspaceFile)) {
        try {
            const ws = asRecord(JSON.parse(await readFile(workspaceFile, 'utf8')))
            const globalObj = asRecord(ws?.global)
            if (Array.isArray(globalObj?.archivedSessionIds)) {
                for (const id of globalObj.archivedSessionIds) {
                    if (typeof id === 'string' && id) archivedIds.add(id)
                }
            }
            const tables = asRecord(ws?.tables)
            const workspaces = asRecord(tables?.workspaces)
            if (workspaces) {
                for (const entry of Object.values(workspaces)) {
                    const rec = asRecord(entry)
                    const wsPath = asNonEmptyString(rec?.path)
                    if (wsPath) cwdByEncodedDir.set(encodeDshProjectDir(wsPath).toLowerCase(), wsPath)
                    if (Array.isArray(rec?.sessionIds)) {
                        for (const id of rec.sessionIds) {
                            if (typeof id === 'string' && id && wsPath) guiSessionCwds.set(id, wsPath)
                        }
                    }
                }
            }
        } catch {
            // ignore malformed workspace.json
        }
    }

    const projCacheSessions = new Map<string, Record<string, unknown>>()
    const registerProjCacheEntry = (sessionId: string, rec: Record<string, unknown>) => {
        if (!sessionId) return
        projCacheSessions.set(sessionId, rec)
        const cwd = asNonEmptyString(asRecord(rec.identity)?.cwd) ?? asNonEmptyString(rec.cwd)
        if (cwd) cwdByEncodedDir.set(encodeDshProjectDir(cwd).toLowerCase(), cwd)
    }
    if (existsSync(projCacheFile)) {
        try {
            const cache = asRecord(JSON.parse(await readFile(projCacheFile, 'utf8')))
            const tables = asRecord(cache?.tables)
            const sessions = asRecord(tables?.sessions)
            if (sessions) {
                for (const [sessionId, rawEntry] of Object.entries(sessions)) {
                    const rec = asRecord(rawEntry)
                    if (sessionId && rec) registerProjCacheEntry(sessionId, rec)
                }
            }
        } catch {
            // ignore malformed session_projcache.json
        }
    }
    // FR-2.4: Merge new sharded per-session cache files (`storages/session_projcache/sessions/*.json`).
    if (existsSync(projCacheShardsDir)) {
        try {
            for (const entry of await readdir(projCacheShardsDir, { withFileTypes: true })) {
                if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue
                try {
                    const shard = asRecord(JSON.parse(await readFile(join(projCacheShardsDir, entry.name), 'utf8')))
                    if (!shard) continue
                    const identity = asRecord(shard.identity)
                    const sessionId = asNonEmptyString(identity?.sessionId)
                        ?? asNonEmptyString(identity?.id)
                        ?? asNonEmptyString(shard.sessionId)
                        ?? asNonEmptyString(shard.id)
                        ?? entry.name.replace(/\.json$/i, '')
                    if (sessionId) registerProjCacheEntry(sessionId, shard)
                } catch { /* ignore individual malformed shard */ }
            }
        } catch { /* ignore unreadable shards dir */ }
    }

    const candidates = new Map<string, { cwd: string; file: string; fromGui: boolean }>()
    for (const [sessionId, entry] of projCacheSessions) {
        const cwd = asNonEmptyString(asRecord(entry.identity)?.cwd) ?? asNonEmptyString(entry.cwd)
        if (!cwd) continue
        const file = await findDshSessionFile(dshHome, sessionId, cwd)
        if (file) candidates.set(sessionId, { cwd, file, fromGui: guiSessionCwds.has(sessionId) })
    }
    for (const [sessionId, wsPath] of guiSessionCwds) {
        if (candidates.has(sessionId)) continue
        const file = await findDshSessionFile(dshHome, sessionId, wsPath)
        if (file) candidates.set(sessionId, { cwd: wsPath, file, fromGui: true })
    }
    if (existsSync(sessionsRoot)) {
        try {
            for (const projEntry of await readdir(sessionsRoot, { withFileTypes: true })) {
                if (!projEntry.isDirectory()) continue
                let mappedCwd = cwdByEncodedDir.get(projEntry.name.toLowerCase()) ?? null
                const projPath = join(sessionsRoot, projEntry.name)
                for (const sessEntry of await readdir(projPath, { withFileTypes: true })) {
                    if (!sessEntry.isDirectory() || candidates.has(sessEntry.name)) continue
                    const file = join(projPath, sessEntry.name, 'session.v4.jsonl.zstd')
                    if (!existsSync(file)) continue
                    if (!mappedCwd) {
                        const peek = await peekDshSessionMeta(file)
                        if (peek.cwd) {
                            mappedCwd = peek.cwd
                            cwdByEncodedDir.set(projEntry.name.toLowerCase(), peek.cwd)
                        }
                    }
                    if (mappedCwd) {
                        candidates.set(sessEntry.name, { cwd: mappedCwd, file, fromGui: guiSessionCwds.has(sessEntry.name) })
                    }
                }
            }
        } catch { /* ignore */ }
    }

    const sameAsActiveHome = dshHome.toLowerCase() === activeDshHome.toLowerCase()
    const summaries: LocalAgentSessionSummary[] = []
    for (const [sessionId, cand] of candidates) {
        if (!sessionId || archivedIds.has(sessionId)) continue
        const entry = projCacheSessions.get(sessionId)
        const identity = asRecord(entry?.identity)
        const rows = asRecord(entry?.rows)
        const listMeta = asRecord(asRecord(rows?.sessionListMetadata)?.val)
        if (listMeta?.blank === true) continue
        const subagentVal = asRecord(asRecord(rows?.subagent)?.val)
        if (subagentVal && (subagentVal.mode || subagentVal.parentSessionId || subagentVal.descriptor)) continue

        let titleVal = asNonEmptyString(asRecord(rows?.title)?.val)
        if (titleVal && (titleVal.toLowerCase() === 'undefined' || titleVal.toLowerCase() === 'null')) {
            titleVal = null
        }
        let lastUserMessage: string | null = null
        let fileSize = 0
        let fileMtime = 0
        try {
            const st = await stat(cand.file)
            fileSize = st.size
            fileMtime = st.mtimeMs
        } catch { /* ignore */ }
        // Always peek small/untitled DSH zstd files so 0-message empty shells (e.g. 320B header) are never synced (#4, #17)
        if (!entry || !titleVal || fileSize < 1024) {
            const peek = await peekDshSessionMeta(cand.file)
            if (peek.isSubagent || !peek.hasUserMessage) continue
            if (!titleVal && peek.title && peek.title.toLowerCase() !== 'undefined') titleVal = peek.title
            if (peek.lastUserMessage) lastUserMessage = truncateText(peek.lastUserMessage, 140)
        }

        const createdAt = parseIsoOrEpochMs(identity?.createdAt, 0)
        const lastPromptAt = parseIsoOrEpochMs(listMeta?.lastPromptAt, 0)
        const modifiedAt = Math.max(lastPromptAt, fileMtime, createdAt) || Date.now()

        summaries.push({
            flavor: 'dsh',
            nativeSessionId: sessionId,
            title: truncateText(titleVal ?? basename(cand.cwd) ?? sessionId.slice(0, 12), 80),
            lastUserMessage,
            cwd: normalizeWindowsDrive(cand.cwd),
            file: cand.file,
            modifiedAt,
            origin: cand.fromGui ? 'local-gui' : 'local-cli',
            resumable: sameAsActiveHome
        })
    }

    const sorted = summaries.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, limit)
    dshHomeCache.set(dshHome, { fingerprint, value: sorted })
    return sorted
}

export async function listLocalAgentSessionSummaries(
    options: LocalAgentSessionsScanOptions = {}
): Promise<LocalAgentSessionSummary[]> {
    const flavors = new Set<LocalAgentSessionFlavor>(options.flavors ?? ['agy', 'codex', 'dsh'])
    const limit = Math.min(200, Math.max(1, options.limit ?? DEFAULT_LOCAL_SESSION_LIMIT))
    const deduped = new Map<string, LocalAgentSessionSummary>()

    const upsert = (session: LocalAgentSessionSummary) => {
        const key = `${session.flavor}:${session.nativeSessionId}`
        const existing = deduped.get(key)
        if (!existing || existing.modifiedAt < session.modifiedAt || (!existing.resumable && session.resumable)) {
            deduped.set(key, session)
        }
    }

    if (flavors.has('codex')) {
        for (const item of await scanCodexLocalSessions(limit, options.codexHome)) {
            upsert(item)
        }
    }

    if (flavors.has('agy')) {
        const homes = options.agyHomes ?? defaultAgyHomes()
        for (const agyHome of homes) {
            const items = await scanSingleAgyHome(agyHome, limit)
            for (const item of items) upsert(item)
        }
    }

    if (flavors.has('dsh')) {
        const homes = options.dshHomes ?? defaultDshHomes()
        const activeDshHome = options.activeDshHome ?? process.env.DSH_HOME?.trim() ?? join(homedir(), '.dsh')
        for (const dshHome of homes) {
            for (const item of await scanSingleDshHome(dshHome, limit, activeDshHome)) {
                upsert(item)
            }
        }
    }

    return Array.from(deduped.values()).sort((a, b) => b.modifiedAt - a.modifiedAt)
}

async function loadAgyTranscriptMessages(conversationId: string, transcriptPath: string): Promise<LocalAgentImportedMessage[]> {
    if (!existsSync(transcriptPath)) return []
    let raw: string
    try {
        raw = await readFile(transcriptPath, 'utf8')
    } catch {
        return []
    }

    const messages: LocalAgentImportedMessage[] = []
    let pendingToolCalls: Array<{ name: string; args: Record<string, unknown> }> = []
    const lines = raw.split(/\r?\n/).filter(Boolean)

    for (let index = 0; index < lines.length; index += 1) {
        let entry: Record<string, unknown> | null = null
        try {
            entry = asRecord(JSON.parse(lines[index]))
        } catch {
            continue
        }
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
            messages.push({
                localId,
                createdAt,
                content: {
                    role: 'user',
                    content: { type: 'text', text },
                    meta: { sentFrom: 'cli' }
                }
            })
            continue
        }

        if (type === 'PLANNER_RESPONSE') {
            if (Array.isArray(entry.tool_calls)) {
                pendingToolCalls = entry.tool_calls
                    .map((item) => asRecord(item))
                    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item.name === 'string'))
                    .map((item) => ({
                        name: String(item.name),
                        args: asRecord(item.args) ?? {}
                    }))
            } else {
                pendingToolCalls = []
            }
            if (content.trim()) {
                messages.push({
                    localId,
                    createdAt,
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
        messages.push({
            localId,
            createdAt,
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
        if (rec.type === 'text' && typeof rec.text === 'string') {
            textParts.push(rec.text)
        } else if ((rec.type === 'reasoning' || rec.type === 'thinking') && typeof rec.text === 'string') {
            reasoningParts.push(rec.text)
        }
    }
    return {
        text: textParts.join('\n').trim(),
        reasoning: reasoningParts.join('\n').trim()
    }
}

function parseDshJsonArg(raw: unknown): unknown {
    if (typeof raw !== 'string') return raw
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return raw
    try { return JSON.parse(trimmed) } catch { return raw }
}

async function loadDshTranscriptMessages(sessionId: string, zstdFile: string): Promise<LocalAgentImportedMessage[]> {
    if (!existsSync(zstdFile)) return []
    let decoded: string
    try {
        const compressed = await readFile(zstdFile)
        decoded = Buffer.from(await zstdDecompressAsync(compressed)).toString('utf8')
    } catch {
        return []
    }

    const messages: LocalAgentImportedMessage[] = []
    const lines = decoded.split(/\r?\n/).filter(Boolean)
    for (let index = 0; index < lines.length; index += 1) {
        let record: Record<string, unknown> | null = null
        try {
            record = asRecord(JSON.parse(lines[index]))
        } catch {
            continue
        }
        if (!record) continue
        const type = asNonEmptyString(record.type)
        const data = asRecord(record.data)
        if (!type || !data) continue
        const seq = typeof record.seq === 'number' ? record.seq : index
        const createdAt = parseIsoOrEpochMs(record.time, Date.now() - (lines.length - index) * 1000)

        if (type === 'user/message') {
            const { text: rawText } = extractDshContentParts(data.content)
            const text = sanitizeDshUserText(rawText)
            if (!text) continue
            messages.push({
                localId: `local:dsh:${sessionId}:${seq}`,
                createdAt,
                content: {
                    role: 'user',
                    content: { type: 'text', text },
                    meta: { sentFrom: 'cli' }
                }
            })
            continue
        }

        if (type === 'assistant/message') {
            const msgObj = asRecord(data.message)
            const { text, reasoning } = extractDshContentParts(msgObj?.content)
            if (reasoning) {
                messages.push({
                    localId: `local:dsh:${sessionId}:${seq}:reasoning`,
                    createdAt,
                    content: {
                        role: 'agent',
                        content: {
                            type: AGENT_MESSAGE_PAYLOAD_TYPE,
                            data: { type: 'reasoning', message: reasoning, id: `${sessionId}:${seq}:reasoning` }
                        },
                        meta: { sentFrom: 'cli' }
                    }
                })
            }
            if (text) {
                messages.push({
                    localId: `local:dsh:${sessionId}:${seq}`,
                    createdAt,
                    content: {
                        role: 'agent',
                        content: {
                            type: AGENT_MESSAGE_PAYLOAD_TYPE,
                            data: { type: 'message', message: text, id: `${sessionId}:${seq}` }
                        },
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
            messages.push({
                localId: `local:dsh:${sessionId}:${seq}`,
                createdAt,
                content: {
                    role: 'agent',
                    content: {
                        type: AGENT_MESSAGE_PAYLOAD_TYPE,
                        data: {
                            type: 'tool-call',
                            name,
                            callId,
                            input: parseDshJsonArg(data.arguments),
                            id: `${sessionId}:${seq}`
                        }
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
            messages.push({
                localId: `local:dsh:${sessionId}:${seq}`,
                createdAt,
                content: {
                    role: 'agent',
                    content: {
                        type: AGENT_MESSAGE_PAYLOAD_TYPE,
                        data: {
                            type: 'tool-call-result',
                            callId,
                            output: text || msgObj?.content || '',
                            id: `${sessionId}:${seq}`
                        }
                    },
                    meta: { sentFrom: 'cli' }
                }
            })
        }
    }

    return messages
}

export async function loadLocalAgentSessionMessages(
    flavor: LocalAgentSessionFlavor,
    nativeSessionId: string,
    options: LocalAgentSessionsScanOptions = {}
): Promise<{ session: LocalAgentSessionSummary; messages: LocalAgentImportedMessage[] } | null> {
    const id = nativeSessionId.trim()
    if (!id) return null

    if (flavor === 'codex') {
        const previousEnv = process.env.CODEX_HOME
        if (options.codexHome) process.env.CODEX_HOME = options.codexHome
        try {
            const loaded = listLocalCodexSessionsWithMessagesByIds(new Set([id]))[0]
            if (!loaded) return null
            const baseTime = Math.max(0, loaded.modifiedAt - loaded.messages.length * 1000)
            const messages: LocalAgentImportedMessage[] = loaded.messages.map((content, index) => ({
                localId: `local:codex:${loaded.id}:${index}`,
                createdAt: baseTime + index * 1000,
                content
            }))
            return {
                session: {
                    flavor: 'codex',
                    nativeSessionId: loaded.id,
                    title: loaded.title,
                    lastUserMessage: loaded.lastUserMessage ?? null,
                    cwd: loaded.cwd ? normalizeWindowsDrive(loaded.cwd) : null,
                    file: loaded.file,
                    modifiedAt: loaded.modifiedAt,
                    origin: classifyCodexOrigin(loaded),
                    resumable: true
                },
                messages
            }
        } finally {
            if (options.codexHome) {
                if (previousEnv === undefined) delete process.env.CODEX_HOME
                else process.env.CODEX_HOME = previousEnv
            }
        }
    }

    const summaries = await listLocalAgentSessionSummaries({ ...options, flavors: [flavor], limit: 200 })
    const summary = summaries.find((item) => item.nativeSessionId === id)
    if (!summary) return null

    if (flavor === 'agy') {
        const messages = await loadAgyTranscriptMessages(id, summary.file)
        return { session: summary, messages }
    }

    if (flavor === 'dsh') {
        const messages = await loadDshTranscriptMessages(id, summary.file)
        return { session: summary, messages }
    }

    return null
}

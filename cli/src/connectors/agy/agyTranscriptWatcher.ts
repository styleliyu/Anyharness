import { existsSync, watch, type FSWatcher } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { sanitizeAgyUserText } from '@hapi/protocol'

export interface AgyWatchedStepItem {
    title: string
    status: string
}

export type AgyTranscriptWatchEvent =
    | {
        type: 'planner_response'
        stepIndex: number
        content: string
        model?: string
        createdAt: string
        status: string
    }
    | {
        type: 'update_steps'
        stepIndex: number
        steps: AgyWatchedStepItem[]
        createdAt: string
    }
    | {
        type: 'user_input'
        stepIndex: number
        text: string
        createdAt: string
    }

export interface AgyTranscriptWatcherOptions {
    conversationId: string
    /** Explicit file path override (defaults to `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`). */
    filePath?: string
    homeDir?: string
    /** Polling fallback interval in ms (default 500ms). */
    pollIntervalMs?: number
    /** Start reading from EOF so existing history is not replayed (default true). */
    startFromEnd?: boolean
    onEvent: (event: AgyTranscriptWatchEvent) => void
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function parseStepsArray(raw: unknown): AgyWatchedStepItem[] {
    if (!Array.isArray(raw)) return []
    const steps: AgyWatchedStepItem[] = []
    for (const item of raw) {
        const rec = asRecord(item)
        if (!rec) continue
        const title = typeof rec.title === 'string' ? rec.title.trim() : ''
        const status = typeof rec.status === 'string' ? rec.status.trim() : 'pending'
        if (title) steps.push({ title, status })
    }
    return steps
}

export function resolveAgyDesktopTranscriptPath(conversationId: string, homeDir: string = homedir()): string {
    return join(homeDir, '.gemini', 'antigravity', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl')
}

/**
 * Pure parser converting a single `transcript.jsonl` line into authoritative watch events
 * (`PLANNER_RESPONSE` with complete Markdown, `UPDATE_STEPS` step lists, or sanitized `USER_INPUT`).
 */
export function parseAgyTranscriptWatchLine(line: string, fallbackStepIndex = 0): AgyTranscriptWatchEvent[] {
    const trimmed = line.trim()
    if (!trimmed) return []
    let entry: Record<string, unknown> | null = null
    try {
        entry = asRecord(JSON.parse(trimmed))
    } catch {
        return []
    }
    if (!entry) return []
    const type = typeof entry.type === 'string' ? entry.type.trim() : ''
    if (!type) return []

    const stepIndex = typeof entry.step_index === 'number' && Number.isFinite(entry.step_index)
        ? entry.step_index
        : fallbackStepIndex
    const createdAt = typeof entry.created_at === 'string' ? entry.created_at : ''
    const status = typeof entry.status === 'string' ? entry.status : 'DONE'
    const events: AgyTranscriptWatchEvent[] = []

    if (type === 'USER_INPUT') {
        const rawContent = typeof entry.content === 'string' ? entry.content : ''
        const text = sanitizeAgyUserText(rawContent)
        if (text) {
            events.push({ type: 'user_input', stepIndex, text, createdAt })
        }
        return events
    }

    if (type === 'PLANNER_RESPONSE') {
        const content = typeof entry.content === 'string' ? entry.content : ''
        const model = typeof entry.model === 'string' && entry.model.trim() ? entry.model.trim() : undefined
        if (content.trim()) {
            events.push({
                type: 'planner_response',
                stepIndex,
                content,
                ...(model ? { model } : {}),
                createdAt,
                status,
            })
        }
        if (Array.isArray(entry.tool_calls)) {
            for (const rawCall of entry.tool_calls) {
                const call = asRecord(rawCall)
                if (!call) continue
                const name = typeof call.name === 'string' ? call.name.trim().toLowerCase() : ''
                if (name === 'update_steps' || name === 'default_api:update_steps') {
                    const args = asRecord(call.args) ?? asRecord(call.arguments)
                    const steps = parseStepsArray(args?.steps)
                    if (steps.length > 0) {
                        events.push({ type: 'update_steps', stepIndex, steps, createdAt })
                    }
                }
            }
        }
        return events
    }

    if (type === 'UPDATE_STEPS') {
        let steps = parseStepsArray(entry.steps)
        if (steps.length === 0 && typeof entry.content === 'string' && entry.content.trim().startsWith('{')) {
            try {
                const parsedContent = asRecord(JSON.parse(entry.content))
                steps = parseStepsArray(parsedContent?.steps)
            } catch { /* ignore */ }
        }
        if (steps.length > 0) {
            events.push({ type: 'update_steps', stepIndex, steps, createdAt })
        }
    }

    return events
}

/**
 * FR-2.1: Incremental byte-offset watcher for Antigravity Desktop's native `transcript.jsonl`.
 * Combines `fs.watch` with a 500ms polling fallback so newly flushed `PLANNER_RESPONSE`
 * (full authoritative Markdown) and `UPDATE_STEPS` reach mobile promptly with zero SQLite double storage.
 */
export class AgyTranscriptWatcher {
    readonly filePath: string
    private readonly pollIntervalMs: number
    private readonly startFromEnd: boolean
    private readonly onEvent: (event: AgyTranscriptWatchEvent) => void

    private offset = 0
    private lineCarry = ''
    private lineCounter = 0
    private reading = false
    private rerunRequested = false
    private stopped = false
    private watcher: FSWatcher | null = null
    private pollTimer: ReturnType<typeof setInterval> | null = null

    constructor(options: AgyTranscriptWatcherOptions) {
        this.filePath = options.filePath ?? resolveAgyDesktopTranscriptPath(options.conversationId, options.homeDir)
        this.pollIntervalMs = options.pollIntervalMs ?? 500
        this.startFromEnd = options.startFromEnd !== false
        this.onEvent = options.onEvent
    }

    get byteOffset(): number {
        return this.offset
    }

    async start(): Promise<void> {
        this.stopped = false
        if (this.startFromEnd && existsSync(this.filePath)) {
            try {
                const st = await stat(this.filePath)
                this.offset = st.size
            } catch {
                this.offset = 0
            }
        }
        this.attachFsWatcher()
        if (this.pollIntervalMs > 0) {
            this.pollTimer = setInterval(() => {
                if (!this.watcher) this.attachFsWatcher()
                void this.pollNow()
            }, this.pollIntervalMs)
            this.pollTimer.unref?.()
        }
        if (!this.startFromEnd) {
            await this.pollNow()
        }
    }

    stop(): void {
        this.stopped = true
        if (this.pollTimer) {
            clearInterval(this.pollTimer)
            this.pollTimer = null
        }
        if (this.watcher) {
            try { this.watcher.close() } catch { /* ignore */ }
            this.watcher = null
        }
    }

    async pollNow(): Promise<number> {
        if (this.stopped) return 0
        if (this.reading) {
            this.rerunRequested = true
            return 0
        }
        this.reading = true
        let emittedCount = 0
        try {
            do {
                this.rerunRequested = false
                if (!existsSync(this.filePath)) break
                let st
                try {
                    st = await stat(this.filePath)
                } catch {
                    break
                }
                if (st.size < this.offset) {
                    // File rotated or truncated
                    this.offset = 0
                    this.lineCarry = ''
                }
                if (st.size === this.offset) break
                const toRead = st.size - this.offset
                const buf = Buffer.alloc(toRead)
                const handle = await open(this.filePath, 'r')
                let bytesRead = 0
                try {
                    const res = await handle.read(buf, 0, toRead, this.offset)
                    bytesRead = res.bytesRead
                } finally {
                    await handle.close()
                }
                if (bytesRead <= 0) break
                this.offset += bytesRead
                const chunk = this.lineCarry + buf.subarray(0, bytesRead).toString('utf8')
                const lines = chunk.split(/\r?\n/)
                this.lineCarry = lines.pop() ?? ''
                for (const line of lines) {
                    const parsed = parseAgyTranscriptWatchLine(line, this.lineCounter++)
                    for (const ev of parsed) {
                        emittedCount += 1
                        try { this.onEvent(ev) } catch { /* isolate consumer errors */ }
                    }
                }
            } while (this.rerunRequested && !this.stopped)
        } catch {
            // Non-fatal: retry on next watch/poll tick
        } finally {
            this.reading = false
        }
        return emittedCount
    }

    private attachFsWatcher(): void {
        if (this.stopped || this.watcher) return
        const watchDir = dirname(this.filePath)
        if (!existsSync(watchDir)) return
        try {
            this.watcher = watch(watchDir, { persistent: false }, (_eventType, filename) => {
                if (this.stopped) return
                if (!filename || String(filename).toLowerCase() === 'transcript.jsonl') {
                    void this.pollNow()
                }
            })
            this.watcher.on('error', () => {
                try { this.watcher?.close() } catch { /* ignore */ }
                this.watcher = null
            })
        } catch {
            this.watcher = null
        }
    }
}

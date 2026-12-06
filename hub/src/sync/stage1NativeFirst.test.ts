import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { Store } from '../store'
import { LiveStreamBuffer } from './liveStreamBuffer'
import { NativeTranscriptReader } from './nativeTranscriptReader'
import { clearNativeUsageCache, getNativeUsageSummary, recordLiveUsageEvent } from './usageService'
import { registerSessionHandlers } from '../socket/handlers/cli/sessionHandlers'
import type { CliSocketWithData } from '../socket/socketTypes'
import { createStorageRoutes } from '../web/routes/storage'
import { Hono } from 'hono'
import type { WebAppEnv } from '../web/middleware/auth'

class FakeSocket {
    id = 'sock-1'
    data: { namespace?: string } = { namespace: 'default' }
    handlers = new Map<string, (...args: unknown[]) => void>()
    emitted: Array<{ event: string; payload: unknown }> = []

    on(event: string, fn: (...args: unknown[]) => void) {
        this.handlers.set(event, fn)
    }
    emit(event: string, payload: unknown) {
        this.emitted.push({ event, payload })
    }
    to(_room: string) {
        return { emit: (event: string, payload: unknown) => this.emitted.push({ event, payload }) }
    }
    trigger(event: string, ...args: unknown[]) {
        this.handlers.get(event)?.(...args)
    }
}

describe('v0.11.0 Stage 1 · native-first streaming, transcript reading, usage & v39 schema', () => {
    it('LiveStreamBuffer supports afterSeq replay, overflow truncation, grace period & AntiEchoCache', () => {
        const buf = new LiveStreamBuffer(3, 10_000, 30_000)
        expect(buf.append('s1', { role: 'agent', content: { text: 'm1' } }, { localId: 'l1' })?.seq).toBe(1)
        expect(buf.append('s1', { role: 'agent', content: { text: 'm2' } }, { localId: 'l2' })?.seq).toBe(2)
        expect(buf.isWithinGracePeriod('s1')).toBe(true)
        buf.markDiskConfirmed('s1', 'native-1', Date.now())
        expect(buf.isWithinGracePeriod('s1')).toBe(true) // within 10s grace after last write

        expect(buf.append('s1', { role: 'agent', content: { text: 'm3' } }, { localId: 'l3' })?.seq).toBe(3)
        expect(buf.append('s1', { role: 'agent', content: { text: 'm4' } }, { localId: 'l4' })?.seq).toBe(4)

        const full = buf.getAfterSeq('s1', 0)
        expect(full.truncated).toBe(true)
        expect(full.messages.map(m => m.seq)).toEqual([2, 3, 4])

        const delta = buf.getAfterSeq('s1', 2)
        expect(delta.truncated).toBe(false)
        expect(delta.messages.map(m => m.seq)).toEqual([3, 4])

        // Anti-echo suppression
        buf.antiEcho.mark('s1', 'fp-abc')
        expect(buf.append('s1', { role: 'agent', content: { text: 'echo' } }, { antiEchoFingerprint: 'fp-abc' })).toBeNull()
        expect(buf.getStats().antiEchoHits).toBe(1)
    })

    it('native-first agent streaming writes 0 rows to SQLite messages while forwarding SSE', () => {
        const store = new Store(':memory:')
        const liveStreamBuffer = new LiveStreamBuffer()
        const events: unknown[] = []
        try {
            const session = store.sessions.getOrCreateSession('native-codex', { flavor: 'codex', path: 'D:\\work\\app' }, null, 'default')
            const sock = new FakeSocket()
            registerSessionHandlers(sock as unknown as CliSocketWithData, {
                store,
                liveStreamBuffer,
                resolveSessionAccess: (sid) => {
                    const row = store.sessions.getSession(sid)
                    return row ? { ok: true, value: row } : { ok: false, reason: 'not-found' }
                },
                emitAccessError: () => {},
                onWebappEvent: (ev) => events.push(ev)
            })

            sock.trigger('message', {
                sid: session.id,
                localId: 'stream-1',
                message: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'hello world' } } }
            })
            sock.trigger('message', {
                sid: session.id,
                localId: 'stream-2',
                message: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'second chunk' } } }
            })

            // ZERO SQLite message writes for native-first process messages!
            expect(store.messages.countMessages(session.id)).toBe(0)
            // Buffered in memory & broadcast to SSE
            expect(liveStreamBuffer.getAll(session.id)).toHaveLength(2)
            expect(events.filter((e: any) => e.type === 'message-received')).toHaveLength(2)
        } finally {
            store.close()
        }
    })

    it('NativeTranscriptReader reads AGY/DSH/Codex asynchronously, expands AGY truncated output, and falls back to SQLite', async () => {
        const root = mkdtempSync(join(tmpdir(), 'hapi-native-reader-'))
        try {
            // 1. AGY transcript + transcript_full.jsonl
            const agyHome = join(root, 'agy')
            const agyLogs = join(agyHome, 'brain', 'conv-1', '.system_generated', 'logs')
            mkdirSync(agyLogs, { recursive: true })
            writeFileSync(join(agyLogs, 'transcript.jsonl'), [
                JSON.stringify({ type: 'USER_INPUT', step_index: 1, created_at: '2026-12-05T10:00:00Z', content: 'check logs' }),
                JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, created_at: '2026-12-05T10:00:02Z', model: 'gemini-3-pro', content: 'Checking...', tool_calls: [{ name: 'run_command', args: { cmd: 'ls' } }] }),
                JSON.stringify({ type: 'TOOL_RESULT', step_index: 3, created_at: '2026-12-05T10:00:03Z', content: 'truncated preview...', truncated_fields: ['content'] })
            ].join('\n'))
            writeFileSync(join(agyLogs, 'transcript_full.jsonl'), [
                JSON.stringify({ type: 'TOOL_RESULT', step_index: 3, content: 'FULL UNTRUNCATED TOOL OUTPUT LINE 1\nLINE 2' })
            ].join('\n'))

            // 2. DSH zstd session
            const dshHome = join(root, 'dsh')
            const dshDir = join(dshHome, 'sessions', '--D-work--', 'dsh-sess-1')
            mkdirSync(dshDir, { recursive: true })
            const dshJsonl = [
                JSON.stringify({ type: 'user/message', seq: 1, time: 1733400000000, data: { content: 'hi dsh' } }),
                JSON.stringify({ type: 'assistant/message', seq: 2, time: 1733400001000, data: { message: { content: [{ type: 'text', text: 'hello from dsh native zstd' }] } } })
            ].join('\n')
            writeFileSync(join(dshDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(dshJsonl, 'utf8')))

            const reader = new NativeTranscriptReader({ agyHomes: [agyHome], dshHomes: [dshHome] })
            const agySession = {
                id: 'hapi-agy-1',
                updatedAt: Date.now(),
                metadata: { flavor: 'agy', agySessionId: 'conv-1', path: 'D:\\work' }
            } as any
            const agyPage = await reader.getMessagesPage(agySession, { limit: 50 })
            expect(agyPage?.source).toBe('native')
            expect(agyPage?.messages).toHaveLength(3)
            expect(agyPage?.messages[0]?.localId).toBe('local:agy:conv-1:1')
            expect((agyPage?.messages[2]?.content as any).content.data.truncated).toBe(true)

            const expanded = await reader.readAgyFullOutput(agySession, { localId: 'local:agy:conv-1:3' })
            expect(expanded.found).toBe(true)
            expect(expanded.content).toContain('FULL UNTRUNCATED TOOL OUTPUT')

            const dshSession = {
                id: 'hapi-dsh-1',
                updatedAt: Date.now(),
                metadata: { flavor: 'dsh', dshSessionId: 'dsh-sess-1', path: 'D:\\work' }
            } as any
            const dshPage = await reader.getMessagesPage(dshSession, { limit: 50 })
            expect(dshPage?.source).toBe('native')
            expect(dshPage?.messages).toHaveLength(2)

            // Search recent native transcripts
            const search = await reader.searchRecentNativeTranscripts([agySession, dshSession], 'native zstd', { budgetMs: 1500 })
            expect(search.hits).toHaveLength(1)
            expect(search.hits[0]?.sessionId).toBe('hapi-dsh-1')
            expect(search.scannedScope).toContain('原生会话')

            // Missing native file falls back cleanly to SQLite
            const missingSession = {
                id: 'hapi-missing',
                updatedAt: Date.now(),
                metadata: { flavor: 'codex', codexSessionId: 'does-not-exist', path: 'D:\\work' }
            } as any
            const fallback = await reader.getMessagesPage(missingSession, { limit: 10 }, {
                sqliteFallback: () => ({
                    messages: [{ id: 'legacy-1', seq: 1, localId: 'l-legacy', content: { role: 'user', content: { type: 'text', text: 'old' } }, createdAt: 1000, invokedAt: 1000 }],
                    hasMore: false,
                    nextBefore: null,
                    nextAfter: null,
                    epoch: 0,
                    source: 'sqlite-fallback'
                })
            })
            expect(fallback?.source).toBe('sqlite-fallback')
            expect(fallback?.messages).toHaveLength(1)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('extracts native tokens for Codex/AGY and DSH billing balance + live ACP usage', async () => {
        clearNativeUsageCache()
        const root = mkdtempSync(join(tmpdir(), 'hapi-native-usage-'))
        try {
            const codexHome = join(root, 'codex')
            const codexDay = join(codexHome, 'sessions', '2026', '12', '05')
            mkdirSync(codexDay, { recursive: true })
            writeFileSync(join(codexDay, 'rollout-1.jsonl'), [
                JSON.stringify({ type: 'turn_context', timestamp: Date.now(), payload: { model: 'gpt-5.4' } }),
                JSON.stringify({ type: 'event_msg', timestamp: Date.now(), payload: { type: 'token_count', info: { model_context_window: 258400, total_token_usage: { input_tokens: 1200, cached_input_tokens: 300, output_tokens: 400 } } } })
            ].join('\n'))

            const agyHome = join(root, 'agy')
            const agyLogs = join(agyHome, 'brain', 'c1', '.system_generated', 'logs')
            mkdirSync(agyLogs, { recursive: true })
            writeFileSync(join(agyLogs, 'transcript.jsonl'), [
                JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: Date.now(), model: 'gemini-3-pro', input_tokens: 500, cache_read_tokens: 100, output_tokens: 200, context_window: 1000000 })
            ].join('\n'))

            const dshHome = join(root, 'dsh')
            mkdirSync(dshHome, { recursive: true })
            writeFileSync(join(dshHome, '.dshw-usage.json'), JSON.stringify({
                lastBalance: 88.5,
                todayUsage: 3.25,
                totalInputTokens: 1000,
                totalOutputTokens: 250,
                updatedAt: Date.now()
            }))

            recordLiveUsageEvent('dsh', {
                role: 'agent',
                content: {
                    type: 'acp',
                    data: { type: 'usage', model: 'deepseek-chat', inputTokens: 300, outputTokens: 100, contextWindowTokens: 131072 }
                }
            })

            const summary = await getNativeUsageSummary('all', 'UTC', { codexHome, agyHomes: [agyHome], dshHomes: [dshHome] })
            expect(summary.sourceMode).toBe('native')
            expect(summary.totals.inputTokens).toBe(1200 + 500 + 1000 + 300)
            expect(summary.totals.outputTokens).toBe(400 + 200 + 250 + 100)
            expect(summary.dshBilling?.lastBalance).toBe(88.5)
            expect(summary.dshBilling?.todayUsage).toBe(3.25)
            expect(summary.dshBilling?.currency).toBe('CNY')
            expect(summary.contextWindowByAgent?.codex).toBe(258400)
            expect(summary.contextWindowByAgent?.agy).toBe(1000000)
            expect(summary.contextWindowByAgent?.dsh).toBe(131072)
        } finally {
            clearNativeUsageCache()
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('Schema v39 has <= 14 tables and POST /api/storage/purge-legacy-messages preserves control-plane queues', async () => {
        const store = new Store(':memory:')
        try {
            const db = (store as unknown as { db: Database }).db
            const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(r => r.name)
            const logicalTables = tables.filter(name => !/^message_content_search_(data|idx|content|docsize|config)$/.test(name))
            expect(tables).not.toContain('usage_events')
            expect(tables).not.toContain('usage_scan_state')
            // 14 core REQUIRED_TABLES + queue_operations helper table (0 dead tables)
            expect(logicalTables.length).toBeLessThanOrEqual(15)

            const session = store.sessions.getOrCreateSession('purge-test', { flavor: 'codex', path: 'D:\\work' }, null, 'default')
            // 1 legacy agent message (should be purged)
            store.messages.addMessage(session.id, { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'old' } } }, 'legacy-agent-1')
            // 1 scheduled future message (control-plane, MUST be preserved!)
            store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'resume later' } }, 'sched-1', Date.now() + 3_600_000)

            const app = new Hono<WebAppEnv>()
            app.use('/api/*', async (c, next) => { c.set('namespace', 'default'); await next() })
            app.route('/api', createStorageRoutes(':memory:', store))

            const purgeRes = await app.request('/api/storage/purge-legacy-messages', { method: 'POST' })
            expect(purgeRes.status).toBe(200)
            const body = await purgeRes.json() as { ok: boolean; deletedMessages: number; remainingMessages: number }
            expect(body.ok).toBe(true)
            expect(body.deletedMessages).toBe(1)
            expect(body.remainingMessages).toBe(1)
            expect(store.messages.getMessages(session.id, 10)[0]?.localId).toBe('sched-1')
        } finally {
            store.close()
        }
    })
})

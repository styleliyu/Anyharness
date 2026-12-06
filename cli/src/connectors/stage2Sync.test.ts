import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { zstdCompress } from 'node:zlib'
import {
    isDshSystemInjectedUserMessage,
    sanitizeAgyUserText,
    sanitizeDshUserText,
} from '@hapi/protocol'
import { AgyTranscriptWatcher, type AgyTranscriptWatchEvent } from '@/connectors/agy/agyTranscriptWatcher'
import { ElectronCdpTransport } from '@/transports/cdp'
import { ANTIGRAVITY_DEFAULT_SELECTORS } from '@/connectors/agy/cdpSelectors'
import { AgyHeadlessDriver } from '@/agy/headless/agyHeadlessDriver'
import { clearLocalAgentSessionsCache, listLocalAgentSessionSummaries, loadLocalAgentSessionMessages } from '@/modules/common/localAgentSessions'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import type { AgyMode } from '@/agy/types'

const zstdCompressAsync = promisify(zstdCompress)

describe('Stage 2 · Shared AGY & DSH transcript sanitizers', () => {
    it('unwraps <USER_REQUEST>, strips metadata/settings blocks and @hapi-blobs host paths', () => {
        const raw = [
            '<USER_REQUEST>',
            '请帮我检查 @C:\\Users\\11476\\AppData\\Local\\Temp\\hapi-blobs\\abc\\screenshot.png 里的报错',
            '</USER_REQUEST>',
            '<ADDITIONAL_METADATA>',
            'The current local time is: 2026-12-06',
            '</ADDITIONAL_METADATA>',
            '<USER_SETTINGS_CHANGE>',
            'Model changed',
            '</USER_SETTINGS_CHANGE>',
        ].join('\n')
        expect(sanitizeAgyUserText(raw)).toBe('请帮我检查 里的报错')

        const onlyBlob = '<USER_REQUEST>\n@C:\\Users\\11476\\AppData\\Local\\Temp\\hapi-blobs\\id\\report.pdf\n</USER_REQUEST>'
        expect(sanitizeAgyUserText(onlyBlob)).toBe('[附件: report.pdf]')

        const orphan = 'Hello <ADDITIONAL_METADATA>secret</ADDITIONAL_METADATA> world'
        expect(sanitizeAgyUserText(orphan)).toBe('Hello world')
    })

    it('filters DSH system-injected runtime context, <system-reminder>, and <available_skills> bubbles', () => {
        expect(isDshSystemInjectedUserMessage('Current runtime context. This snapshot supersedes previous state.\nCWD: D:\\repo')).toBe(true)
        expect(isDshSystemInjectedUserMessage('<system-reminder>Always verify</system-reminder>')).toBe(true)
        expect(isDshSystemInjectedUserMessage('<available_skills>\n- git\n</available_skills>')).toBe(true)
        expect(isDshSystemInjectedUserMessage('帮我修复构建报错')).toBe(false)
        expect(sanitizeDshUserText('<system-reminder>note</system-reminder>\n修复单元测试')).toBe('修复单元测试')
        expect(sanitizeDshUserText('Current runtime context. This snapshot supersedes everything')).toBe('')
    })
})

describe('Stage 2 · AGY zero double-storage full snapshot & AgyTranscriptWatcher', () => {
    it('emits full snapshot replacements (never prev + delta concatenation) and zero live:false SQLite writes', () => {
        const transport = new ElectronCdpTransport({
            vendor: 'antigravity',
            defaultSelectors: ANTIGRAVITY_DEFAULT_SELECTORS,
        })
        const first = transport.processDomSnapshot({
            ok: true,
            rootMatchCount: 1,
            assistantMessages: ['Hello'],
            userMessages: [],
            thinking: true,
            approvalVisible: false,
        })
        const second = transport.processDomSnapshot({
            ok: true,
            rootMatchCount: 1,
            assistantMessages: ['Hello world'],
            userMessages: [],
            thinking: true,
            approvalVisible: false,
        })
        expect(first[0]).toMatchObject({ type: 'assistant_delta', mode: 'replace', fullText: 'Hello', delta: 'Hello' })
        expect(second[0]).toMatchObject({ type: 'assistant_delta', mode: 'replace', fullText: 'Hello world', delta: 'Hello world' })

        const sent: Array<{ entry: { content?: string }; opts?: { live?: boolean; replace?: boolean; localId?: string } }> = []
        const queue = new MessageQueue2<AgyMode>(() => 'default')
        const driver = new AgyHeadlessDriver({
            session: {
                sessionId: '11111111-2222-4333-8444-555555555555',
                path: process.cwd(),
                logPath: path.join(os.tmpdir(), 'agy-s2.log'),
                startedBy: 'terminal',
                thinking: false,
                queue,
                client: {
                    sessionId: 'hub-s2',
                    rpcHandlerManager: { registerHandler() {}, unregisterHandler() {} },
                    getMetadata: () => ({ sessionOrigin: 'local-gui' }),
                    updateMetadata: () => {},
                    emitMessagesConsumed: () => {},
                    sendSessionEvent: () => {},
                    emitSessionReady: () => {},
                    sendAgySessionMessage: async (entry: { content?: string }, _cid?: string, _tc?: unknown, opts?: { live?: boolean; replace?: boolean; localId?: string }) => {
                        sent.push({ entry, opts })
                    },
                },
                onThinkingChange: () => {},
                onSessionFound: () => {},
                setKillHandler: () => {},
                sendUserMessage: () => {},
                cancelRetryDelivery: null,
            } as never,
            cdpBridge: null,
        })

        // Simulate active turn receiving 3 growing full snapshots then finishing
        let resolved = false
        ;(driver as unknown as Record<string, unknown>).desktopTurnState = {
            turnKey: 'tk1',
            liveTextByStreamId: new Map<string, string>(),
            sawThinking: true,
            sawDelta: false,
            settleTimer: null,
            maxTimer: null,
            resolve: () => { resolved = true },
            settled: false,
        }
        const handleEv = (driver as unknown as { handleDesktopBridgeEvent: (e: unknown) => void }).handleDesktopBridgeEvent.bind(driver)
        handleEv({ type: 'assistant_delta', sessionId: 'hub-s2', channel: 'text', delta: '1. 第一项', fullText: '1. 第一项', mode: 'replace', streamId: 'agy-cdp-0', timestamp: 1 })
        handleEv({ type: 'assistant_delta', sessionId: 'hub-s2', channel: 'text', delta: '1. 第一项\n2. 第二项', fullText: '1. 第一项\n2. 第二项', mode: 'replace', streamId: 'agy-cdp-0', timestamp: 2 })
        ;(driver as unknown as { finishDesktopTurn: () => void }).finishDesktopTurn()

        expect(resolved).toBe(true)
        expect(sent).toHaveLength(2)
        expect(sent[0]?.entry.content).toBe('1. 第一项')
        expect(sent[1]?.entry.content).toBe('1. 第一项\n2. 第二项')
        // RL-3: EVERY CDP frame must be live: true & replace: true (zero live: false SQLite double-storage)
        expect(sent.every(s => s.opts?.live === true && s.opts?.replace === true)).toBe(true)
    })

    it('AgyTranscriptWatcher tails transcript.jsonl by byte offset and parses PLANNER_RESPONSE + UPDATE_STEPS', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-agy-watch-'))
        const filePath = path.join(tmpDir, 'transcript.jsonl')
        try {
            fs.writeFileSync(filePath, `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'old' })}\n`)
            const received: AgyTranscriptWatchEvent[] = []
            const watcher = new AgyTranscriptWatcher({
                conversationId: 'conv-1',
                filePath,
                pollIntervalMs: 0,
                startFromEnd: true,
                onEvent: (ev) => received.push(ev),
            })
            await watcher.start()
            expect(received).toHaveLength(0)

            // Append full Markdown planner response + update_steps tool call
            const line1 = JSON.stringify({
                step_index: 1,
                type: 'PLANNER_RESPONSE',
                content: '1. **Build**\n2. `test`',
                model: 'Gemini 4 Pro',
                tool_calls: [{
                    name: 'update_steps',
                    args: {
                        steps: [
                            { title: 'Build package', status: 'done' },
                            { title: 'Run smoke test', status: 'in_progress' },
                        ],
                    },
                }],
            })
            fs.appendFileSync(filePath, `${line1}\n`)
            await watcher.pollNow()
            expect(received).toHaveLength(2)
            expect(received[0]).toMatchObject({
                type: 'planner_response',
                stepIndex: 1,
                content: '1. **Build**\n2. `test`',
                model: 'Gemini 4 Pro',
            })
            expect(received[1]).toMatchObject({
                type: 'update_steps',
                steps: [
                    { title: 'Build package', status: 'done' },
                    { title: 'Run smoke test', status: 'in_progress' },
                ],
            })
            watcher.stop()
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true })
        }
    })
})

describe('Stage 2 · DSH sharded projcache & .zstd fallback cwd + system noise filtering', () => {
    it('discovers DSH sessions from session_projcache/sessions/*.json and .zstd fallback cwd while stripping injected context', async () => {
        clearLocalAgentSessionsCache()
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-dsh-disc-'))
        try {
            const dshHome = path.join(tmpDir, '.dsh')
            const shardDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')
            fs.mkdirSync(shardDir, { recursive: true })

            // Session 1: discovered via new sharded session_projcache/sessions/*.json
            const cwd1 = path.join(tmpDir, 'proj-alpha')
            fs.mkdirSync(cwd1, { recursive: true })
            const encoded1 = `--${cwd1.replace(/[:\\/]+/g, '-').replace(/^-+|-+$/g, '')}--`
            const sess1Dir = path.join(dshHome, 'sessions', encoded1, 'sess-shard-1')
            fs.mkdirSync(sess1Dir, { recursive: true })
            const zstd1 = await zstdCompressAsync(Buffer.from([
                JSON.stringify({ type: 'user/message', seq: 1, data: { content: 'Current runtime context. This snapshot supersedes earlier notes.' } }),
                JSON.stringify({ type: 'user/message', seq: 2, data: { content: 'Real prompt alpha' } }),
                JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { content: 'Reply alpha' } } }),
            ].join('\n')))
            fs.writeFileSync(path.join(sess1Dir, 'session.v4.jsonl.zstd'), zstd1)
            fs.writeFileSync(path.join(shardDir, 'sess-shard-1.json'), JSON.stringify({
                identity: { sessionId: 'sess-shard-1', cwd: cwd1, createdAt: 1_700_000_100_000 },
                rows: { title: { val: 'Shard Title' }, sessionListMetadata: { val: { lastPromptAt: 1_700_000_200_000 } } },
            }))

            // Session 2: NO projcache entry at all -> discovered via .zstd header cwd fallback
            const cwd2 = path.join(tmpDir, '.codex')
            fs.mkdirSync(cwd2, { recursive: true })
            const sess2Dir = path.join(dshHome, 'sessions', '--unknown-encoded--', 'sess-fallback-2')
            fs.mkdirSync(sess2Dir, { recursive: true })
            const zstd2 = await zstdCompressAsync(Buffer.from([
                JSON.stringify({ type: 'session/meta', seq: 0, data: { cwd: cwd2 } }),
                JSON.stringify({ type: 'user/message', seq: 1, data: { content: '<system-reminder>hidden</system-reminder>' } }),
                JSON.stringify({ type: 'user/message', seq: 2, data: { content: 'Check codex config' } }),
            ].join('\n')))
            fs.writeFileSync(path.join(sess2Dir, 'session.v4.jsonl.zstd'), zstd2)

            const summaries = await listLocalAgentSessionSummaries({
                flavors: ['dsh'],
                dshHomes: [dshHome],
                activeDshHome: dshHome,
            })
            expect(summaries.map(s => s.nativeSessionId).sort()).toEqual(['sess-fallback-2', 'sess-shard-1'])
            const fb = summaries.find(s => s.nativeSessionId === 'sess-fallback-2')!
            expect(fb.title).toBe('Check codex config')
            expect(fb.cwd?.toLowerCase()).toBe(cwd2.toLowerCase())

            const loaded = await loadLocalAgentSessionMessages('dsh', 'sess-shard-1', {
                dshHomes: [dshHome],
                activeDshHome: dshHome,
            })
            expect(loaded?.messages).toHaveLength(2)
            expect((loaded?.messages[0]?.content as { content: { text: string } }).content.text).toBe('Real prompt alpha')

            // Also verify desktop projects.cjs discovers ~/.codex when explicitly registered in DSH workspace.json
            fs.writeFileSync(path.join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
                tables: {
                    workspaces: {
                        w1: { path: cwd2, updatedAt: '2026-12-06T00:00:00Z' },
                    },
                },
            }))
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const projectsCjs = require('../../../desktop/src/services/projects.cjs') as {
                discoverAgentWorkspaces: (opts: Record<string, unknown>) => Array<{ path: string; sources: string[] }>
                clearWorkspaceDiscoveryCache: () => void
            }
            projectsCjs.clearWorkspaceDiscoveryCache()
            const workspaces = projectsCjs.discoverAgentWorkspaces({
                home: tmpDir,
                dshHomes: [dshHome],
                agyHomes: [],
                codexHome: path.join(tmpDir, '.codex-empty'),
                excludeTemp: false,
            })
            expect(workspaces.some(w => w.path.toLowerCase() === cwd2.toLowerCase())).toBe(true)
            expect(workspaces.some(w => w.path.toLowerCase() === cwd1.toLowerCase())).toBe(true)
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true })
        }
    })
})

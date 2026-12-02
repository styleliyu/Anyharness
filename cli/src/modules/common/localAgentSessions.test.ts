import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
    clearLocalAgentSessionsCache,
    listLocalAgentSessionSummaries,
    loadLocalAgentSessionMessages
} from './localAgentSessions'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    clearLocalAgentSessionsCache()
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
    }
})

describe('localAgentSessions', () => {
    it('scans and loads local Codex and DSH sessions while filtering archived/blank/subagent entries', async () => {
        const workspace = makeTempDir('anyharness-ws-')
        const codexHome = makeTempDir('anyharness-codex-')
        const dshHome = makeTempDir('anyharness-dsh-')

        // Seed Codex session (local-gui via Codex Desktop originator)
        const codexId = '11111111-1111-4111-8111-111111111111'
        const codexDir = join(codexHome, 'sessions', '2026', '12', '02')
        mkdirSync(codexDir, { recursive: true })
        writeFileSync(join(codexDir, `rollout-${codexId}.jsonl`), [
            JSON.stringify({
                type: 'session_meta',
                payload: { id: codexId, cwd: workspace, originator: 'Codex Desktop', cli_version: '0.50.0' }
            }),
            JSON.stringify({
                type: 'response_item',
                payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Inspect Codex local history' }] }
            }),
            JSON.stringify({
                type: 'response_item',
                payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex reply ready.' }] }
            })
        ].join('\n'))

        // Seed DSH sessions: 1 valid active session, 1 archived, 1 blank
        const dshValidId = 'session-22222222-2222-4222-8222-222222222222'
        const dshArchivedId = 'session-33333333-3333-4333-8333-333333333333'
        const dshBlankId = 'session-44444444-4444-4444-8444-444444444444'
        mkdirSync(join(dshHome, 'storages'), { recursive: true })
        writeFileSync(join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
            global: { archivedSessionIds: [dshArchivedId] },
            tables: {
                workspaces: {
                    w1: { path: workspace, title: 'ws', sessionIds: [dshValidId] }
                }
            }
        }))
        writeFileSync(join(dshHome, 'storages', 'session_projcache.json'), JSON.stringify({
            tables: {
                sessions: {
                    [dshValidId]: {
                        identity: { createdAt: 1790000000000, cwd: workspace },
                        rows: {
                            title: { val: 'DSH Desktop Task' },
                            sessionListMetadata: { val: { blank: false, lastPromptAt: 1790000100000 } }
                        }
                    },
                    [dshArchivedId]: {
                        identity: { createdAt: 1790000000000, cwd: workspace },
                        rows: {
                            title: { val: 'Archived DSH Task' },
                            sessionListMetadata: { val: { blank: false, lastPromptAt: 1790000050000 } }
                        }
                    },
                    [dshBlankId]: {
                        identity: { createdAt: 1790000000000, cwd: workspace },
                        rows: {
                            title: { val: null },
                            sessionListMetadata: { val: { blank: true, lastPromptAt: null } }
                        }
                    }
                }
            }
        }))

        const dshSessionDir = join(dshHome, 'sessions', '--custom--', dshValidId)
        mkdirSync(dshSessionDir, { recursive: true })
        const dshJsonl = [
            JSON.stringify({ type: 'user/message', seq: 1, time: 1790000010000, data: { content: [{ type: 'text', text: 'Check DSH local session' }] } }),
            JSON.stringify({
                type: 'assistant/message',
                seq: 2,
                time: 1790000020000,
                data: {
                    message: {
                        role: 'assistant',
                        content: [
                            { type: 'reasoning', text: 'Inspecting project files' },
                            { type: 'text', text: 'DSH local response OK' }
                        ]
                    }
                }
            })
        ].join('\n')
        writeFileSync(join(dshSessionDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(dshJsonl, 'utf8')))

        const summaries = await listLocalAgentSessionSummaries({
            flavors: ['codex', 'dsh'],
            codexHome,
            dshHomes: [dshHome],
            activeDshHome: dshHome
        })

        expect(summaries).toHaveLength(2)
        const codexSummary = summaries.find((s) => s.flavor === 'codex')
        const dshSummary = summaries.find((s) => s.flavor === 'dsh')
        expect(codexSummary).toMatchObject({
            flavor: 'codex',
            nativeSessionId: codexId,
            origin: 'local-gui',
            resumable: true
        })
        expect(dshSummary).toMatchObject({
            flavor: 'dsh',
            nativeSessionId: dshValidId,
            title: 'DSH Desktop Task',
            origin: 'local-gui',
            resumable: true
        })

        const codexLoaded = await loadLocalAgentSessionMessages('codex', codexId, { codexHome })
        expect(codexLoaded?.messages.length).toBeGreaterThanOrEqual(2)
        expect(codexLoaded?.messages[0]?.localId).toBe(`local:codex:${codexId}:0`)

        const dshLoaded = await loadLocalAgentSessionMessages('dsh', dshValidId, { dshHomes: [dshHome], activeDshHome: dshHome })
        expect(dshLoaded?.messages).toHaveLength(3)
        expect(dshLoaded?.messages[0]).toMatchObject({
            localId: `local:dsh:${dshValidId}:1`,
            content: { role: 'user', content: { type: 'text', text: 'Check DSH local session' } }
        })
        expect(dshLoaded?.messages[2]).toMatchObject({
            localId: `local:dsh:${dshValidId}:2`,
            content: { role: 'agent', content: { data: { type: 'message', message: 'DSH local response OK' } } }
        })
    })

    it('scans and loads local AGY conversation_summaries.db and brain transcript.jsonl', async () => {
        // bun:sqlite is available under Bun; Vitest runs on Node so skip if bun:sqlite isn't present
        let sqliteMod: { Database: new (path: string) => { exec: (sql: string) => void; close: () => void } }
        try {
            sqliteMod = await import('bun:sqlite') as unknown as typeof sqliteMod
        } catch {
            return
        }

        const workspace = makeTempDir('anyharness-agy-ws-')
        const agyHome = makeTempDir('anyharness-agy-home-')
        const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        const subagentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
        const db = new sqliteMod.Database(join(agyHome, 'conversation_summaries.db'))
        db.exec(`
            CREATE TABLE conversation_summaries (
                conversation_id text PRIMARY KEY,
                title text, preview text, step_count integer,
                last_modified_time text, workspace_uris text,
                parent_conversation_id text, killed integer, app_data_dir text
            );
            INSERT INTO conversation_summaries VALUES (
                '${convId}', 'AGY Design Session', 'Review architecture', 4,
                '2026-12-02T10:00:00Z', '${JSON.stringify([pathToFileURL(workspace).href])}',
                '', 0, 'antigravity'
            );
            INSERT INTO conversation_summaries VALUES (
                '${subagentId}', 'Subagent', '', 2,
                '2026-12-02T10:01:00Z', '${JSON.stringify([pathToFileURL(workspace).href])}',
                '${convId}', 0, 'antigravity'
            );
        `)
        db.close()

        const transcriptDir = join(agyHome, 'brain', convId, '.system_generated', 'logs')
        mkdirSync(transcriptDir, { recursive: true })
        writeFileSync(join(transcriptDir, 'transcript.jsonl'), [
            JSON.stringify({
                step_index: 0,
                source: 'USER_EXPLICIT',
                type: 'USER_INPUT',
                status: 'DONE',
                created_at: '2026-12-02T10:00:00Z',
                content: '<USER_REQUEST>\nHello AGY\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>'
            }),
            JSON.stringify({
                step_index: 1,
                source: 'MODEL',
                type: 'PLANNER_RESPONSE',
                status: 'DONE',
                created_at: '2026-12-02T10:00:05Z',
                model: 'gemini-4-neon-high',
                content: 'AGY answer text'
            })
        ].join('\n'))

        const summaries = await listLocalAgentSessionSummaries({ flavors: ['agy'], agyHomes: [agyHome] })
        expect(summaries).toHaveLength(1)
        expect(summaries[0]).toMatchObject({
            flavor: 'agy',
            nativeSessionId: convId,
            title: 'AGY Design Session',
            origin: 'local-gui',
            resumable: true
        })

        const loaded = await loadLocalAgentSessionMessages('agy', convId, { agyHomes: [agyHome] })
        expect(loaded?.messages).toHaveLength(2)
        expect(loaded?.messages[0]).toMatchObject({
            localId: `local:agy:${convId}:0`,
            content: { role: 'user', content: { type: 'text', text: 'Hello AGY' } }
        })
        expect(loaded?.messages[1]).toMatchObject({
            localId: `local:agy:${convId}:1`,
            content: { role: 'agent', content: { type: 'output', data: { type: 'agy_message', content: 'AGY answer text' } } }
        })
    })
})

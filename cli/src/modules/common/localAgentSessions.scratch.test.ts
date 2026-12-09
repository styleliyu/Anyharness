import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { clearLocalAgentSessionsCache, listLocalAgentSessionSummaries } from './localAgentSessions'

describe('Stage 3 AGY scratch local session discovery (FR-3.2)', () => {
    test('retains AGY conversations with empty workspace_uris as scratch sessions', async () => {
        clearLocalAgentSessionsCache()
        const agyHome = mkdtempSync(join(tmpdir(), 'ah-agy-scratch-'))
        try {
            const dbPath = join(agyHome, 'conversation_summaries.db')
            const db = new Database(dbPath)
            db.exec(`
                CREATE TABLE conversation_summaries (
                    conversation_id TEXT PRIMARY KEY,
                    title TEXT,
                    preview TEXT,
                    step_count INTEGER,
                    last_modified_time TEXT,
                    workspace_uris TEXT,
                    parent_conversation_id TEXT,
                    killed INTEGER,
                    app_data_dir TEXT
                );
            `)
            db.query(`
                INSERT INTO conversation_summaries
                (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, killed, app_data_dir)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                '11111111-2222-3333-4444-555555555555',
                '无目录自由构思',
                '帮我起草一份架构方案',
                4,
                '2026-12-03T10:00:00.000Z',
                '[]',
                '',
                0,
                'antigravity'
            )
            db.query(`
                INSERT INTO conversation_summaries
                (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, killed, app_data_dir)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                '常规项目对话',
                '修复构建脚本',
                6,
                '2026-12-03T11:00:00.000Z',
                JSON.stringify(['file:///D:/Projects/demo']),
                '',
                0,
                'antigravity'
            )
            db.close()

            const sessions = await listLocalAgentSessionSummaries({
                flavors: ['agy'],
                agyHomes: [agyHome],
                limit: 20
            })

            expect(sessions).toHaveLength(2)
            const scratch = sessions.find(s => s.nativeSessionId === '11111111-2222-3333-4444-555555555555')
            expect(scratch).toBeDefined()
            expect(scratch?.cwd).toBeNull()
            expect(scratch?.workspaceKind).toBe('scratch')
            expect(scratch?.title).toBe('无目录自由构思')

            const project = sessions.find(s => s.nativeSessionId === 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
            expect(project).toBeDefined()
            expect(project?.workspaceKind).toBe('project')
            expect(project?.cwd).toContain('demo')
        } finally {
            clearLocalAgentSessionsCache()
            rmSync(agyHome, { recursive: true, force: true })
        }
    })
})

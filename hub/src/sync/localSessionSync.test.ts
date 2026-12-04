import { describe, expect, test } from 'bun:test'
import { LocalSessionSynchronizer, type LocalSessionSyncHost } from './localSessionSync'
import type { Metadata } from '@hapi/protocol'

describe('Stage 3 Hub LocalSessionSynchronizer scratch support (FR-3.2)', () => {
    test('syncs unbound AGY scratch sessions with workspaceKind=scratch and empty path instead of skipping', async () => {
        const createdSessions: Array<{ tag: string; metadata: Metadata }> = []
        const sync = new LocalSessionSynchronizer()

        const host: LocalSessionSyncHost = {
            store: {} as LocalSessionSyncHost['store'],
            getMachineByNamespace: () => ({
                id: 'm-1',
                active: true,
                metadata: { host: 'WIN-PC', platform: 'win32', happyCliVersion: '0.7.0' }
            } as ReturnType<LocalSessionSyncHost['getMachineByNamespace']>),
            getSessionsByNamespace: () => [],
            getSessionByNamespace: () => undefined,
            getOrCreateSession: (tag, metadata) => {
                createdSessions.push({ tag, metadata: metadata as Metadata })
                return {
                    id: `sess-${createdSessions.length}`,
                    active: false,
                    metadata: metadata as Metadata,
                    metadataVersion: 1,
                    updatedAt: Date.now()
                } as ReturnType<LocalSessionSyncHost['getOrCreateSession']>
            },
            updateSessionMetadata: () => true,
            refreshSessionInCache: () => {},
            listLocalAgentSessionsForMachine: async () => ({
                success: true,
                sessions: [
                    {
                        flavor: 'agy',
                        nativeSessionId: '11111111-2222-3333-4444-555555555555',
                        title: '自由对话头脑风暴',
                        lastUserMessage: '聊聊下季度规划',
                        cwd: null,
                        file: 'C:\\Users\\demo\\.gemini\\antigravity\\conversation_summaries.db',
                        modifiedAt: 1700000000000,
                        origin: 'local-gui',
                        resumable: true,
                        workspaceKind: 'scratch'
                    },
                    {
                        flavor: 'codex',
                        nativeSessionId: '22222222-2222-3333-4444-555555555555',
                        title: '项目对话',
                        lastUserMessage: null,
                        cwd: 'D:\\Projects\\AnyHarness',
                        file: 'C:\\Users\\demo\\.codex\\sessions\\s.jsonl',
                        modifiedAt: 1700000001000,
                        origin: 'local-cli',
                        resumable: true,
                        workspaceKind: 'project'
                    }
                ]
            }),
            loadLocalAgentSessionMessagesForMachine: async () => ({ success: false, error: 'unused' })
        }

        const result = await sync.syncMachine(host, 'm-1', 'default')
        expect(result.created).toBe(2)
        expect(result.skipped).toBe(0)

        const scratch = createdSessions.find(s => s.metadata.agySessionId === '11111111-2222-3333-4444-555555555555')
        expect(scratch).toBeDefined()
        expect(scratch?.metadata.workspaceKind).toBe('scratch')
        expect(scratch?.metadata.path).toBe('')

        const proj = createdSessions.find(s => s.metadata.codexSessionId === '22222222-2222-3333-4444-555555555555')
        expect(proj).toBeDefined()
        expect(proj?.metadata.workspaceKind).toBe('project')
        expect(proj?.metadata.path).toBe('D:\\Projects\\AnyHarness')
    })
})

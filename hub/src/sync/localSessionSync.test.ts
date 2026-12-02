import { describe, expect, it } from 'bun:test'
import { AGENT_MESSAGE_PAYLOAD_TYPE, type LocalAgentSessionSummary, type Metadata } from '@hapi/protocol'
import { Store } from '../store'
import { LocalSessionSynchronizer, type LocalSessionSyncHost } from './localSessionSync'
import type { Machine, Session } from './syncEngine'

function createInMemoryHost(
    localSessions: LocalAgentSessionSummary[],
    messagesByKey: Record<string, Array<{ localId: string; createdAt: number; content: unknown }>>
) {
    const store = new Store(':memory:')
    const machine: Machine = {
        id: 'machine-win-1',
        namespace: 'default',
        seq: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        active: true,
        activeAt: Date.now(),
        metadata: { host: 'dev-pc', platform: 'win32', homeDir: 'C:\\Users\\dev', happyCliVersion: '0.5.0', happyHomeDir: 'C:\\Users\\dev\\.hapi' },
        metadataVersion: 1,
        runnerState: null,
        runnerStateVersion: 1
    }
    const sessions = new Map<string, Session>()
    let loadMessagesCalls = 0

    const toCached = (sessionId: string): Session => {
        const stored = store.sessions.getSession(sessionId)!
        const metadata = stored.metadata as Metadata | null
        const session: Session = {
            id: stored.id,
            namespace: stored.namespace,
            seq: stored.seq,
            createdAt: stored.createdAt,
            updatedAt: stored.updatedAt,
            active: stored.active,
            activeAt: stored.activeAt ?? stored.updatedAt,
            hasConversationContent: Boolean(metadata?.localSessionMirror) || store.messages.hasConversationContent(stored.id),
            metadata,
            metadataVersion: stored.metadataVersion,
            agentState: null,
            agentStateVersion: stored.agentStateVersion,
            thinking: false,
            thinkingAt: 0,
            activeTurnStartedAt: null,
            backgroundTaskCount: 0,
            backgroundTasks: [],
            todos: [],
            todosUpdatedAt: 0,
            model: stored.model,
            modelReasoningEffort: stored.modelReasoningEffort,
            effort: stored.effort,
            serviceTier: stored.serviceTier
        }
        sessions.set(session.id, session)
        return session
    }

    const host: LocalSessionSyncHost = {
        store,
        getMachineByNamespace: (id, ns) => (id === machine.id && ns === machine.namespace ? machine : undefined),
        getSessionsByNamespace: (ns) => Array.from(sessions.values()).filter((s) => s.namespace === ns),
        getSessionByNamespace: (id, ns) => {
            const s = sessions.get(id)
            return s && s.namespace === ns ? s : undefined
        },
        getOrCreateSession: (tag, metadata, agentState, namespace) => {
            const stored = store.sessions.getOrCreateSession(tag, metadata, agentState, namespace)
            return toCached(stored.id)
        },
        updateSessionMetadata: (sessionId, metadata, expectedVersion, namespace) => {
            const res = store.sessions.updateSessionMetadata(sessionId, metadata, expectedVersion, namespace, { touchUpdatedAt: false })
            return res.result === 'success'
        },
        refreshSessionInCache: (sessionId) => {
            toCached(sessionId)
        },
        listLocalAgentSessionsForMachine: async () => ({ success: true, sessions: localSessions }),
        loadLocalAgentSessionMessagesForMachine: async (_machineId, flavor, nativeSessionId) => {
            loadMessagesCalls += 1
            const session = localSessions.find((s) => s.flavor === flavor && s.nativeSessionId === nativeSessionId)
            if (!session) return { success: false, error: 'not found' }
            return {
                success: true,
                session,
                messages: messagesByKey[`${flavor}:${nativeSessionId}`] ?? []
            }
        }
    }

    return {
        store,
        host,
        sessions,
        getLoadMessagesCalls: () => loadMessagesCalls,
        seedManagedSession: (tag: string, metadata: Metadata) => {
            const stored = store.sessions.getOrCreateSession(tag, metadata, {}, 'default')
            return toCached(stored.id)
        }
    }
}

describe('LocalSessionSynchronizer', () => {
    it('mirrors local sessions without duplicating managed sessions and hydrates messages lazily on demand', async () => {
        const localSessions: LocalAgentSessionSummary[] = [
            {
                flavor: 'codex',
                nativeSessionId: 'codex-existing-1',
                title: 'Already Managed Codex',
                lastUserMessage: 'Latest prompt',
                cwd: 'D:\\AIdeas\\AnyHarness',
                file: 'C:\\Users\\dev\\.codex\\sessions\\1.jsonl',
                modifiedAt: 1790000100000,
                origin: 'local-gui',
                resumable: true
            },
            {
                flavor: 'agy',
                nativeSessionId: 'agy-local-1',
                title: 'Standalone AGY Desktop Chat',
                lastUserMessage: 'Refactor desktop shell',
                cwd: 'D:\\AIdeas\\AnyHarness',
                file: 'C:\\Users\\dev\\.gemini\\antigravity\\brain\\agy-local-1\\transcript.jsonl',
                modifiedAt: 1790000200000,
                origin: 'local-gui',
                resumable: true
            },
            {
                flavor: 'dsh',
                nativeSessionId: 'dsh-local-1',
                title: 'Standalone DSH CLI Session',
                lastUserMessage: null,
                cwd: 'D:\\AIdeas\\AnyHarness',
                file: 'C:\\Users\\dev\\.dsh\\sessions\\--D-AIdeas-AnyHarness--\\dsh-local-1\\session.v4.jsonl.zstd',
                modifiedAt: 1790000300000,
                origin: 'local-cli',
                resumable: false
            }
        ]

        const env = createInMemoryHost(localSessions, {
            'agy:agy-local-1': [
                { localId: 'local:agy:agy-local-1:0', createdAt: 1790000190000, content: { role: 'user', content: { type: 'text', text: 'Refactor desktop shell' }, meta: { sentFrom: 'cli' } } },
                { localId: 'local:agy:agy-local-1:1', createdAt: 1790000200000, content: { role: 'agent', content: { type: 'output', data: { type: 'agy_message', content: 'Done!' } }, meta: { sentFrom: 'cli' } } }
            ],
            'dsh:dsh-local-1': [
                { localId: 'local:dsh:dsh-local-1:1', createdAt: 1790000290000, content: { role: 'user', content: { type: 'text', text: 'Run DSH check' }, meta: { sentFrom: 'cli' } } },
                { localId: 'local:dsh:dsh-local-1:2', createdAt: 1790000300000, content: { role: 'agent', content: { type: AGENT_MESSAGE_PAYLOAD_TYPE, data: { type: 'message', message: 'All good', id: 'dsh-local-1:2' } }, meta: { sentFrom: 'cli' } } }
            ]
        })

        // Pre-seed a managed Codex session with the same codexSessionId
        env.seedManagedSession('managed-codex', {
            path: 'D:\\AIdeas\\AnyHarness',
            host: 'dev-pc',
            machineId: 'machine-win-1',
            flavor: 'codex',
            codexSessionId: 'codex-existing-1',
            name: 'Managed Codex'
        })

        const sync = new LocalSessionSynchronizer()
        const firstRun = await sync.syncMachine(env.host, 'machine-win-1', 'default')
        expect(firstRun).toEqual({ synced: 3, created: 2, updated: 1, skipped: 0 })
        expect(env.sessions.size).toBe(3)
        // Lazy hydration (RL-3): zero message RPCs during initial summary sync
        expect(env.getLoadMessagesCalls()).toBe(0)

        // Second sync is completely idempotent (zero duplicates)
        const secondRun = await sync.syncMachine(env.host, 'machine-win-1', 'default')
        expect(secondRun).toEqual({ synced: 3, created: 0, updated: 0, skipped: 3 })
        expect(env.sessions.size).toBe(3)

        // Find the AGY mirror session and hydrate on demand
        const agySession = Array.from(env.sessions.values()).find((s) => s.metadata?.agySessionId === 'agy-local-1')!
        expect(agySession.hasConversationContent).toBe(true)
        expect(agySession.metadata?.sessionOrigin).toBe('local-gui')

        await sync.hydrateMessagesIfNeeded(env.host, agySession.id, 'default')
        expect(env.getLoadMessagesCalls()).toBe(1)
        expect(env.store.messages.getMessages(agySession.id, 10)).toHaveLength(2)

        // Re-hydrating when file mtime hasn't changed does NOT call Runner RPC again
        await sync.hydrateMessagesIfNeeded(env.host, agySession.id, 'default')
        expect(env.getLoadMessagesCalls()).toBe(1)
        env.store.close()
    })
})

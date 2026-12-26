import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Store } from '../src/store'
import { getAgentActivity } from '../src/sync/activityService'

export const activityFixturePath = resolve(import.meta.dir, '../../shared/fixtures/activity/turns-and-waits.json')

function sortedKeys(_key: string, value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const fields = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]))
}

export function generateActivityFixture(): string {
    const store = new Store(':memory:')
    const since = 1_790_000_000_000
    const until = since + 7 * 86_400_000
    const namespace = 'team'
    try {
        store.machines.getOrCreateMachine('studio', {
            host: 'studio.local', displayName: '工作电脑', platform: 'win32', happyCliVersion: '1'
        }, null, namespace)
        const first = store.sessions.getOrCreateSession('review', {
            path: 'D:/demo', host: 'studio.local', machineId: 'studio',
            flavor: 'codex', codexSessionId: 'thread-1', name: '核对改动'
        }, {
            requests: {
                pending: { tool: 'Edit', arguments: {}, createdAt: until - 1_000 }
            },
            completedRequests: {
                question: {
                    tool: 'AskUserQuestion', arguments: {}, status: 'resolved',
                    createdAt: since - 1_000, completedAt: since + 2_000
                },
                permission: {
                    tool: 'Bash', arguments: {}, status: 'approved',
                    createdAt: since + 1_000, completedAt: since + 3_000
                }
            }
        }, namespace, undefined, undefined, undefined, 'session-1')
        store.turns.open(first.id, namespace, since - 2_000, 'hub_prompt')
        store.turns.close(first.id, since + 5_000, 'idle')
        store.turns.open(first.id, namespace, until - 3_000, 'agent')

        const second = store.sessions.getOrCreateSession('other', null, null, namespace,
            undefined, undefined, undefined, 'session-2')
        store.turns.open(second.id, namespace, since + 7_000, 'patch')
        store.turns.close(second.id, since + 9_000, 'hub_restart')

        const response = getAgentActivity(store, namespace, since, until, until + 1_000)
        return JSON.stringify({ fixtureVersion: 1, response }, sortedKeys, 4) + '\n'
    } finally {
        store.close()
    }
}

if (import.meta.main) {
    mkdirSync(dirname(activityFixturePath), { recursive: true })
    writeFileSync(activityFixturePath, generateActivityFixture())
}

import fs from 'node:fs'
import path from 'node:path'
import { SessionPatchSchema, SessionSchema } from '../src/schemas'
import { toSessionSummary } from '../src/sessionSummary'

function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalize)
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>
        return Object.fromEntries(Object.keys(record).sort().map(key => [key, canonicalize(record[key])]))
    }
    return value
}

const session = SessionSchema.parse({
    id: 'fixture-service-tier',
    namespace: 'fixture',
    seq: 0,
    createdAt: 1000,
    updatedAt: 2000,
    active: true,
    activeAt: 2000,
    metadata: { path: '/fixture/project', host: 'fixture-host', name: 'Session settings', flavor: 'codex' },
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    thinking: false,
    thinkingAt: 0,
    hasConversationContent: true,
    pinned: false,
    globalPinned: false,
    todosUpdatedAt: 0,
    backgroundTaskCount: 0,
    model: 'fixture-model',
    modelReasoningEffort: 'high',
    effort: 'low',
    serviceTier: 'fast'
})
const summary = toSessionSummary(session)
const { serviceTier: _omitted, ...legacySummary } = summary
let current = session
const updates = [
    { modelReasoningEffort: 'xhigh' },
    { serviceTier: 'standard' },
    { serviceTier: null },
    { serviceTier: 'custom-preview' }
].map(input => {
    const patch = SessionPatchSchema.parse(input)
    current = SessionSchema.parse({ ...current, ...patch })
    return { patch, expectedSummary: toSessionSummary(current) }
})
const payload = canonicalize({ fixtureVersion: 1, name: 'service-tier', session, summary, legacySummary, updates })
const outPath = path.resolve(import.meta.dir, '../fixtures/sessions/service-tier.json')
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, JSON.stringify(payload, null, 4) + '\n', 'utf8')

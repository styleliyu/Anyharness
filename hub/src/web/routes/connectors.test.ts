import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { WebAppEnv } from '../middleware/auth'
import { createConnectorsRoutes } from './connectors'
import { getNativeUsageSummary } from '../../sync/usageService'

const tempDirs: string[] = []
function makeTempConfig(): string {
    const dir = mkdtempSync(join(tmpdir(), 'anyharness-hub-conn-'))
    tempDirs.push(dir)
    return join(dir, 'custom-acp-agents.json')
}

afterEach(() => {
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function buildApp(customConfigPath: string, namespace = 'default') {
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', namespace)
        await next()
    })
    app.route('/api', createConnectorsRoutes({ customConfigPath }))
    return app
}

describe('Hub /api/connectors routes & unreported ACP usage (v0.12.0 Stage 0)', () => {
    it('lists builtin connectors and persists custom ACP agents', async () => {
        const cfgPath = makeTempConfig()
        const app = buildApp(cfgPath)

        const initial = await app.request('/api/connectors')
        expect(initial.status).toBe(200)
        const initialJson = await initial.json() as { connectors: Array<{ manifest: { id: string } }> }
        expect(initialJson.connectors.map(c => c.manifest.id)).toEqual(['agy', 'codex', 'dsh'])

        const postRes = await app.request('/api/connectors/custom-acp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id: 'opencode-acp',
                displayName: 'OpenCode ACP',
                command: 'opencode',
                args: ['acp'],
            }),
        })
        expect(postRes.status).toBe(200)

        const afterPost = await app.request('/api/connectors')
        const afterJson = await afterPost.json() as { connectors: Array<{ manifest: { id: string; usageReporting?: string } }> }
        expect(afterJson.connectors.map(c => c.manifest.id)).toEqual(['agy', 'codex', 'dsh', 'opencode-acp'])
        expect(afterJson.connectors.find(c => c.manifest.id === 'opencode-acp')?.manifest.usageReporting).toBe('unavailable')

        // Usage summary marks custom ACP agent as unreported rather than fabricating 0
        const usage = await getNativeUsageSummary('7d', 'UTC', {
            codexHome: join(tmpdir(), 'nonexistent-codex-home'),
            agyHomes: [],
            dshHomes: [],
            customAcpConfigPath: cfgPath,
        })
        expect(usage.unreportedAgents).toEqual(['opencode-acp'])

        // Builtin collision rejected
        const badRes = await app.request('/api/connectors/custom-acp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: 'codex', displayName: 'Bad', command: 'codex-acp', args: [] }),
        })
        expect(badRes.status).toBe(400)

        // Delete custom agent
        const delRes = await app.request('/api/connectors/custom-acp/opencode-acp', { method: 'DELETE' })
        expect(delRes.status).toBe(200)
        const finalRes = await app.request('/api/connectors')
        const finalJson = await finalRes.json() as { connectors: Array<{ manifest: { id: string } }> }
        expect(finalJson.connectors.map(c => c.manifest.id)).toEqual(['agy', 'codex', 'dsh'])
    })

    it('rejects non-owner namespace mutations', async () => {
        const app = buildApp(makeTempConfig(), 'guest')
        const res = await app.request('/api/connectors/custom-acp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: 'gemini-acp', displayName: 'Gemini ACP', command: 'gemini', args: ['--experimental-acp'] }),
        })
        expect(res.status).toBe(403)
    })
})

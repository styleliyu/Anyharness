import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { createAgentDefaultsRoutes } from './agentDefaults'

describe('agentDefaults routes', () => {
    it('reads default values and persists updates cleanly', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-defaults-'))
        try {
            const app = new Hono()
            app.use('*', async (c, next) => {
                (c as { set: (k: string, v: string) => void }).set('namespace', 'default')
                await next()
            })
            app.route('/api', createAgentDefaultsRoutes(dir))

            const get1 = await app.request('/api/agent-defaults')
            expect(get1.status).toBe(200)
            const body1 = await get1.json() as { defaults: Record<string, { permissionMode?: string }> }
            expect(body1.defaults.agy?.permissionMode).toBe('always-proceed')

            const put = await app.request('/api/agent-defaults', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    defaults: {
                        agy: { model: 'gemini-4-neon', permissionMode: 'always-proceed', executionMode: 'auto', sandbox: false }
                    }
                })
            })
            expect(put.status).toBe(200)

            const get2 = await app.request('/api/agent-defaults')
            const body2 = await get2.json() as { defaults: Record<string, { model?: string; executionMode?: string }> }
            expect(body2.defaults.agy?.model).toBe('gemini-4-neon')
            expect(body2.defaults.agy?.executionMode).toBe('auto')
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

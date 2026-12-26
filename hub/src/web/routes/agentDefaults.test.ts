import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { WebAppEnv } from '../middleware/auth'
import { createAgentDefaultsRoutes } from './agentDefaults'

const directories: string[] = []
afterEach(() => {
    for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(namespace = 'default') {
    const dir = mkdtempSync(join(tmpdir(), 'anyharness-defaults-'))
    directories.push(dir)
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', namespace)
        await next()
    })
    app.route('/api', createAgentDefaultsRoutes(dir))
    return {
        file: join(dir, 'agent-defaults.json'),
        get: () => app.request('/api/agent-defaults'),
        put: (body: unknown) => app.request('/api/agent-defaults', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        })
    }
}

describe('agentDefaults routes', () => {
    it('reads default values and persists updates cleanly', async () => {
        const { get, put } = setup()
        const initial = await get()
        expect(initial.status).toBe(200)
        expect(initial.headers.get('cache-control')).toBe('no-store')
        expect(await initial.json()).toMatchObject({ defaults: { agy: { permissionMode: 'always-proceed' } } })

        const agy = { model: 'gemini-4-neon', permissionMode: 'always-proceed', executionMode: 'auto', sandbox: false }
        const saved = await put({ defaults: { agy } })
        expect(saved.status).toBe(200)
        expect(await (await get()).json()).toMatchObject({ defaults: { agy } })
    })

    it('merges independent partial updates without resetting permissions or other tools', async () => {
        const { get, put } = setup()
        const agy = { model: 'initial', permissionMode: 'request-review', executionMode: 'plan', sandbox: true }
        const codex = { model: 'previous', permissionMode: 'read-only', executionMode: null, sandbox: true }
        expect((await put({ defaults: { agy, codex } })).status).toBe(200)

        const saved = await put({ defaults: { codex: { model: 'next' } } })
        expect(await saved.json()).toMatchObject({
            ok: true, defaults: { agy, codex: { ...codex, model: 'next' } }
        })
        const changes = await Promise.all([
            put({ defaults: { agy: { model: null } } }),
            put({ agy: { permissionMode: 'agent-decides' } }),
            put({ defaults: { codex: { sandbox: false } } })
        ])
        expect(changes.map(response => response.status)).toEqual([200, 200, 200])
        expect(await (await get()).json()).toMatchObject({
            defaults: {
                agy: { ...agy, model: null, permissionMode: 'agent-decides' },
                codex: { ...codex, model: 'next', sandbox: false }
            }
        })
    })

    it('keeps historical DSH and private fields on disk when only the model changes', async () => {
        const { file, get, put } = setup()
        const dsh = { model: 'old', permissionMode: 'plan', executionMode: 'legacy', sandbox: true }
        const stored = { dsh: { ...dsh, privateField: 'local-only' }, agy: { extra: true } }
        writeFileSync(file, JSON.stringify(stored))
        const saved = await put({ defaults: { dsh: { model: 'new' } } })
        expect(saved.status).toBe(200)
        expect(await saved.json()).toMatchObject({ ok: true, defaults: { dsh: { ...dsh, model: 'new' } } })
        expect(await (await get()).text()).not.toContain('local-only')
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
            ...stored, dsh: { ...stored.dsh, model: 'new' }
        })
    })

    it('rejects unsupported settings atomically, even in a multi-tool request', async () => {
        const { file, put } = setup()
        const previous = JSON.stringify({ codex: { permissionMode: 'read-only' } })
        writeFileSync(file, previous)
        for (const entry of [
            { agy: { permissionMode: 'yolo' } },
            { agy: { executionMode: 'read-only' } },
            { codex: { permissionMode: 'always-proceed' } },
            { codex: { executionMode: 'auto' } },
            { dsh: { permissionMode: 'default' } },
            { dsh: { permissionMode: 'auto' } },
            { dsh: { permissionMode: 'plan' } },
            { dsh: { executionMode: 'plan' } },
            { dsh: { executionMode: null } }
        ]) {
            const response = await put({ defaults: { dsh: { model: 'changed' }, ...entry } })
            expect(response.status).toBe(400)
            expect(await response.json()).toMatchObject({ code: 'invalid_body' })
            expect(readFileSync(file, 'utf8')).toBe(previous)
        }
    })

    it('never replaces an unreadable configuration with stock defaults', async () => {
        const { file, put, get } = setup()
        for (const content of ['{"codex":', '{"codex":{"sandbox":"bad"}}']) {
            writeFileSync(file, content)
            expect((await get()).status).toBe(500)
            expect((await put({ codex: { model: 'new' } })).status).toBe(500)
            expect(readFileSync(file, 'utf8')).toBe(content)
        }
    })

    it('keeps changes owner-only for both request shapes', async () => {
        const { put } = setup('tenant')
        const patch = { codex: { model: 'new' } }
        expect((await put(patch)).status).toBe(403)
        expect((await put({ defaults: patch })).status).toBe(403)
    })
})

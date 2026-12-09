import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import {
    AgentDefaultsMapSchema,
    APP_ERROR_CODES,
    mergeAgentDefaults,
    type AgentDefaultsMap
} from '@hapi/protocol'
import type { WebAppEnv } from '../middleware/auth'

const AGENT_DEFAULTS_FILE = 'agent-defaults.json'

export function readStoredAgentDefaults(dataDir: string): AgentDefaultsMap {
    const filePath = join(dataDir, AGENT_DEFAULTS_FILE)
    if (!existsSync(filePath)) {
        return mergeAgentDefaults(null)
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'))
        const parsed = AgentDefaultsMapSchema.safeParse(raw)
        return mergeAgentDefaults(parsed.success ? parsed.data : null)
    } catch {
        return mergeAgentDefaults(null)
    }
}

export function writeStoredAgentDefaults(dataDir: string, updates: AgentDefaultsMap): AgentDefaultsMap {
    const current = readStoredAgentDefaults(dataDir)
    const merged = mergeAgentDefaults({ ...current, ...updates })
    mkdirSync(dataDir, { recursive: true })
    const filePath = join(dataDir, AGENT_DEFAULTS_FILE)
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, filePath)
    return merged
}

export function createAgentDefaultsRoutes(dataDir: string): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/agent-defaults', (c) => {
        return c.json({ defaults: readStoredAgentDefaults(dataDir) })
    })

    app.put('/agent-defaults', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Only default namespace can update agent defaults' }, 403)
        }
        const body = await c.req.json().catch(() => null)
        const payload = body && typeof body === 'object' && 'defaults' in (body as Record<string, unknown>)
            ? (body as Record<string, unknown>).defaults
            : body
        const parsed = AgentDefaultsMapSchema.safeParse(payload)
        if (!parsed.success) {
            return c.json({
                code: APP_ERROR_CODES.INVALID_BODY,
                error: '默认配置格式无效',
                issues: parsed.error.flatten()
            }, 400)
        }
        const defaults = writeStoredAgentDefaults(dataDir, parsed.data)
        return c.json({ ok: true, defaults })
    })

    return app
}

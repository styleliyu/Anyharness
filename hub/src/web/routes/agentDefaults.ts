import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import {
    AgentDefaultsMapSchema,
    AGY_EXECUTION_MODES,
    APP_ERROR_CODES,
    getPermissionModesForFlavor,
    mergeAgentDefaults,
    type AgentDefaultsMap
} from '@hapi/protocol'
import type { WebAppEnv } from '../middleware/auth'

const AGENT_DEFAULTS_FILE = 'agent-defaults.json'

// Validate only incoming fields. Older installations may have stored modes a
// tool no longer offers, which must survive an unrelated model change.
const AgentDefaultsUpdateSchema = AgentDefaultsMapSchema.refine((updates) =>
    Object.entries(updates).every(([flavor, patch]) => {
        if (flavor === 'dsh' && (patch.permissionMode !== undefined || patch.executionMode !== undefined)) {
            return false
        }
        if (patch.permissionMode !== undefined &&
            !getPermissionModesForFlavor(flavor).some(mode => mode === patch.permissionMode)) {
            return false
        }
        return patch.executionMode == null ||
            (flavor === 'agy' && AGY_EXECUTION_MODES.some(mode => mode === patch.executionMode))
    }), '该工具不支持所选模式'
)

function readDefaultsFile(dataDir: string) {
    let document: AgentDefaultsMap
    try {
        document = JSON.parse(readFileSync(join(dataDir, AGENT_DEFAULTS_FILE), 'utf8'))
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        document = {}
    }
    // Keep unrecognized stored fields on disk without including them in API responses.
    const defaults = mergeAgentDefaults(AgentDefaultsMapSchema.parse(document))
    return { document, defaults }
}

export function readStoredAgentDefaults(dataDir: string): AgentDefaultsMap {
    return readDefaultsFile(dataDir).defaults
}

export function writeStoredAgentDefaults(dataDir: string, updates: AgentDefaultsMap): AgentDefaultsMap {
    const { document, defaults } = readDefaultsFile(dataDir)
    for (const [flavor, patch] of Object.entries(updates)) {
        document[flavor] = { ...document[flavor], ...patch }
        defaults[flavor] = { ...defaults[flavor], ...patch }
    }
    mkdirSync(dataDir, { recursive: true })
    const filePath = join(dataDir, AGENT_DEFAULTS_FILE)
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, JSON.stringify(document, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, filePath)
    return defaults
}

export function createAgentDefaultsRoutes(dataDir: string): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/agent-defaults', (c) => {
        c.header('Cache-Control', 'no-store')
        try {
            return c.json({ defaults: readStoredAgentDefaults(dataDir) })
        } catch {
            return c.json({ error: '无法读取已保存的新窗口设置' }, 500)
        }
    })

    app.put('/agent-defaults', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Only default namespace can update agent defaults' }, 403)
        }
        const body = await c.req.json().catch(() => null)
        const payload = body && typeof body === 'object' && 'defaults' in (body as Record<string, unknown>)
            ? (body as Record<string, unknown>).defaults
            : body
        const parsed = AgentDefaultsUpdateSchema.safeParse(payload)
        if (!parsed.success) {
            return c.json({
                code: APP_ERROR_CODES.INVALID_BODY,
                error: '默认配置格式无效',
                issues: parsed.error.flatten()
            }, 400)
        }
        c.header('Cache-Control', 'no-store')
        try {
            const defaults = writeStoredAgentDefaults(dataDir, parsed.data)
            return c.json({ ok: true, defaults })
        } catch {
            return c.json({ error: '无法保存新窗口设置' }, 500)
        }
    })

    return app
}

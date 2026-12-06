import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Hono } from 'hono'
import {
    BUILTIN_CONNECTOR_MANIFESTS,
    CustomAcpAgentConfigSchema,
    CustomAcpAgentsFileSchema,
    buildCustomAcpManifest,
    type ConnectorCatalogEntry,
    type ConnectorCatalogResponse,
    type CustomAcpAgentConfig,
} from '@hapi/protocol'
import type { WebAppEnv } from '../middleware/auth'

const BUILTIN_IDS = new Set(BUILTIN_CONNECTOR_MANIFESTS.map(m => m.id))

export function resolveCustomAcpFilePath(customConfigPath?: string): string {
    return customConfigPath?.trim() || join(homedir(), '.anyharness', 'custom-acp-agents.json')
}

export function readCustomAcpAgentsFromDisk(customConfigPath?: string): CustomAcpAgentConfig[] {
    const filePath = resolveCustomAcpFilePath(customConfigPath)
    if (!existsSync(filePath)) return []
    try {
        const parsed = CustomAcpAgentsFileSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf8')))
        if (!parsed.success) return []
        return parsed.data.agents.filter(a => !BUILTIN_IDS.has(a.id))
    } catch {
        return []
    }
}

export function writeCustomAcpAgentsToDisk(
    agents: readonly CustomAcpAgentConfig[],
    customConfigPath?: string
): CustomAcpAgentConfig[] {
    const filePath = resolveCustomAcpFilePath(customConfigPath)
    const validated: CustomAcpAgentConfig[] = []
    const seen = new Set<string>()
    for (const item of agents) {
        const parsed = CustomAcpAgentConfigSchema.parse(item)
        if (BUILTIN_IDS.has(parsed.id)) {
            throw new Error(`不允许覆盖内置主力连接器 "${parsed.id}"`)
        }
        if (seen.has(parsed.id)) continue
        seen.add(parsed.id)
        validated.push(parsed)
    }
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmp, JSON.stringify({ version: 1, agents: validated }, null, 2), 'utf8')
    renameSync(tmp, filePath)
    return validated
}

export function createConnectorsRoutes(options: { customConfigPath?: string } = {}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/connectors', (c) => {
        const customAgents = readCustomAcpAgentsFromDisk(options.customConfigPath)
        const connectors: ConnectorCatalogEntry[] = [
            ...BUILTIN_CONNECTOR_MANIFESTS.map((manifest): ConnectorCatalogEntry => ({ manifest })),
            ...customAgents.map((cfg): ConnectorCatalogEntry => ({
                manifest: buildCustomAcpManifest(cfg),
                customConfig: cfg,
            })),
        ]
        const response: ConnectorCatalogResponse = {
            connectors,
            updatedAt: Date.now(),
        }
        c.header('Cache-Control', 'no-store')
        return c.json(response)
    })

    app.post('/connectors/custom-acp', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Only hub owner can manage custom ACP connectors' }, 403)
        }
        const body = await c.req.json().catch(() => null)
        const parsed = CustomAcpAgentConfigSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid custom ACP agent config', details: parsed.error.issues }, 400)
        }
        if (BUILTIN_IDS.has(parsed.data.id)) {
            return c.json({ error: `Cannot override builtin connector "${parsed.data.id}"` }, 400)
        }
        const current = readCustomAcpAgentsFromDisk(options.customConfigPath)
            .filter(item => item.id !== parsed.data.id)
        const saved = writeCustomAcpAgentsToDisk([...current, parsed.data], options.customConfigPath)
        return c.json({
            ok: true,
            agent: parsed.data,
            manifest: buildCustomAcpManifest(parsed.data),
            totalCustom: saved.length,
        })
    })

    app.delete('/connectors/custom-acp/:id', (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Only hub owner can manage custom ACP connectors' }, 403)
        }
        const id = c.req.param('id').trim()
        if (!id || BUILTIN_IDS.has(id)) {
            return c.json({ error: 'Cannot remove builtin connector' }, 400)
        }
        const current = readCustomAcpAgentsFromDisk(options.customConfigPath)
        const next = current.filter(item => item.id !== id)
        writeCustomAcpAgentsToDisk(next, options.customConfigPath)
        return c.json({ ok: true, removed: current.length !== next.length, totalCustom: next.length })
    })

    return app
}

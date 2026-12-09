import {
    SessionEffortRequestSchema,
    SessionModelReasoningEffortRequestSchema,
    SessionModelRequestSchema,
    SessionServiceTierRequestSchema,
    supportsEffort,
    supportsModelChange
} from '@hapi/protocol'
import type { SlashCommand } from '@hapi/protocol/apiTypes'
import { RPC_TARGET_MISSING_ERROR_CODE } from '@hapi/protocol/rpcMethods'
import { Hono, type Context } from 'hono'
import { RpcTargetMissingError } from '../../sync/rpcGateway'
import { SessionConfigurationError } from '../../sync/sessionConfigurationError'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'

const modelCatalogs = [
    {
        flavor: 'codex',
        label: 'Codex',
        sessionLabel: 'Codex',
        list: (engine: SyncEngine, sessionId: string) => engine.listCodexModelsForSession(sessionId)
    },
    {
        flavor: 'dsh',
        label: 'DSH',
        sessionLabel: 'DeepSeek Harness',
        list: (engine: SyncEngine, sessionId: string) => engine.listDshModelsForSession(sessionId)
    }
] as const

function shouldRefresh(c: Context<WebAppEnv>): boolean {
    const refresh = c.req.query('refresh')
    return refresh === '1' || refresh === 'true'
}

function commandsFromMetadataSlashCommands(names: readonly string[] | undefined): SlashCommand[] {
    if (!names?.length) {
        return []
    }

    return names
        .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
        .map((name) => ({
            name,
            source: 'builtin'
        }))
}

function mergeSlashCommands(
    primary: readonly SlashCommand[],
    fallback: readonly SlashCommand[]
): SlashCommand[] {
    const commandMap = new Map<string, SlashCommand>()
    for (const command of [...fallback, ...primary]) {
        commandMap.set(command.name, command)
    }
    return Array.from(commandMap.values())
}

export function createSessionCatalogsRoutes(getSyncEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/capabilities/catalog', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }
        const refresh = shouldRefresh(c)
        const machineId = c.req.query('machineId')?.trim() || undefined
        const catalog = await engine.getCapabilitiesCatalog(c.get('namespace'), { machineId, refresh })
        c.header('Cache-Control', 'no-store')
        return c.json({ success: true, ...catalog })
    })

    app.post('/sessions/:id/model', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionModelRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'codex'
        if (!supportsModelChange(flavor)) {
            return c.json({ error: 'Model selection is not supported for this session' }, 400)
        }
        if (flavor === 'codex' && sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Model selection can only be changed for remote Codex sessions' }, 409)
        }

        const { model, effort } = parsed.data
        if (effort !== undefined && flavor !== 'agy') {
            return c.json({ error: 'Effort can only be sent with a model change for Antigravity sessions' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, effort === undefined ? { model } : { model, effort })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply model'
            if (message.startsWith('Invalid model ')) {
                return c.json({ error: message, code: 'invalid_model' }, 400)
            }
            if (error instanceof SessionConfigurationError) return c.json({ error: message, code: error.code, status: 'partial', applied: error.applied }, 409)
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/model-reasoning-effort', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'codex'
        if (flavor !== 'codex') {
            return c.json({ error: 'Model reasoning effort is only supported for Codex sessions' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Model reasoning effort can only be changed for remote sessions' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionModelReasoningEffortRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, {
                modelReasoningEffort: parsed.data.modelReasoningEffort
            })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply model reasoning effort'
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/effort', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionEffortRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'codex'
        if (!supportsEffort(flavor)) {
            return c.json({ error: 'Effort selection is not supported for this session type' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, { effort: parsed.data.effort })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply effort'
            if (error instanceof SessionConfigurationError) return c.json({ error: message, code: error.code, status: 'partial', applied: error.applied }, 409)
            return c.json({ error: message }, 409)
        }
    })

    app.post('/sessions/:id/service-tier', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const flavor = sessionResult.session.metadata?.flavor ?? 'codex'
        if (flavor !== 'codex') {
            return c.json({ error: 'Fast mode is only supported for Codex sessions' }, 400)
        }
        if (sessionResult.session.agentState?.controlledByUser === true && !sessionResult.session.metadata?.capabilities?.concurrentClients) {
            return c.json({ error: 'Fast mode can only be changed for remote sessions' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SessionServiceTierRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.applySessionConfig(sessionResult.sessionId, {
                serviceTier: parsed.data.serviceTier
            })
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to apply service tier'
            return c.json({ error: message }, 409)
        }
    })

    app.get('/sessions/:id/capabilities', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const refresh = shouldRefresh(c)
        try {
            const result = await engine.getSessionCapabilities(sessionResult.sessionId, { refresh })
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to load session capabilities'
            }, 500)
        }
    })

    app.get('/sessions/:id/slash-commands', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const agent = sessionResult.session.metadata?.flavor ?? 'codex'

        const metadataCommands = commandsFromMetadataSlashCommands(
            sessionResult.session.metadata?.slashCommands
        )

        try {
            const result = await engine.listSlashCommands(sessionResult.sessionId, agent)
            if (result.success && result.commands) {
                return c.json({
                    ...result,
                    commands: mergeSlashCommands(result.commands, metadataCommands)
                })
            }

            if (metadataCommands.length > 0) {
                return c.json({ success: true, commands: metadataCommands })
            }

            return c.json(result)
        } catch (error) {
            if (metadataCommands.length > 0) {
                return c.json({ success: true, commands: metadataCommands })
            }

            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list slash commands'
            })
        }
    })

    app.get('/sessions/:id/skills', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        try {
            const result = await engine.listSkills(
                sessionResult.sessionId,
                sessionResult.session.metadata?.flavor ?? 'codex'
            )
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list skills'
            })
        }
    })

    for (const { flavor, label, sessionLabel, list } of modelCatalogs) {
        app.get(`/sessions/:id/${flavor}-models`, async (c) => {
            const engine = requireSyncEngine(c, getSyncEngine)
            if (engine instanceof Response) return engine

            const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
            if (sessionResult instanceof Response) return sessionResult

            const sessionFlavor = sessionResult.session.metadata?.flavor ?? 'codex'
            if (sessionFlavor !== flavor) {
                return c.json({
                    success: false,
                    error: `${label} models are only available for ${sessionLabel} sessions`
                }, 400)
            }

            try {
                return c.json(await list(engine, sessionResult.sessionId))
            } catch (error) {
                if (flavor === 'codex' && error instanceof RpcTargetMissingError) {
                    return c.json({
                        success: false,
                        error: error.message,
                        code: RPC_TARGET_MISSING_ERROR_CODE
                    }, 503)
                }
                return c.json({
                    success: false,
                    error: error instanceof Error ? error.message : `Failed to list ${label} models`
                }, 500)
            }
        })
    }

    return app
}

import { createUpdateRoutes } from './routes/updates'
import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { getConfiguration } from '../configuration'
import { PROTOCOL_VERSION } from '@hapi/protocol'
import { readTitleProviderConfig } from '../sync/titleSuggestion'
import type { SyncEngine } from '../sync/syncEngine'
import { createAuthMiddleware, type WebAppEnv } from './middleware/auth'
import { createAuthRoutes } from './routes/auth'
import { createManagerAuthRoutes } from './routes/managerAuth'
import { createEventsRoutes } from './routes/events'
import { createSessionsRoutes } from './routes/sessions'
import { createMessagesRoutes } from './routes/messages'
import { createPermissionsRoutes } from './routes/permissions'
import { createMachinesRoutes } from './routes/machines'
import { createHarnessRoutes } from './routes/harness'
import { createStorageRoutes } from './routes/storage'
import { createUsageRoutes } from './routes/usage'
import { createActivityRoutes } from './routes/activity'
import { createGitRoutes } from './routes/git'
import { createCliRoutes } from './routes/cli'
import { createAccessDeviceRoutes, createSelfAccessDeviceRoute } from './routes/accessDevices'
import { createDiagnosticsRoutes } from './routes/diagnostics'
import { createHubSettingsRoutes } from './routes/hubSettings'
import { createAgentDefaultsRoutes } from './routes/agentDefaults'
import { createConnectorsRoutes } from './routes/connectors'
import { defaultDiagnosticsRegistry, type DiagnosticsRegistry } from '../diagnostics/diagnosticsRegistry'
import type { SSEManager } from '../sse/sseManager'
import type { VisibilityTracker } from '../visibility/visibilityTracker'
import type { Server as BunServer, ServerWebSocket } from 'bun'
import { applyDefaultWsCompression } from './wsCompression'
import { acceptsGzip } from './sseCompression'
import type { Server as SocketEngine } from '@socket.io/bun-engine'
import type { WebSocketData } from '@socket.io/bun-engine'
import type { Store } from '../store'

export function createWebApp(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    getVisibilityTracker: () => VisibilityTracker | null
    jwtSecret: Uint8Array
    store: Store
    diagnostics?: DiagnosticsRegistry
    corsOrigins?: string[]
    relayMode?: boolean
    officialWebUrl?: string
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const diagnostics = options.diagnostics ?? defaultDiagnosticsRegistry

    app.use('*', logger())
    app.route('/', createUpdateRoutes())

    const configuration = getConfiguration()
    const corsOrigins = options.corsOrigins ?? configuration.corsOrigins
    const corsOriginOption = corsOrigins.includes('*') ? '*' : corsOrigins
    const corsMiddleware = cors({
        origin: corsOriginOption,
        allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        // last-event-id: browsers attach it to EventSource reconnects for
        // SSE replay; allow it in case a browser preflights the request.
        allowHeaders: ['authorization', 'content-type', 'last-event-id']
    })
    app.use('/health', corsMiddleware)
    app.use('/api/*', corsMiddleware)
    app.use('/cli/*', corsMiddleware)

    // Health check endpoint (no auth required).
    // Capabilities are additive so older clients can ignore unknown fields.
    app.get('/health', (c) => c.json({
        status: 'ok',
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
            titleSuggestion: readTitleProviderConfig() !== null
        }
    }))

    // Gzip JSON API responses. Over the relay tunnel every byte is metered
    // twice (the SNI proxy copies in both directions), and API payloads are
    // repetitive JSON that compresses to roughly a quarter of its size.
    //
    // This deliberately does not touch /api/events: streamSSE sets
    // Transfer-Encoding, which hono's compress() skips, and that stream is
    // already gzipped by compressSseResponse with an explicit sync flush.
    // Binary uploads/downloads are skipped too - compress() only handles
    // content types it knows are compressible.
    //
    // Gated on the q-aware parser because hono's compress() matches the
    // Accept-Encoding value by substring: `gzip;q=0` - an explicit refusal -
    // would otherwise still get a gzip body it cannot consume.
    const gzipCompress = compress({ encoding: 'gzip' })
    app.use('/api/*', async (c, next) => {
        if (acceptsGzip(c.req.header('Accept-Encoding'))) {
            return gzipCompress(c, next)
        }
        return next()
    })

    app.route('/cli', createCliRoutes(options.getSyncEngine))

    app.route('/api', createAuthRoutes(options.jwtSecret, options.store))

    // RL-5: Manager auth (/api/manager/auth) and manager device management
    // (/api/pairing-grants, /api/access-devices*) are intentionally NOT mounted
    // on the main web listener so LAN and localhost-proxied tunnel traffic
    // always receive 404.
    app.use('/api/*', createAuthMiddleware(options.jwtSecret, options.store))
    app.route('/api', createSelfAccessDeviceRoute(options.store))
    app.route('/api', createDiagnosticsRoutes({
        diagnostics,
        getSyncEngine: options.getSyncEngine,
        getSseManager: options.getSseManager
    }))
    app.route('/api', createEventsRoutes(options.getSseManager, options.getSyncEngine, options.getVisibilityTracker, options.store))
    app.route('/api', createSessionsRoutes(options.getSyncEngine))
    app.route('/api', createMessagesRoutes(options.getSyncEngine))
    app.route('/api', createPermissionsRoutes(options.getSyncEngine))
    app.route('/api', createMachinesRoutes(options.getSyncEngine, { dataDir: configuration.dataDir }))
    app.route('/api', createHarnessRoutes(options.store, options.getSyncEngine))
    app.route('/api', createStorageRoutes(configuration.dbPath, options.store))
    app.route('/api', createHubSettingsRoutes(configuration.dataDir))
    app.route('/api', createAgentDefaultsRoutes(configuration.dataDir))
    app.route('/api', createConnectorsRoutes())
    app.route('/api', createUsageRoutes())
    app.route('/api', createActivityRoutes(options.store))
    app.route('/api', createGitRoutes(options.getSyncEngine))

    app.get('/', (c) => {
        if (c.req.header('Accept')?.includes('application/json')) {
            return c.json({
                service: 'AnyHarness Hub',
                status: 'ok',
                protocolVersion: PROTOCOL_VERSION,
                relayMode: Boolean(options.relayMode),
                message: 'Headless Hub API is running. Connect with AnyHarness Windows Desktop or Android Companion.'
            })
        }
        return c.html(`<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>AnyHarness Hub</title></head>
<body style="font-family: system-ui, -apple-system, sans-serif; background: #FAF9F5; color: #141413; padding: 2.5rem; max-width: 560px; line-height: 1.6;">
<h1 style="font-size: 1.35rem; margin: 0 0 0.75rem;">AnyHarness Hub</h1>
<p style="margin: 0 0 0.75rem; color: #5C5953;">本地中枢服务运行正常（Protocol v${PROTOCOL_VERSION}）。</p>
<p style="margin: 0; color: #5C5953;">请使用 <strong>AnyHarness Windows 底座</strong> 生成配对二维码，并通过 <strong>Android 原生客户端</strong> 扫码连接。</p>
</body>
</html>`)
    })

    return app
}

export type HostConfigHotReloadPayload = {
    workspaceRoots?: string[]
    envOverrides?: Record<string, string | null>
}

export type HostConfigHotReloadHandler = (
    payload: HostConfigHotReloadPayload
) => Promise<{ workspaceRoots?: string[]; machineId?: string | null }>

/**
 * Dedicated local-only management Hono app (RL-5).
 * Bound strictly to 127.0.0.1 on HAPI_MANAGER_PORT; never proxied by tunnels.
 */
const ALLOWED_HOT_RELOAD_ENV_KEYS = new Set([
    'HAPI_AGY_PATH',
    'HAPI_AGY_ARGS',
    'HAPI_CODEX_PATH',
    'HAPI_CODEX_ARGS',
    'HAPI_CODEX_APP_SERVER_BIN',
    'HAPI_DSH_PATH',
    'HAPI_DSH_ACP_COMMAND',
    'HAPI_DSH_ACP_ARGS_JSON',
    'HAPI_DSH_ARGS',
    'DSH_HOME',
    'ANYHARNESS_SCRATCH_DIR'
])

export function createManagerApp(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    jwtSecret: Uint8Array
    store: Store
    diagnostics?: DiagnosticsRegistry
    onHotReloadConfig?: HostConfigHotReloadHandler
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const diagnostics = options.diagnostics ?? defaultDiagnosticsRegistry

    app.get('/health', (c) => c.json({
        status: 'ok',
        role: 'manager',
        hostMode: process.env.HAPI_HOST_MODE === 'unified' ? 'unified' : 'standalone',
        protocolVersion: PROTOCOL_VERSION
    }))

    app.route('/api', createManagerAuthRoutes(options.jwtSecret))
    app.use('/api/*', createAuthMiddleware(options.jwtSecret, options.store))
    app.route('/api', createAccessDeviceRoutes(options.store, options.getSseManager))
    app.route('/api', createDiagnosticsRoutes({
        diagnostics,
        getSyncEngine: options.getSyncEngine,
        getSseManager: options.getSseManager
    }))
    if (options.onHotReloadConfig) {
        app.post('/api/host/reload-config', async (c) => {
            if (!c.get('manager')) {
                return c.json({ error: 'Manager access required' }, 403)
            }
            const raw = await c.req.json().catch(() => ({})) as {
                workspaceRoots?: unknown
                envOverrides?: Record<string, unknown>
            }
            const workspaceRoots = Array.isArray(raw.workspaceRoots)
                ? raw.workspaceRoots.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
                : undefined
            let envOverrides: Record<string, string | null> | undefined
            if (raw.envOverrides && typeof raw.envOverrides === 'object') {
                const filtered: Record<string, string | null> = {}
                for (const [key, value] of Object.entries(raw.envOverrides)) {
                    if (!ALLOWED_HOT_RELOAD_ENV_KEYS.has(key)) {
                        return c.json({ ok: false, error: `Disallowed env override key: ${key}` }, 400)
                    }
                    if (typeof value === 'string' || value === null) {
                        filtered[key] = value
                    }
                }
                envOverrides = filtered
            }
            try {
                const result = await options.onHotReloadConfig!({ workspaceRoots, envOverrides })
                return c.json({ ok: true, ...result })
            } catch (error) {
                return c.json({
                    ok: false,
                    error: error instanceof Error ? error.message : 'Failed to hot-reload host config'
                }, 500)
            }
        })
    }

    return app
}

export function startManagerServer(options: {
    port: number
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    jwtSecret: Uint8Array
    store: Store
    diagnostics?: DiagnosticsRegistry
    onHotReloadConfig?: HostConfigHotReloadHandler
}): BunServer<unknown> {
    const app = createManagerApp(options)
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: options.port,
        fetch: (req) => app.fetch(req)
    })
    console.log(`[Web] manager listener bound strictly to 127.0.0.1:${options.port}`)
    return server
}

export async function startWebServer(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    getVisibilityTracker: () => VisibilityTracker | null
    jwtSecret: Uint8Array
    store: Store
    socketEngine: SocketEngine
    diagnostics?: DiagnosticsRegistry
    corsOrigins?: string[]
    relayMode?: boolean
    officialWebUrl?: string
}): Promise<BunServer<WebSocketData>> {
    const app = createWebApp({
        getSyncEngine: options.getSyncEngine,
        getSseManager: options.getSseManager,
        getVisibilityTracker: options.getVisibilityTracker,
        jwtSecret: options.jwtSecret,
        store: options.store,
        diagnostics: options.diagnostics,
        corsOrigins: options.corsOrigins,
        relayMode: options.relayMode,
        officialWebUrl: options.officialWebUrl
    })

    const configuration = getConfiguration()
    const socketHandler = options.socketEngine.handler()

    const originalWsHandler = socketHandler.websocket

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const server = (Bun.serve as any)({
        hostname: configuration.listenHost,
        port: configuration.listenPort,
        idleTimeout: Math.max(30, socketHandler.idleTimeout),
        maxRequestBodySize: Math.max(socketHandler.maxRequestBodySize, 68 * 1024 * 1024),
        websocket: {
            ...originalWsHandler,
            // Advertise permessage-deflate. Negotiation alone compresses
            // nothing in Bun — each send() opts in — so open() below also
            // makes compression the default for flagless sends. See
            // wsCompression.ts for the contract.
            perMessageDeflate: true,
            open(ws: unknown) {
                applyDefaultWsCompression(ws as ServerWebSocket<unknown>)
                originalWsHandler.open?.(ws as never)
            },
            message(ws: unknown, message: unknown) {
                originalWsHandler.message?.(ws as never, message as never)
            },
            close(ws: unknown, code: number, reason: string) {
                originalWsHandler.close?.(ws as never, code as never, reason as never)
            }
        },
        fetch: async (req: Request, server: { upgrade: (req: Request, opts?: unknown) => boolean; requestIP?: (req: Request) => { address: string } | null }) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/socket.io/')) {
                return socketHandler.fetch(req, server as never)
            }

            const remoteAddress = server.requestIP?.(req)?.address ?? 'direct'
            return app.fetch(req, { remoteAddress })
        }
    })

    console.log(`[Web] hub listening on ${configuration.listenHost}:${configuration.listenPort}`)
    console.log(`[Web] public URL: ${configuration.publicUrl}`)

    return server
}

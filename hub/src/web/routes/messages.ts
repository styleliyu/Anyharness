import { Hono } from 'hono'
import { MessagesQuerySchema, QueuedStateRequestSchema, SendMessageRequestSchema } from '@hapi/protocol'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'
import { QueueControlError } from '../../sync/queueControlService'

export function createMessagesRoutes(getSyncEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.onError((error, c) => {
        if (error instanceof QueueControlError) return c.json({ error: error.message, code: error.code, queueControl: error.queueControl }, 409)
        const structured = error as {
            code?: unknown
            details?: { mismatchKind?: string; port?: number; processRunning?: boolean; reason?: string }
        } | null
        if (structured && structured.code === 'AGY_DESKTOP_BRIDGE_OFFLINE') {
            return c.json({
                error: error instanceof Error ? error.message : 'Antigravity 桌面调试端口未连接，已锁定原桌面会话身份',
                code: 'AGY_DESKTOP_BRIDGE_OFFLINE',
                port: structured.details?.port ?? 9333,
                processRunning: Boolean(structured.details?.processRunning),
                reason: structured.details?.reason,
                recoverableViaBridgeRelaunch: true,
            }, 409)
        }
        if (structured && (structured.code === 'BRIDGE_UI_MISMATCH' || structured.code === 'bridge_conversation_mismatch')) {
            return c.json({
                error: error instanceof Error ? error.message : '桌面窗口不匹配，已阻止发送',
                code: structured.code,
                mismatchKind: structured.details?.mismatchKind,
                recoverableViaCliFallback: true,
            }, 409)
        }
        throw error
    })

    app.get('/sessions/:id/messages', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId

        const parsed = MessagesQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query', issues: parsed.error.flatten() }, 400)
        }

        await engine.hydrateLocalSessionMessagesIfNeeded?.(sessionId, c.get('namespace'))

        const limit = parsed.data.limit ?? 50
        const before = parsed.data.beforeAt !== undefined && parsed.data.beforeSeq !== undefined
            ? { at: parsed.data.beforeAt, seq: parsed.data.beforeSeq }
            : null
        const after = parsed.data.afterAt !== undefined && parsed.data.afterSeq !== undefined
            ? { at: parsed.data.afterAt, seq: parsed.data.afterSeq }
            : null
        const until = parsed.data.untilAt !== undefined && parsed.data.untilSeq !== undefined
            ? { at: parsed.data.untilAt, seq: parsed.data.untilSeq }
            : null
        const pageOptions = {
            limit,
            before,
            after,
            until,
            epoch: parsed.data.epoch ?? null
        }
        const page = typeof engine.getMessagesPageAsync === 'function'
            ? await engine.getMessagesPageAsync(sessionId, pageOptions)
            : engine.getMessagesPage(sessionId, pageOptions)
        return c.json(page)
    })

    app.get('/sessions/:id/messages/:messageId/full-output', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const stepParam = c.req.query('stepIndex')
        const stepIndex = stepParam !== undefined && /^\d+$/.test(stepParam)
            ? Number(stepParam)
            : undefined
        const result = await engine.readMessageFullOutput(sessionResult.sessionId, {
            localId: c.req.param('messageId'),
            stepIndex
        })
        if (!result.found) {
            return c.json({ found: false, content: null }, 404)
        }
        return c.json(result)
    })

    app.get('/sessions/:id/messages/:messageId/context', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        return c.json(engine.getMessageContext(sessionResult.sessionId, c.req.param('messageId')))
    })

    app.delete('/sessions/:id/messages/:messageId', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId
        const messageId = c.req.param('messageId')

        const result = await engine.cancelQueuedMessage(sessionId, messageId)
        return c.json(result)
    })

    app.post('/sessions/:id/messages/:messageId/steer', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId
        const messageId = c.req.param('messageId')

        const result = await engine.steerQueuedMessage(sessionId, messageId)
        return c.json(result)
    })

    app.post('/sessions/:id/messages/:messageId/retry', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        return c.json(await engine.retryIndeterminateMessage(
            sessionResult.sessionId,
            c.req.param('messageId')
        ))
    })

    app.post('/sessions/:id/messages/queued-state', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId

        const body = await c.req.json().catch(() => null)
        const parsed = QueuedStateRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body', issues: parsed.error.flatten() }, 400)
        }

        const localIds = [...new Set(parsed.data.localIds)]
        if (localIds.length === 0) {
            return c.json({ queuedLocalIds: [], indeterminateLocalIds: [], invokedLocalMessages: [] })
        }
        return c.json(engine.getQueuedState(sessionId, localIds))
    })

    app.post('/sessions/:id/messages', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId

        const body = await c.req.json().catch(() => null)
        const parsed = SendMessageRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ code: 'invalid_body', error: 'Invalid body', issues: parsed.error.flatten() }, 400)
        }

        // Require text or attachments
        if (!parsed.data.text && (!parsed.data.attachments || parsed.data.attachments.length === 0)) {
            return c.json({ code: 'invalid_body', error: 'Message requires text or attachments' }, 400)
        }

        const maybePinnedMeta = sessionResult.session.metadata as {
            flavor?: string
            sessionOrigin?: string
            bridgeTarget?: string
            machineId?: string
            localSessionMirror?: { file?: string }
        } | null | undefined
        const isDesktopPinnedAgy = maybePinnedMeta?.flavor === 'agy' && (
            maybePinnedMeta.sessionOrigin === 'local-gui'
            || maybePinnedMeta.sessionOrigin === 'desktop'
            || maybePinnedMeta.bridgeTarget === 'antigravity-desktop'
            || (typeof maybePinnedMeta.localSessionMirror?.file === 'string'
                && maybePinnedMeta.localSessionMirror.file.replaceAll('\\', '/').toLowerCase().includes('/.gemini/antigravity/')
                && !maybePinnedMeta.localSessionMirror.file.replaceAll('\\', '/').toLowerCase().includes('/.gemini/antigravity-cli/'))
        )
        const bridgeChecker = (engine as unknown as {
            checkAgyDesktopBridge?: (sessionId: string) => Promise<{
                ready: boolean
                port: number
                processRunning: boolean
                reason?: string
            } | null>
        }).checkAgyDesktopBridge
        if (isDesktopPinnedAgy && typeof bridgeChecker === 'function') {
            const bridgeStatus = await bridgeChecker.call(engine, sessionId)
            if (bridgeStatus && !bridgeStatus.ready) {
                const detail = bridgeStatus.processRunning
                    ? `Antigravity 正在运行但未开启 ${bridgeStatus.port} 调试端口，已锁定原桌面会话身份，请先在电脑上重挂调试端口。`
                    : `Antigravity 桌面端未运行（127.0.0.1:${bridgeStatus.port} 不可达），已锁定原桌面会话身份，请先启动或重挂调试端口。`
                return c.json({
                    code: 'AGY_DESKTOP_BRIDGE_OFFLINE',
                    error: detail,
                    port: bridgeStatus.port,
                    processRunning: bridgeStatus.processRunning,
                    machineId: maybePinnedMeta?.machineId ?? null,
                    reason: bridgeStatus.reason ?? detail,
                    recoverableViaBridgeRelaunch: true,
                }, 409)
            }
        }

        let targetSessionId = sessionId
        if (!sessionResult.session.active) {
            const resumed = await engine.resumeSession(sessionId, c.get('namespace'))
            if (resumed.type === 'error') {
                const status = resumed.code === 'no_machine_online'
                    ? 503
                    : resumed.code === 'access_denied'
                        ? 403
                        : resumed.code === 'session_not_found'
                            ? 404
                            : resumed.code === 'resume_unavailable' || (resumed.code as string) === 'AGY_DESKTOP_BRIDGE_OFFLINE'
                                ? 409
                                : 500
                return c.json({ code: resumed.code, error: resumed.message }, status)
            }
            if (resumed.sessionId) {
                targetSessionId = resumed.sessionId
            }
        }

        const sendResult = await engine.sendMessage(targetSessionId, {
            text: parsed.data.text,
            localId: parsed.data.localId,
            attachments: parsed.data.attachments,
            sentFrom: 'webapp',
            scheduledAt: parsed.data.scheduledAt,
            deliveryMode: parsed.data.deliveryMode
        })
        const resolvedSessionId = sendResult?.sessionId ?? targetSessionId
        return c.json({
            ok: true,
            sessionId: resolvedSessionId,
            ...(sendResult?.messageId ? { messageId: sendResult.messageId } : {}),
            ...(sendResult?.localId ? { localId: sendResult.localId } : {}),
            ...(sendResult?.deduplicated ? { deduplicated: true } : {})
        })
    })

    return app
}

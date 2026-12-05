import type { Context } from 'hono'
import type { Machine, Session, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

export function requireSyncEngine(
    c: Context<WebAppEnv>,
    getSyncEngine: () => SyncEngine | null
): SyncEngine | Response {
    const engine = getSyncEngine()
    if (!engine) {
        return c.json({ code: 'hub_not_connected', error: 'Not connected' }, 503)
    }
    return engine
}

export function requireSession(
    c: Context<WebAppEnv>,
    engine: SyncEngine,
    sessionId: string,
    options?: { requireActive?: boolean }
): { sessionId: string; session: Session } | Response {
    const namespace = c.get('namespace')
    const access = engine.resolveSessionAccess(sessionId, namespace)
    if (!access.ok) {
        const status = access.reason === 'access-denied' ? 403 : 404
        const code = access.reason === 'access-denied' ? 'session_access_denied' : 'session_not_found'
        const error = access.reason === 'access-denied' ? 'Session access denied' : 'Session not found'
        return c.json({ code, error }, status)
    }
    if (options?.requireActive && !access.session.active) {
        // `code` lets the web client discriminate the inactive-session 409 from
        // other 4xx without string-matching the human message (which is i18n'd
        // by the consumer and may change).  See web onError handler in
        // router.tsx which surfaces a Reopen affordance on this code.
        return c.json({ error: 'Session is inactive', code: 'session_inactive' }, 409)
    }
    return { sessionId: access.sessionId, session: access.session }
}

export function requireSessionFromParam(
    c: Context<WebAppEnv>,
    engine: SyncEngine,
    options?: { paramName?: string; requireActive?: boolean }
): { sessionId: string; session: Session } | Response {
    const paramName = options?.paramName ?? 'id'
    const sessionId = c.req.param(paramName) ?? ''
    return requireSession(c, engine, sessionId, { requireActive: options?.requireActive })
}

export function requireMachine(
    c: Context<WebAppEnv>,
    engine: SyncEngine,
    machineId: string
): Machine | Response {
    const namespace = c.get('namespace')
    const machine = engine.getMachine(machineId)
    if (!machine) {
        return c.json({ code: 'machine_not_found', error: 'Machine not found' }, 404)
    }
    if (machine.namespace !== namespace) {
        return c.json({ code: 'session_access_denied', error: 'Machine access denied' }, 403)
    }
    return machine
}

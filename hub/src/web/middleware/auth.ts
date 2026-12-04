import type { MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { jwtVerify } from 'jose'
import type { Store } from '../../store'

export type WebAppEnv = {
    Variables: {
        userId: number
        namespace: string
        manager: boolean
        deviceId?: string
        deviceVersion?: number
        manageModelConnections?: boolean
    }
}

const jwtPayloadSchema = z.object({
    uid: z.number(),
    ns: z.string(),
    mgr: z.literal(true).optional(),
    did: z.string().optional(), dv: z.number().int().optional()
})

export function createAuthMiddleware(jwtSecret: Uint8Array, store?: Store): MiddlewareHandler<WebAppEnv> {
    return async (c, next) => {
        const path = c.req.path
        if (path === '/api/auth') {
            await next()
            return
        }

        const authorization = c.req.header('authorization')
        const tokenFromHeader = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined
        const tokenFromQuery = path === '/api/events' ? c.req.query().token : undefined
        const token = tokenFromHeader ?? tokenFromQuery

        if (!token) {
            return c.json({ error: 'Missing authorization token' }, 401)
        }

        try {
            const verified = await jwtVerify(token, jwtSecret, { algorithms: ['HS256'] })
            const parsed = jwtPayloadSchema.safeParse(verified.payload)
            if (!parsed.success) {
                return c.json({ error: 'Invalid token payload' }, 401)
            }

            c.set('userId', parsed.data.uid)
            if (parsed.data.did && (!store || parsed.data.dv === undefined || !store.accessDevices.valid(parsed.data.ns, parsed.data.did, parsed.data.dv))) return c.json({ error: 'Device access revoked' }, 401)
            c.set('namespace', parsed.data.ns)
            c.set('manager', parsed.data.mgr === true)
            c.set('deviceId', parsed.data.did)
            c.set('deviceVersion', parsed.data.dv)
            await next()
            return
        } catch {
            return c.json({ error: 'Invalid token' }, 401)
        }
    }
}

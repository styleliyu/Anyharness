import { Hono } from 'hono'
import { z } from 'zod'
import { SignJWT } from 'jose'
import { constantTimeEquals } from '../../utils/crypto'
import { getOrCreateOwnerId } from '../../config/ownerId'
import type { WebAppEnv } from '../middleware/auth'
import { AuthFailureRateLimiter } from '../rateLimit'

const RequestSchema = z.object({ managerToken: z.string().min(32) }).strict()

/**
 * The secret is given only to the owned Hub process, never the runner or task web view.
 * RL-5: MUST ONLY be mounted on the dedicated 127.0.0.1 management listener.
 */
export function createManagerAuthRoutes(
    jwtSecret: Uint8Array,
    rateLimiter: AuthFailureRateLimiter = new AuthFailureRateLimiter()
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.post('/manager/auth', async c => {
        c.header('Cache-Control', 'no-store')
        const limitKey = 'manager-auth'
        const verdict = rateLimiter.check(limitKey)
        if (!verdict.allowed) {
            c.header('Retry-After', String(verdict.retryAfterSec))
            return c.json({ error: 'Too many failed manager auth attempts' }, 429)
        }

        const expected = process.env.HAPI_MANAGER_TOKEN
        const body = RequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!expected || !body.success || !constantTimeEquals(body.data.managerToken, expected)) {
            rateLimiter.recordFailure(limitKey)
            return c.json({ error: 'Invalid manager credential' }, 401)
        }

        rateLimiter.recordSuccess(limitKey)
        const uid = await getOrCreateOwnerId()
        const token = await new SignJWT({ uid, ns: 'default', mgr: true }).setProtectedHeader({ alg: 'HS256' })
            .setIssuedAt().setExpirationTime('4h').sign(jwtSecret)
        return c.json({ token })
    })
    return app
}

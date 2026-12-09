import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { AuthRequestSchema } from '@hapi/protocol'
import { getConfiguration } from '../../configuration'
import { constantTimeEquals } from '../../utils/crypto'
import { parseAccessToken } from '../../utils/accessToken'
import { getOrCreateOwnerId } from '../../config/ownerId'
import type { WebAppEnv } from '../middleware/auth'
import type { Store } from '../../store'
import { AuthFailureRateLimiter } from '../rateLimit'

const IGNORED_UA_PREFIX_RE = /^(okhttp|curl|dart|undici|node|bun|axios|got|python-requests)\b/i

export function extractDeviceModel(headers: { deviceModel?: string; userAgent?: string }, bodyModel?: unknown): string | null {
    if (typeof bodyModel === 'string' && bodyModel.trim()) {
        return bodyModel.trim().slice(0, 80)
    }
    if (headers.deviceModel && headers.deviceModel.trim()) {
        return headers.deviceModel.trim().slice(0, 80)
    }
    const ua = headers.userAgent?.trim()
    if (!ua || IGNORED_UA_PREFIX_RE.test(ua)) return null
    const androidMatch = ua.match(/Android\s+[\d.]+;\s*([^;)]+)/i)
    if (androidMatch?.[1]?.trim()) {
        return androidMatch[1].trim().slice(0, 80)
    }
    const customAppMatch = ua.match(/^AnyHarness-Android\/[^\s]+\s*\(([^)]+)\)/i)
    if (customAppMatch?.[1]?.trim()) {
        return customAppMatch[1].trim().slice(0, 80)
    }
    return null
}

export function createAuthRoutes(
    jwtSecret: Uint8Array,
    store: Store,
    rateLimiter: AuthFailureRateLimiter = new AuthFailureRateLimiter()
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.post('/auth', async (c) => {
        const envObj = c.env as { remoteAddress?: unknown } | undefined
        const peerAddress = typeof envObj?.remoteAddress === 'string' && envObj.remoteAddress.trim()
            ? envObj.remoteAddress.trim()
            : 'direct'
        const trustProxy = process.env.HAPI_TRUST_PROXY === '1'
        const clientKey = trustProxy
            ? (c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
                || c.req.header('cf-connecting-ip')?.trim()
                || peerAddress)
            : peerAddress
        const verdict = rateLimiter.check(clientKey)
        if (!verdict.allowed) {
            c.header('Retry-After', String(verdict.retryAfterSec))
            return c.json({ error: 'Too many failed authentication attempts' }, 429)
        }

        const json = await c.req.json().catch(() => null)
        const parsed = AuthRequestSchema.safeParse(json)
        if (!parsed.success) {
            rateLimiter.recordFailure(clientKey)
            return c.json({ error: 'Invalid body' }, 400)
        }

        let userId: number
        let username: string | undefined
        let firstName: string | undefined
        let lastName: string | undefined
        let namespace: string
        let device: { id: string; version: number } | undefined
        let deviceAccessToken: string | undefined

        const bodyDeviceModel = json && typeof json === 'object' ? (json as Record<string, unknown>).deviceModel : undefined
        const deviceModel = extractDeviceModel(
            {
                deviceModel: c.req.header('x-device-model'),
                userAgent: c.req.header('user-agent')
            },
            bodyDeviceModel
        )

        // Access Token authentication (CLI_API_TOKEN or device token ahp./ahd.)
        if ('accessToken' in parsed.data) {
            if (parsed.data.accessToken.startsWith('ahp.') || parsed.data.accessToken.startsWith('ahd.')) {
                const exchanged = store.accessDevices.exchange(parsed.data.accessToken, { deviceModel })
                if (!exchanged) {
                    rateLimiter.recordFailure(clientKey)
                    return c.json({ error: 'Device credential invalid, revoked or pairing code expired' }, 401)
                }
                userId = await getOrCreateOwnerId()
                firstName = 'Device User'
                namespace = exchanged.device.namespace
                device = { id: exchanged.device.id, version: exchanged.device.version }
                deviceAccessToken = exchanged.deviceAccessToken
            } else {
                const configuration = getConfiguration()
                const parsedToken = parseAccessToken(parsed.data.accessToken)
                if (!parsedToken || !constantTimeEquals(parsedToken.baseToken, configuration.cliApiToken)) {
                    rateLimiter.recordFailure(clientKey)
                    return c.json({ error: 'Invalid access token' }, 401)
                }
                userId = await getOrCreateOwnerId()
                firstName = 'Web User'
                namespace = parsedToken.namespace
            }
        } else {
            rateLimiter.recordFailure(clientKey)
            return c.json({ error: 'Access token is required' }, 400)
        }

        rateLimiter.recordSuccess(clientKey)
        c.header('Cache-Control', 'no-store')
        const token = await new SignJWT({ uid: userId, ns: namespace, ...(device ? { did: device.id, dv: device.version } : {}) })
            .setProtectedHeader({ alg: 'HS256' })
            .setIssuedAt()
            .setExpirationTime('4h')
            .sign(jwtSecret)

        return c.json({
            token,
            ...(deviceAccessToken ? { deviceAccessToken } : {}),
            user: {
                id: userId,
                username,
                firstName,
                lastName
            }
        })
    })

    return app
}

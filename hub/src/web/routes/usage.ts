import { Hono } from 'hono'
import type { WebAppEnv } from '../middleware/auth'
import { getNativeUsageSummary, type NativeUsageSummaryResponse } from '../../sync/usageService'

export function createUsageRoutes(_store?: unknown): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/usage/summary', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ error: 'Usage summary is only available to the hub owner' }, 403)
        }
        const range = c.req.query('range')
        const timeZone = c.req.query('timeZone') ?? 'UTC'
        if (timeZone.length > 100) {
            return c.json({ error: 'Invalid timeZone' }, 400)
        }
        try {
            new Intl.DateTimeFormat('en-US', { timeZone })
        } catch {
            return c.json({ error: 'Invalid timeZone' }, 400)
        }
        const response: NativeUsageSummaryResponse = await getNativeUsageSummary(range, timeZone)
        c.header('Cache-Control', 'no-store')
        return c.json(response)
    })

    return app
}

import { Hono } from 'hono'
import { z } from 'zod'
import type { Store } from '../../store'
import type { SSEManager } from '../../sse/sseManager'
import type { WebAppEnv } from '../middleware/auth'

const RenameSchema = z.object({
    name: z.string().trim().min(1).max(64)
}).strict()

/**
 * Self-inspection route mounted on the main API listener so mobile clients
 * can verify their own paired device record without exposing Manager routes.
 */
export function createSelfAccessDeviceRoute(store: Store) {
    const app = new Hono<WebAppEnv>()
    app.get('/access-device', c => {
        const id = c.get('deviceId')
        return c.json(id ? { device: store.accessDevices.get(c.get('namespace'), id) } : { device: null, legacy: true })
    })
    return app
}

/**
 * Manager-only pairing & access-device routes.
 * RL-5: MUST ONLY be mounted on the dedicated 127.0.0.1 management listener,
 * NEVER on the public/LAN/tunnel main web listener.
 */
export function createAccessDeviceRoutes(
    store: Store,
    getSseManager?: () => SSEManager | null
) {
    const app = new Hono<WebAppEnv>()

    const enrichOnline = (namespace: string, devices: ReturnType<Store['accessDevices']['list']>) => {
        const activeIds = getSseManager?.()?.getActiveDeviceIds(namespace) ?? new Set<string>()
        return devices.map((device) => ({
            ...device,
            online: device.revoked_at === null && activeIds.has(device.id)
        }))
    }

    app.post('/pairing-grants', c => {
        c.header('Cache-Control', 'no-store')
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        return c.json(store.accessDevices.grant(c.get('namespace')))
    })

    app.get('/access-devices', c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        const namespace = c.get('namespace')
        return c.json({ items: enrichOnline(namespace, store.accessDevices.list(namespace)) })
    })

    app.patch('/access-devices/:id', async c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        const id = z.string().uuid().safeParse(c.req.param('id'))
        if (!id.success) return c.json({ error: 'Invalid device id' }, 400)
        const body = RenameSchema.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid device name' }, 400)
        const namespace = c.get('namespace')
        const device = store.accessDevices.rename(namespace, id.data, body.data.name)
        if (!device) return c.json({ error: 'Device not found' }, 404)
        const activeIds = getSseManager?.()?.getActiveDeviceIds(namespace) ?? new Set<string>()
        return c.json({ device: { ...device, online: device.revoked_at === null && activeIds.has(device.id) } })
    })

    app.post('/access-devices/revoke-all', c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        const namespace = c.get('namespace')
        return c.json({ items: enrichOnline(namespace, store.accessDevices.revokeAll(namespace)) })
    })

    app.post('/access-devices/:id/revoke', c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        const id = z.string().uuid().safeParse(c.req.param('id'))
        if (!id.success) return c.json({ error: 'Invalid device id' }, 400)
        const device = store.accessDevices.revoke(c.get('namespace'), id.data)
        return device ? c.json({ device: { ...device, online: false } }) : c.json({ error: 'Device not found' }, 404)
    })

    return app
}

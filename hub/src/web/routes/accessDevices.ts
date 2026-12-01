import { Hono } from 'hono'
import { z } from 'zod'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'

export function createAccessDeviceRoutes(store: Store) {
    const app = new Hono<WebAppEnv>()
    app.post('/pairing-grants', c => {
        c.header('Cache-Control', 'no-store')
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        return c.json(store.accessDevices.grant(c.get('namespace')))
    })
    app.get('/access-devices', c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        return c.json({ items: store.accessDevices.list(c.get('namespace')) })
    })
    app.get('/access-device', c => {
        const id = c.get('deviceId')
        return c.json(id ? { device: store.accessDevices.get(c.get('namespace'), id) } : { device: null, legacy: true })
    })
    app.post('/access-devices/revoke-all', c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        const namespace = c.get('namespace')
        return c.json({ items: store.accessDevices.revokeAll(namespace) })
    })
    app.post('/access-devices/:id/revoke', c => {
        if (!c.get('manager')) return c.json({ error: 'Manager access required' }, 403)
        const id = z.string().uuid().safeParse(c.req.param('id'))
        if (!id.success) return c.json({ error: 'Invalid device id' }, 400)
        const device = store.accessDevices.revoke(c.get('namespace'), id.data)
        return device ? c.json({ device }) : c.json({ error: 'Device not found' }, 404)
    })
    return app
}

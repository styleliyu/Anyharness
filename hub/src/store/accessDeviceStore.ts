import type { Database } from 'bun:sqlite'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

export function createAccessDeviceSchema(db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS access_devices (id TEXT PRIMARY KEY, namespace TEXT NOT NULL,
        secret_hash TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
        CREATE INDEX IF NOT EXISTS idx_access_devices_ns ON access_devices(namespace);
        CREATE TABLE IF NOT EXISTS pairing_grants (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, secret_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL, used_at INTEGER);`)
}
type Device = { id: string; namespace: string; name: string; version: number; created_at: number; revoked_at: number | null }
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')
function matches(secret: string, digest: string) {
    const candidate = hash(secret)
    return candidate.length === digest.length && timingSafeEqual(Buffer.from(candidate), Buffer.from(digest))
}

export class AccessDeviceStore {
    private readonly listeners = new Set<(namespace: string, id: string) => void>()
    constructor(private readonly db: Database) {}
    onRevoked(listener: (namespace: string, id: string) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
    grant(namespace: string) {
        const id = randomUUID(), secret = randomBytes(32).toString('base64url'), expiresAt = Date.now() + 120_000
        this.db.query('DELETE FROM pairing_grants WHERE expires_at < ?').run(Date.now())
        this.db.query('INSERT INTO pairing_grants(id,namespace,secret_hash,expires_at) VALUES(?,?,?,?)').run(id, namespace, hash(secret), expiresAt)
        return { accessToken: `ahp.${id}.${secret}`, expiresAt }
    }
    exchange(token: string): { device: Device; deviceAccessToken?: string } | null {
        const [kind, id, secret, extra] = token.split('.')
        if (extra !== undefined || !id || !secret) return null
        if (kind === 'ahp') return this.db.transaction(() => {
            const grant = this.db.query<{ namespace: string; secret_hash: string; expires_at: number; used_at: number | null }, [string]>('SELECT namespace,secret_hash,expires_at,used_at FROM pairing_grants WHERE id=?').get(id)
            if (!grant || grant.used_at !== null || grant.expires_at <= Date.now() || !matches(secret, grant.secret_hash)) return null
            const deviceId = randomUUID(), deviceSecret = randomBytes(32).toString('base64url')
            const now = Date.now()
            this.db.query('UPDATE pairing_grants SET used_at=? WHERE id=? AND used_at IS NULL').run(now, id)
            this.db.query('INSERT INTO access_devices(id,namespace,secret_hash,name,version,created_at) VALUES(?,?,?,?,0,?)')
                .run(deviceId, grant.namespace, hash(deviceSecret), '手机 ' + deviceId.slice(0, 8), now)
            return { device: this.get(grant.namespace, deviceId)!, deviceAccessToken: `ahd.${deviceId}.${deviceSecret}` }
        })()
        if (kind !== 'ahd') return null
        const row = this.db.query<Device & { secret_hash: string }, [string]>('SELECT * FROM access_devices WHERE id=?').get(id)
        return row && row.revoked_at === null && matches(secret, row.secret_hash) ? { device: this.get(row.namespace, id)! } : null
    }
    get(namespace: string, id: string): Device | null {
        return this.db.query<Device, [string, string]>('SELECT id,namespace,name,version,created_at,revoked_at FROM access_devices WHERE namespace=? AND id=?').get(namespace, id)
    }
    list(namespace: string) { return this.db.query<Device, [string]>('SELECT id,namespace,name,version,created_at,revoked_at FROM access_devices WHERE namespace=? ORDER BY created_at DESC').all(namespace) }
    valid(namespace: string, id: string, version: number) {
        const device = this.get(namespace, id)
        return device?.revoked_at === null && device.version === version
    }
    revokeAll(namespace: string) {
        this.db.query('DELETE FROM pairing_grants WHERE namespace=?').run(namespace)
        for (const device of this.list(namespace)) this.revoke(namespace, device.id)
        return this.list(namespace)
    }
    revoke(namespace: string, id: string) {
        const device = this.get(namespace, id)
        if (!device) return null
        if (device.revoked_at === null) this.db.query('UPDATE access_devices SET revoked_at=?,version=version+1 WHERE namespace=? AND id=?').run(Date.now(), namespace, id)
        this.db.query('DELETE FROM fcm_devices WHERE namespace=? AND device_id=?').run(namespace, id)
        for (const listener of this.listeners) listener(namespace, id)
        return this.get(namespace, id)
    }
}

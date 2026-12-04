import type { Database } from 'bun:sqlite'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

export function createAccessDeviceSchema(db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS access_devices (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        secret_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        device_model TEXT,
        version INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_access_devices_ns ON access_devices(namespace);
    CREATE TABLE IF NOT EXISTS pairing_grants (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        secret_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
    );`)
    ensureAccessDeviceColumns(db)
}

export function ensureAccessDeviceColumns(db: Database) {
    const rows = db.prepare('PRAGMA table_info(access_devices)').all() as Array<{ name: string }>
    const cols = new Set(rows.map((r) => r.name))
    if (cols.size === 0) return
    if (!cols.has('device_model')) {
        db.exec('ALTER TABLE access_devices ADD COLUMN device_model TEXT')
    }
    if (!cols.has('last_used_at')) {
        db.exec('ALTER TABLE access_devices ADD COLUMN last_used_at INTEGER')
    }
}

export type AccessDevice = {
    id: string
    namespace: string
    name: string
    device_model: string | null
    version: number
    created_at: number
    last_used_at: number | null
    revoked_at: number | null
}

const SELECT_COLUMNS = 'id,namespace,name,device_model,version,created_at,last_used_at,revoked_at'
const TOUCH_THROTTLE_MS = 60_000

function normalizeDeviceModel(raw?: string | null): string | null {
    if (!raw || typeof raw !== 'string') return null
    const clean = raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
    return clean.length > 0 ? clean : null
}

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')

function matches(secret: string, digest: string) {
    const candidate = hash(secret)
    return candidate.length === digest.length && timingSafeEqual(Buffer.from(candidate), Buffer.from(digest))
}

export class AccessDeviceStore {
    private readonly listeners = new Set<(namespace: string, id: string) => void>()
    private readonly lastTouchedAt = new Map<string, number>()

    constructor(private readonly db: Database) {}

    onRevoked(listener: (namespace: string, id: string) => void) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    grant(namespace: string) {
        const id = randomUUID()
        const secret = randomBytes(32).toString('base64url')
        const expiresAt = Date.now() + 120_000
        this.db.query('DELETE FROM pairing_grants WHERE expires_at < ?').run(Date.now())
        this.db.query('INSERT INTO pairing_grants(id,namespace,secret_hash,expires_at) VALUES(?,?,?,?)')
            .run(id, namespace, hash(secret), expiresAt)
        return { accessToken: `ahp.${id}.${secret}`, expiresAt }
    }

    exchange(
        token: string,
        meta?: { deviceModel?: string | null }
    ): { device: AccessDevice; deviceAccessToken?: string } | null {
        const [kind, id, secret, extra] = token.split('.')
        if (extra !== undefined || !id || !secret) return null
        const deviceModel = normalizeDeviceModel(meta?.deviceModel)

        if (kind === 'ahp') {
            return this.db.transaction(() => {
                const grant = this.db.query<
                    { namespace: string; secret_hash: string; expires_at: number; used_at: number | null },
                    [string]
                >('SELECT namespace,secret_hash,expires_at,used_at FROM pairing_grants WHERE id=?').get(id)
                if (!grant || grant.used_at !== null || grant.expires_at <= Date.now() || !matches(secret, grant.secret_hash)) {
                    return null
                }
                const deviceId = randomUUID()
                const deviceSecret = randomBytes(32).toString('base64url')
                const now = Date.now()
                const defaultName = deviceModel ?? ('手机 ' + deviceId.slice(0, 8))
                this.db.query('UPDATE pairing_grants SET used_at=? WHERE id=? AND used_at IS NULL').run(now, id)
                this.db.query(
                    'INSERT INTO access_devices(id,namespace,secret_hash,name,device_model,version,created_at,last_used_at) VALUES(?,?,?,?,?,0,?,?)'
                ).run(deviceId, grant.namespace, hash(deviceSecret), defaultName, deviceModel, now, now)
                return {
                    device: this.get(grant.namespace, deviceId)!,
                    deviceAccessToken: `ahd.${deviceId}.${deviceSecret}`
                }
            })()
        }

        if (kind !== 'ahd') return null
        const row = this.db.query<AccessDevice & { secret_hash: string }, [string]>(
            'SELECT * FROM access_devices WHERE id=?'
        ).get(id)
        if (!row || row.revoked_at !== null || !matches(secret, row.secret_hash)) return null

        const now = Date.now()
        if (deviceModel && deviceModel !== row.device_model) {
            this.db.query('UPDATE access_devices SET last_used_at=?, device_model=? WHERE id=?')
                .run(now, deviceModel, id)
        } else {
            this.db.query('UPDATE access_devices SET last_used_at=? WHERE id=?').run(now, id)
        }
        this.lastTouchedAt.set(`${row.namespace}:${id}`, now)
        return { device: this.get(row.namespace, id)! }
    }

    touch(namespace: string, id: string, deviceModel?: string | null): void {
        const now = Date.now()
        const key = `${namespace}:${id}`
        const prev = this.lastTouchedAt.get(key)
        const normalizedModel = normalizeDeviceModel(deviceModel)
        if (prev && now - prev < TOUCH_THROTTLE_MS && !normalizedModel) return
        this.lastTouchedAt.set(key, now)
        if (normalizedModel) {
            this.db.query(
                'UPDATE access_devices SET last_used_at=?, device_model=COALESCE(?, device_model) WHERE namespace=? AND id=? AND revoked_at IS NULL'
            ).run(now, normalizedModel, namespace, id)
        } else {
            this.db.query(
                'UPDATE access_devices SET last_used_at=? WHERE namespace=? AND id=? AND revoked_at IS NULL'
            ).run(now, namespace, id)
        }
    }

    rename(namespace: string, id: string, name: string): AccessDevice | null {
        const trimmed = name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 64)
        if (!trimmed) return null
        const existing = this.get(namespace, id)
        if (!existing) return null
        this.db.query('UPDATE access_devices SET name=? WHERE namespace=? AND id=?')
            .run(trimmed, namespace, id)
        return this.get(namespace, id)
    }

    get(namespace: string, id: string): AccessDevice | null {
        return this.db.query<AccessDevice, [string, string]>(
            `SELECT ${SELECT_COLUMNS} FROM access_devices WHERE namespace=? AND id=?`
        ).get(namespace, id)
    }

    list(namespace: string): AccessDevice[] {
        return this.db.query<AccessDevice, [string]>(
            `SELECT ${SELECT_COLUMNS} FROM access_devices WHERE namespace=? ORDER BY COALESCE(last_used_at, created_at) DESC`
        ).all(namespace)
    }

    valid(namespace: string, id: string, version: number): boolean {
        const device = this.get(namespace, id)
        return device?.revoked_at === null && device.version === version
    }

    revokeAll(namespace: string): AccessDevice[] {
        this.db.query('DELETE FROM pairing_grants WHERE namespace=?').run(namespace)
        for (const device of this.list(namespace)) this.revoke(namespace, device.id)
        return this.list(namespace)
    }

    revoke(namespace: string, id: string): AccessDevice | null {
        const device = this.get(namespace, id)
        if (!device) return null
        if (device.revoked_at === null) {
            this.db.query('UPDATE access_devices SET revoked_at=?,version=version+1 WHERE namespace=? AND id=?')
                .run(Date.now(), namespace, id)
        }
        this.db.query('DELETE FROM fcm_devices WHERE namespace=? AND device_id=?').run(namespace, id)
        this.lastTouchedAt.delete(`${namespace}:${id}`)
        for (const listener of this.listeners) listener(namespace, id)
        return this.get(namespace, id)
    }
}

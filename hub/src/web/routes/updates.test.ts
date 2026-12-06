import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUpdateRoutes } from './updates'

describe('Stage 3 · createUpdateRoutes (/.well-known/anyharness-update.json)', () => {
    test('serves valid v1 manifest including optional builtAt and notes', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-upd-route-'))
        try {
            const payload = Buffer.from('APK_BINARY_V14')
            const sha256 = createHash('sha256').update(payload).digest('hex')
            writeFileSync(join(dir, 'android.apk'), payload)
            writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
                updateProtocol: 1,
                packageName: 'run.hapi.companion',
                versionName: '0.14.0',
                versionCode: 14,
                size: payload.length,
                sha256,
                buildType: 'debug',
                taskProtocol: 1,
                apkPath: '/anyharness/android.apk',
                builtAt: '2026-12-06T06:00:00.000Z',
                notes: '同版本 SHA-256 指纹热更测试'
            }))

            const app = createUpdateRoutes(dir)
            const res = await app.request('/.well-known/anyharness-update.json')
            expect(res.status).toBe(200)
            const body = await res.json() as Record<string, unknown>
            expect(body.available).toBe(true)
            expect(body.versionName).toBe('0.14.0')
            expect(body.builtAt).toBe('2026-12-06T06:00:00.000Z')
            expect(body.notes).toBe('同版本 SHA-256 指纹热更测试')

            const headApk = await app.request('/anyharness/android.apk', { method: 'HEAD' })
            expect(headApk.status).toBe(200)
            expect(headApk.headers.get('content-length')).toBe(String(payload.length))
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    test('returns available=false when manifest violates strict schema or size mismatches', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-upd-bad-'))
        try {
            writeFileSync(join(dir, 'android.apk'), Buffer.from('SHORT'))
            writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
                updateProtocol: 1,
                packageName: 'run.hapi.companion',
                versionName: '0.14.0',
                versionCode: 14,
                size: 9999,
                sha256: 'a'.repeat(64),
                buildType: 'debug',
                taskProtocol: 1,
                apkPath: '/anyharness/android.apk',
                builtAt: 'not-an-iso-timestamp'
            }))

            const app = createUpdateRoutes(dir)
            const res = await app.request('/.well-known/anyharness-update.json')
            expect(res.status).toBe(200)
            const body = await res.json() as Record<string, unknown>
            expect(body.available).toBe(false)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

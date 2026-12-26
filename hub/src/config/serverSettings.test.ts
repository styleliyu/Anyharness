import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadServerSettings } from './serverSettings'

function makeTempDir(): string {
    return mkdtempSync(join(tmpdir(), 'hapi-server-settings-test-'))
}

describe('loadServerSettings', () => {
    let dir: string | null = null
    const pushEnvironment = ['FCM_SERVICE_ACCOUNT_PATH', 'HAPI_ANDROID_PUSH', 'HAPI_PUSH_RELAY_URL']
    const inherited = new Map<string, string>()

    beforeEach(() => {
        for (const key of pushEnvironment) {
            const value = process.env[key]
            if (value !== undefined) inherited.set(key, value)
            delete process.env[key]
        }
    })

    afterEach(() => {
        for (const key of pushEnvironment) {
            const value = inherited.get(key)
            if (value !== undefined) process.env[key] = value
            else delete process.env[key]
        }
        inherited.clear()
        if (dir) {
            rmSync(dir, { recursive: true, force: true })
            dir = null
        }
    })

    it('rejects old webapp settings fields instead of migrating them', async () => {
        dir = makeTempDir()
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({
            webappHost: '0.0.0.0',
            webappPort: 3007,
            webappUrl: 'http://localhost:3007',
        }))

        await expect(loadServerSettings(dir)).rejects.toThrow('Unsupported old settings field')
    })

    it('persists Android push mode and honors env over file without replacing the file value', async () => {
        dir = makeTempDir()
        process.env.HAPI_ANDROID_PUSH = 'relay'
        expect((await loadServerSettings(dir)).settings.androidPushMode).toBe('relay')
        expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).androidPushMode).toBe('relay')
        process.env.HAPI_ANDROID_PUSH = 'off'
        const overridden = await loadServerSettings(dir)
        expect(overridden.settings.androidPushMode).toBe('off')
        expect(overridden.sources.androidPushMode).toBe('env')
        delete process.env.HAPI_ANDROID_PUSH
        const restored = await loadServerSettings(dir)
        expect(restored.settings.androidPushMode).toBe('relay')
        expect(restored.sources.androidPushMode).toBe('file')
    })

    it('defaults push settings to null', async () => {
        dir = makeTempDir()

        const result = await loadServerSettings(dir)

        expect(result.settings.fcmServiceAccountPath).toBeNull()
        expect(result.settings.androidPushMode).toBeNull()
        expect(result.sources.fcmServiceAccountPath).toBe('default')
    })

    it('persists a push env value to settings.json on first sight', async () => {
        dir = makeTempDir()
        process.env.FCM_SERVICE_ACCOUNT_PATH = '/tmp/sa.json'
        const result = await loadServerSettings(dir)

        expect(result.settings.fcmServiceAccountPath).toBe('/tmp/sa.json')
        expect(result.sources.fcmServiceAccountPath).toBe('env')
        expect(result.savedToFile).toBe(true)

        const written = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
        expect(written.fcmServiceAccountPath).toBe('/tmp/sa.json')
    })

    it('loads push settings from settings.json when the env is unset', async () => {
        dir = makeTempDir()
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({
            fcmServiceAccountPath: '~/.hapi/sa.json',
            androidPushMode: 'off'
        }))

        const result = await loadServerSettings(dir)

        expect(result.settings.fcmServiceAccountPath).toBe('~/.hapi/sa.json')
        expect(result.sources.fcmServiceAccountPath).toBe('file')
        expect(result.settings.androidPushMode).toBe('off')
        expect(result.sources.androidPushMode).toBe('file')
    })
})

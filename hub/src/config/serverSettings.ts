/**
 * Hub Settings Management
 *
 * Handles loading and persistence of hub configuration.
 * Priority: environment variable > settings.json > default value
 *
 * When a value is loaded from environment variable and not present in settings.json,
 * it will be saved to settings.json for future use
 */

import { getSettingsFile, updateSettings } from './settings'

const OLD_SETTINGS_FIELDS = ['webappHost', 'webappPort', 'webappUrl'] as const

/**
 * Push delivery settings: all nullable strings under the same
 * env > file > null rule (defaults and validation live in the resolvers,
 * fcmConfig.ts / iosPushConfig.ts).
 */
const PUSH_SETTING_KEYS = [
    ['fcmServiceAccountPath', 'FCM_SERVICE_ACCOUNT_PATH'],
    ['androidPushMode', 'HAPI_ANDROID_PUSH'],
    ['iosPushRelayUrl', 'HAPI_PUSH_RELAY_URL'],
] as const

export type PushSettingKey = (typeof PUSH_SETTING_KEYS)[number][0]

export interface ServerSettings {
    listenHost: string
    listenPort: number
    publicUrl: string
    corsOrigins: string[]
    androidPushMode: string | null
    fcmServiceAccountPath: string | null
    iosPushRelayUrl: string | null
}

export interface ServerSettingsResult {
    settings: ServerSettings
    sources: {
        listenHost: 'env' | 'file' | 'default'
        listenPort: 'env' | 'file' | 'default'
        publicUrl: 'env' | 'file' | 'default'
        corsOrigins: 'env' | 'file' | 'default'
    } & Record<PushSettingKey, 'env' | 'file' | 'default'>
    savedToFile: boolean
}

/**
 * Parse and normalize CORS origins
 */
function parseCorsOrigins(str: string): string[] {
    const entries = str
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean)

    if (entries.includes('*')) {
        return ['*']
    }

    const normalized: string[] = []
    for (const entry of entries) {
        try {
            normalized.push(new URL(entry).origin)
        } catch {
            // Keep raw value if it's already an origin-like string
            normalized.push(entry)
        }
    }
    return normalized
}

/**
 * Derive CORS origins from public URL
 */
function deriveCorsOrigins(publicUrl: string): string[] {
    try {
        return [new URL(publicUrl).origin]
    } catch {
        return []
    }
}

function rejectOldSettingsFields(settings: object, settingsFile: string): void {
    const oldFields = OLD_SETTINGS_FIELDS.filter((field) => field in settings)
    if (oldFields.length === 0) {
        return
    }
    throw new Error(
        `Unsupported old settings field(s) in ${settingsFile}: ${oldFields.join(', ')}. ` +
        'Use listenHost, listenPort, and publicUrl.'
    )
}

/**
 * Load hub settings with priority: env > file > default
 * Saves new env values to file when not already present
 */
export async function loadServerSettings(dataDir: string): Promise<ServerSettingsResult> {
    const settingsFile = getSettingsFile(dataDir)
    return updateSettings(settingsFile, (settings) => {
        rejectOldSettingsFields(settings, settingsFile)

        let needsSave = false
        const sources: ServerSettingsResult['sources'] = {
            listenHost: 'default',
            listenPort: 'default',
            publicUrl: 'default',
            corsOrigins: 'default',
            androidPushMode: 'default',
            fcmServiceAccountPath: 'default',
            iosPushRelayUrl: 'default',
        }

        // listenHost: env > file > default
        let listenHost = '127.0.0.1'
        if (process.env.HAPI_LISTEN_HOST) {
            listenHost = process.env.HAPI_LISTEN_HOST
            sources.listenHost = 'env'
            if (settings.listenHost === undefined) {
                settings.listenHost = listenHost
                needsSave = true
            }
        } else if (settings.listenHost !== undefined) {
            listenHost = settings.listenHost
            sources.listenHost = 'file'
        }

        // listenPort: env > file > default
        let listenPort = 3006
        if (process.env.HAPI_LISTEN_PORT) {
            const parsed = parseInt(process.env.HAPI_LISTEN_PORT, 10)
            if (!Number.isFinite(parsed) || parsed <= 0) {
                throw new Error('HAPI_LISTEN_PORT must be a valid port number')
            }
            listenPort = parsed
            sources.listenPort = 'env'
            if (settings.listenPort === undefined) {
                settings.listenPort = listenPort
                needsSave = true
            }
        } else if (settings.listenPort !== undefined) {
            listenPort = settings.listenPort
            sources.listenPort = 'file'
        }

        // publicUrl: env > file > default
        let publicUrl = `http://localhost:${listenPort}`
        if (process.env.HAPI_PUBLIC_URL) {
            publicUrl = process.env.HAPI_PUBLIC_URL
            sources.publicUrl = 'env'
            if (settings.publicUrl === undefined) {
                settings.publicUrl = publicUrl
                needsSave = true
            }
        } else if (settings.publicUrl !== undefined) {
            publicUrl = settings.publicUrl
            sources.publicUrl = 'file'
        }

        // corsOrigins: env > file > derived from publicUrl
        let corsOrigins: string[]
        if (process.env.CORS_ORIGINS) {
            corsOrigins = parseCorsOrigins(process.env.CORS_ORIGINS)
            sources.corsOrigins = 'env'
            if (settings.corsOrigins === undefined) {
                settings.corsOrigins = corsOrigins
                needsSave = true
            }
        } else if (settings.corsOrigins !== undefined) {
            corsOrigins = settings.corsOrigins
            sources.corsOrigins = 'file'
        } else {
            corsOrigins = deriveCorsOrigins(publicUrl)
        }

        // Push settings: env > file > null, env persisted on first sight.
        const push: Record<PushSettingKey, string | null> = {
            androidPushMode: null,
            fcmServiceAccountPath: null,
            iosPushRelayUrl: null,
        }
        for (const [key, envName] of PUSH_SETTING_KEYS) {
            const envValue = process.env[envName]?.trim()
            if (envValue) {
                push[key] = envValue
                sources[key] = 'env'
                if (settings[key] === undefined) {
                    settings[key] = envValue
                    needsSave = true
                }
            } else if (settings[key] !== undefined) {
                push[key] = settings[key] ?? null
                sources[key] = 'file'
            }
        }

        return {
            settings,
            write: needsSave,
            result: {
                settings: {
                    listenHost,
                    listenPort,
                    publicUrl,
                    corsOrigins,
                    ...push,
                },
                sources,
                savedToFile: needsSave,
            },
        }
    })
}

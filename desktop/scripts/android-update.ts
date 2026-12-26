import { resolve } from 'node:path'
import { PROTOCOL_VERSION } from '../../shared/src/version'

const { atomicPublishAndroidUpdate } = require('../src/services/hotSwapBackend.cjs') as {
    atomicPublishAndroidUpdate: (options: {
        targetUpdatesDir: string
        apkPath: string
        taskProtocol: number
        notes: string | undefined
    }) => { versionName: string; versionCode: number; buildType: string; sha256: string; notes?: string }
}

export function publishAndroidUpdate(targetUpdatesDir: string, notes?: string, env: NodeJS.ProcessEnv = process.env) {
    const apkPath = env.ANYHARNESS_ANDROID_APK ?? resolve(import.meta.dir, '../../android/app/build/outputs/apk/debug/app-debug.apk')
    return atomicPublishAndroidUpdate({
        targetUpdatesDir,
        apkPath,
        taskProtocol: PROTOCOL_VERSION,
        notes: notes?.trim() || env.ANYHARNESS_UPDATE_NOTES
    })
}

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { PROTOCOL_VERSION } from '../../shared/src/index'

const root = resolve(import.meta.dir, '../..')
const destination = resolve(root, 'desktop/.runtime/distribution')
const desktopPkg = JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8'))

rmSync(destination, { recursive: true, force: true })
mkdirSync(join(destination, 'runtime'), { recursive: true })
mkdirSync(join(destination, 'licenses'), { recursive: true })
mkdirSync(join(destination, 'updates'), { recursive: true })

writeFileSync(
    join(destination, 'runtime/versions.json'),
    JSON.stringify({ anyharness: desktopPkg.version, mode: 'native-multi-cli' }, null, 2),
)
cpSync(join(root, 'LICENSE'), join(destination, 'licenses/HAPI-LICENSE'))

const apk = resolve(process.env.ANYHARNESS_ANDROID_APK ?? join(root, 'android/app/build/outputs/apk/debug/app-debug.apk'))
const metadataFile = join(dirname(apk), 'output-metadata.json')
if (!existsSync(apk) || !existsSync(metadataFile)) {
    throw new Error('Build the matching Android APK first; output-metadata.json is required')
}
const metadata = JSON.parse(readFileSync(metadataFile, 'utf8'))
const element = metadata.elements.find((entry: { outputFile: string }) => resolve(dirname(apk), entry.outputFile) === apk)
if (!element || metadata.applicationId !== 'run.hapi.companion') {
    throw new Error('APK output metadata does not match the companion package')
}
const data = readFileSync(apk)
cpSync(apk, join(destination, 'updates/android.apk'))
const notes = process.env.ANYHARNESS_UPDATE_NOTES?.trim()
writeFileSync(
    join(destination, 'updates/manifest.json'),
    JSON.stringify(
        {
            updateProtocol: 1,
            packageName: metadata.applicationId,
            versionName: element.versionName,
            versionCode: element.versionCode,
            size: data.length,
            sha256: createHash('sha256').update(data).digest('hex'),
            buildType: metadata.variantName === 'debug' ? 'debug' : 'release',
            taskProtocol: PROTOCOL_VERSION,
            apkPath: '/anyharness/android.apk',
            builtAt: new Date().toISOString(),
            ...(notes ? { notes: notes.slice(0, 500) } : {}),
        },
        null,
        2,
    ),
)
console.log(`Prepared AnyHarness Desktop ${desktopPkg.version} + Android ${element.versionName} (${element.versionCode}, ${metadata.variantName})`)

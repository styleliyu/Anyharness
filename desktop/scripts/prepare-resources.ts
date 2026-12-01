import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { PROTOCOL_VERSION } from '../../shared/src/index'

const root = resolve(import.meta.dir, '../..')
const destination = resolve(root, 'desktop/.runtime/distribution')
const modules = resolve(process.env.ANYHARNESS_PI_MODULES ?? join(root, 'desktop/.runtime/pi-1.4.0/node_modules'))
const manifest = JSON.parse(readFileSync(join(modules, '@earendil-works/pi-coding-agent/package.json'), 'utf8'))
if (manifest.name !== '@earendil-works/pi-coding-agent' || manifest.version !== '1.4.0') throw new Error('Prepare the supported Pi 1.4.0 SDK before packaging')
const node = process.env.HAPI_PI_NODE_PATH ?? (process.env.PATH ?? '').split(';').map(p => join(p, 'node.exe')).find(existsSync)
if (!node) throw new Error('Set HAPI_PI_NODE_PATH to the supported Windows Node executable')
const probe = Bun.spawn([node, '--version'], { stdout: 'pipe', stderr: 'pipe', windowsHide: true })
const nodeVersion = (await new Response(probe.stdout).text()).trim()
if (await probe.exited !== 0 || !/^v(2[2-9]|[3-9]\d)\./.test(nodeVersion)) throw new Error('Bundled Pi needs Node >=22.19')
if (Number(nodeVersion.slice(1).split('.')[0]) === 22 && Number(nodeVersion.slice(1).split('.')[1]) < 19) throw new Error('Bundled Pi needs Node >=22.19')
mkdirSync(join(destination, 'runtime/node'), { recursive: true })
cpSync(node, join(destination, 'runtime/node/node.exe'))
mkdirSync(join(destination, 'runtime/pi'), { recursive: true })
// Copy only installed package files. Private SDK homes/auth/history are outside this tree.
cpSync(modules, join(destination, 'runtime/pi/node_modules'), { recursive: true, dereference: true })
writeFileSync(join(destination, 'runtime/versions.json'), JSON.stringify({ node: nodeVersion, pi: manifest.version }, null, 2))
// Keep the pinned Pi notice even when npm omits its repository-root LICENSE.
cpSync(join(root, 'desktop/resources/licenses/pi-MIT.txt'), join(destination, 'runtime/pi/LICENSE'))
mkdirSync(join(destination, 'licenses'), { recursive: true })
cpSync(join(root, 'LICENSE'), join(destination, 'licenses/HAPI-LICENSE'))
const licenseCandidates = [process.env.ANYHARNESS_NODE_LICENSE, join(dirname(node), 'LICENSE'), join(dirname(node), 'LICENSE.txt')].filter(Boolean) as string[]
let license = licenseCandidates.find(existsSync)
if (!license) {
    if (!/^v\d+\.\d+\.\d+$/.test(nodeVersion)) throw new Error('Cannot locate the matching Node redistribution license')
    const cache = join(root, 'desktop/.runtime', `node-${nodeVersion}-LICENSE`)
    if (!existsSync(cache)) {
        const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${nodeVersion}/LICENSE`, { signal: AbortSignal.timeout(30_000) })
        if (!response.ok) throw new Error('Cannot obtain matching Node LICENSE; set ANYHARNESS_NODE_LICENSE explicitly')
        writeFileSync(cache, await response.text())
    }
    license = cache
}
cpSync(license, join(destination, 'runtime/node/LICENSE'))
const apk = resolve(process.env.ANYHARNESS_ANDROID_APK ?? join(root, 'android/app/build/outputs/apk/debug/app-debug.apk'))
const metadataFile = join(dirname(apk), 'output-metadata.json')
if (!existsSync(apk) || !existsSync(metadataFile)) throw new Error('Build the matching Android APK first; output-metadata.json is required')
const metadata = JSON.parse(readFileSync(metadataFile, 'utf8'))
const element = metadata.elements.find((entry: { outputFile: string }) => resolve(dirname(apk), entry.outputFile) === apk)
if (!element || metadata.applicationId !== 'run.hapi.companion') throw new Error('APK output metadata does not match the companion package')
const data = readFileSync(apk)
mkdirSync(join(destination, 'updates'), { recursive: true })
cpSync(apk, join(destination, 'updates/android.apk'))
writeFileSync(join(destination, 'updates/manifest.json'), JSON.stringify({ updateProtocol: 1, packageName: metadata.applicationId,
    versionName: element.versionName, versionCode: element.versionCode, size: data.length,
    sha256: createHash('sha256').update(data).digest('hex'), buildType: metadata.variantName === 'debug' ? 'debug' : 'release',
    taskProtocol: PROTOCOL_VERSION, apkPath: '/anyharness/android.apk' }, null, 2))
console.log(`Prepared Node ${nodeVersion}, Pi ${manifest.version}, Android ${element.versionName} (${element.versionCode}, ${metadata.variantName})`)

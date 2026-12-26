import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { publishAndroidUpdate } from './android-update'

const root = resolve(import.meta.dir, '../..')
const destination = resolve(root, 'desktop/.runtime/distribution')
const desktopPkg = JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8'))

rmSync(destination, { recursive: true, force: true })
mkdirSync(join(destination, 'runtime'), { recursive: true })
mkdirSync(join(destination, 'licenses'), { recursive: true })

writeFileSync(
    join(destination, 'runtime/versions.json'),
    JSON.stringify({ anyharness: desktopPkg.version, mode: 'native-multi-cli' }, null, 2),
)
cpSync(join(root, 'LICENSE'), join(destination, 'licenses/HAPI-LICENSE'))

const manifest = publishAndroidUpdate(join(destination, 'updates'))
console.log(`Prepared AnyHarness Desktop ${desktopPkg.version} + Android ${manifest.versionName} (${manifest.versionCode}, ${manifest.buildType})`)

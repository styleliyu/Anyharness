import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const androidNamespace = 'http://schemas.android.com/apk/res/android'
const domains = [
    'root', 'file', 'database', 'sharedpref', 'external',
    'device_root', 'device_file', 'device_database', 'device_sharedpref'
]

function elements(parent: Bun.XML.Node, name: string) {
    return parent.children.filter((child): child is Bun.XML.Node =>
        typeof child === 'object' && 'name' in child && child.name === name
    )
}

function required(parent: Bun.XML.Node, name: string) {
    const matches = elements(parent, name)
    assert.equal(matches.length, 1, `Expected one ${name} in ${parent.name}`)
    return matches[0]
}

function verifyBackup(manifest: string, legacy: string, current: string) {
    const document = Bun.XML.parse(manifest, { compact: false })
    assert.equal(document.name, 'manifest')
    const app = required(document, 'application')
    const attributes = { ...document.attributes, ...app.attributes }
    for (const [key, value] of Object.entries({
        allowBackup: 'false',
        fullBackupContent: '@xml/backup_rules',
        dataExtractionRules: '@xml/data_extraction_rules'
    })) {
        const found = Object.entries(app.attributes).some(([name, setting]) => {
            const [prefix, local] = name.split(':')
            return local === key && attributes['xmlns:' + prefix] === androidNamespace && setting === value
        })
        assert.ok(found, `Expected android:${key}=${value} on application`)
    }

    const full = Bun.XML.parse(legacy, { compact: false })
    const extraction = Bun.XML.parse(current, { compact: false })
    assert.equal(full.name, 'full-backup-content')
    assert.equal(extraction.name, 'data-extraction-rules')
    for (const scope of [full, required(extraction, 'cloud-backup'), required(extraction, 'device-transfer')]) {
        const exclusions = elements(scope, 'exclude')
            .filter(node => node.attributes.path === '.')
            .map(node => node.attributes.domain)
        for (const domain of domains) {
            assert.ok(exclusions.includes(domain), `Missing root exclusion for ${domain} in ${scope.name}`)
        }
    }
}

test('the Android application disables backup and excludes local data from each transfer route', () => {
    const source = (name: string) => readFileSync(resolve(import.meta.dir, '../android/app/src/main', name), 'utf8')
    verifyBackup(source('AndroidManifest.xml'), source('res/xml/backup_rules.xml'), source('res/xml/data_extraction_rules.xml'))
})

test('comments, disconnected resources and partial exclusions do not count as backup protection', () => {
    const manifest = `<manifest xmlns:a="${androidNamespace}"><application a:allowBackup="false"
        a:fullBackupContent="@xml/backup_rules" a:dataExtractionRules="@xml/data_extraction_rules"/></manifest>`
    const entries = domains.map(domain => `<exclude path='.' domain='${domain}'/>`).join('')
    const legacy = `<full-backup-content>${entries}</full-backup-content>`
    const current = `<data-extraction-rules><cloud-backup>${entries}</cloud-backup>
        <device-transfer>${entries}</device-transfer></data-extraction-rules>`
    verifyBackup(manifest, legacy, current)
    for (const [before, after] of [
        ['false', 'true'], ['a:allowBackup', 'allowBackup'], ['backup_rules', 'other'], ['data_extraction_rules', 'other']
    ]) {
        expect(() => verifyBackup(manifest.replace(before, after), legacy, current)).toThrow('on application')
    }
    const commented = legacy.replace(/<exclude [^>]+\/>/, '<!--$&-->')
    expect(() => verifyBackup(manifest, commented, current)).toThrow('root in full-backup-content')
    const partial = current.replace("path='.' domain='sharedpref'", "path='public' domain='sharedpref'")
    expect(() => verifyBackup(manifest, legacy, partial)).toThrow('sharedpref in cloud-backup')
    const cloudOnly = current.replace(`<device-transfer>${entries}</device-transfer>`, '<device-transfer/>')
    expect(() => verifyBackup(manifest, legacy, cloudOnly)).toThrow('root in device-transfer')
    const missing = current.replace("domain='device_sharedpref'", "domain='device_file'")
    expect(() => verifyBackup(manifest, legacy, missing)).toThrow('device_sharedpref in cloud-backup')
})

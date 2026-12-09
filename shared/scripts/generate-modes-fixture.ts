import fs from 'node:fs'
import path from 'node:path'
import {
    AGENT_FLAVORS,
    getCodexCollaborationModeOptions,
    getPermissionModeOptionsForFlavor,
} from '../src/modes'

function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonicalize)
    }
    if (value && typeof value === 'object') {
        const sorted: Record<string, unknown> = {}
        for (const key of Object.keys(value as Record<string, unknown>).sort()) {
            sorted[key] = canonicalize((value as Record<string, unknown>)[key])
        }
        return sorted
    }
    return value
}

const permissionModesByFlavor: Record<string, ReturnType<typeof getPermissionModeOptionsForFlavor>> = {}
for (const flavor of AGENT_FLAVORS) {
    permissionModesByFlavor[flavor] = getPermissionModeOptionsForFlavor(flavor)
}

const payload = canonicalize({
    codexCollaborationModes: getCodexCollaborationModeOptions(),
    permissionModesByFlavor,
})

const outPath = path.resolve(import.meta.dir, '../fixtures/catalogs/modes.json')
fs.writeFileSync(outPath, JSON.stringify(payload, null, 4) + '\n', 'utf8')
console.log(`Generated ${outPath}`)

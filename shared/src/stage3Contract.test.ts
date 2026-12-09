import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
    AGENT_FLAVORS,
    APP_ERROR_CODES,
    APP_ERROR_MESSAGES_ZH,
    BUILTIN_CONNECTOR_MANIFESTS,
    CREATABLE_AGENT_FLAVORS,
    CURRENT_MACHINE_CAPABILITIES,
    getAgentConfigDescriptor,
    getCodexCollaborationModeOptions,
    getFlavorLabel,
    getPermissionModeOptionsForFlavor,
    REQUIRED_MACHINE_CAPABILITIES,
    SpawnSessionRequestSchema,
    supportsEffort,
    supportsModelChange,
} from './index'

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

describe('v0.16.0 Stage 3 cross-package contract invariants', () => {
    it('restricts AGENT_FLAVORS and CREATABLE_AGENT_FLAVORS to the 3 active flavors', () => {
        expect([...AGENT_FLAVORS]).toEqual(['agy', 'codex', 'dsh'])
        expect([...CREATABLE_AGENT_FLAVORS]).toEqual(['agy', 'codex', 'dsh'])
    })

    it('derives flavor labels and config descriptors consistently with BUILTIN_CONNECTOR_MANIFESTS', () => {
        for (const manifest of BUILTIN_CONNECTOR_MANIFESTS) {
            expect(getFlavorLabel(manifest.id)).toBe(manifest.displayName)
            expect(supportsModelChange(manifest.id)).toBe(true)
        }
        expect(supportsEffort('agy')).toBe(true)
        expect(supportsEffort('dsh')).toBe(true)

        const dshConfig = getAgentConfigDescriptor('dsh')
        const permissionField = dshConfig.fields.find((f) => f.id === 'permission')
        expect(permissionField).toBeDefined()
        expect(permissionField?.kind).toBe('select')
        expect(permissionField?.availability).toBe('both')
    })

    it('rejects retired flavors in SpawnSessionRequestSchema.agent and accepts active flavors', () => {
        expect(SpawnSessionRequestSchema.safeParse({ directory: '/work', agent: 'claude' }).success).toBe(false)
        expect(SpawnSessionRequestSchema.safeParse({ directory: '/work', agent: 'gemini' }).success).toBe(false)
        expect(SpawnSessionRequestSchema.safeParse({ directory: '/work', agent: 'cursor' }).success).toBe(false)
        expect(SpawnSessionRequestSchema.safeParse({ directory: '/work', agent: 'opencode' }).success).toBe(false)
        expect(SpawnSessionRequestSchema.safeParse({ directory: '/work', agent: 'pi' }).success).toBe(false)

        for (const active of ['agy', 'codex', 'dsh'] as const) {
            expect(SpawnSessionRequestSchema.safeParse({ directory: '/work', agent: active }).success).toBe(true)
        }
    })

    it('removes dead cursor-chat-store-status from machine capabilities', () => {
        expect(REQUIRED_MACHINE_CAPABILITIES as readonly string[]).not.toContain('cursor-chat-store-status')
        expect(CURRENT_MACHINE_CAPABILITIES as readonly string[]).not.toContain('cursor-chat-store-status')
    })

    it('uses lowercase bridge_ui_mismatch in APP_ERROR_CODES and messages', () => {
        expect(APP_ERROR_CODES.BRIDGE_UI_MISMATCH).toBe('bridge_ui_mismatch')
        expect(APP_ERROR_MESSAGES_ZH[APP_ERROR_CODES.BRIDGE_UI_MISMATCH]).toBeTruthy()
    })

    it('has no duplicate re-exports in shared/src/index.ts', () => {
        const indexPath = path.resolve(import.meta.dir, 'index.ts')
        const lines = fs.readFileSync(indexPath, 'utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.startsWith('export '))
        expect(new Set(lines).size).toBe(lines.length)
    })

    it('keeps shared/fixtures/catalogs/modes.json byte-identical to shared/src/modes.ts', () => {
        const fixturePath = path.resolve(import.meta.dir, '../fixtures/catalogs/modes.json')
        const actualText = fs.readFileSync(fixturePath, 'utf8')
        const permissionModesByFlavor: Record<string, ReturnType<typeof getPermissionModeOptionsForFlavor>> = {}
        for (const flavor of AGENT_FLAVORS) {
            permissionModesByFlavor[flavor] = getPermissionModeOptionsForFlavor(flavor)
        }
        const expectedObj = canonicalize({
            codexCollaborationModes: getCodexCollaborationModeOptions(),
            permissionModesByFlavor,
        })
        const expectedText = JSON.stringify(expectedObj, null, 4) + '\n'
        expect(actualText).toBe(expectedText)
    })
})

import { describe, expect, test } from 'bun:test'
import {
    Capabilities,
    getFlavorLabel,
    hasCapability,
    isKnownFlavor,
    supportsEffort,
    supportsModelChange,
    isCodexFamilyFlavor,
} from './flavors'

describe('hasCapability', () => {
    test('agy supports model-change and effort', () => {
        expect(hasCapability('agy', Capabilities.ModelChange)).toBe(true)
        expect(hasCapability('agy', Capabilities.Effort)).toBe(true)
    })

    test('dsh supports model-change and native effort', () => {
        expect(hasCapability('dsh', Capabilities.ModelChange)).toBe(true)
        expect(hasCapability('dsh', Capabilities.Effort)).toBe(true)
    })

    test('codex supports model-change', () => {
        expect(hasCapability('codex', Capabilities.ModelChange)).toBe(true)
        expect(hasCapability('codex', Capabilities.Effort)).toBe(false)
    })

    test('retired and unknown flavors return false', () => {
        expect(hasCapability('claude', Capabilities.ModelChange)).toBe(false)
        expect(hasCapability('gemini', Capabilities.ModelChange)).toBe(false)
        expect(hasCapability('unknown-flavor', Capabilities.ModelChange)).toBe(false)
        expect(hasCapability(null, Capabilities.ModelChange)).toBe(false)
        expect(hasCapability(undefined, Capabilities.ModelChange)).toBe(false)
    })
})

describe('getFlavorLabel', () => {
    test('known flavors return manifest display names', () => {
        expect(getFlavorLabel('agy')).toBe('Antigravity')
        expect(getFlavorLabel('codex')).toBe('Codex')
        expect(getFlavorLabel('dsh')).toBe('DeepSeek Harness')
    })

    test('unknown or retired flavors return Unknown', () => {
        expect(getFlavorLabel('claude')).toBe('Unknown')
        expect(getFlavorLabel('some-new-cli')).toBe('Unknown')
        expect(getFlavorLabel(null)).toBe('Unknown')
        expect(getFlavorLabel(undefined)).toBe('Unknown')
    })
})

describe('isKnownFlavor', () => {
    test('returns true only for active flavors', () => {
        expect(isKnownFlavor('agy')).toBe(true)
        expect(isKnownFlavor('codex')).toBe(true)
        expect(isKnownFlavor('dsh')).toBe(true)
        expect(isKnownFlavor('claude')).toBe(false)
        expect(isKnownFlavor('foo')).toBe(false)
        expect(isKnownFlavor(null)).toBe(false)
        expect(isKnownFlavor(undefined)).toBe(false)
    })
})

describe('convenience functions', () => {
    test('isCodexFamilyFlavor identifies codex', () => {
        expect(isCodexFamilyFlavor('codex')).toBe(true)
        expect(isCodexFamilyFlavor('agy')).toBe(false)
        expect(isCodexFamilyFlavor('dsh')).toBe(false)
    })

    test('supportsModelChange and supportsEffort match hasCapability', () => {
        expect(supportsModelChange('agy')).toBe(true)
        expect(supportsModelChange('codex')).toBe(true)
        expect(supportsModelChange('dsh')).toBe(true)
        expect(supportsModelChange(null)).toBe(false)

        expect(supportsEffort('agy')).toBe(true)
        expect(supportsEffort('codex')).toBe(false)
        expect(supportsEffort('dsh')).toBe(true)
        expect(supportsEffort(null)).toBe(false)
    })
})

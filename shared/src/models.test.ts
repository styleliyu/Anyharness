import { describe, expect, test } from 'bun:test'
import {
    AGY_MODEL_LABELS,
    AGY_MODEL_PRESETS,
    getAgyModelLabel,
} from './models'

describe('AGY model catalog', () => {
    test('every AGY_MODEL_PRESET has a display label', () => {
        expect(AGY_MODEL_PRESETS.length).toBeGreaterThan(0)
        for (const preset of AGY_MODEL_PRESETS) {
            expect(AGY_MODEL_LABELS[preset]).toBeTruthy()
            expect(getAgyModelLabel(preset)).toBe(AGY_MODEL_LABELS[preset])
        }
    })

    test('trims whitespace and returns null for unknown or blank models', () => {
        expect(getAgyModelLabel('  gemini-3.7-flash-high  ')).toBe('Gemini 3.7 Flash (High)')
        expect(getAgyModelLabel('')).toBeNull()
        expect(getAgyModelLabel('   ')).toBeNull()
        expect(getAgyModelLabel('unknown-model')).toBeNull()
    })
})

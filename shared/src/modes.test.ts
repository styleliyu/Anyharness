import { describe, expect, it, test } from 'bun:test'
import {
    AGENT_FLAVORS,
    AgentFlavorSchema,
    CREATABLE_AGENT_FLAVORS,
    getPermissionModeLabel,
    getPermissionModeOptionsForFlavor,
    getPermissionModeTone,
    getPermissionModesForFlavor,
    isPermissionModeAllowedForFlavor,
    isSteeringSupportedForFlavor,
    isSteeringSupportedForSession,
} from './modes'

describe('active agent flavors', () => {
    test('restricts flavors to agy, codex, and dsh', () => {
        expect([...AGENT_FLAVORS]).toEqual(['agy', 'codex', 'dsh'])
        expect([...CREATABLE_AGENT_FLAVORS]).toEqual(['agy', 'codex', 'dsh'])
        expect(AgentFlavorSchema.safeParse('codex').success).toBe(true)
        expect(AgentFlavorSchema.safeParse('claude').success).toBe(false)
        expect(AgentFlavorSchema.safeParse('gemini').success).toBe(false)
    })
})

describe('getPermissionModesForFlavor', () => {
    test('returns AGY 3-tier permission modes', () => {
        expect(getPermissionModesForFlavor('agy')).toEqual([
            'request-review',
            'agent-decides',
            'always-proceed'
        ])
    })

    test('returns Codex permission modes', () => {
        expect(getPermissionModesForFlavor('codex')).toEqual([
            'default',
            'read-only',
            'autoReview',
            'yolo'
        ])
    })

    test('returns DSH 3-tier permission modes', () => {
        expect(getPermissionModesForFlavor('dsh')).toEqual(['default', 'auto', 'plan'])
    })

    test('returns empty list for unknown or null flavors', () => {
        expect(getPermissionModesForFlavor(null)).toEqual([])
        expect(getPermissionModesForFlavor(undefined)).toEqual([])
        expect(getPermissionModesForFlavor('unknown')).toEqual([])
    })
})

describe('getPermissionModeOptionsForFlavor', () => {
    test('includes labels and tones for DSH', () => {
        expect(getPermissionModeOptionsForFlavor('dsh')).toEqual([
            { mode: 'default', label: 'Default', tone: 'neutral' },
            { mode: 'auto', label: 'Auto', tone: 'warning' },
            { mode: 'plan', label: 'Plan Mode', tone: 'info' },
        ])
    })
})

describe('isPermissionModeAllowedForFlavor', () => {
    test('checks allowed modes per active flavor', () => {
        expect(isPermissionModeAllowedForFlavor('agent-decides', 'agy')).toBe(true)
        expect(isPermissionModeAllowedForFlavor('yolo', 'agy')).toBe(false)
        expect(isPermissionModeAllowedForFlavor('autoReview', 'codex')).toBe(true)
        expect(isPermissionModeAllowedForFlavor('auto', 'codex')).toBe(false)
        expect(isPermissionModeAllowedForFlavor('auto', 'dsh')).toBe(true)
        expect(isPermissionModeAllowedForFlavor('plan', 'dsh')).toBe(true)
        expect(isPermissionModeAllowedForFlavor('read-only', 'dsh')).toBe(false)
    })
})

describe('labels and tones', () => {
    test('maps mode labels and tones', () => {
        expect(getPermissionModeLabel('yolo')).toBe('Yolo')
        expect(getPermissionModeTone('yolo')).toBe('danger')
        expect(getPermissionModeLabel('default')).toBe('Default')
        expect(getPermissionModeTone('default')).toBe('neutral')
        expect(getPermissionModeLabel('auto')).toBe('Auto')
        expect(getPermissionModeTone('auto')).toBe('warning')
    })
})

describe('steering support', () => {
    it('supports codex only', () => {
        expect(isSteeringSupportedForFlavor('codex')).toBe(true)
        expect(isSteeringSupportedForFlavor('agy')).toBe(false)
        expect(isSteeringSupportedForFlavor('dsh')).toBe(false)
        expect(isSteeringSupportedForFlavor(null)).toBe(false)
        expect(isSteeringSupportedForSession({ flavor: 'codex' })).toBe(true)
        expect(isSteeringSupportedForSession({ flavor: 'dsh' })).toBe(false)
        expect(isSteeringSupportedForSession(null)).toBe(false)
    })
})

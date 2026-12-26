import { describe, expect, it } from 'bun:test'
import {
    PeerSpawnDefaultsSchema,
    STOCK_PEER_SPAWN_DEFAULTS,
    mergePeerSpawnDefaults,
    resolvePeerSpawnConfig,
    resolvePermissionModeForFlavor
} from './peerSpawnDefaults'

describe('resolvePermissionModeForFlavor', () => {
    it('keeps yolo for codex', () => {
        expect(resolvePermissionModeForFlavor('yolo', 'codex')).toBe('yolo')
    })

    it('maps yolo to always-proceed for agy and keeps dsh on per-request approval', () => {
        expect(resolvePermissionModeForFlavor('yolo', 'agy')).toBe('always-proceed')
        expect(resolvePermissionModeForFlavor('yolo', 'dsh')).toBe('default')
        expect(resolvePermissionModeForFlavor('plan', 'dsh')).toBe('default')
        expect(resolvePermissionModeForFlavor('auto', 'dsh')).toBe('default')
    })

    it('maps auto-approval equivalents back onto codex yolo', () => {
        expect(resolvePermissionModeForFlavor('always-proceed', 'codex')).toBe('yolo')
        expect(resolvePermissionModeForFlavor('auto', 'codex')).toBe('yolo')
    })

    it('falls back to AGY request-review for unsupported default', () => {
        expect(resolvePermissionModeForFlavor('default', 'agy')).toBe('request-review')
    })
})

describe('mergePeerSpawnDefaults', () => {
    it('returns stock when hub settings are unset', () => {
        expect(mergePeerSpawnDefaults(null)).toEqual(STOCK_PEER_SPAWN_DEFAULTS)
        expect(mergePeerSpawnDefaults(undefined)).toEqual(STOCK_PEER_SPAWN_DEFAULTS)
    })

    it('merges partial hub overrides', () => {
        expect(mergePeerSpawnDefaults({
            agent: 'dsh',
            models: { dsh: 'deepseek-reasoner' }
        })).toEqual({
            agent: 'dsh',
            permissionMode: 'default',
            models: {
                dsh: 'deepseek-reasoner'
            }
        })
    })
})

describe('resolvePeerSpawnConfig', () => {
    it('prefers explicit args over hub settings over stock', () => {
        expect(resolvePeerSpawnConfig(
            { agent: 'codex', permissionMode: 'read-only', model: 'gpt-5' },
            { agent: 'dsh', permissionMode: 'auto', models: { dsh: 'deepseek' } }
        )).toEqual({
            agent: 'codex',
            permissionMode: 'read-only',
            model: 'gpt-5'
        })
    })

    it('falls back to hub model for resolved agent', () => {
        expect(resolvePeerSpawnConfig(
            { agent: 'agy' },
            { models: { agy: 'gemini-3.7-flash-high' } }
        )).toEqual({
            agent: 'agy',
            permissionMode: 'always-proceed',
            model: 'gemini-3.7-flash-high'
        })
    })

    it('uses stock defaults when hub settings are unavailable', () => {
        expect(resolvePeerSpawnConfig({})).toEqual({
            agent: 'codex',
            permissionMode: 'yolo'
        })
    })

    it('forwards explicit effort', () => {
        expect(resolvePeerSpawnConfig({ effort: 'high' })).toEqual({
            agent: 'codex',
            permissionMode: 'yolo',
            effort: 'high'
        })
    })
})

describe('PeerSpawnDefaultsSchema', () => {
    it('rejects retired flavors as spawn default agents', () => {
        expect(PeerSpawnDefaultsSchema.safeParse({ agent: 'claude' }).success).toBe(false)
        expect(PeerSpawnDefaultsSchema.safeParse({ agent: 'gemini' }).success).toBe(false)
    })

    it('accepts active agents', () => {
        expect(PeerSpawnDefaultsSchema.safeParse({ agent: 'agy' }).success).toBe(true)
        expect(PeerSpawnDefaultsSchema.safeParse({ agent: 'codex' }).success).toBe(true)
        expect(PeerSpawnDefaultsSchema.safeParse({ agent: 'dsh' }).success).toBe(true)
    })
})

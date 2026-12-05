import { describe, expect, it } from 'bun:test'
import {
    APP_ERROR_CODES,
    APP_ERROR_MESSAGES_ZH,
    deriveSessionDisplayStatus,
    mergeAgentDefaults,
    SESSION_DISPLAY_STATUS_LABELS_ZH
} from './index'

describe('v0.10.0 shared canonical contracts', () => {
    it('maps session display status consistently without ambiguous offline/stopped labels', () => {
        expect(deriveSessionDisplayStatus({ active: true, thinking: true }, true)).toBe('running')
        expect(deriveSessionDisplayStatus({ active: true, thinking: false, pendingRequestsCount: 1 }, true)).toBe('needs_approval')
        expect(deriveSessionDisplayStatus({ active: true, thinking: false }, true)).toBe('completed')
        expect(deriveSessionDisplayStatus({ active: false, thinking: false }, true)).toBe('dormant')
        expect(deriveSessionDisplayStatus({ active: false, lifecycleState: 'archived' }, true)).toBe('archived')
        expect(deriveSessionDisplayStatus({ active: true, thinking: true }, false)).toBe('host_offline')
        expect(SESSION_DISPLAY_STATUS_LABELS_ZH.dormant).toContain('休眠')
    })

    it('provides Chinese messages for every structured AppErrorCode', () => {
        for (const code of Object.values(APP_ERROR_CODES)) {
            expect(APP_ERROR_MESSAGES_ZH[code]?.length).toBeGreaterThan(0)
        }
    })

    it('merges persisted agent defaults over primary defaults', () => {
        const merged = mergeAgentDefaults({
            agy: { model: 'gemini-4-neon', permissionMode: 'always-proceed' }
        })
        expect(merged.agy?.model).toBe('gemini-4-neon')
        expect(merged.agy?.permissionMode).toBe('always-proceed')
        expect(merged.codex?.permissionMode).toBe('yolo')
        expect(merged.dsh?.permissionMode).toBe('default')
    })
})

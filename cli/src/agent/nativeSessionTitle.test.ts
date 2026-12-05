import { describe, expect, it } from 'bun:test'
import { normalizeNativeSessionTitle } from './nativeSessionTitle'

describe('normalizeNativeSessionTitle (v0.10.0 FR-1.4)', () => {
    it('rejects bare attachment temp paths under hapi-blobs', () => {
        expect(normalizeNativeSessionTitle('@C:\\Users\\11476\\AppData\\Local\\Temp\\hapi-blobs\\84bab01d\\shot.png')).toBeNull()
        expect(normalizeNativeSessionTitle('@/tmp/hapi-blobs/session1/pic.jpg')).toBeNull()
        expect(normalizeNativeSessionTitle('C:\\Users\\11476\\AppData\\Local\\Temp\\hapi-blobs\\a.png')).toBeNull()
    })

    it('strips leading attachment references while keeping real user text', () => {
        expect(
            normalizeNativeSessionTitle('@C:\\Users\\11476\\AppData\\Local\\Temp\\hapi-blobs\\s1\\shot.png   修复模型切换卡死')
        ).toBe('修复模型切换卡死')
    })

    it('keeps rejecting default placeholders and truncates overly long titles', () => {
        expect(normalizeNativeSessionTitle('Untitled')).toBeNull()
        expect(normalizeNativeSessionTitle('New Session')).toBeNull()
        const longTitle = 'A'.repeat(80)
        const normalized = normalizeNativeSessionTitle(longTitle)
        expect(normalized?.length).toBe(60)
        expect(normalized?.endsWith('…')).toBe(true)
    })
})

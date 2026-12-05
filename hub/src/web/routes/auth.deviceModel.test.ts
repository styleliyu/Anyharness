import { describe, expect, it } from 'bun:test'
import { extractDeviceModel } from './auth'

describe('extractDeviceModel', () => {
    it('prefers explicit body or header deviceModel', () => {
        expect(extractDeviceModel({ deviceModel: 'Xiaomi 14', userAgent: 'okhttp/4.12.0' })).toBe('Xiaomi 14')
        expect(extractDeviceModel({ deviceModel: 'Header', userAgent: 'okhttp/4.12.0' }, 'OPPO Find X7')).toBe('OPPO Find X7')
    })

    it('drops raw okhttp / curl / dart user agents instead of naming the phone okhttp/4.12.0', () => {
        expect(extractDeviceModel({ userAgent: 'okhttp/4.12.0' })).toBeNull()
        expect(extractDeviceModel({ userAgent: 'curl/8.4.0' })).toBeNull()
        expect(extractDeviceModel({ userAgent: 'Dart/3.4 (dart:io)' })).toBeNull()
    })

    it('parses AnyHarness-Android custom user agent and standard Android UA', () => {
        expect(extractDeviceModel({ userAgent: 'AnyHarness-Android/0.10.0 (Xiaomi 14 Pro)' })).toBe('Xiaomi 14 Pro')
        expect(extractDeviceModel({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36' })).toBe('Pixel 8 Pro')
    })
})

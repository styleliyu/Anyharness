import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Logger, redactSensitiveLogText } from './logger'

describe('CLI Logger (RL-2 redaction, debugLargeJson short-circuit, rotation)', () => {
    const dirs: string[] = []
    const originalDebug = process.env.DEBUG

    afterEach(() => {
        if (originalDebug === undefined) delete process.env.DEBUG
        else process.env.DEBUG = originalDebug
        while (dirs.length > 0) {
            const dir = dirs.pop()!
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('redacts JWT, Bearer, ahd./ahp., sk-, and query/flag tokens (RL-2)', () => {
        const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature12345'
        const input = [
            `Authorization: Bearer super_secret_token_99`,
            `jwt=${jwt}`,
            `device=ahd.11111111.secretValueABC`,
            `pair=ahp.22222222.grantSecretXYZ`,
            `openai=sk-proj-1234567890abcdef123456`,
            `url=https://hub.example/?token=querySecret&code=pairCode`,
            `cmd --token=flagSecret`
        ].join(' ')

        const clean = redactSensitiveLogText(input)
        expect(clean).not.toContain('super_secret_token_99')
        expect(clean).not.toContain(jwt)
        expect(clean).not.toContain('secretValueABC')
        expect(clean).not.toContain('grantSecretXYZ')
        expect(clean).not.toContain('sk-proj-1234567890abcdef123456')
        expect(clean).not.toContain('querySecret')
        expect(clean).not.toContain('pairCode')
        expect(clean).not.toContain('flagSecret')
        expect(clean).toContain('[JWT]')
        expect(clean).toContain('Bearer [REDACTED]')
        expect(clean).toContain('[HAPI_TOKEN]')
        expect(clean).toContain('[API_KEY]')
    })

    it('skips debugLargeJson serialization completely when DEBUG is unset', () => {
        delete process.env.DEBUG
        const dir = mkdtempSync(join(tmpdir(), 'hapi-logger-test-'))
        dirs.push(dir)
        const logPath = join(dir, 'prod.log')
        const log = new Logger(logPath)

        let getterCalled = false
        const trap = {
            get payload() {
                getterCalled = true
                return 'huge'
            }
        }
        log.debugLargeJson('should skip', trap)
        expect(getterCalled).toBe(false)
        expect(existsSync(logPath)).toBe(false)
    })

    it('rotates log files when exceeding maxBytes and caps archive count', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-logger-rot-'))
        dirs.push(dir)
        const logPath = join(dir, 'rot.log')
        const log = new Logger(logPath, { maxBytes: 120, maxRotatedFiles: 3 })

        for (let i = 0; i < 12; i++) {
            log.debug(`entry-${i}-` + 'x'.repeat(60) + ' Bearer secretToken123')
        }

        expect(existsSync(logPath)).toBe(true)
        expect(existsSync(`${logPath}.1`)).toBe(true)
        expect(existsSync(`${logPath}.2`)).toBe(true)
        expect(existsSync(`${logPath}.3`)).toBe(true)
        expect(existsSync(`${logPath}.4`)).toBe(false)

        const content = readFileSync(logPath, 'utf8')
        expect(content).not.toContain('secretToken123')
        expect(content).toContain('Bearer [REDACTED]')
    })
})

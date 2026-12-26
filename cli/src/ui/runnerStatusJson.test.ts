import { writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getHapiRunnerProcessIdentity } from '@/utils/process'
import { readRunnerStatus } from './runnerStatusQuery'

const fixture = vi.hoisted(() => ({ runnerStateFile: '' }))
vi.mock('@/configuration', () => ({ configuration: fixture }))
vi.mock('@/utils/process', () => ({ getHapiRunnerProcessIdentity: vi.fn(), isProcessAlive: vi.fn() }))

const identity = vi.mocked(getHapiRunnerProcessIdentity)
const state = {
    pid: 21345,
    httpPort: 3456,
    startTime: '2026-11-04T12:00:00.123Z',
    startedWithCliVersion: '0.20.0',
    startedWithArgv: ['--workspace-root', 'private-project'],
    startedWithApiUrl: 'https://private-host.invalid',
    startedWithCliApiTokenHash: 'private-hash',
    runnerLogPath: 'private-runner.log'
}

describe('read-only Runner JSON status', () => {
    let directory: string
    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'runner-status-'))
        fixture.runnerStateFile = join(directory, 'runner.state.json')
        identity.mockReset().mockReturnValue('runner')
        vi.spyOn(console, 'error').mockImplementation(() => {})
        vi.spyOn(console, 'log').mockImplementation(() => {})
    })

    afterEach(async () => {
        try {
            expect(console.error).not.toHaveBeenCalled()
            expect(console.log).not.toHaveBeenCalled()
        } finally {
            vi.restoreAllMocks()
            await rm(directory, { recursive: true, force: true, maxRetries: 5 })
        }
    })

    it('allows only a verified status, UTC time and the explicitly requested details', async () => {
        const raw = JSON.stringify(state)
        await writeFile(fixture.runnerStateFile, raw)
        const expected = { status: 'running', startedAt: state.startTime }
        expect(await readRunnerStatus(false)).toStrictEqual(expected)
        expect(await readRunnerStatus(true)).toStrictEqual({
            ...expected, pid: state.pid, httpPort: 3456, cliVersion: '0.20.0'
        })
        expect(identity).toHaveBeenCalledWith(state.pid)
        expect(await readFile(fixture.runnerStateFile, 'utf8')).toBe(raw)
    })

    it('omits malformed optional fields and ambiguous local timestamps', async () => {
        for (const startTime of ['2026-02-30T12:00:00Z', '04/05/2026 01:00', 'private-time']) {
            await writeFile(fixture.runnerStateFile, JSON.stringify({
                ...state, startTime, httpPort: 65536, startedWithCliVersion: '1.2.3\nprivate-value'
            }))
            expect(await readRunnerStatus(true)).toStrictEqual({ status: 'running', pid: state.pid })
        }
    })

    it('distinguishes a missing state from one it cannot read', async () => {
        expect(await readRunnerStatus(true)).toStrictEqual({ status: 'stopped' })
        fixture.runnerStateFile = directory
        expect(await readRunnerStatus(true)).toStrictEqual({ status: 'unknown' })
        expect(identity).not.toHaveBeenCalled()
    })

    it.each(['', '{private-broken', 'null', '[]', '{}', '{"pid":-1}', '{"pid":"42"}', '{"pid":1.1}', '{"pid":9999999999}'])(
        'refuses to inspect a process from invalid state %s', async raw => {
            await writeFile(fixture.runnerStateFile, raw)
            expect(await readRunnerStatus(true)).toStrictEqual({ status: 'unknown' })
            expect(identity).not.toHaveBeenCalled()
            expect(await readFile(fixture.runnerStateFile, 'utf8')).toBe(raw)
        }
    )

    it.each([['dead', 'stopped'], ['foreign', 'stopped'], ['unknown', 'unknown']] as const)(
        'does not expose stale fields or remove state when the process is %s', async (processIdentity, status) => {
            identity.mockReturnValue(processIdentity)
            const raw = JSON.stringify(state)
            await writeFile(fixture.runnerStateFile, raw)
            expect(await readRunnerStatus(true)).toStrictEqual({ status })
            expect(await readFile(fixture.runnerStateFile, 'utf8')).toBe(raw)
        }
    )

    it('reports unknown if the PID is reused during the identity check', async () => {
        await writeFile(fixture.runnerStateFile, JSON.stringify(state))
        identity.mockImplementationOnce(() => {
            writeFileSync(fixture.runnerStateFile, JSON.stringify({ ...state, startTime: '2026-12-04T12:00:00.123Z' }))
            return 'runner'
        })
        expect(await readRunnerStatus(true)).toStrictEqual({ status: 'unknown' })
    })
})

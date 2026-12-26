import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readRunnerStateFile, readSettings } from '@/persistence'
import { getHapiRunnerProcessIdentity } from '@/utils/process'
import { findAllHappyProcesses } from '@/runner/doctor'
import { getEnvironmentInfo, runDoctorCommand } from './doctor'
import { printRunnerReady } from './runnerStatus'

vi.mock('@/configuration', () => ({ configuration: {} }))
vi.mock('@/persistence', () => ({ readRunnerStateFile: vi.fn(), readSettings: vi.fn() }))
vi.mock('@/utils/process', () => ({ getHapiRunnerProcessIdentity: vi.fn() }))
vi.mock('@/runner/doctor', () => ({ findAllHappyProcesses: vi.fn() }))

const state = {
    pid: 40123,
    httpPort: 49123,
    startTime: '2026-11-04T04:03:00Z',
    startedWithCliVersion: '0.20.0',
    startedWithApiUrl: 'https://private-host.invalid',
    startedWithArgv: ['runner', 'start-sync', '--workspace-root', '/private-workspace'],
    startedWithCliApiTokenHash: 'private-token-hash',
    startedWithExtraHeadersHash: 'private-header-hash',
    runnerLogPath: '/private-log-path'
}

async function readOutput(details?: boolean): Promise<string> {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await runDoctorCommand('runner', details)
    const output = log.mock.calls.flat().join('\n')
    expect(output).not.toMatch(/private-|startedWith|workspace-root|runnerLogPath|settings\.json/)
    expect(readSettings).not.toHaveBeenCalled()
    return output
}

describe('Runner status', () => {
    beforeEach(() => {
        vi.mocked(getHapiRunnerProcessIdentity).mockReturnValue('runner')
        vi.mocked(readRunnerStateFile).mockResolvedValue(state)
        vi.mocked(findAllHappyProcesses).mockResolvedValue([
            { pid: 40123, type: 'runner', command: 'hapi runner start-sync --workspace-root /private-project' },
            { pid: 40124, type: 'user-session', command: 'hapi codex "private-prompt"' }
        ])
    })

    afterEach(() => {
        vi.restoreAllMocks()
        vi.clearAllMocks()
    })

    it.each([
        { roots: undefined, message: 'No workspace limit is configured' },
        { roots: [], message: 'No workspace is available' },
        { roots: ['/private-library', '/private-workspace'], message: 'Workspace roots: 2' }
    ])('keeps the foreground startup marker and reports "$message" without paths', ({ roots, message }) => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        printRunnerReady(roots)
        const output = log.mock.calls.flat().join('\n')
        expect(log).toHaveBeenCalledWith('Hapi runner started.')
        expect(output).toContain(message)
        expect(output).toContain('Press Ctrl+C to stop.')
        expect(output).not.toMatch(/private-|Hub URL|Machine ID|Control port/)
    })

    it('shows the state and start time without scanning processes by default', async () => {
        const output = await readOutput()
        expect(output).toContain('Runner is running')
        expect(output).toContain(new Date(state.startTime).toLocaleString())
        expect(output).toContain('hapi runner status --details')
        expect(output).not.toMatch(/\bPID\b|40123|49123|0\.20\.0|Doctor|HTTP Port/)
        expect(findAllHappyProcesses).not.toHaveBeenCalled()
    })

    it('reports a stopped runner without scanning processes', async () => {
        vi.mocked(readRunnerStateFile).mockRejectedValue(Object.assign(new Error('file missing'), { code: 'ENOENT' }))
        const output = await readOutput()
        expect(output).toContain('Runner is not running')
        expect(output).not.toContain('Started:')
        expect(output).toContain('hapi runner status --details')
        expect(findAllHappyProcesses).not.toHaveBeenCalled()
    })

    it('does not call an unidentifiable or changing process stopped', async () => {
        vi.mocked(getHapiRunnerProcessIdentity).mockReturnValue('unknown')
        const output = await readOutput()
        expect(output).toContain('Could not confirm runner status')
        expect(output).not.toMatch(/not running|stale|Started:/)
        expect(findAllHappyProcesses).not.toHaveBeenCalled()
    })

    it.each([false, true])('keeps corrupted state private without reporting it stopped (details: %s)', async details => {
        vi.mocked(readRunnerStateFile).mockRejectedValue(new SyntaxError('private-json in /private-path'))
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const output = await readOutput(details)
        expect(output).toContain('Could not confirm runner status')
        expect(output).not.toMatch(/not running|Started:|CLI Version:|HTTP Port:/)
        expect(error).not.toHaveBeenCalled()
        expect(getHapiRunnerProcessIdentity).not.toHaveBeenCalled()
        expect(findAllHappyProcesses).toHaveBeenCalledTimes(details ? 1 : 0)
    })

    it('lists only the selected fields and grouped PIDs on request', async () => {
        const output = await readOutput(true)
        expect(findAllHappyProcesses).toHaveBeenCalledOnce()
        expect(output).toContain('PID: 40123')
        expect(output).toContain('CLI Version: 0.20.0')
        expect(output).toContain('HTTP Port: 49123')
        expect(output).toContain('User Sessions')
        expect(output).toContain('PID 40124')
        expect(output).not.toContain('hapi runner status --details')
    })

    it('keeps process-read errors and launch arguments out of diagnostics', async () => {
        vi.mocked(findAllHappyProcesses).mockRejectedValue(new Error('private-process-list'))
        expect(await readOutput(true)).toContain('Error checking runner status')
        expect(getEnvironmentInfo()).not.toHaveProperty('processArgv')
    })
})

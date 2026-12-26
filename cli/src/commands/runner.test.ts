import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
    checkIfRunnerRunningAndCleanupStaleStateMock,
    listRunnerSessionsMock,
    stopRunnerMock,
    stopRunnerSessionMock,
    spawnHappyCLIMock,
    startRunnerMock,
    getLatestRunnerLogMock,
    runnerStatusJsonMock,
    runDoctorCommandMock,
    initializeTokenMock,
    statSyncMock
} = vi.hoisted(() => ({
    checkIfRunnerRunningAndCleanupStaleStateMock: vi.fn(),
    listRunnerSessionsMock: vi.fn<typeof import('@/runner/controlClient').listRunnerSessions>(async () => []),
    stopRunnerMock: vi.fn(async () => {}),
    stopRunnerSessionMock: vi.fn(async (_sessionId: string): Promise<'stopped' | 'already_gone' | 'still_alive'> => 'stopped'),
    spawnHappyCLIMock: vi.fn(() => ({ unref: vi.fn() })),
    startRunnerMock: vi.fn(async () => {}),
    getLatestRunnerLogMock: vi.fn(async () => null),
    runnerStatusJsonMock: vi.fn<typeof import('@/ui/runnerStatusQuery').readRunnerStatus>(),
    runDoctorCommandMock: vi.fn(async () => {}),
    initializeTokenMock: vi.fn(async () => {}),
    statSyncMock: vi.fn(() => ({ isDirectory: () => true }))
}))

vi.mock('node:fs', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
    return {
        ...actual,
        statSync: statSyncMock
    }
})

vi.mock('@/runner/controlClient', () => ({
    checkIfRunnerRunningAndCleanupStaleState: checkIfRunnerRunningAndCleanupStaleStateMock,
    listRunnerSessions: listRunnerSessionsMock,
    stopRunner: stopRunnerMock,
    stopRunnerSession: stopRunnerSessionMock
}))

vi.mock('@/utils/spawnHappyCLI', () => ({
    spawnHappyCLI: spawnHappyCLIMock
}))

vi.mock('@/runner/run', () => ({
    startRunner: startRunnerMock
}))

vi.mock('@/ui/logger', () => ({
    getLatestRunnerLog: getLatestRunnerLogMock
}))

vi.mock('@/ui/doctor', () => ({
    runDoctorCommand: runDoctorCommandMock
}))

vi.mock('@/ui/runnerStatusQuery', () => ({ readRunnerStatus: runnerStatusJsonMock }))

vi.mock('@/ui/tokenInit', () => ({
    initializeToken: initializeTokenMock
}))

import { runnerCommand } from './runner'

function createContext(commandArgs: string[]) {
    return {
        args: ['runner', ...commandArgs],
        commandArgs
    }
}

describe('runnerCommand guidance', () => {
    it('advertises only the available management commands', async () => {
        const output = vi.spyOn(console, 'log').mockImplementation(() => {})
        try {
            await runnerCommand.run(createContext(['--help']))
            const text = output.mock.calls.flat().join(' ')
            expect(text).toContain('hapi runner stop-session <id>')
            expect(text).toContain('hapi runner status --details')
            expect(text).toContain('hapi runner status --json')
            expect(text).toContain('hapi runner logs')
            expect(text).not.toContain('hapi doctor')
        } finally {
            output.mockRestore()
        }
    })

    it.each([false, true])('requests technical runner details only on demand (%s)', async details => {
        const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
        try {
            const args = details ? ['status', '--details'] : ['status']
            await expect(runnerCommand.run(createContext(args))).rejects.toThrow('exit')
            expect(runDoctorCommandMock).toHaveBeenLastCalledWith('runner', details)
            expect(exit).toHaveBeenCalledWith(0)
        } finally {
            exit.mockRestore()
        }
    })
})

describe('runnerCommand status JSON', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it.each([
        { flags: ['--json'], result: { status: 'stopped' } },
        { flags: ['--json'], result: { status: 'unknown' } },
        { flags: ['--json', '--details'], result: { status: 'running', pid: 31 } },
        { flags: ['--details', '--json'], result: { status: 'running', pid: 31 } }
    ] as const)('writes one JSON object and exits successfully for $flags ($result.status)', async ({ flags, result }) => {
        runnerStatusJsonMock.mockResolvedValueOnce(result)
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
        try {
            await expect(runnerCommand.run(createContext(['status', ...flags]))).rejects.toThrow('exit')
            expect(runnerStatusJsonMock).toHaveBeenCalledExactlyOnceWith('pid' in result)
            expect(log).toHaveBeenCalledExactlyOnceWith(JSON.stringify(result))
            expect(error).not.toHaveBeenCalled()
            expect(runDoctorCommandMock).not.toHaveBeenCalled()
            expect(checkIfRunnerRunningAndCleanupStaleStateMock).not.toHaveBeenCalled()
            expect(exit).toHaveBeenCalledExactlyOnceWith(0)
        } finally {
            log.mockRestore()
            error.mockRestore()
            exit.mockRestore()
        }
    })

    it.each([
        ['status', '--json', '--json'],
        ['status', '--details', '--details'],
        ['status', '--json', '--workspace-root', '/private-folder'],
        ['status', '--json', '--verbose'],
        ['status', '--json=true'],
        ['status', '--json', 'private-value'],
        ['start', '--json'],
        ['stop', '--details']
    ])('rejects invalid usage without printing supplied values or changing the runner (%s %s)', async (...args) => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
        try {
            await expect(runnerCommand.run(createContext(args))).rejects.toThrow('exit')
            expect(exit).toHaveBeenCalledExactlyOnceWith(1)
            expect(error).toHaveBeenCalledExactlyOnceWith('Usage: hapi runner status [--json] [--details]')
            expect(log).not.toHaveBeenCalled()
            expect(runDoctorCommandMock).not.toHaveBeenCalled()
            expect(runnerStatusJsonMock).not.toHaveBeenCalled()
            expect(spawnHappyCLIMock).not.toHaveBeenCalled()
            expect(stopRunnerMock).not.toHaveBeenCalled()
            expect(statSyncMock).not.toHaveBeenCalled()
        } finally {
            log.mockRestore()
            error.mockRestore()
            exit.mockRestore()
        }
    })

    it('retains the existing runner list output', async () => {
        const sessions = [{ pid: 321, startedBy: 'runner', happySessionId: 'session-1' }]
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        listRunnerSessionsMock.mockResolvedValueOnce(sessions)
        try {
            await runnerCommand.run(createContext(['list']))
            expect(log.mock.calls).toEqual([['Active sessions:'], [JSON.stringify(sessions, null, 2)]])
        } finally {
            log.mockRestore()
        }
    })
})

describe('runnerCommand start', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        statSyncMock.mockReturnValue({ isDirectory: () => true })
    })

    it.each(['start', 'start-sync'])('identifies an inaccessible %s root by position without a private path', async command => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
        statSyncMock.mockReturnValueOnce({ isDirectory: () => true }).mockImplementationOnce(() => {
            throw new Error('EACCES: unable to inspect /private-example')
        })
        try {
            const args = [command, '--workspace-root', '/first', '--workspace-root=/private-example']
            await expect(runnerCommand.run(createContext(args))).rejects.toThrow('exit')
            expect(exit).toHaveBeenCalledWith(1)
            const output = error.mock.calls.flat().join('\n')
            expect(output).toContain('--workspace-root #2')
            expect(output).toContain('permissions')
            expect(output).not.toMatch(/first|private-example|EACCES/)
            expect(spawnHappyCLIMock).not.toHaveBeenCalled()
            expect(startRunnerMock).not.toHaveBeenCalled()
            expect(stopRunnerMock).not.toHaveBeenCalled()
        } finally {
            exit.mockRestore()
            error.mockRestore()
        }
    })

    it('stops an existing runner before starting a new detached runner', async () => {
        const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
            throw new Error(`process.exit:${code ?? 'undefined'}`)
        }) as never)
        checkIfRunnerRunningAndCleanupStaleStateMock
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true)

        try {
            await expect(runnerCommand.run(createContext(['start', '--workspace-root', '/workspace']))).rejects.toThrow('process.exit:0')

            expect(stopRunnerMock).toHaveBeenCalledOnce()
            expect(spawnHappyCLIMock).toHaveBeenCalledWith(['runner', 'start-sync', '--workspace-root', '/workspace'], {
                detached: true,
                stdio: 'ignore',
                env: process.env
            })
            expect(stopRunnerMock.mock.invocationCallOrder[0]).toBeLessThan(spawnHappyCLIMock.mock.invocationCallOrder[0])
            expect(consoleLogSpy).toHaveBeenCalledWith('Existing runner detected, stopping it before starting a new one...')
            expect(consoleLogSpy).toHaveBeenCalledWith('Runner started successfully')
        } finally {
            consoleLogSpy.mockRestore()
            exitSpy.mockRestore()
        }
    })

    it('starts directly when no runner is already running', async () => {
        const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
            throw new Error(`process.exit:${code ?? 'undefined'}`)
        }) as never)
        checkIfRunnerRunningAndCleanupStaleStateMock
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true)

        try {
            await expect(runnerCommand.run(createContext(['start']))).rejects.toThrow('process.exit:0')

            expect(stopRunnerMock).not.toHaveBeenCalled()
            expect(spawnHappyCLIMock).toHaveBeenCalledOnce()
            expect(consoleLogSpy).toHaveBeenCalledWith('Runner started successfully')
        } finally {
            consoleLogSpy.mockRestore()
            exitSpy.mockRestore()
        }
    })
})

describe('runnerCommand stop-session', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it.each([
        ['stopped', 'Session stopped'],
        ['already_gone', 'Session was already stopped'],
        ['still_alive', 'Failed to stop session'],
    ] as const)('renders the %s runner result', async (status, expected) => {
        const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
        stopRunnerSessionMock.mockResolvedValueOnce(status)
        try {
            await runnerCommand.run(createContext(['stop-session', 'session-1']))
            expect(stopRunnerSessionMock).toHaveBeenCalledWith('session-1')
            expect(consoleLogSpy).toHaveBeenCalledWith(expected)
        } finally {
            consoleLogSpy.mockRestore()
        }
    })
})

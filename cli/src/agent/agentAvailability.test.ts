import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as codexExecutable from '@/codex/utils/codexExecutable'
import { executableCandidates, getAgentLaunchCommand, resolveExecutable } from './agentLaunchCommand'
import { getAgentAvailability } from './agentAvailability'

function platformExecutableName(name: string): string {
    return process.platform === 'win32' ? `${name}.EXE` : name
}

async function makeExecutable(directory: string, name: string): Promise<string> {
    const path = join(directory, name)
    await writeFile(path, '#!/bin/sh\nexit 0\n')
    await chmod(path, 0o755)
    return path
}

describe('agent executable resolution', () => {
    it('uses desktop-selected executables for non-DSH agents', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-desktop-agent-'))
        const executable = await makeExecutable(directory, process.platform === 'win32' ? 'custom-agy.exe' : 'custom-agy')
        expect(getAgentLaunchCommand('agy', { HAPI_AGY_PATH: executable })).toBe(executable)
        expect(getAgentAvailability('agy', { HAPI_AGY_PATH: executable, PATH: '' })).toEqual({ agent: 'agy', available: true })
        expect(getAgentAvailability('agy', { HAPI_AGY_PATH: join(directory, 'missing'), PATH: '' })).toEqual({ agent: 'agy', available: false, reason: 'not_found' })
    })
    it('resolves commands from PATH and absolute environment overrides', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-agent-path-'))
        const dshCustom = await makeExecutable(directory, platformExecutableName('dsh-custom'))

        expect(resolveExecutable('dsh-custom', { pathValue: directory })).toBe(dshCustom)
        expect(getAgentLaunchCommand('dsh', { HAPI_DSH_ACP_COMMAND: dshCustom })).toBe(dshCustom)
        expect(getAgentAvailability('dsh', {
            HAPI_DSH_ACP_COMMAND: dshCustom,
            PATH: directory,
        })).toEqual({ agent: 'dsh', available: true })
    })

    it('uses PATHEXT when resolving Windows commands', () => {
        expect(executableCandidates('agent', {
            platform: 'win32',
            pathValue: 'C:\\Tools;D:\\Bin',
            pathExt: '.EXE;.CMD',
        })).toEqual([
            'C:\\Tools\\agent.EXE',
            'C:\\Tools\\agent.CMD',
            'D:\\Bin\\agent.EXE',
            'D:\\Bin\\agent.CMD',
        ])
    })

    it('reports missing executables without invoking them', () => {
        expect(getAgentAvailability('agy', { PATH: '' })).toEqual({
            agent: 'agy',
            available: false,
            reason: 'not_found',
        })
        expect(getAgentAvailability('dsh', { PATH: '' })).toEqual({
            agent: 'dsh',
            available: false,
            reason: 'not_found',
        })
        expect(getAgentAvailability('codex', {
            PATH: '',
            HAPI_CODEX_APP_SERVER_BIN: '/missing/codex',
        })).toEqual({
            agent: 'codex',
            available: false,
            reason: 'invalid_configuration',
        })
    })

    it('uses the configured Codex app-server executable for availability', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-agent-path-'))
        const codex = await makeExecutable(directory, platformExecutableName('codex-app-server'))

        expect(getAgentAvailability('codex', {
            PATH: '',
            HAPI_CODEX_APP_SERVER_BIN: codex,
        })).toEqual({ agent: 'codex', available: true })
    })

    it('checks the terminal Codex executable independently of the runner override', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-agent-path-'))
        const codex = await makeExecutable(directory, platformExecutableName('codex'))
        const resolveSpy = vi.spyOn(codexExecutable, 'resolveCodexCommand')
        try {
            resolveSpy.mockReturnValue({ command: codex, args: [] })
            expect(getAgentAvailability('codex', {
                PATH: '', HAPI_CODEX_APP_SERVER_BIN: '/missing/app-server'
            }, 'terminal')).toEqual({ agent: 'codex', available: true })

            resolveSpy.mockReturnValue({ command: join(directory, 'missing-codex'), args: [] })
            expect(getAgentAvailability('codex', {
                PATH: '', HAPI_CODEX_APP_SERVER_BIN: codex
            }, 'terminal')).toEqual({ agent: 'codex', available: false, reason: 'not_found' })
        } finally {
            resolveSpy.mockRestore()
        }
    })

    it('rejects malformed or missing DSH static configuration', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-agent-path-'))
        await makeExecutable(directory, platformExecutableName('dsh'))
        await makeExecutable(directory, platformExecutableName('dsh-acp-demo'))
        expect(getAgentAvailability('dsh', {
            PATH: directory,
            HAPI_DSH_ACP_ARGS_JSON: 'not json',
        }).reason).toBe('invalid_configuration')
        expect(getAgentAvailability('dsh', {
            PATH: directory,
            HAPI_DSH_ACP_CONFIG: join(directory, 'missing.yml'),
        }).reason).toBe('invalid_configuration')

        const config = join(directory, 'cordis.yml')
        await writeFile(config, 'agents: []\n')
        expect(getAgentAvailability('dsh', {
            PATH: directory,
            HAPI_DSH_ACP_CONFIG: config,
        })).toEqual({ agent: 'dsh', available: true })
        expect(getAgentAvailability('dsh', {
            PATH: directory,
            HAPI_DSH_ACP_COMMAND: 'dsh-acp-demo',
            HAPI_DSH_ACP_CONFIG: config,
        })).toEqual({ agent: 'dsh', available: true })
    })

    it.skipIf(process.platform === 'win32')('accepts a macOS Codex app executable when the CLI is absent', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-agent-path-'))
        const appCommand = join(directory, 'Codex.app', 'Contents', 'Resources', 'codex')
        await mkdir(join(directory, 'Codex.app', 'Contents', 'Resources'), { recursive: true })
        await writeFile(appCommand, '#!/bin/sh\n')
        await chmod(appCommand, 0o755)

        expect(resolveExecutable(appCommand, { pathValue: '' })).toBe(appCommand)
    })
})

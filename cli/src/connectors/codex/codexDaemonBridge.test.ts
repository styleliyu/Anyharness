import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    discoverWindowsCodexDesktopBinaries,
    resolveCodexAppServerCommand,
} from '@/codex/codexAppServerClient'
import {
    CodexDaemonBridge,
    checkCodexWorkspaceRegistered,
    isCodexVersionCompatible,
    parseCodexDaemonVersionJson,
    probeCodexDaemonVersion,
} from './codexDaemonBridge'
import { createBuiltinConnectorRegistry } from '@/connectors/registry'

const tempDirs: string[] = []
function makeTempDir(): string {
    const d = mkdtempSync(join(tmpdir(), 'anyharness-codex-s2-'))
    tempDirs.push(d)
    return d
}

afterEach(() => {
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('Codex Windows binary resolution & shared app-server daemon bridge (v0.12.0 Stage 2)', () => {
    it('discovers Windows MSIX & LocalAppData Codex Desktop binaries and prefers newer / desktop-on-tie', () => {
        const msixBin = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe'
        const discovered = discoverWindowsCodexDesktopBinaries({
            env: {
                ProgramFiles: 'C:\\Program Files',
                LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
            },
            readDir: (dir) => dir.includes('WindowsApps')
                ? ['OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0']
                : [],
            exists: (p) => p === msixBin,
        })
        expect(discovered).toEqual([msixBin])

        // Desktop binary is newer (0.174.0 vs PATH 0.166.0) -> picks Desktop
        const chosenNewer = resolveCodexAppServerCommand({
            platform: 'win32',
            env: { ProgramFiles: 'C:\\Program Files' },
            readDir: () => ['OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0'],
            exists: (p) => p === msixBin,
            getVersion: (cmd) => cmd === msixBin ? [0, 174, 0] : [0, 166, 0],
        })
        expect(chosenNewer).toBe(msixBin)

        // Same version tie -> still prefers Desktop binary to match Codex Desktop
        const chosenTie = resolveCodexAppServerCommand({
            platform: 'win32',
            env: { ProgramFiles: 'C:\\Program Files' },
            readDir: () => ['OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0'],
            exists: (p) => p === msixBin,
            getVersion: () => [0, 174, 0],
        })
        expect(chosenTie).toBe(msixBin)
    })

    it('parses single-line JSON from `codex app-server daemon version` and checks version compatibility', () => {
        const parsed = parseCodexDaemonVersionJson(
            '{"cli_version":"0.174.0-alpha.17","daemon_version":"0.174.0-alpha.17","running":true,"control_socket":"C:\\\\Users\\\\demo\\\\.codex\\\\app-server-control\\\\app-server-control.sock"}\n'
        )
        expect(parsed).toEqual({
            cliVersion: '0.174.0-alpha.17',
            daemonVersion: '0.174.0-alpha.17',
            controlSocket: 'C:\\Users\\demo\\.codex\\app-server-control\\app-server-control.sock',
            running: true,
        })
        expect(isCodexVersionCompatible(parsed!.cliVersion, parsed!.daemonVersion)).toBe(true)
        expect(isCodexVersionCompatible('0.166.0', '0.174.0-alpha.17')).toBe(false)
        expect(parseCodexDaemonVersionJson('not json')).toBeNull()
    })

    it('attaches via daemon-proxy when healthy and automatically falls back to standalone on mismatch or proxy failure', async () => {
        const launchedModes: string[] = []
        const makeFakeClient = (shouldFailProxy: boolean) => (opts: { transportMode: 'standalone' | 'daemon-proxy' }) => {
            launchedModes.push(opts.transportMode)
            return {
                connect: async () => {
                    if (shouldFailProxy && opts.transportMode === 'daemon-proxy') {
                        throw new Error('control socket closed')
                    }
                },
                disconnect: async () => {},
            } as never
        }

        // Case 1: Daemon healthy & version matched -> shared-daemon
        const bridgeOk = new CodexDaemonBridge({
            command: 'codex',
            execFn: async () => ({
                ok: true,
                stdout: '{"cli_version":"0.174.0","daemon_version":"0.174.0","running":true}\n',
                stderr: '',
            }),
            createClient: makeFakeClient(false),
        })
        const attached = await bridgeOk.connectWithFallback({ cwd: 'D:\\AIdeas\\AnyHarness' })
        expect(attached.mode).toBe('shared-daemon')
        expect(attached.bridgeChannel).toBe('desktop-bridge')
        expect(attached.bridgeTarget).toBe('codex-daemon')
        expect(attached.fallbackUsed).toBe(false)

        // Slot #1 integration in ConnectorRegistry
        const registry = createBuiltinConnectorRegistry({
            codexDaemonProbe: bridgeOk.createTransportSlot().probe,
            codexStandaloneProbe: async () => ({ available: true, installed: true, loggedIn: true }),
        })
        const selected = await registry.selectTransport('codex', { force: true })
        expect(selected?.selectedTransport).toBe('shared-daemon')
        expect(selected?.bridgeChannel).toBe('desktop-bridge')

        // Case 2: Version mismatch -> automatic fallback to standalone
        const probeMismatch = await probeCodexDaemonVersion({
            command: 'codex',
            execFn: async () => ({
                ok: true,
                stdout: '{"cli_version":"0.166.0","daemon_version":"0.174.0","running":true}\n',
                stderr: '',
            }),
        })
        expect(probeMismatch.running).toBe(true)
        expect(probeMismatch.versionMatched).toBe(false)

        // Case 3: Proxy connect fails at runtime -> graceful fallback to standalone
        const bridgeProxyFail = new CodexDaemonBridge({
            command: 'codex',
            execFn: async () => ({
                ok: true,
                stdout: '{"cli_version":"0.174.0","daemon_version":"0.174.0","running":true}\n',
                stderr: '',
            }),
            createClient: makeFakeClient(true),
        })
        const fallback = await bridgeProxyFail.connectWithFallback({ cwd: 'D:\\AIdeas\\AnyHarness' })
        expect(fallback.mode).toBe('standalone-app-server')
        expect(fallback.bridgeChannel).toBe('cli-headless')
        expect(fallback.fallbackUsed).toBe(true)
        expect(launchedModes).toEqual(['daemon-proxy', 'daemon-proxy', 'standalone'])
    })

    it('checks ~/.codex/.codex-global-state.json strictly read-only without modifying the file', () => {
        const dir = makeTempDir()
        const stateFile = join(dir, '.codex-global-state.json')
        const rawJson = JSON.stringify({
            'electron-owner-value:electron-saved-workspace-roots:abc123': [
                'D:\\AIdeas\\AnyHarness',
                'D:\\Projects\\Alpha',
            ],
            'local-projects': {
                p1: { path: 'D:\\Work\\Beta' },
            },
        })
        writeFileSync(stateFile, rawJson, 'utf8')

        const inside = checkCodexWorkspaceRegistered('d:/aideas/anyharness/cli', { stateFilePath: stateFile })
        expect(inside.registered).toBe(true)
        expect(inside.hint).toBeUndefined()

        const outside = checkCodexWorkspaceRegistered('D:\\Unregistered\\Repo', { stateFilePath: stateFile })
        expect(outside.registered).toBe(false)
        expect(outside.hint).toContain('尚未在 Codex Desktop 中登记')

        // RL-6 guarantee: file bytes completely untouched
        expect(readFileSync(stateFile, 'utf8')).toBe(rawJson)
    })

    it('provides AntiEchoCache deduplication on CodexDaemonBridge', () => {
        const bridge = new CodexDaemonBridge({ command: 'codex' })
        expect(bridge.antiEcho.consumeOrMark('thread-1', 'turn-local-1', 1000)).toBe(false)
        expect(bridge.antiEcho.consumeOrMark('thread-1', 'turn-local-1', 2000)).toBe(true)
        expect(bridge.antiEcho.consumeOrMark('thread-1', 'turn-local-1', 35_000)).toBe(false)
    })
})

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { AcpSdkBackend } from '@/agent/backends/acp'

type DshAcpEnvironment = Record<string, string | undefined>

function filterEnv(env: NodeJS.ProcessEnv): Record<string, string> {
    return Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
}

function parseArgsJson(raw: string): string[] {
    let value: unknown
    try {
        value = JSON.parse(raw)
    } catch {
        throw new Error('HAPI_DSH_ACP_ARGS_JSON must be a JSON array of strings')
    }
    if (!Array.isArray(value) || value.some((arg) => typeof arg !== 'string')) {
        throw new Error('HAPI_DSH_ACP_ARGS_JSON must be a JSON array of strings')
    }
    return value
}

function isOfficialDshBinary(command: string): boolean {
    const base = basename(command.trim().replace(/[\\/]+$/, ''))
    return /^dsh(?:\.(?:cmd|bat|exe))?$/i.test(base)
}

function dshHomeHasSession(dshHome: string, sessionId: string): boolean {
    const sessionsRoot = join(dshHome, 'sessions')
    if (!existsSync(sessionsRoot)) return false
    try {
        for (const entry of readdirSync(sessionsRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue
            if (existsSync(join(sessionsRoot, entry.name, sessionId))) return true
        }
    } catch {
        return false
    }
    return false
}

function stripCredentialPatchArgs(args: string[]): string[] {
    const out: string[] = []
    for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--patch' && typeof args[i + 1] === 'string' && /dsh-credentials\.ya?ml$/i.test(args[i + 1]!)) {
            i += 1
            continue
        }
        out.push(args[i]!)
    }
    return out
}

/** Default ACP entrypoint: the official `dsh` CLI ships the ACP profile since 0.2.x. */
export const DSH_DEFAULT_ACP_COMMAND = 'dsh'
export const DSH_DEFAULT_ACP_ARGS = ['--profile', 'acp']

export function resolveDshAcpCommand(env: DshAcpEnvironment = process.env): {
    command: string
    args: string[]
} {
    const override = env.HAPI_DSH_ACP_COMMAND?.trim()
    const command = override || DSH_DEFAULT_ACP_COMMAND
    if (env.HAPI_DSH_ACP_ARGS_JSON?.trim()) {
        return { command, args: parseArgsJson(env.HAPI_DSH_ACP_ARGS_JSON.trim()) }
    }
    const config = env.HAPI_DSH_ACP_CONFIG?.trim()
    if (config) {
        // The official CLI has no `--config` flag: it composes config overlays
        // via `--patch` on top of a profile, so a config-only override still
        // needs `--profile acp`. Legacy community servers that speak
        // `--config` must be pinned with HAPI_DSH_ACP_COMMAND.
        if (override && !isOfficialDshBinary(override)) return { command, args: ['--config', config] }
        return { command, args: [...DSH_DEFAULT_ACP_ARGS, '--patch', config] }
    }
    // Custom third-party wrappers keep bare `[]` args, while an explicit path to
    // the official `dsh` / `dsh.cmd` binary still requires `--profile acp`.
    if (override && !isOfficialDshBinary(override)) return { command, args: [] }
    return { command, args: DSH_DEFAULT_ACP_ARGS }
}

export function createDshBackend(
    env: NodeJS.ProcessEnv = process.env,
    resumeSessionId?: string | null
): AcpSdkBackend {
    const resolvedEnv: NodeJS.ProcessEnv = { ...env }
    let { command, args } = resolveDshAcpCommand(resolvedEnv)

    // If resuming a session created in DeepSeek Harness Desktop (`~/.dsh`) while
    // `DSH_HOME` points at an isolated workbench dir, switch `DSH_HOME` to `~/.dsh`
    // so `dsh --profile acp` can actually find and resume the trajectory.
    const userDshHome = join(homedir(), '.dsh')
    const currentDshHome = resolvedEnv.DSH_HOME?.trim()
    if (
        resumeSessionId
        && currentDshHome
        && currentDshHome.toLowerCase() !== userDshHome.toLowerCase()
        && !dshHomeHasSession(currentDshHome, resumeSessionId)
        && dshHomeHasSession(userDshHome, resumeSessionId)
    ) {
        resolvedEnv.DSH_HOME = userDshHome
        args = stripCredentialPatchArgs(args)
    }

    return new AcpSdkBackend({
        command,
        args,
        env: filterEnv(resolvedEnv),
        flavor: 'dsh'
    })
}

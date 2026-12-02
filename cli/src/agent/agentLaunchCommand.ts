import { accessSync, existsSync, statSync } from 'node:fs'
import { constants } from 'node:fs'
import { delimiter, posix, win32 } from 'node:path'
import type { AgentFlavor } from '@hapi/protocol'

type LaunchEnvironment = Record<string, string | undefined>

const DEFAULT_COMMANDS: Record<AgentFlavor, string> = {
    agy: 'agy',
    claude: 'claude',
    codex: 'codex',
    copilot: 'copilot',
    cursor: 'agent',
    dsh: 'dsh',
    gemini: 'gemini',
    grok: 'grok',
    kimi: 'kimi',
    opencode: 'opencode',
    pi: 'pi',
}

/** Command source shared by availability preflight and agent launchers. */
export function getAgentLaunchCommand(
    flavor: AgentFlavor,
    env: LaunchEnvironment = process.env,
): string {
    const configured = env[`HAPI_${flavor.toUpperCase()}_PATH`]?.trim()
    if (configured) return configured
    if (flavor === 'claude') return env.HAPI_CLAUDE_PATH?.trim() || DEFAULT_COMMANDS.claude
    if (flavor === 'copilot') return env.COPILOT_CLI_PATH?.trim() || DEFAULT_COMMANDS.copilot
    if (flavor === 'dsh') return env.HAPI_DSH_ACP_COMMAND?.trim() || DEFAULT_COMMANDS.dsh
    if (flavor === 'agy' && process.platform === 'win32') {
        const direct = resolveExecutable(DEFAULT_COMMANDS.agy, { pathValue: env.PATH, pathExt: env.PATHEXT })
        if (direct) return direct
        const fallbackDirs = [
            env.USERPROFILE ? win32.join(env.USERPROFILE, '.gemini', 'bin') : null,
            env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin') : null,
            env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'resources', 'app', 'bin') : null,
            env.APPDATA ? win32.join(env.APPDATA, 'npm') : null,
            env.USERPROFILE ? win32.join(env.USERPROFILE, '.gemini', 'antigravity', 'bin') : null,
        ].filter((dir): dir is string => Boolean(dir))
        if (fallbackDirs.length > 0) {
            const fallback = resolveExecutable(DEFAULT_COMMANDS.agy, {
                platform: 'win32',
                pathValue: fallbackDirs.join(';'),
                pathExt: env.PATHEXT,
            })
            if (fallback) return fallback
        }
    }
    return DEFAULT_COMMANDS[flavor]
}

export function executableCandidates(
    command: string,
    options: {
        platform?: NodeJS.Platform
        pathValue?: string
        pathExt?: string
        cwd?: string
    } = {},
): string[] {
    const platform = options.platform ?? process.platform
    const isWindows = platform === 'win32'
    const pathApi = isWindows ? win32 : posix
    const cwd = options.cwd ?? process.cwd()
    const hasPathSeparator = command.includes('/') || command.includes('\\')
    const commandPath = pathApi.isAbsolute(command)
        ? command
        : hasPathSeparator
            ? pathApi.resolve(cwd, command)
            : null

    const extensions = isWindows && pathApi.extname(command) === ''
        ? (options.pathExt ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
            .split(';')
            .map((entry) => entry.trim())
            .filter(Boolean)
        : ['']

    if (commandPath) {
        return extensions.map((extension) => commandPath + extension)
    }

    const pathValue = options.pathValue ?? process.env.PATH ?? ''
    const pathDelimiter = isWindows ? ';' : delimiter
    return pathValue
        .split(pathDelimiter)
        .filter(Boolean)
        .flatMap((directory) => extensions.map((extension) => pathApi.join(directory, command + extension)))
}

export function resolveExecutable(
    command: string,
    options: Parameters<typeof executableCandidates>[1] & {
        isExecutable?: (path: string) => boolean
    } = {},
): string | null {
    const platform = options.platform ?? process.platform
    const isExecutable = options.isExecutable ?? ((path: string) => {
        try {
            if (!existsSync(path) || !statSync(path).isFile()) return false
            if (platform !== 'win32') accessSync(path, constants.X_OK)
            return true
        } catch {
            return false
        }
    })

    return executableCandidates(command, options).find(isExecutable) ?? null
}

import chalk from 'chalk'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { configuration } from '@/configuration'
import { clearExecutableResolutionCache } from '@/agent/agentLaunchCommand'
import { listAgyModels } from '@/modules/common/agyModels'
import { listCodexModels } from '@/modules/common/codexModels'
import { startEmbeddedRunner, type EmbeddedRunnerHandle } from '@/runner/run'
import { logger } from '@/ui/logger'
import { isWindows } from '@/utils/process'
import type { CommandContext, CommandDefinition } from './types'

export interface ParsedHostArgs {
    host?: string
    port?: string
    hubArgs: string[]
    workspaceRoots: string[]
}

export function parseHostArgs(args: string[]): ParsedHostArgs {
    const hubArgs: string[] = []
    const workspaceRoots: string[] = []
    let host: string | undefined
    let port: string | undefined

    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i]
        if (arg === '--host' && i + 1 < args.length) {
            host = args[++i]
            hubArgs.push('--host', host)
        } else if (arg.startsWith('--host=')) {
            host = arg.slice('--host='.length)
            hubArgs.push(arg)
        } else if (arg === '--port' && i + 1 < args.length) {
            port = args[++i]
            hubArgs.push('--port', port)
        } else if (arg.startsWith('--port=')) {
            port = arg.slice('--port='.length)
            hubArgs.push(arg)
        } else if (arg === '--workspace-root' && i + 1 < args.length) {
            workspaceRoots.push(args[++i])
        } else if (arg.startsWith('--workspace-root=')) {
            workspaceRoots.push(arg.slice('--workspace-root='.length))
        } else if (arg === '--relay' || arg === '--no-relay') {
            hubArgs.push(arg)
        }
    }

    const normalizedRoots = Array.from(new Set(
        workspaceRoots
            .map((raw) => raw.trim())
            .filter(Boolean)
            .map((raw) => {
                let expanded = raw
                if (expanded === '~') expanded = homedir()
                else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) expanded = resolve(homedir(), expanded.slice(2))
                return isAbsolute(expanded) ? expanded : resolve(expanded)
            })
            .filter((abs) => {
                try {
                    return existsSync(abs) && statSync(abs).isDirectory()
                } catch {
                    return false
                }
            })
    ))

    return {
        host,
        port,
        hubArgs,
        workspaceRoots: normalizedRoots,
    }
}

const ALLOWED_HOT_RELOAD_ENV_KEYS = new Set([
    'HAPI_AGY_PATH',
    'HAPI_AGY_ARGS',
    'HAPI_CODEX_PATH',
    'HAPI_CODEX_ARGS',
    'HAPI_CODEX_APP_SERVER_BIN',
    'HAPI_DSH_PATH',
    'HAPI_DSH_ACP_COMMAND',
    'HAPI_DSH_ACP_ARGS_JSON',
    'HAPI_DSH_ARGS',
    'DSH_HOME',
    'ANYHARNESS_SCRATCH_DIR',
])

export function applyAllowedHostEnvOverrides(overrides?: Record<string, string | null>): void {
    if (!overrides) return
    for (const [key, value] of Object.entries(overrides)) {
        if (!ALLOWED_HOT_RELOAD_ENV_KEYS.has(key)) continue
        if (value === null || value === '') {
            delete process.env[key]
        } else {
            process.env[key] = value
        }
    }
    clearExecutableResolutionCache()
}

export const hostCommand: CommandDefinition = {
    name: 'host',
    requiresRuntimeAssets: true,
    run: async (context: CommandContext) => {
        // Crash isolation boundary (v0.11.0 RL-7/RL-8): log transient errors without
        // tearing down detached native Agent child processes or abruptly dropping Hub.
        let isolatedErrorCount = 0
        const onUncaughtException = (error: Error) => {
            isolatedErrorCount += 1
            logger.debug(`[HOST] Isolated uncaughtException (#${isolatedErrorCount}):`, error)
            console.error(`[Host] Isolated uncaughtException (#${isolatedErrorCount}):`, error.message)
        }
        const onUnhandledRejection = (reason: unknown) => {
            isolatedErrorCount += 1
            logger.debug(`[HOST] Isolated unhandledRejection (#${isolatedErrorCount}):`, reason)
            console.error(`[Host] Isolated unhandledRejection (#${isolatedErrorCount}):`, reason instanceof Error ? reason.message : String(reason))
        }
        process.on('uncaughtException', onUncaughtException)
        process.on('unhandledRejection', onUnhandledRejection)

        let embeddedRunner: EmbeddedRunnerHandle | null = null
        let hubStop: (() => Promise<void>) | null = null
        let shuttingDown = false

        const shutdown = async () => {
            if (shuttingDown) return
            shuttingDown = true
            process.off('SIGINT', shutdown)
            process.off('SIGTERM', shutdown)
            if (isWindows()) process.off('SIGBREAK', shutdown)
            console.log('\n[Host] Shutting down unified host...')
            const forceExitTimer = setTimeout(() => {
                console.error('[Host] Graceful shutdown timed out after 10s; forcing exit.')
                process.exit(1)
            }, 10_000)
            forceExitTimer.unref?.()
            try {
                await embeddedRunner?.stop('os-signal')
            } catch (err) {
                logger.debug('[HOST] Error stopping embedded runner:', err)
            }
            try {
                await hubStop?.()
            } catch (err) {
                logger.debug('[HOST] Error stopping hub:', err)
            }
            clearTimeout(forceExitTimer)
            process.exit(0)
        }

        process.on('SIGINT', shutdown)
        process.on('SIGTERM', shutdown)
        if (isWindows()) process.on('SIGBREAK', shutdown)

        try {
            process.env.HAPI_HOST_MODE = 'unified'
            const parsed = parseHostArgs(context.commandArgs)
            if (parsed.host) process.env.HAPI_LISTEN_HOST = parsed.host
            if (parsed.port) process.env.HAPI_LISTEN_PORT = parsed.port

            const { startHub } = await import('hapi-hub/startHub')
            const hub = await startHub({
                args: parsed.hubArgs,
                onHotReloadConfig: async (payload) => {
                    applyAllowedHostEnvOverrides(payload.envOverrides)
                    let updatedRoots = embeddedRunner?.getWorkspaceRoots()
                    if (payload.workspaceRoots && embeddedRunner) {
                        updatedRoots = await embeddedRunner.updateWorkspaceRoots(payload.workspaceRoots)
                    }
                    return {
                        workspaceRoots: updatedRoots ?? [],
                        machineId: embeddedRunner?.machineId ?? null,
                    }
                },
            })
            hubStop = hub.stop

            const loopbackApiUrl = `http://127.0.0.1:${hub.listenPort}`
            process.env.HAPI_API_URL = loopbackApiUrl
            configuration._setApiUrl(loopbackApiUrl)

            embeddedRunner = await startEmbeddedRunner({
                workspaceRoots: parsed.workspaceRoots.length > 0 ? parsed.workspaceRoots : undefined,
                onShutdownRequested: () => {
                    void shutdown()
                },
            })

            console.log(`[Host] Unified AnyHarness Host ready on :${hub.listenPort} (single-process mode)`)
            // Background model catalog warmup so mobile model pickers respond in <50ms (#13, #37).
            setTimeout(() => {
                void listAgyModels().catch(() => {})
                void listCodexModels(false).catch(() => {})
            }, 400).unref?.()
            await new Promise(() => {})
        } catch (error) {
            console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
            if (process.env.DEBUG) {
                console.error(error)
            }
            await embeddedRunner?.stop('exception').catch(() => {})
            await hubStop?.().catch(() => {})
            process.exit(1)
        }
    },
}

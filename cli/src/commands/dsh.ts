import chalk from 'chalk'
import { DSH_UNSUPPORTED_CONTROLS_MESSAGE } from '@/dsh/types'
import { initializeToken } from '@/ui/tokenInit'
import { maybeAutoStartServer } from '@/utils/autoStartServer'
import { authAndSetupMachineIfNeeded } from '@/ui/auth'
import { parseRemoteAgentCommandOptions } from './agentCommandOptions'
import type { CommandDefinition } from './types'

const UNSUPPORTED_DSH_FLAGS = new Set([
    '--yolo', '--permission-mode', '--execution-mode',
    '--sandbox', '--no-sandbox', '--dangerously-bypass-approvals-and-sandbox'
])

export function parseDshCommandOptions(commandArgs: string[]) {
    for (const arg of commandArgs) {
        const [flag] = arg.split('=', 1)
        if (UNSUPPORTED_DSH_FLAGS.has(flag)) {
            throw new Error(`${DSH_UNSUPPORTED_CONTROLS_MESSAGE}请移除 ${flag} 后重试。`)
        }
    }
    const options = parseRemoteAgentCommandOptions(commandArgs, [], ['remote'])
    if (options.modelReasoningEffort) {
        throw new Error('Use --effort with a native DSH thought_level value')
    }
    return { ...options, startingMode: 'remote' as const }
}

export const dshCommand: CommandDefinition = {
    name: 'dsh',
    requiresRuntimeAssets: true,
    run: async ({ commandArgs }) => {
        try {
            const options = parseDshCommandOptions(commandArgs)
            await initializeToken()
            await maybeAutoStartServer()
            await authAndSetupMachineIfNeeded()

            const { runDsh } = await import('@/dsh/runDsh')
            await runDsh(options)
        } catch (error) {
            console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
            if (process.env.DEBUG) console.error(error)
            process.exit(1)
        }
    }
}

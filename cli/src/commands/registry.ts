import { agyCommand } from './agy'
import { codexCommand } from './codex'
import { dshCommand } from './dsh'
import { mcpCommand } from './mcp'
import { hubCommand } from './hub'
import { hostCommand } from './host'
import { runnerCommand } from './runner'
import type { CommandContext, CommandDefinition } from './types'

const COMMANDS: CommandDefinition[] = [
    agyCommand,
    codexCommand,
    dshCommand,
    mcpCommand,
    hubCommand,
    hostCommand,
    { ...hubCommand, name: 'server' },
    runnerCommand,
]

const commandMap = new Map<string, CommandDefinition>()
for (const command of COMMANDS) {
    commandMap.set(command.name, command)
}

export function resolveCommand(args: string[]): { command: CommandDefinition; context: CommandContext } | null {
    const subcommand = args[0]
    const command = subcommand ? commandMap.get(subcommand) : undefined
    if (!command) return null

    return {
        command,
        context: {
            args,
            subcommand,
            commandArgs: args.slice(1)
        }
    }
}

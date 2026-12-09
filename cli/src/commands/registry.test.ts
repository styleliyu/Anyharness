import { describe, expect, it } from 'vitest'
import { resolveCommand } from './registry'

const ACTIVE_CLI_AGENTS = ['agy', 'codex', 'dsh'] as const
const REMOVED_CLI_COMMANDS = [
    'claude', 'copilot', 'cursor', 'gemini', 'grok', 'kimi', 'opencode', 'pi',
    'auth', 'connect', 'doctor', 'resume', 'mcp-proxy', 'notify',
    'ping-peer', 'inspect-peer', 'spawn-peer', 'set-mode', 'usage',
] as const

describe('command registry', () => {
    it.each(ACTIVE_CLI_AGENTS)('dispatches %s explicitly with its arguments intact', (agent) => {
        const commandArgs = ['--help', '-h', '--version', '--', 'codex', '--model', 'literal']
        const args = [agent, ...commandArgs]
        const resolved = resolveCommand(args)

        expect(resolved?.command.name).toBe(agent)
        expect(resolved?.context).toEqual({ args, subcommand: agent, commandArgs })
    })

    it.each(REMOVED_CLI_COMMANDS)('no longer dispatches removed command %s', (command) => {
        expect(resolveCommand([command])).toBeNull()
    })

    it.each([[], ['unknown'], ['--yolo'], ['--resume'], ['a prompt']])(
        'returns null for unrecognized invocation %j', (...args) => {
            expect(resolveCommand(args)).toBeNull()
        }
    )

    it('keeps the core host, hub, server alias, runner, and mcp commands', () => {
        expect(resolveCommand(['host'])?.command.name).toBe('host')
        expect(resolveCommand(['hub'])?.command.name).toBe('hub')
        expect(resolveCommand(['server'])?.command.run).toBe(resolveCommand(['hub'])?.command.run)
        expect(resolveCommand(['runner'])?.command.name).toBe('runner')
        expect(resolveCommand(['mcp'])?.command.name).toBe('mcp')
    })
})

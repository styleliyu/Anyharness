import { describe, expect, it } from 'vitest'
import { resolveCommand } from './registry'

const ACTIVE_CLI_AGENTS = ['agy', 'codex', 'dsh'] as const
const REMOVED_CLI_AGENTS = ['claude', 'copilot', 'cursor', 'grok', 'kimi', 'opencode', 'pi'] as const

describe('command registry', () => {
    it.each(ACTIVE_CLI_AGENTS)('dispatches %s explicitly with its arguments intact', (agent) => {
        const commandArgs = ['--help', '-h', '--version', '--', 'claude', '--model', 'literal']
        const args = [agent, ...commandArgs]
        const resolved = resolveCommand(args)

        expect(resolved?.command.name).toBe(agent)
        expect(resolved?.context).toEqual({ args, subcommand: agent, commandArgs })
    })

    it.each(REMOVED_CLI_AGENTS)('no longer dispatches removed agent %s', (agent) => {
        expect(resolveCommand([agent])).toBeNull()
    })

    it.each([[], ['unknown'], ['--yolo'], ['--resume'], ['a prompt']])(
        'does not fall back to Claude for %j', (...args) => {
            expect(resolveCommand(args)).toBeNull()
        }
    )

    it('keeps the hub alias and Gemini tombstone', () => {
        expect(resolveCommand(['server'])?.command.run).toBe(resolveCommand(['hub'])?.command.run)
        expect(resolveCommand(['gemini'])?.command.name).toBe('gemini')
    })
})

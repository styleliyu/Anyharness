import { describe, expect, it } from 'vitest'
import { parseDshCommandOptions } from './dsh'

describe('parseDshCommandOptions', () => {
    it('forces remote mode and accepts an existing HAPI row', () => {
        expect(parseDshCommandOptions([
            '--hapi-starting-mode', 'remote',
            '--existing-session-id', 'hapi-session'
        ])).toEqual({
            startingMode: 'remote',
            existingSessionId: 'hapi-session'
        })
    })

    it('accepts native resume and model options', () => {
        expect(parseDshCommandOptions(['--resume', 'native-id', '--model', 'deepseek-v4-pro']))
            .toMatchObject({ resumeSessionId: 'native-id', model: 'deepseek-v4-pro', startingMode: 'remote' })
    })

    it.each([
        ['--yolo'],
        ['--permission-mode', 'plan'],
        ['--permission-mode=plan'],
        ['--execution-mode', 'plan'],
        ['--sandbox'],
        ['--no-sandbox'],
        ['--dangerously-bypass-approvals-and-sandbox']
    ])('rejects unsupported controls before starting DSH (%s)', (...args) => {
        expect(() => parseDshCommandOptions(['--model', 'deepseek-v4-pro', ...args]))
            .toThrow(`请移除 ${args[0].split('=', 1)[0]} 后重试`)
    })

    it('accepts a model override applied through the ACP config option', () => {
        expect(parseDshCommandOptions(['--model', '["deepseek-official","deepseek-v4-pro"]']))
            .toEqual({
                model: '["deepseek-official","deepseek-v4-pro"]',
                startingMode: 'remote' as const
            })
    })

    it('passes native effort values without mapping them to another agent catalog', () => {
        expect(parseDshCommandOptions(['--effort', '2']).effort).toBe('2')
    })
})

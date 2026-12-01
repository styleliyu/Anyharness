import { describe, expect, it, vi } from 'vitest';
import { applyPiRuntimeConfiguration } from './runtimeConfiguration';
import { PiRpcTimeoutError } from './loop';

describe('Pi configuration readback', () => {
    const model = { provider: 'test', modelId: 'new' };

    it('reports the actual lowered thinking level after successful native ACKs', async () => {
        const rpc = vi.fn(async (command: Record<string, unknown>) => {
            if (command.type === 'get_state') return { model: { provider: 'test', id: 'new' }, thinkingLevel: 'low' };
            if (command.type === 'get_available_thinking_levels') return { levels: ['off', 'low'] };
            return undefined;
        });
        const result = await applyPiRuntimeConfiguration({ model, effort: 'high' }, rpc);
        expect(result).toMatchObject({ status: 'partial', applied: { model, effort: 'low' }, availableThinkingLevels: ['off', 'low'] });
    });

    it('retains the changed model when the subsequent thinking command is rejected', async () => {
        const rpc = vi.fn(async (command: Record<string, unknown>) => {
            if (command.type === 'set_thinking_level') throw new Error('unsupported');
            if (command.type === 'get_state') return { model: { provider: 'test', id: 'new' }, thinkingLevel: 'off' };
            if (command.type === 'get_available_thinking_levels') return { levels: ['off'] };
            return undefined;
        });
        const result = await applyPiRuntimeConfiguration({ model, effort: 'high' }, rpc);
        expect(result).toMatchObject({ status: 'partial', applied: { model, effort: 'off' }, error: 'unsupported' });
        expect(rpc.mock.calls.map(([c]) => c.type)).toEqual(['set_model', 'set_thinking_level', 'get_state', 'get_available_thinking_levels']);
    });

    it('does not turn a timed-out setter into a confirmed result from a racing read', async () => {
        const rpc = vi.fn(async () => { throw new PiRpcTimeoutError('set_model', 1, 10); });
        await expect(applyPiRuntimeConfiguration({ model }, rpc)).rejects.toThrow('timed out');
        expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('rejects missing actual state and leaves unsupported capabilities unknown', async () => {
        await expect(applyPiRuntimeConfiguration({ model }, async () => ({}))).rejects.toThrow();
        const result = await applyPiRuntimeConfiguration({ model }, async command => {
            if (command.type === 'get_state') return { model: { provider: 'test', id: 'new' }, thinkingLevel: 'off' };
            if (command.type === 'get_available_thinking_levels') throw new Error('unknown command');
            return undefined;
        });
        expect(result.status).toBe('applied');
        expect(result.availableThinkingLevels).toBeUndefined();
    });
});

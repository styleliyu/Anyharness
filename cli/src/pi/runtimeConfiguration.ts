import { z } from 'zod';
import { PiThinkingLevelSchema } from './schemas';
import type { PiThinkingLevel } from './types';
import { PiRpcTimeoutError } from './loop';

type Model = { provider: string; modelId: string };
type Request = { model?: Model; effort?: PiThinkingLevel };
type Rpc = (command: Record<string, unknown>) => Promise<unknown>;

const StateSchema = z.object({
    model: z.object({ id: z.string().min(1), provider: z.string().min(1) }),
    thinkingLevel: PiThinkingLevelSchema,
});
const LevelsSchema = z.object({ levels: z.array(PiThinkingLevelSchema).min(1) });

/** A command ACK does not prove the resulting model/thinking combination. */
export async function applyPiRuntimeConfiguration(request: Request, rpc: Rpc) {
    let commandError: unknown;
    try {
        if (request.model) await rpc({ type: 'set_model', ...request.model });
        if (request.effort !== undefined) await rpc({ type: 'set_thinking_level', level: request.effort });
    } catch (error) {
        // RPC handlers can overlap; a read cannot settle a still-running setter.
        if (error instanceof PiRpcTimeoutError) throw error;
        commandError = error;
    }

    // A deterministic rejection may follow an already applied model change.
    const state = StateSchema.parse(await rpc({ type: 'get_state' }));
    const applied = {
        model: { provider: state.model.provider, modelId: state.model.id },
        effort: state.thinkingLevel,
    };
    let availableThinkingLevels: PiThinkingLevel[] | undefined;
    try {
        availableThinkingLevels = LevelsSchema.parse(await rpc({ type: 'get_available_thinking_levels' })).levels;
    } catch {
        // Older unmanaged Pi versions may not expose this capability. Never
        // substitute a static list and claim the model supports those levels.
    }
    const mismatch = (request.model && (request.model.provider !== applied.model.provider || request.model.modelId !== applied.model.modelId))
        || (request.effort !== undefined && request.effort !== applied.effort);
    const status = commandError || mismatch ? 'partial' as const : 'applied' as const;
    return {
        status, applied, availableThinkingLevels,
        ...(status === 'partial' ? { error: commandError instanceof Error ? commandError.message : 'Pi adjusted the requested configuration; review the actual values before continuing' } : {}),
    };
}

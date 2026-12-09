import { describe, expect, it } from 'bun:test';
import { MetadataSchema } from './schemas';

describe('MetadataSchema', () => {
    const base = {
        path: '/tmp',
        host: 'test'
    };

    it('accepts active flavor session ids', () => {
        const result = MetadataSchema.safeParse({
            ...base,
            codexSessionId: 'codex-1',
            agySessionId: 'agy-1',
            dshSessionId: 'dsh-1',
        });
        expect(result.success).toBe(true);
    });

    it('accepts the Hub-owned automatic title attempt marker', () => {
        const result = MetadataSchema.safeParse({
            ...base,
            titleSuggestionAutoAttemptedAt: 1234,
            titleSuggestionTurn: { first: true, completed: false },
        });

        expect(result.success).toBe(true);
        expect(result.data?.titleSuggestionAutoAttemptedAt).toBe(1234);
        expect(result.data?.titleSuggestionTurn).toEqual({ first: true, completed: false });
    });
});

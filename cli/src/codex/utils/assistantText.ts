import { sanitizeCodexAssistantText, stripNotifySummaryFooter } from '@hapi/protocol';

/** Strip internal citation XML tags and keep turn summaries out of intermediate Codex output. */
export function codexAssistantText(text: string, phase: unknown): string {
    const cleaned = sanitizeCodexAssistantText(text);
    if (phase === 'commentary' || phase === 'partial_answer') {
        return stripNotifySummaryFooter(cleaned);
    }
    // Missing/unknown phases provide no evidence that a message is interim.
    return cleaned;
}

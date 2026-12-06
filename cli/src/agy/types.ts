import type { AgyExecutionMode, AgyPermissionMode, AttachmentMetadata } from '@hapi/protocol/types';
import type { SessionEffort, SessionModel } from '@/api/types';

export type PermissionMode = AgyPermissionMode;

/**
 * Per-turn launch config captured at enqueue time.
 */
export interface AgyMode {
    permissionMode: PermissionMode;
    model?: SessionModel;
    effort?: SessionEffort;
    executionMode?: AgyExecutionMode;
    sandbox?: boolean;
    /** Raw uploaded attachments preserved for native CDP file-input mounting (not turned into @path text). */
    attachments?: readonly AttachmentMetadata[];
}

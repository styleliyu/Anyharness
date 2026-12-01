import { z } from 'zod'
import { HarnessInputConfigurationSchema } from './anyHarness'

const RevisionSchema = z.number().int().nonnegative().safe()
const IdentitySchema = z.string().min(1)

export const QueueControlActionSchema = z.enum(['stop', 'resume'])

/** DSH selections retain omitted/default/opaque-value states; Pi uses its input snapshot. */
export const QueueModeSnapshotSchema = z.object({
    executionId: z.string().uuid().optional(),
    model: z.string().nullable().optional(),
    effort: z.string().nullable().optional(),
    pi: HarnessInputConfigurationSchema.optional()
}).strict()
export type QueueModeSnapshot = z.infer<typeof QueueModeSnapshotSchema>

export const QueueControlSchema = z.object({
    revision: RevisionSchema,
    policy: z.enum(['open', 'held']),
    phase: z.enum(['synced', 'stopping', 'resuming', 'unknown']),
    runtimeId: IdentitySchema,
    turnId: IdentitySchema.nullable(),
    operationId: IdentitySchema.nullable(),
    action: QueueControlActionSchema.nullable()
})
export type QueueControl = z.infer<typeof QueueControlSchema>

export const QueueControlRequestSchema = z.object({
    action: QueueControlActionSchema,
    operationId: IdentitySchema,
    expectedRevision: RevisionSchema,
    expectedRuntimeId: IdentitySchema,
    expectedTurnId: IdentitySchema.nullable()
}).strict()
export type QueueControlRequest = z.infer<typeof QueueControlRequestSchema>

export const QueueControlResponseSchema = z.object({ queueControl: QueueControlSchema })
export type QueueControlResponse = z.infer<typeof QueueControlResponseSchema>

export const QueueMessageSnapshotSchema = z.object({
    localId: IdentitySchema,
    mode: QueueModeSnapshotSchema,
    held: z.boolean()
})
export type QueueMessageSnapshot = z.infer<typeof QueueMessageSnapshotSchema>

export const QueueRuntimeSnapshotSchema = z.object({
    runtimeId: IdentitySchema,
    turnId: IdentitySchema.nullable(),
    activeLocalIds: z.array(IdentitySchema),
    pending: z.array(QueueMessageSnapshotSchema),
    consumedLocalIds: z.array(IdentitySchema).optional(),
    contextReset: z.literal(true).optional(),
    operation: z.object({
        operationId: IdentitySchema,
        revision: RevisionSchema,
        action: QueueControlActionSchema,
        status: z.enum(['synced', 'failed'])
    }).optional()
})
export type QueueRuntimeSnapshot = z.infer<typeof QueueRuntimeSnapshotSchema>

export const QueueControlRpcRequestSchema = QueueControlRequestSchema.extend({
    revision: RevisionSchema
})
export type QueueControlRpcRequest = z.infer<typeof QueueControlRpcRequestSchema>

export const QueueControlRpcResponseSchema = z.object({
    operationId: IdentitySchema,
    revision: RevisionSchema,
    status: z.enum(['synced', 'stale', 'failed']),
    snapshot: QueueRuntimeSnapshotSchema,
    error: z.string().optional()
})
export type QueueControlRpcResponse = z.infer<typeof QueueControlRpcResponseSchema>

/** Prepare fences dequeue; commit opens it only after Hub has saved the facts. */
export const QueueSyncRequestSchema = z.discriminatedUnion('stage', [
    z.object({ stage: z.literal('prepare') }).strict(),
    z.object({ stage: z.literal('observe'), runtimeId: IdentitySchema, consumedLocalIds: z.array(IdentitySchema) }).strict(),
    z.object({
        stage: z.literal('commit'),
        control: QueueControlSchema,
        pending: z.array(QueueMessageSnapshotSchema),
        consumedLocalIds: z.array(IdentitySchema)
    }).strict()
])
export type QueueSyncRequest = z.infer<typeof QueueSyncRequestSchema>

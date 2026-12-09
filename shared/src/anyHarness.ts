import { z } from 'zod'

const Identity = z.string().trim().min(1).max(512)
const Revision = z.number().int().nonnegative().safe()

export const HarnessProjectSchema = z.object({
    projectId: Identity,
    machineId: Identity,
    path: z.string().min(1),
    displayName: z.string().min(1).max(200),
    visibility: z.enum(['visible', 'removed']),
    revision: Revision,
    createdAt: z.number(),
    updatedAt: z.number()
})
export type HarnessProject = z.infer<typeof HarnessProjectSchema>

export const HarnessProjectImportSchema = z.union([
    z.object({
        operationId: Identity,
        machineId: Identity,
        entries: z.array(z.object({
            clientEntryId: Identity,
            path: z.string().trim().min(1).max(32768),
            displayName: z.string().trim().min(1).max(200).optional()
        }).strict()).min(1).max(100)
    }).strict(),
    z.object({
        machineId: Identity,
        path: z.string().trim().min(1).max(32768),
        displayName: z.string().trim().min(1).max(200).optional(),
        operationId: Identity.optional()
    }).strict()
])

export const HarnessProjectPatchSchema = z.object({
    expectedRevision: Revision.optional(),
    displayName: z.string().trim().min(1).max(200).optional(),
    visibility: z.enum(['visible', 'removed']).optional(),
    hidden: z.boolean().optional()
}).strict().refine(
    value => value.displayName !== undefined || value.visibility !== undefined || value.hidden !== undefined
)

export const HarnessOperationSchema = z.object({
    operationId: Identity,
    kind: z.string(),
    state: z.enum(['accepted', 'running', 'waiting_confirmation', 'succeeded', 'partial', 'failed', 'cancelled']),
    revision: Revision,
    createdAt: z.number(),
    updatedAt: z.number(),
    result: z.unknown().nullable(),
    error: z.string().nullable()
})
export type HarnessOperation = z.infer<typeof HarnessOperationSchema>

export const ResolveProjectDirectoryRequestSchema = z.object({
    path: z.string().trim().min(1).max(32768)
}).strict()

export const ResolveProjectDirectoryResponseSchema = z.discriminatedUnion('success', [
    z.object({ success: z.literal(true), path: z.string().min(1), name: z.string().min(1) }),
    z.object({ success: z.literal(false), code: z.enum(['outside_workspace', 'path_unavailable']), error: z.string() })
])
export type ResolveProjectDirectoryResponse = z.infer<typeof ResolveProjectDirectoryResponseSchema>

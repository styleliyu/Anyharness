import { PiProviderConfigurationSchema } from './piProviderConfiguration'
import { z } from 'zod'
import { PI_THINKING_LEVELS } from './piThinkingLevel'

const Identity = z.string().trim().min(1).max(512)
const Revision = z.number().int().nonnegative().safe()

export const HarnessModelSchema = z.object({
    connectionId: z.string().uuid(),
    providerId: Identity,
    modelId: Identity
}).strict()
export type HarnessModel = z.infer<typeof HarnessModelSchema>
export const HarnessRoleDefinitionSchema = z.object({
    roleDefinitionId: z.string().uuid(), name: z.string().trim().min(1).max(100),
    instructions: z.string().trim().min(1).max(16000),
    allowedTools: z.array(z.enum(['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls', 'task_member'])).max(8),
    model: HarnessModelSchema.optional(), thinking: z.enum(PI_THINKING_LEVELS).optional()
}).strict()
export type HarnessRoleDefinition = z.infer<typeof HarnessRoleDefinitionSchema>

const Selection = <T extends z.ZodTypeAny>(value: T) => z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('inherit') }).strict(),
    z.object({ mode: z.literal('model-default') }).strict(),
    z.object({ mode: z.literal('value'), value }).strict()
])

export const HarnessRoleConfigSchema = z.object({
    model: Selection(HarnessModelSchema).optional(),
    thinking: Selection(z.string().min(1).max(128)).optional(),
    roleDefinitionId: Selection(Identity).optional()
}).strict()
export const HarnessConfigurationSchema = z.object({
    runtimeDefinitionId: Selection(Identity).optional(),
    main: HarnessRoleConfigSchema.optional(),
    worker: HarnessRoleConfigSchema.optional()
}).strict()
export type HarnessConfiguration = z.infer<typeof HarnessConfigurationSchema>

/** Missing fields keep their override; inherit removes only that field. */
export function patchHarnessConfiguration(current: HarnessConfiguration, changes: HarnessConfiguration): HarnessConfiguration {
    const next: Record<string, unknown> = { ...current }
    for (const key of ['runtimeDefinitionId', 'main', 'worker'] as const) {
        const change = changes[key]
        if (change === undefined) continue
        if (key === 'runtimeDefinitionId') {
            if ('mode' in change && change.mode === 'inherit') delete next[key]
            else next[key] = change
        } else {
            const role: Record<string, unknown> = { ...current[key] }
            for (const [field, selection] of Object.entries(change)) {
                if (selection.mode === 'inherit') delete role[field]
                else role[field] = selection
            }
            next[key] = role
        }
    }
    return HarnessConfigurationSchema.parse(next)
}

export const HarnessResolvedRoleSchema = z.object({
    model: HarnessModelSchema,
    thinking: z.discriminatedUnion('mode', [
        z.object({ mode: z.literal('model-default') }).strict(),
        z.object({ mode: z.literal('value'), value: z.string().min(1).max(128) }).strict()
    ]),
    roleDefinitionId: Identity.optional(),
    definition: HarnessRoleDefinitionSchema.optional()
}).strict()
export const HarnessConfigSnapshotSchema = z.object({
    configSnapshotId: z.string().uuid(), projectId: Identity, machineId: Identity,
    runtimeDefinitionId: Identity,
    main: HarnessResolvedRoleSchema, worker: HarnessResolvedRoleSchema,
    policyRevision: z.literal(1), createdAt: z.number(),
    sourceRevisions: z.array(z.object({ scope: z.enum(['machine', 'project']), id: Identity, revision: Revision })),
    connections: z.array(z.object({ connectionId: Identity, credentialRevision: Revision, catalogRevision: Revision }))
}).strict()
export type HarnessConfigSnapshot = z.infer<typeof HarnessConfigSnapshotSchema>
export const HarnessConfigurationResolveSchema = z.object({
    projectId: Identity, expectedRevision: Revision, overrides: HarnessConfigurationSchema.optional()
}).strict()
export const HarnessTaskCreateSchema = z.object({
    operationId: z.string().uuid(), expectedProjectRevision: Revision,
    runtimeDefinitionId: Identity, configSnapshotId: z.string().uuid(), initialLocalId: z.string().uuid()
}).strict()
export const HarnessManagedLaunchSchema = z.object({
    taskId: z.string().uuid(), memberId: z.string().uuid(), runtimeId: z.string().uuid(),
    role: z.enum(['main', 'worker']).optional(),
    resume: z.object({ sessionId: z.string().uuid(), nativeSessionId: Identity }).strict().optional(),
    snapshot: HarnessConfigSnapshotSchema
}).strict()
export type HarnessManagedLaunch = z.infer<typeof HarnessManagedLaunchSchema>
export const HarnessInputConfigurationSchema = z.object({
    configSnapshotId: z.string().uuid(),
    model: z.object({ provider: z.string().min(1), modelId: z.string().min(1) }).strict(),
    effort: z.enum(PI_THINKING_LEVELS)
}).strict()
export type HarnessInputConfiguration = z.infer<typeof HarnessInputConfigurationSchema>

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

export const HarnessTaskControlRequestSchema = z.object({
    operationId: z.string().uuid(), action: z.enum(['stop', 'resume']), expectedRevision: Revision,
    expectedRuntimeId: z.string().uuid(), expectedExecutionId: z.string().uuid().nullable(), bindingRevision: Revision,
    expectedMainTurnId: Identity.nullable().optional(),
}).strict()
export type HarnessTaskControlRequest = z.infer<typeof HarnessTaskControlRequestSchema>
export const HarnessTaskControlSchema = z.object({
    revision: Revision, policy: z.enum(['open', 'held']),
    phase: z.enum(['synced', 'stopping', 'resuming', 'unknown']),
    operationId: z.string().uuid().nullable(), executionId: z.string().uuid().nullable(),
    members: z.array(z.object({
        memberId: Identity, sessionId: Identity.nullable(), runtimeId: Identity.nullable(), bindingRevision: Revision,
        operationId: z.string().uuid(), state: z.enum(['pending', 'prepared', 'synced', 'unknown']), error: z.string().optional(),
        request: z.object({ action: z.enum(['stop', 'resume']), operationId: z.string(), expectedRevision: Revision,
            expectedRuntimeId: z.string(), expectedTurnId: z.string().nullable() }).optional(),
    })),
})
export type HarnessTaskControl = z.infer<typeof HarnessTaskControlSchema>

export const HarnessTaskSchema = z.object({
    taskId: Identity,
    projectId: Identity,
    mainMemberId: Identity,
    title: z.string(),
    archived: z.boolean(),
    pinned: z.boolean(),
    revision: Revision,
    createdAt: z.number(),
    updatedAt: z.number(),
    creationOperationId: z.string().uuid().optional(),
    configSnapshotId: z.string().uuid().optional(),
    initialLocalId: z.string().uuid().optional(),
    executionId: z.string().uuid().nullable().optional(),
    executionConfigSnapshotId: z.string().uuid().optional(),
    restoreOperationId: z.string().uuid().optional(),
    control: HarnessTaskControlSchema.optional()
})
export type HarnessTask = z.infer<typeof HarnessTaskSchema>

export const HarnessMemberSchema = z.object({
    memberId: Identity,
    taskId: Identity,
    parentMemberId: Identity.nullable(),
    role: z.enum(['main', 'worker']),
    sessionId: Identity.nullable(),
    runtimeId: Identity.nullable(),
    bindingRevision: Revision,
    revision: Revision,
    configSnapshotId: z.string().uuid().optional(),
    executionId: z.string().uuid().nullable().optional(),
    executionState: z.enum(['starting', 'running', 'settled', 'unknown']).optional(),
    activeLocalId: Identity.optional(),
    result: z.string().max(16000).optional(),
    outcome: z.enum(['completed', 'cancelled', 'failed']).optional(),
    creationOperationId: Identity.optional(),
})
export type HarnessMember = z.infer<typeof HarnessMemberSchema>

export const HarnessRuntimeRequestSchema = z.object({
    taskId: z.string().uuid(), memberId: z.string().uuid(), runtimeId: z.string().uuid(),
    executionId: z.string().uuid(), action: z.enum(['begin', 'permit', 'settled', 'create', 'inspect']),
    localId: Identity.optional(), operationId: Identity.optional(), targetMemberId: z.string().uuid().optional(),
    assignment: z.string().min(1).max(64000).optional(), result: z.string().max(16000).optional(),
    outcome: z.enum(['completed', 'failed']).optional(),
}).strict()
export type HarnessRuntimeRequest = z.infer<typeof HarnessRuntimeRequestSchema>

export const HarnessTaskPatchSchema = z.object({
    expectedRevision: Revision,
    title: z.string().trim().min(1).max(200).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional()
}).strict().refine(value => value.title !== undefined || value.pinned !== undefined || value.archived !== undefined)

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

export const HarnessRuntimeResponseSchema = z.object({
    members: z.array(HarnessMemberSchema), operation: HarnessOperationSchema.optional(),
})
export type HarnessRuntimeResponse = z.infer<typeof HarnessRuntimeResponseSchema>

export const ResolveProjectDirectoryRequestSchema = z.object({
    path: z.string().trim().min(1).max(32768)
}).strict()
export const ResolveProjectDirectoryResponseSchema = z.discriminatedUnion('success', [
    z.object({ success: z.literal(true), path: z.string().min(1), name: z.string().min(1) }),
    z.object({ success: z.literal(false), code: z.enum(['outside_workspace', 'path_unavailable']), error: z.string() })
])
export type ResolveProjectDirectoryResponse = z.infer<typeof ResolveProjectDirectoryResponseSchema>

export const HARNESS_TASK_PROTOCOL = 1
export const HARNESS_UPDATE_PROTOCOL = 1

export const HarnessConnectionSchema = z.object({
    connectionId: Identity,
    machineId: Identity,
    providerId: Identity,
    displayName: z.string().min(1).max(200),
    endpoint: z.string().optional(),
    protocol: z.string().optional(),
    authMethods: z.array(z.enum(['api_key', 'oauth'])),
    credentialStatus: z.enum(['missing', 'configured', 'unknown']),
    credentialRevision: Revision,
    catalogStatus: z.enum(['empty', 'available', 'failed', 'stale']),
    catalogRevision: Revision,
    models: z.array(z.object({
        modelId: z.string(), providerId: z.string(), name: z.string(),
        reasoning: z.boolean(), inputKinds: z.array(z.string()),
        thinkingLevels: z.array(z.enum(PI_THINKING_LEVELS)).optional(), capabilitySource: z.literal('sdk').optional()
    })),
    revision: Revision,
    observedAt: z.number().nullable()
})
export type HarnessConnection = z.infer<typeof HarnessConnectionSchema>

export const HarnessAuthStateSchema = z.object({
    authSessionId: z.string().uuid(), connectionId: z.string().uuid(),
    state: z.enum(['starting', 'awaiting_user', 'authorizing', 'credentials_saved', 'refreshing', 'completed', 'cancelled', 'expired', 'failed']),
    revision: Revision, expiresAt: z.number(), credentialsSaved: z.boolean()
}).strict()
export type HarnessAuthState = z.infer<typeof HarnessAuthStateSchema>

export const HarnessConnectionCreateSchema = z.object({
    operationId: Identity,
    machineId: Identity,
    providerId: z.string().regex(/^[A-Za-z0-9_.-]+$/),
    displayName: z.string().trim().min(1).max(200),
    endpoint: z.string().url().optional(),
    protocol: z.enum(['openai-completions', 'openai-responses']).optional(),
    providerConfiguration: PiProviderConfigurationSchema.optional(),
    modelIds: z.array(z.string().trim().min(1)).max(1000).optional()
}).strict().refine(value => !value.endpoint || value.protocol !== undefined, 'Custom endpoints require an explicit protocol')

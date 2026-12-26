import { z } from 'zod'
import { BUILTIN_CONNECTOR_MANIFESTS } from './connectorContract'
import { AGENT_FLAVORS, type AgentFlavor, type PermissionMode } from './modes'

export const AgentConfigFieldIdSchema = z.enum([
    'model',
    'effort',
    'permission',
    'serviceTier',
    'collaborationMode'
])
export type AgentConfigFieldId = z.infer<typeof AgentConfigFieldIdSchema>

export const AgentConfigSectionSchema = z.enum(['model', 'effort', 'permission', 'settings'])
export type AgentConfigSection = z.infer<typeof AgentConfigSectionSchema>

export const AgentConfigFieldKindSchema = z.enum(['select', 'grouped-select', 'dependent-select', 'status'])
export type AgentConfigFieldKind = z.infer<typeof AgentConfigFieldKindSchema>

export const AgentConfigOptionSourceSchema = z.enum(['static', 'machine', 'directory', 'session', 'model'])
export type AgentConfigOptionSource = z.infer<typeof AgentConfigOptionSourceSchema>

export const AgentConfigAvailabilitySchema = z.enum(['create', 'session', 'both', 'managed'])
export type AgentConfigAvailability = z.infer<typeof AgentConfigAvailabilitySchema>

export const AgentConfigFieldDescriptorSchema = z.object({
    id: AgentConfigFieldIdSchema,
    section: AgentConfigSectionSchema,
    kind: AgentConfigFieldKindSchema,
    optionSource: AgentConfigOptionSourceSchema.optional(),
    availability: AgentConfigAvailabilitySchema,
    unavailableReason: z.string().optional()
})
export type AgentConfigFieldDescriptor = z.infer<typeof AgentConfigFieldDescriptorSchema>

export const AgentConfigDescriptorSchema = z.object({
    flavor: z.string().min(1),
    fields: z.array(AgentConfigFieldDescriptorSchema)
})
export type AgentConfigDescriptor = z.infer<typeof AgentConfigDescriptorSchema>

const MODEL: AgentConfigFieldDescriptor = {
    id: 'model', section: 'model', kind: 'select', optionSource: 'machine', availability: 'both'
}
const EFFORT: AgentConfigFieldDescriptor = {
    id: 'effort', section: 'effort', kind: 'select', optionSource: 'model', availability: 'both'
}
const PERMISSION: AgentConfigFieldDescriptor = {
    id: 'permission', section: 'permission', kind: 'select', optionSource: 'static', availability: 'both'
}
const MANAGED_PERMISSION: AgentConfigFieldDescriptor = {
    id: 'permission',
    section: 'permission',
    kind: 'status',
    availability: 'managed',
    unavailableReason: 'Managed by agent'
}

const MANIFEST_BY_ID = new Map(BUILTIN_CONNECTOR_MANIFESTS.map((m) => [m.id, m]))

function buildDescriptorFields(flavor: AgentFlavor): AgentConfigFieldDescriptor[] {
    const manifest = MANIFEST_BY_ID.get(flavor)
    // DSH supports individual approval requests but has no session-wide permission switch.
    const permissionField = flavor !== 'dsh' && manifest?.capabilities.remoteApproval ? PERMISSION : MANAGED_PERMISSION
    if (flavor === 'codex') {
        return [
            MODEL,
            EFFORT,
            permissionField,
            { id: 'serviceTier', section: 'settings', kind: 'select', optionSource: 'model', availability: 'both' },
            { id: 'collaborationMode', section: 'settings', kind: 'select', optionSource: 'static', availability: 'both' }
        ]
    }
    return [MODEL, EFFORT, permissionField]
}

const BUILTIN_DESCRIPTORS: Record<AgentFlavor, AgentConfigFieldDescriptor[]> = {
    agy: buildDescriptorFields('agy'),
    codex: buildDescriptorFields('codex'),
    dsh: buildDescriptorFields('dsh'),
}

export function getAgentConfigDescriptor(flavor: AgentFlavor): AgentConfigDescriptor {
    return { flavor, fields: BUILTIN_DESCRIPTORS[flavor] }
}

export function getBuiltinAgentConfigDescriptors(): AgentConfigDescriptor[] {
    return AGENT_FLAVORS.map(getAgentConfigDescriptor)
}

export function resolveHapiYoloPermissionMode(flavor: AgentFlavor): PermissionMode | null {
    switch (flavor) {
        case 'agy':
            return 'always-proceed'
        case 'codex':
            return 'yolo'
        case 'dsh':
            return null
    }
}

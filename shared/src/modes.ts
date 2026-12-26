import { z } from 'zod'

/**
 * @description The legacy payload type identifier used for all generic agent messages.
 * Changing this value will affect the communication schema between CLI, Hub, and clients.
 * A migration plan is required if this literal is ever modified.
 */
export const AGENT_MESSAGE_PAYLOAD_TYPE = 'codex' as const

export const AGENT_FLAVORS = ['agy', 'codex', 'dsh'] as const
export type AgentFlavor = typeof AGENT_FLAVORS[number]
export const AgentFlavorSchema = z.enum(AGENT_FLAVORS)

export const CREATABLE_AGENT_FLAVORS: readonly AgentFlavor[] = AGENT_FLAVORS

export const AGY_PERMISSION_MODES = ['request-review', 'agent-decides', 'always-proceed'] as const
export type AgyPermissionMode = typeof AGY_PERMISSION_MODES[number]

export const AGY_EXECUTION_MODES = ['accept-edits', 'auto', 'plan'] as const
export type AgyExecutionMode = typeof AGY_EXECUTION_MODES[number]

export const AGY_EXECUTION_MODE_LABELS: Record<AgyExecutionMode, string> = {
    'accept-edits': 'Accept Edits',
    auto: 'Auto',
    plan: 'Plan'
}

export const CODEX_PERMISSION_MODES = ['default', 'read-only', 'autoReview', 'yolo'] as const
export type CodexPermissionMode = typeof CODEX_PERMISSION_MODES[number]

export const CODEX_COLLABORATION_MODES = ['default', 'plan'] as const
export type CodexCollaborationMode = typeof CODEX_COLLABORATION_MODES[number]

export const DSH_PERMISSION_MODES = ['default', 'auto', 'plan'] as const
export type DshPermissionMode = typeof DSH_PERMISSION_MODES[number]

export const PERMISSION_MODES = [
    'default',
    'auto',
    'plan',
    'autoReview',
    'read-only',
    'yolo',
    'request-review',
    'agent-decides',
    'always-proceed'
] as const
export type PermissionMode = typeof PERMISSION_MODES[number]

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
    default: 'Default',
    auto: 'Auto',
    plan: 'Plan Mode',
    autoReview: 'Auto',
    'read-only': 'Read Only',
    yolo: 'Yolo',
    'request-review': 'Request Review',
    'agent-decides': 'Agent Decides',
    'always-proceed': 'Always Proceed'
}

export type PermissionModeTone = 'neutral' | 'info' | 'warning' | 'danger'

export const PERMISSION_MODE_TONES: Record<PermissionMode, PermissionModeTone> = {
    default: 'neutral',
    auto: 'warning',
    plan: 'info',
    autoReview: 'warning',
    'read-only': 'warning',
    yolo: 'danger',
    'request-review': 'neutral',
    'agent-decides': 'warning',
    'always-proceed': 'danger'
}

export type PermissionModeOption = {
    mode: PermissionMode
    label: string
    tone: PermissionModeTone
}

export type CodexCollaborationModeOption = {
    mode: CodexCollaborationMode
    label: string
}

export const CODEX_COLLABORATION_MODE_LABELS: Record<CodexCollaborationMode, string> = {
    default: 'Default',
    plan: 'Plan'
}

export function getPermissionModeLabel(mode: PermissionMode): string {
    return PERMISSION_MODE_LABELS[mode]
}

export function getPermissionModeTone(mode: PermissionMode): PermissionModeTone {
    return PERMISSION_MODE_TONES[mode]
}

export function getCodexCollaborationModeLabel(mode: CodexCollaborationMode): string {
    return CODEX_COLLABORATION_MODE_LABELS[mode]
}

export function getPermissionModesForFlavor(flavor?: string | null): readonly PermissionMode[] {
    if (flavor === 'codex') {
        return CODEX_PERMISSION_MODES
    }
    if (flavor === 'dsh') {
        return DSH_PERMISSION_MODES
    }
    if (flavor === 'agy') {
        return AGY_PERMISSION_MODES
    }
    return []
}

/** DSH sessions can contain historical mode values but only support per-request approval. */
export function getConfigurablePermissionModesForFlavor(flavor?: string | null): readonly PermissionMode[] {
    return flavor === 'dsh' ? [] : getPermissionModesForFlavor(flavor)
}

export function getPermissionModeOptionsForFlavor(flavor?: string | null): PermissionModeOption[] {
    return getPermissionModesForFlavor(flavor).map((mode) => ({
        mode,
        label: getPermissionModeLabel(mode),
        tone: getPermissionModeTone(mode)
    }))
}

export function isPermissionModeAllowedForFlavor(mode: PermissionMode, flavor?: string | null): boolean {
    return getPermissionModesForFlavor(flavor).includes(mode)
}

export function getCodexCollaborationModeOptions(): CodexCollaborationModeOption[] {
    return CODEX_COLLABORATION_MODES.map((mode) => ({
        mode,
        label: getCodexCollaborationModeLabel(mode)
    }))
}

export const STEERING_SUPPORTED_FLAVORS = ['codex'] as const

export function isSteeringSupportedForFlavor(flavor?: string | null): boolean {
    return (STEERING_SUPPORTED_FLAVORS as readonly string[]).includes(flavor ?? '')
}

export function isSteeringSupportedForSession(metadata?: {
    flavor?: string | null
} | null): boolean {
    return metadata?.flavor === 'codex'
}

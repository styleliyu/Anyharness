import { z } from 'zod'
import type { PermissionMode } from './modes'

export const PRIMARY_AGENT_FLAVORS = ['agy', 'codex', 'dsh'] as const
export type PrimaryAgentFlavor = typeof PRIMARY_AGENT_FLAVORS[number]

export const AgentDefaultEntrySchema = z.object({
    model: z.string().trim().min(1).max(160).nullable().optional(),
    permissionMode: z.string().trim().min(1).max(64).optional(),
    executionMode: z.string().trim().min(1).max(64).nullable().optional(),
    sandbox: z.boolean().optional(),
})

export type AgentDefaultEntry = z.infer<typeof AgentDefaultEntrySchema>

export const AgentDefaultsMapSchema = z.record(z.string(), AgentDefaultEntrySchema)
export type AgentDefaultsMap = Record<string, AgentDefaultEntry>

export const DEFAULT_AGENT_DEFAULTS: Record<PrimaryAgentFlavor, {
    model: string | null
    permissionMode: PermissionMode
    executionMode: string | null
    sandbox: boolean
}> = {
    agy: {
        model: null,
        permissionMode: 'always-proceed',
        executionMode: 'accept-edits',
        sandbox: false,
    },
    codex: {
        model: null,
        permissionMode: 'yolo',
        executionMode: null,
        sandbox: false,
    },
    dsh: {
        model: null,
        permissionMode: 'default',
        executionMode: null,
        sandbox: false,
    },
}

export function mergeAgentDefaults(stored?: AgentDefaultsMap | null): AgentDefaultsMap {
    const merged: AgentDefaultsMap = {
        agy: { ...DEFAULT_AGENT_DEFAULTS.agy },
        codex: { ...DEFAULT_AGENT_DEFAULTS.codex },
        dsh: { ...DEFAULT_AGENT_DEFAULTS.dsh },
    }
    if (!stored) return merged
    for (const [flavor, entry] of Object.entries(stored)) {
        if (!entry || typeof entry !== 'object') continue
        merged[flavor] = {
            ...(merged[flavor] ?? {}),
            ...entry,
        }
    }
    return merged
}

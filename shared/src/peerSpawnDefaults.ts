import { z } from 'zod'
import {
    AgentFlavorSchema,
    CREATABLE_AGENT_FLAVORS,
    getConfigurablePermissionModesForFlavor,
    type AgentFlavor,
    type PermissionMode
} from './modes'
import { PermissionModeSchema } from './schemas'

/** Per-flavor model id overrides for peer spawn. Empty string clears the override. */
export const PeerSpawnModelsSchema = z.record(z.string(), z.string())

export type PeerSpawnModels = z.infer<typeof PeerSpawnModelsSchema>

const CreatableAgentFlavorSchema = AgentFlavorSchema.refine(
    (agent): agent is AgentFlavor => (CREATABLE_AGENT_FLAVORS as readonly string[]).includes(agent),
    { message: 'Agent flavor is not creatable' }
)

/** Hub-persisted peer spawn defaults (partial; unset fields fall back to stock). */
export const PeerSpawnDefaultsSchema = z.object({
    agent: CreatableAgentFlavorSchema.optional(),
    permissionMode: PermissionModeSchema.optional(),
    models: PeerSpawnModelsSchema.optional()
})

export type PeerSpawnDefaults = z.infer<typeof PeerSpawnDefaultsSchema>

/** Fully resolved peer spawn defaults returned by GET /api/hub-settings. */
export const ResolvedPeerSpawnDefaultsSchema = z.object({
    agent: CreatableAgentFlavorSchema,
    permissionMode: PermissionModeSchema,
    models: PeerSpawnModelsSchema
})
export type ResolvedPeerSpawnDefaults = z.infer<typeof ResolvedPeerSpawnDefaultsSchema>

/** Stock product defaults when hub settings omit peerSpawnDefaults. */
export const STOCK_PEER_SPAWN_DEFAULTS: ResolvedPeerSpawnDefaults = {
    agent: 'codex',
    permissionMode: 'yolo',
    models: {}
}

const YOLO_EQUIVALENTS: readonly PermissionMode[] = [
    'yolo',
    'always-proceed',
    'auto'
]

/** Map a cross-flavor permission intent (e.g. yolo) to a *launchable* mode. */
export function resolvePermissionModeForFlavor(
    mode: PermissionMode,
    flavor: AgentFlavor
): PermissionMode {
    const launchModes = getConfigurablePermissionModesForFlavor(flavor)
    if (launchModes.includes(mode)) {
        return mode
    }
    if ((YOLO_EQUIVALENTS as readonly PermissionMode[]).includes(mode)) {
        const equivalent = YOLO_EQUIVALENTS.find((candidate) =>
            launchModes.includes(candidate)
        )
        if (equivalent) {
            return equivalent
        }
    }
    if (launchModes.length === 0) {
        return 'default'
    }
    if (flavor === 'agy' && launchModes.includes('request-review')) {
        return 'request-review'
    }
    if (launchModes.includes('default')) {
        return 'default'
    }
    return launchModes[0]!
}

export function mergePeerSpawnDefaults(
    stored?: PeerSpawnDefaults | null
): ResolvedPeerSpawnDefaults {
    const storedModels: PeerSpawnModels = {}
    for (const [flavor, model] of Object.entries(stored?.models ?? {})) {
        const trimmed = model.trim()
        if (trimmed) {
            storedModels[flavor] = trimmed
        }
    }
    const models: PeerSpawnModels = {
        ...STOCK_PEER_SPAWN_DEFAULTS.models,
        ...storedModels
    }
    const agent = stored?.agent ?? STOCK_PEER_SPAWN_DEFAULTS.agent
    const rawPermissionMode = stored?.permissionMode ?? STOCK_PEER_SPAWN_DEFAULTS.permissionMode
    return {
        agent,
        permissionMode: resolvePermissionModeForFlavor(rawPermissionMode, agent),
        models
    }
}

export type PeerSpawnConfigOverrides = {
    agent?: AgentFlavor
    permissionMode?: PermissionMode
    model?: string
    effort?: string
}

export type ResolvedPeerSpawnConfig = {
    agent: AgentFlavor
    permissionMode: PermissionMode
    model?: string
    effort?: string
}

export function resolvePeerSpawnConfig(
    overrides: PeerSpawnConfigOverrides,
    hubDefaults?: PeerSpawnDefaults | null
): ResolvedPeerSpawnConfig {
    const stored = hubDefaults ?? {}
    const agent = overrides.agent ?? stored.agent ?? STOCK_PEER_SPAWN_DEFAULTS.agent
    const rawPermissionMode = overrides.permissionMode
        ?? stored.permissionMode
        ?? STOCK_PEER_SPAWN_DEFAULTS.permissionMode
    const permissionMode = resolvePermissionModeForFlavor(rawPermissionMode, agent)
    const models: PeerSpawnModels = {
        ...STOCK_PEER_SPAWN_DEFAULTS.models,
        ...stored.models
    }
    const model = (overrides.model ?? models[agent])?.trim() || undefined
    const effort = overrides.effort?.trim() || undefined
    return {
        agent,
        permissionMode,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {})
    }
}

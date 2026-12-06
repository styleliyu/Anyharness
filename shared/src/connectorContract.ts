import { z } from 'zod'

/**
 * Shared 4-client connector contract (CLI / Hub / Desktop / Android) introduced in v0.12.0.
 * All UI controls and capability gating across Desktop and Android are driven by these
 * manifests and 16-flag capability matrices rather than hardcoded vendor branches (RL-7).
 */

export const CONNECTOR_TRANSPORT_KINDS = [
    'desktop-plugin-bridge',
    'shared-daemon',
    'electron-cdp',
    'acp-stdio',
    'stream-json-cli',
    'standalone-app-server',
] as const

export const ConnectorTransportKindSchema = z.enum(CONNECTOR_TRANSPORT_KINDS)
export type ConnectorTransportKind = z.infer<typeof ConnectorTransportKindSchema>

export const CONNECTOR_BRIDGE_CHANNELS = ['desktop-bridge', 'cli-headless'] as const
export const ConnectorBridgeChannelSchema = z.enum(CONNECTOR_BRIDGE_CHANNELS)
export type ConnectorBridgeChannel = z.infer<typeof ConnectorBridgeChannelSchema>

export const ConnectorSourceSchema = z.enum(['builtin', 'acp-custom'])
export type ConnectorSource = z.infer<typeof ConnectorSourceSchema>

export const ConnectorUsageReportingSchema = z.enum(['native', 'live-stream', 'unavailable'])
export type ConnectorUsageReporting = z.infer<typeof ConnectorUsageReportingSchema>

export const ConnectorHealthStateSchema = z.enum([
    'desktop-live',
    'cli-ready',
    'degraded',
    'unconfigured',
    'unavailable',
])
export type ConnectorHealthState = z.infer<typeof ConnectorHealthStateSchema>

/**
 * Exact 16-flag capability matrix governing Desktop & Android UI controls.
 */
export const ConnectorCapabilityFlagsSchema = z.object({
    liveDesktopSync: z.boolean().default(false),
    bidirectionalUserEcho: z.boolean().default(false),
    remoteApproval: z.boolean().default(false),
    interactiveQuestions: z.boolean().default(false),
    steerMidTurn: z.boolean().default(false),
    compactContext: z.boolean().default(false),
    rollbackOrFork: z.boolean().default(false),
    structuredToolArgs: z.boolean().default(false),
    turnDiff: z.boolean().default(false),
    fileMentions: z.boolean().default(false),
    mediaAttachments: z.boolean().default(false),
    deviceAuth: z.boolean().default(false),
    mcpAndPlugins: z.boolean().default(false),
    subagents: z.boolean().default(false),
    sandboxToggle: z.boolean().default(false),
    dormantPreConfig: z.boolean().default(false),
})
export type ConnectorCapabilityFlags = z.infer<typeof ConnectorCapabilityFlagsSchema>

export const CONNECTOR_CAPABILITY_KEYS = [
    'liveDesktopSync',
    'bidirectionalUserEcho',
    'remoteApproval',
    'interactiveQuestions',
    'steerMidTurn',
    'compactContext',
    'rollbackOrFork',
    'structuredToolArgs',
    'turnDiff',
    'fileMentions',
    'mediaAttachments',
    'deviceAuth',
    'mcpAndPlugins',
    'subagents',
    'sandboxToggle',
    'dormantPreConfig',
] as const satisfies ReadonlyArray<keyof ConnectorCapabilityFlags>

export const AgentConnectorManifestSchema = z.object({
    id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/),
    displayName: z.string().trim().min(1).max(120),
    shortLabel: z.string().trim().min(1).max(24),
    accentTone: z.string().trim().min(1).max(32),
    source: ConnectorSourceSchema,
    supportedTransports: z.array(ConnectorTransportKindSchema).min(1),
    capabilities: ConnectorCapabilityFlagsSchema,
    usageReporting: ConnectorUsageReportingSchema.optional(),
})
export type AgentConnectorManifest = z.infer<typeof AgentConnectorManifestSchema>

export const ConnectorHealthSnapshotSchema = z.object({
    id: z.string().trim().min(1),
    installed: z.boolean(),
    loggedIn: z.boolean(),
    desktopRunning: z.boolean(),
    activeTransport: ConnectorTransportKindSchema.nullable(),
    state: ConnectorHealthStateSchema,
    latencyMs: z.number().nonnegative().optional(),
    reason: z.string().optional(),
    checkedAt: z.number().int().nonnegative(),
})
export type ConnectorHealthSnapshot = z.infer<typeof ConnectorHealthSnapshotSchema>

export const CustomAcpAgentConfigSchema = z.object({
    id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/),
    displayName: z.string().trim().min(1).max(120),
    shortLabel: z.string().trim().min(1).max(24).optional(),
    accentTone: z.string().trim().min(1).max(32).optional(),
    command: z.string().trim().min(1).max(1024),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).optional(),
    capabilitiesOverride: ConnectorCapabilityFlagsSchema.partial().optional(),
    usageReporting: ConnectorUsageReportingSchema.optional(),
})
export type CustomAcpAgentConfig = z.infer<typeof CustomAcpAgentConfigSchema>

export const CustomAcpAgentsFileSchema = z.object({
    version: z.literal(1).default(1),
    agents: z.array(CustomAcpAgentConfigSchema).default([]),
})
export type CustomAcpAgentsFile = z.infer<typeof CustomAcpAgentsFileSchema>

export const ConnectorCatalogEntrySchema = z.object({
    manifest: AgentConnectorManifestSchema,
    health: ConnectorHealthSnapshotSchema.optional(),
    customConfig: CustomAcpAgentConfigSchema.optional(),
})
export type ConnectorCatalogEntry = z.infer<typeof ConnectorCatalogEntrySchema>

export const ConnectorCatalogResponseSchema = z.object({
    connectors: z.array(ConnectorCatalogEntrySchema),
    updatedAt: z.number().int().nonnegative(),
})
export type ConnectorCatalogResponse = z.infer<typeof ConnectorCatalogResponseSchema>

export const DEFAULT_ACP_CAPABILITY_FLAGS: ConnectorCapabilityFlags = {
    liveDesktopSync: false,
    bidirectionalUserEcho: false,
    remoteApproval: true,
    interactiveQuestions: false,
    steerMidTurn: false,
    compactContext: false,
    rollbackOrFork: false,
    structuredToolArgs: true,
    turnDiff: false,
    fileMentions: true,
    mediaAttachments: false,
    deviceAuth: false,
    mcpAndPlugins: false,
    subagents: false,
    sandboxToggle: false,
    dormantPreConfig: true,
}

export const AGY_CDP_CAPABILITY_FLAGS: ConnectorCapabilityFlags = {
    liveDesktopSync: true,
    bidirectionalUserEcho: true,
    remoteApproval: true,
    interactiveQuestions: false,
    steerMidTurn: false,
    compactContext: false,
    rollbackOrFork: false,
    structuredToolArgs: false,
    turnDiff: false,
    fileMentions: true,
    mediaAttachments: false,
    deviceAuth: false,
    mcpAndPlugins: true,
    subagents: false,
    sandboxToggle: false,
    dormantPreConfig: true,
}

export const BUILTIN_CONNECTOR_MANIFESTS: readonly AgentConnectorManifest[] = [
    {
        id: 'agy',
        displayName: 'Antigravity',
        shortLabel: 'AGY',
        accentTone: 'sage',
        source: 'builtin',
        supportedTransports: ['electron-cdp', 'stream-json-cli'],
        usageReporting: 'native',
        capabilities: {
            liveDesktopSync: false,
            bidirectionalUserEcho: false,
            remoteApproval: true,
            interactiveQuestions: false,
            steerMidTurn: false,
            compactContext: false,
            rollbackOrFork: false,
            structuredToolArgs: true,
            turnDiff: false,
            fileMentions: true,
            mediaAttachments: true,
            deviceAuth: false,
            mcpAndPlugins: true,
            subagents: false,
            sandboxToggle: true,
            dormantPreConfig: true,
        },
    },
    {
        id: 'codex',
        displayName: 'Codex',
        shortLabel: 'Codex',
        accentTone: 'indigo',
        source: 'builtin',
        supportedTransports: ['shared-daemon', 'standalone-app-server'],
        usageReporting: 'native',
        capabilities: {
            liveDesktopSync: true,
            bidirectionalUserEcho: true,
            remoteApproval: true,
            interactiveQuestions: true,
            steerMidTurn: true,
            compactContext: true,
            rollbackOrFork: true,
            structuredToolArgs: true,
            turnDiff: true,
            fileMentions: true,
            mediaAttachments: true,
            deviceAuth: true,
            mcpAndPlugins: true,
            subagents: true,
            sandboxToggle: true,
            dormantPreConfig: true,
        },
    },
    {
        id: 'dsh',
        displayName: 'DeepSeek Harness',
        shortLabel: 'DSH',
        accentTone: 'terra',
        source: 'builtin',
        supportedTransports: ['desktop-plugin-bridge', 'acp-stdio'],
        usageReporting: 'live-stream',
        capabilities: {
            liveDesktopSync: true,
            bidirectionalUserEcho: true,
            remoteApproval: true,
            interactiveQuestions: true,
            steerMidTurn: false,
            compactContext: false,
            rollbackOrFork: false,
            structuredToolArgs: true,
            turnDiff: false,
            fileMentions: true,
            mediaAttachments: false,
            deviceAuth: false,
            mcpAndPlugins: true,
            subagents: true,
            sandboxToggle: true,
            dormantPreConfig: true,
        },
    },
] as const

export function isDesktopBridgeTransport(transport: ConnectorTransportKind | null | undefined): boolean {
    return transport === 'desktop-plugin-bridge'
        || transport === 'shared-daemon'
        || transport === 'electron-cdp'
}

export function transportToBridgeChannel(transport: ConnectorTransportKind | null | undefined): ConnectorBridgeChannel {
    return isDesktopBridgeTransport(transport) ? 'desktop-bridge' : 'cli-headless'
}

export function buildCustomAcpManifest(config: CustomAcpAgentConfig): AgentConnectorManifest {
    const shortLabel = config.shortLabel?.trim()
        || config.displayName.trim().slice(0, 12)
        || config.id.toUpperCase()
    return {
        id: config.id,
        displayName: config.displayName,
        shortLabel,
        accentTone: config.accentTone?.trim() || 'slate',
        source: 'acp-custom',
        supportedTransports: ['acp-stdio'],
        usageReporting: config.usageReporting ?? 'unavailable',
        capabilities: {
            ...DEFAULT_ACP_CAPABILITY_FLAGS,
            ...(config.capabilitiesOverride ?? {}),
        },
    }
}

export function mergeConnectorManifests(
    customConfigs: readonly CustomAcpAgentConfig[] = []
): AgentConnectorManifest[] {
    const seen = new Set<string>()
    const merged: AgentConnectorManifest[] = []
    for (const builtin of BUILTIN_CONNECTOR_MANIFESTS) {
        seen.add(builtin.id)
        merged.push(builtin)
    }
    for (const custom of customConfigs) {
        if (seen.has(custom.id)) continue
        seen.add(custom.id)
        merged.push(buildCustomAcpManifest(custom))
    }
    return merged
}

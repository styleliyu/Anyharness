import type {
    AgentConnectorManifest,
    ConnectorBridgeChannel,
    ConnectorCapabilityFlags,
    ConnectorHealthSnapshot,
    ConnectorTransportKind,
} from '@hapi/protocol'

export interface ConnectorSessionRef {
    sessionId: string
    nativeSessionId?: string | null
    cwd: string
    bridgeChannel: ConnectorBridgeChannel
    bridgeTarget?: string
}

export interface ConnectorPromptInput {
    text: string
    localId?: string
    attachments?: Array<{ id: string; filename: string; mimeType: string; path: string }>
    fileMentions?: string[]
}

export interface ConnectorConfigPatch {
    model?: string | null
    effort?: string | null
    permissionMode?: string | null
    executionMode?: string | null
    sandbox?: boolean | null
}

export interface ConnectorApprovalDecision {
    requestId: string
    decision: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    reason?: string
    decidedBy?: 'mobile' | 'desktop'
}

export interface ConnectorUserQuestionAnswer {
    requestId: string
    answers: Record<string, string[]>
}

export interface ConnectorAuthStatus {
    loggedIn: boolean
    accountHint?: string
    method?: 'oauth' | 'api_key' | 'device_code' | 'local_credentials' | 'unknown'
    reason?: string
}

export interface ConnectorDeviceAuthStart {
    verificationUrl: string
    userCode?: string
    expiresAt?: number
}

export interface ConnectorSkillDescriptor {
    id: string
    name: string
    description?: string
    command?: string
}

export interface ConnectorMcpServerDescriptor {
    name: string
    status: 'connected' | 'disconnected' | 'configured' | 'unknown'
    transport?: string
}

export interface ConnectorNativeWorkspace {
    path: string
    name: string
    source: string
}

export interface ConnectorNativeSessionEntry {
    nativeSessionId: string
    cwd: string
    title?: string
    updatedAt: number
    resumable: boolean
}

export interface ConnectorNativeUsageResult {
    status: 'available' | 'unavailable'
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheCreationTokens?: number
    contextWindowTokens?: number | null
    reason?: string
}

/**
 * Dimension 4: Complete realtime event stream covering modern CLI & desktop sync semantics.
 */
export type ConnectorRealtimeEvent =
    | { type: 'user_message'; sessionId: string; localId?: string; text: string; origin: 'mobile' | 'desktop' | 'cli'; timestamp: number }
    | { type: 'assistant_delta'; sessionId: string; channel: 'text' | 'thinking'; delta: string; fullText?: string; mode?: 'delta' | 'replace'; streamId?: string; timestamp: number }
    | { type: 'tool_state'; sessionId: string; toolCallId: string; toolName: string; status: 'running' | 'completed' | 'error'; args?: unknown; inlineDiff?: string; output?: string; timestamp: number }
    | { type: 'approval_request'; sessionId: string; requestId: string; toolName: string; args?: unknown; timestamp: number }
    | { type: 'approval_resolved'; sessionId: string; requestId: string; decision: ConnectorApprovalDecision['decision']; resolvedBy: 'mobile' | 'desktop'; reason?: string; timestamp: number }
    | { type: 'user_question_request'; sessionId: string; requestId: string; questions: unknown; timestamp: number }
    | { type: 'user_question_resolved'; sessionId: string; requestId: string; answers: Record<string, string[]>; timestamp: number }
    | { type: 'plan_update'; sessionId: string; steps: Array<{ id?: string; title: string; status: string }>; timestamp: number }
    | { type: 'diff_updated'; sessionId: string; turnId?: string; diff: string; filesChanged?: number; timestamp: number }
    | { type: 'media_artifact'; sessionId: string; artifactId: string; mimeType: string; path?: string; url?: string; label?: string; timestamp: number }
    | { type: 'subagent_state'; sessionId: string; subagentId: string; role?: string; status: 'running' | 'completed' | 'failed'; summary?: string; timestamp: number }
    | { type: 'session_title_updated'; sessionId: string; title: string; timestamp: number }
    | { type: 'config_applied'; sessionId: string; config: ConnectorConfigPatch; timestamp: number }
    | { type: 'config_rejected'; sessionId: string; config: ConnectorConfigPatch; reason: string; timestamp: number }
    | { type: 'usage_update'; sessionId: string; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; contextWindowTokens?: number; status: 'available' | 'unavailable'; timestamp: number }
    | { type: 'rate_limit_hit'; sessionId: string; code?: string | number; message: string; retryAfterSeconds?: number; windowHint?: string; timestamp: number }
    | { type: 'turn_state'; sessionId: string; state: 'started' | 'completed' | 'aborted' | 'error'; error?: string; timestamp: number }
    | { type: 'transport_state_changed'; sessionId: string; from: ConnectorTransportKind | null; to: ConnectorTransportKind | null; bridgeChannel: ConnectorBridgeChannel; reason?: string; timestamp: number }

export interface TransportProbeResult {
    available: boolean
    desktopRunning?: boolean
    installed?: boolean
    loggedIn?: boolean
    latencyMs?: number
    target?: string
    reason?: string
}

export interface ConnectorTransportSlot {
    kind: ConnectorTransportKind
    /** Lower value = higher preference (e.g. 1 = desktop bridge, 2 = headless CLI fallback). */
    priority: number
    probe: (timeoutMs: number) => Promise<TransportProbeResult>
}

export type ConnectorEventListener = (event: ConnectorRealtimeEvent) => void

/**
 * Complete 5-dimension standard behavior contract for an Agent connector.
 * Dimension 1: Session lifecycle
 * Dimension 2: Conversation & approval control
 * Dimension 3: Auth & ecosystem extensions
 * Dimension 4: Realtime event stream (`subscribe`)
 * Dimension 5: Static read-only extraction
 */
export interface AgentConnector {
    readonly manifest: AgentConnectorManifest
    readonly transports: readonly ConnectorTransportSlot[]

    // Dimension 1: Session lifecycle
    createSession?(options: { cwd: string; scratch?: boolean; initialConfig?: ConnectorConfigPatch }): Promise<ConnectorSessionRef>
    resumeSession?(nativeSessionId: string, options: { cwd: string }): Promise<ConnectorSessionRef>
    archiveSession?(sessionId: string): Promise<void>
    deleteSession?(sessionId: string): Promise<void>
    renameSession?(sessionId: string, title: string): Promise<void>
    compactContext?(sessionId: string): Promise<void>

    // Dimension 2: Conversation & approval control
    sendPrompt?(sessionId: string, input: ConnectorPromptInput): Promise<void>
    steerPrompt?(sessionId: string, input: ConnectorPromptInput): Promise<void>
    abortTurn?(sessionId: string): Promise<void>
    respondApproval?(sessionId: string, decision: ConnectorApprovalDecision): Promise<void>
    respondUserQuestion?(sessionId: string, answer: ConnectorUserQuestionAnswer): Promise<void>
    updateConfig?(sessionId: string, patch: ConnectorConfigPatch): Promise<{ applied: boolean; reason?: string }>

    // Dimension 3: Auth & ecosystem
    checkAuthStatus?(): Promise<ConnectorAuthStatus>
    startDeviceAuth?(): Promise<ConnectorDeviceAuthStart>
    listSkills?(cwd?: string): Promise<ConnectorSkillDescriptor[]>
    listMcpServers?(cwd?: string): Promise<ConnectorMcpServerDescriptor[]>
    getTurnDiff?(sessionId: string, turnId?: string): Promise<string | null>
    readFile?(cwd: string, relativePath: string): Promise<string | null>

    // Dimension 4: Realtime event stream
    subscribe?(listener: ConnectorEventListener): () => void

    // Dimension 5: Static read-only extraction
    getCapabilities(): ConnectorCapabilityFlags
    discoverWorkspaces?(): Promise<ConnectorNativeWorkspace[]>
    listNativeSessions?(cwd?: string): Promise<ConnectorNativeSessionEntry[]>
    readNativeTranscript?(nativeSessionId: string): Promise<unknown[]>
    readNativeUsage?(): Promise<ConnectorNativeUsageResult>
}

export interface ConnectorDiagnosticEntry {
    id: string
    displayName: string
    source: AgentConnectorManifest['source']
    health: ConnectorHealthSnapshot
    transportStack: ConnectorTransportKind[]
    selectedBridgeChannel: ConnectorBridgeChannel
    bridgeTarget?: string
}

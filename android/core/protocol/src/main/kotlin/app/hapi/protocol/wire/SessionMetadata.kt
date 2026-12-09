package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/**
 * Typed subset of the session `metadata` blob (`MetadataSchema`,
 * `shared/src/schemas.ts`). Only the fields a native client renders or branches
 * on are modeled; [HapiJson]'s `ignoreUnknownKeys` drops the rest on decode.
 *
 * `path` and `host` are required, matching zod: the hub always writes them.
 */
@Serializable
data class SessionMetadata(
    val path: String,
    val host: String,
    val name: String? = null,
    val os: String? = null,
    val summary: MetadataSummary? = null,
    val machineId: String? = null,
    /** Agent flavor id (`agy`, `codex`, `dsh`) — resolve via `catalog.AgentFlavor`. */
    val flavor: String? = null,
    /** `'local' | 'remote' | 'pty'`. */
    val startingMode: String? = null,
    val lifecycleState: String? = null,
    val worktree: WorktreeMetadata? = null,
    val capabilities: SessionCapabilities? = null,
    /** Loopback MCP URL when the session's CLI happy server is running. */
    val hapiMcpUrl: String? = null,
    val slashCommands: List<String>? = null,
    val tools: List<String>? = null,
    // Per-flavor agent session ids (`MetadataSchema`) — the resume handle for
    // each active CLI. Needed by the `SessionSummary.agentSessionId` projection.
    val codexSessionId: String? = null,
    val agySessionId: String? = null,
    val dshSessionId: String? = null,
    val dshSelectedModel: String? = null,
    val dshSelectedEffort: String? = null,
    val dshEffortOptions: List<DshEffortOption>? = null,
    val agyExecutionMode: String? = null,
    val agySandbox: Boolean? = null,
    val agySelectedModel: String? = null,
    val agyDesktopPermissionLabel: String? = null,
    val runtimeConfiguration: RuntimeConfigurationStatus? = null,
    val harnessTask: HarnessTaskIdentity? = null,
    val sessionOrigin: String? = null,
    val workspaceKind: String? = null,
    val bridgeChannel: String? = null,
    val bridgeTarget: String? = null,
)

@Serializable
data class DshEffortOption(val value: String, val name: String? = null)
@Serializable
data class RuntimeConfigurationStatus(val status: String, val observedAt: Long, val error: String? = null)
@Serializable
data class HarnessTaskIdentity(val taskId: String, val memberId: String, val runtimeId: String, val configSnapshotId: String, val ready: Boolean, val role: String? = null)

/** `metadata.summary` on the detail session (`{text, updatedAt}`). */
@Serializable
data class MetadataSummary(
    val text: String,
    val updatedAt: Long,
)

/** `WorktreeMetadataSchema`. */
@Serializable
data class WorktreeMetadata(
    val basePath: String,
    val branch: String,
    val name: String,
    val worktreePath: String? = null,
    val createdAt: Long? = null,
)

/** `SessionCapabilitiesSchema`. */
@Serializable
data class SessionCapabilities(
    val concurrentClients: Boolean? = null,
    val terminal: Boolean? = null,
    val conversationHistory: ConversationHistoryCapabilities? = null,
    val queueControl: Boolean? = null,
)

/** `ConversationHistoryCapabilitiesSchema`. */
@Serializable
data class ConversationHistoryCapabilities(
    val forkCurrent: Boolean? = null,
    val forkAtMessage: Boolean? = null,
    val rewindToMessage: Boolean? = null,
)

package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/**
 * Shared 4-client connector contract (`shared/src/connectorContract.ts`, v0.12.0).
 * Drives dynamic multi-select filter chips, usage unreported hints, and desktop
 * live-sync badges without hardcoding vendor lists in UI code (RL-7).
 */
@Serializable
data class ConnectorCapabilityFlags(
    val liveDesktopSync: Boolean = false,
    val bidirectionalUserEcho: Boolean = false,
    val remoteApproval: Boolean = false,
    val interactiveQuestions: Boolean = false,
    val steerMidTurn: Boolean = false,
    val compactContext: Boolean = false,
    val rollbackOrFork: Boolean = false,
    val structuredToolArgs: Boolean = false,
    val turnDiff: Boolean = false,
    val fileMentions: Boolean = false,
    val mediaAttachments: Boolean = false,
    val deviceAuth: Boolean = false,
    val mcpAndPlugins: Boolean = false,
    val subagents: Boolean = false,
    val sandboxToggle: Boolean = false,
    val dormantPreConfig: Boolean = false,
)

@Serializable
data class AgentConnectorManifest(
    val id: String,
    val displayName: String,
    val shortLabel: String,
    val accentTone: String = "slate",
    val source: String = "builtin",
    val supportedTransports: List<String> = emptyList(),
    val capabilities: ConnectorCapabilityFlags = ConnectorCapabilityFlags(),
    val usageReporting: String? = null,
)

@Serializable
data class ConnectorHealthSnapshot(
    val id: String,
    val installed: Boolean = false,
    val loggedIn: Boolean = false,
    val desktopRunning: Boolean = false,
    val activeTransport: String? = null,
    val state: String = "unavailable",
    val latencyMs: Long? = null,
    val reason: String? = null,
    val checkedAt: Long = 0L,
)

@Serializable
data class CustomAcpAgentConfig(
    val id: String,
    val displayName: String,
    val shortLabel: String? = null,
    val accentTone: String? = null,
    val command: String,
    val args: List<String> = emptyList(),
    val env: Map<String, String>? = null,
    val capabilitiesOverride: Map<String, Boolean>? = null,
    val usageReporting: String? = null,
)

@Serializable
data class ConnectorCatalogEntry(
    val manifest: AgentConnectorManifest,
    val health: ConnectorHealthSnapshot? = null,
    val customConfig: CustomAcpAgentConfig? = null,
)

@Serializable
data class ConnectorCatalogResponse(
    val connectors: List<ConnectorCatalogEntry> = emptyList(),
    val updatedAt: Long = 0L,
)

object BuiltinConnectors {
    val manifests: List<AgentConnectorManifest> = listOf(
        AgentConnectorManifest(
            id = "agy",
            displayName = "Antigravity",
            shortLabel = "AGY",
            accentTone = "sage",
            source = "builtin",
            supportedTransports = listOf("electron-cdp", "stream-json-cli"),
            usageReporting = "native",
            capabilities = ConnectorCapabilityFlags(
                remoteApproval = true,
                structuredToolArgs = true,
                fileMentions = true,
                mediaAttachments = true,
                mcpAndPlugins = true,
                sandboxToggle = true,
                dormantPreConfig = true,
            ),
        ),
        AgentConnectorManifest(
            id = "codex",
            displayName = "Codex",
            shortLabel = "Codex",
            accentTone = "indigo",
            source = "builtin",
            supportedTransports = listOf("shared-daemon", "standalone-app-server"),
            usageReporting = "native",
            capabilities = ConnectorCapabilityFlags(
                liveDesktopSync = true,
                bidirectionalUserEcho = true,
                remoteApproval = true,
                interactiveQuestions = true,
                steerMidTurn = true,
                compactContext = true,
                rollbackOrFork = true,
                structuredToolArgs = true,
                turnDiff = true,
                fileMentions = true,
                mediaAttachments = true,
                deviceAuth = true,
                mcpAndPlugins = true,
                subagents = true,
                sandboxToggle = true,
                dormantPreConfig = true,
            ),
        ),
        AgentConnectorManifest(
            id = "dsh",
            displayName = "DeepSeek Harness",
            shortLabel = "DSH",
            accentTone = "terra",
            source = "builtin",
            supportedTransports = listOf("desktop-plugin-bridge", "acp-stdio"),
            usageReporting = "live-stream",
            capabilities = ConnectorCapabilityFlags(
                liveDesktopSync = true,
                bidirectionalUserEcho = true,
                remoteApproval = true,
                interactiveQuestions = true,
                structuredToolArgs = true,
                fileMentions = true,
                mcpAndPlugins = true,
                subagents = true,
                sandboxToggle = true,
                dormantPreConfig = true,
            ),
        ),
    )

    /**
     * Build dynamic filter chip pairs (`(idOrNull, shortLabel)`) starting with `(null, "全部")`,
     * merging Hub-reported manifests with any extra flavors observed in active sessions.
     */
    fun buildFilterChips(
        manifests: List<AgentConnectorManifest>,
        observedFlavors: Collection<String> = emptyList(),
    ): List<Pair<String?, String>> {
        val ordered = LinkedHashMap<String, String>()
        val source = manifests.ifEmpty { this.manifests }
        for (manifest in source) {
            val id = manifest.id.trim().lowercase()
            if (id.isNotEmpty()) {
                ordered[id] = manifest.shortLabel.ifBlank { manifest.displayName }
            }
        }
        for (raw in observedFlavors) {
            val id = raw.trim().lowercase()
            if (id.isNotEmpty() && id != "unknown" && !ordered.containsKey(id)) {
                ordered[id] = id.uppercase()
            }
        }
        return buildList {
            add(null to "全部")
            ordered.forEach { (id, label) -> add(id to label) }
        }
    }
}

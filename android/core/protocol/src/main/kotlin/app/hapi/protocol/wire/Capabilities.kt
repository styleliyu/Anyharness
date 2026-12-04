package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/** Single model entry returned by `GET /api/sessions/:id/capabilities`. */
@Serializable
data class CapabilityModelOption(
    val id: String,
    val label: String,
    val group: String? = null,
    val isDefault: Boolean = false,
    val effortLevels: List<String>? = null,
)

/** Execution / collaboration mode (e.g., AGY `accept-edits`/`auto`/`plan`, Codex `default`/`plan`). */
@Serializable
data class CapabilityExecutionModeOption(
    val id: String,
    val label: String,
)

/** Calibrated permission mode option for the session's flavor. */
@Serializable
data class CapabilityPermissionModeOption(
    val mode: String,
    val label: String,
    val tone: String = "neutral",
)

@Serializable
data class CapabilityMcpServer(
    val name: String,
    val type: String? = null,
    val status: String,
)

@Serializable
data class CapabilityPlugin(
    val name: String,
    val status: String,
    val version: String? = null,
    val source: String? = null,
    val components: String? = null,
)

@Serializable
data class CapabilityAuthStatus(
    val ok: Boolean,
    val provider: String,
    val hint: String? = null,
    val supportsDeviceAuth: Boolean = false,
)

@Serializable
data class CapabilityExtensions(
    val mcpServers: List<CapabilityMcpServer> = emptyList(),
    val plugins: List<CapabilityPlugin> = emptyList(),
    val skillsCount: Int? = null,
    val authStatus: CapabilityAuthStatus? = null,
)

/** Unified single-source capability catalog for a session (`v0.8.0` Stage 0). */
@Serializable
data class SessionCapabilitiesCatalog(
    val flavor: String,
    val models: List<CapabilityModelOption> = emptyList(),
    val effortLevels: List<String> = emptyList(),
    val executionModes: List<CapabilityExecutionModeOption> = emptyList(),
    val permissionModes: List<CapabilityPermissionModeOption> = emptyList(),
    val sandboxSupported: Boolean = false,
    val supportsSteer: Boolean = false,
    val supportsFileMentions: Boolean = true,
    val extensions: CapabilityExtensions? = null,
    val currentModel: String? = null,
    val currentEffort: String? = null,
    val currentExecutionMode: String? = null,
    val sandboxEnabled: Boolean = false,
    val fetchedAt: Long? = null,
)

@Serializable
data class SessionCapabilitiesResponse(
    val success: Boolean,
    val capabilities: SessionCapabilitiesCatalog? = null,
    val error: String? = null,
)

@Serializable
data class CodexDeviceAuthResponse(
    val success: Boolean,
    val verificationUrl: String? = null,
    val userCode: String? = null,
    val message: String? = null,
    val error: String? = null,
)

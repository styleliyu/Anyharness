package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

@Serializable
data class QueueControl(
    val revision: Long,
    val policy: String,
    val phase: String,
    val runtimeId: String,
    val turnId: String? = null,
    val operationId: String? = null,
    val action: String? = null,
) {
    val settled: Boolean get() = phase == "synced"
}

@Serializable
data class QueueControlRequest(
    val action: String,
    val operationId: String,
    val expectedRevision: Long,
    val expectedRuntimeId: String,
    val expectedTurnId: String? = null,
)

@Serializable
data class QueueControlResponse(val queueControl: QueueControl)

@Serializable
data class DshModelsResponse(
    val success: Boolean,
    val availableModels: List<DshModel>? = null,
    val currentModelId: String? = null,
    val error: String? = null,
    val currentEffort: String? = null,
    val effortOptions: List<DshEffortOption>? = null,
)

@Serializable
data class DshModel(val modelId: String, val name: String? = null)

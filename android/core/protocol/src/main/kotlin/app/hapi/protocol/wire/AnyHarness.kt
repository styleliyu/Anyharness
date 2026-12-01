package app.hapi.protocol.wire

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class HarnessProject(
    val projectId: String,
    val machineId: String,
    val path: String,
    val displayName: String,
    val visibility: String,
    val revision: Long,
    val createdAt: Long,
    val updatedAt: Long,
)

@Serializable
data class HarnessProjectsResponse(val items: List<HarnessProject>, val nextCursor: String? = null)

@Serializable
data class HarnessProjectImportEntry(val clientEntryId: String, val path: String, val displayName: String? = null)

@Serializable
data class HarnessProjectImportRequest(val operationId: String, val machineId: String, val entries: List<HarnessProjectImportEntry>)

@Serializable
data class HarnessProjectImportResult(val clientEntryId: String, val status: String, val project: HarnessProject? = null, val error: String? = null)

@Serializable
data class HarnessProjectImportResponse(val items: List<HarnessProjectImportResult> = emptyList(), val operation: HarnessOperation)

@Serializable
data class HarnessOperation(
    val operationId: String,
    val kind: String,
    val state: String,
    val revision: Long,
    val result: JsonElement? = null,
    val error: String? = null,
)

@Serializable
data class HarnessMember(
    val memberId: String,
    val taskId: String,
    val parentMemberId: String? = null,
    val role: String,
    val sessionId: String? = null,
    val runtimeId: String? = null,
    val bindingRevision: Long,
    val revision: Long,
    val executionId: String? = null,
    val executionState: String? = null,
    val outcome: String? = null,
    val result: String? = null,
)

@Serializable
data class HarnessTask(
    val taskId: String,
    val projectId: String,
    val mainMemberId: String,
    val title: String,
    val archived: Boolean,
    val pinned: Boolean,
    val revision: Long,
    val createdAt: Long,
    val updatedAt: Long,
    val members: List<HarnessMember> = emptyList(),
    val sessionId: String? = null,
    val session: Session? = null,
    val control: HarnessTaskControl? = null,
    val restoreOperationId: String? = null,
    val status: HarnessTaskStatus? = null,
)

@Serializable
data class HarnessTaskRequest(val sessionId: String, val memberId: String, val role: String,
    val requestId: String, val kind: String)

@Serializable
data class HarnessTaskStatus(val phase: String, val access: String, val collaborative: Boolean,
    val running: Boolean, val requests: List<HarnessTaskRequest>, val observedAt: Long, val startedAt: Long? = null)

@Serializable
data class HarnessTaskResponse(val task: HarnessTask)

@Serializable
data class HarnessHistorySource(val source: String, val status: String, val error: String? = null)

@Serializable
data class HarnessTasksResponse(val items: List<HarnessTask>, val sources: List<HarnessHistorySource> = emptyList(), val nextCursor: String? = null)

@Serializable
data class HarnessModelChoice(val connectionId: String, val providerId: String, val modelId: String)
@Serializable
data class HarnessCatalogModel(val modelId: String, val providerId: String, val name: String,
    val reasoning: Boolean, val inputKinds: List<String>, val thinkingLevels: List<String>? = null)
@Serializable
data class HarnessConnection(val connectionId: String, val machineId: String, val providerId: String,
    val displayName: String, val credentialStatus: String, val catalogStatus: String, val models: List<HarnessCatalogModel> = emptyList())
@Serializable
data class HarnessConnectionsResponse(val items: List<HarnessConnection>, val canManage: Boolean = false)
@Serializable
data class HarnessConfigurationResponse(val revision: Long, val overrides: kotlinx.serialization.json.JsonObject)
@Serializable
data class HarnessResolvedMain(val model: HarnessModelChoice, val thinking: JsonElement? = null, val roleDefinitionId: String? = null)
@Serializable
data class HarnessResolvedSnapshot(val configSnapshotId: String, val runtimeDefinitionId: String, val main: HarnessResolvedMain,
    val worker: HarnessResolvedMain? = null)
@Serializable
data class HarnessResolveResponse(val snapshot: HarnessResolvedSnapshot)
@Serializable
data class HarnessConfigurationPreview(val main: HarnessResolvedMain, val worker: HarnessResolvedMain,
    val modelSource: String? = null, val blocked: String? = null)
@Serializable
data class HarnessTaskCreateRequest(val operationId: String, val expectedProjectRevision: Long,
    val runtimeDefinitionId: String, val configSnapshotId: String, val initialLocalId: String)
@Serializable
data class HarnessCreatedTarget(val task: HarnessTask, val member: HarnessMember? = null,
    val sessionId: String, val runtimeId: String)
@Serializable
data class HarnessTaskCreateResponse(val operation: HarnessOperation)
@Serializable
data class HarnessOperationResponse(val operation: HarnessOperation)

@Serializable
data class HarnessTaskControl(val revision: Long, val policy: String, val phase: String,
    val operationId: String? = null, val executionId: String? = null)
@Serializable
data class HarnessTaskControlRequest(val operationId: String, val action: String, val expectedRevision: Long,
    val expectedRuntimeId: String, val expectedExecutionId: String? = null, val bindingRevision: Long, val expectedMainTurnId: String? = null)
@Serializable
data class HarnessTaskControlRead(val control: HarnessTaskControl, val mainMember: HarnessMember? = null,
    val request: HarnessTaskControlRequest? = null)
@Serializable
data class HarnessTaskControlResponse(val operation: HarnessOperation, val control: HarnessTaskControl)
@Serializable
data class SavedTaskControl(val taskId: String, val request: HarnessTaskControlRequest)

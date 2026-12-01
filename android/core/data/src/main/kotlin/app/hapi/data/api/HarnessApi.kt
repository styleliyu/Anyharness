package app.hapi.data.api

import app.hapi.protocol.wire.HarnessProjectImportRequest
import app.hapi.protocol.wire.HarnessProjectImportResponse
import app.hapi.protocol.wire.HarnessProjectsResponse
import app.hapi.protocol.wire.HarnessTasksResponse
import kotlinx.serialization.json.JsonObject

interface HarnessApi {
    suspend fun getRoleDefinitions(machineId: String): JsonObject
    suspend fun refreshPiCatalog(sessionId: String): JsonObject
    suspend fun cancelHarnessRestore(taskId: String, operationId: String): app.hapi.protocol.wire.HarnessOperationResponse
    suspend fun getTaskWorkerConfiguration(taskId: String): JsonObject
    suspend fun setTaskWorkerConfiguration(taskId: String, body: JsonObject): app.hapi.protocol.wire.HarnessOperationResponse
    suspend fun confirmPiConfiguration(sessionId: String, body: JsonObject): app.hapi.protocol.wire.HarnessOperationResponse
    suspend fun restoreHarnessTask(taskId: String, operationId: String, revision: Long): app.hapi.protocol.wire.HarnessOperationResponse
    suspend fun getHarnessTaskControl(taskId: String): app.hapi.protocol.wire.HarnessTaskControlRead
    suspend fun controlHarnessTask(taskId: String, request: app.hapi.protocol.wire.HarnessTaskControlRequest): app.hapi.protocol.wire.HarnessTaskControlResponse
    suspend fun getHarnessConnections(machineId: String): app.hapi.protocol.wire.HarnessConnectionsResponse
    suspend fun getHarnessConfiguration(scope: String, id: String): app.hapi.protocol.wire.HarnessConfigurationResponse
    suspend fun patchHarnessConfiguration(scope: String, id: String, body: JsonObject): app.hapi.protocol.wire.HarnessOperationResponse
    suspend fun resolveHarnessConfiguration(body: JsonObject): app.hapi.protocol.wire.HarnessResolveResponse
    suspend fun previewHarnessConfiguration(body: JsonObject): app.hapi.protocol.wire.HarnessConfigurationPreview
    suspend fun createHarnessTask(projectId: String, body: app.hapi.protocol.wire.HarnessTaskCreateRequest): app.hapi.protocol.wire.HarnessTaskCreateResponse
    suspend fun getHarnessOperation(operationId: String): app.hapi.protocol.wire.HarnessOperationResponse
    suspend fun sendHarnessMessage(taskId: String, body: JsonObject)
    suspend fun getProjects(cursor: String? = null): HarnessProjectsResponse
    suspend fun importProjects(request: HarnessProjectImportRequest): HarnessProjectImportResponse
    suspend fun getProjectTasks(projectId: String, archived: Boolean = false, includeHistory: Boolean = true): HarnessTasksResponse
    suspend fun getHarnessTask(taskId: String): app.hapi.protocol.wire.HarnessTaskResponse
    suspend fun findHarnessTask(sessionId: String): app.hapi.protocol.wire.HarnessTaskResponse
    suspend fun patchProject(projectId: String, expectedRevision: Long, changes: JsonObject)
    suspend fun patchTask(taskId: String, expectedRevision: Long, changes: JsonObject)
}

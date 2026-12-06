package app.hapi.data.api

import app.hapi.protocol.wire.HarnessProjectImportRequest
import app.hapi.protocol.wire.HarnessProjectImportResponse
import app.hapi.protocol.wire.HarnessProjectsResponse
import kotlinx.serialization.json.JsonObject

interface HarnessApi {
    suspend fun getProjects(cursor: String? = null): HarnessProjectsResponse
    suspend fun importProjects(request: HarnessProjectImportRequest): HarnessProjectImportResponse
    suspend fun patchProject(projectId: String, expectedRevision: Long, changes: JsonObject)
}

package app.hapi.data.api

import app.hapi.protocol.wire.DshModelsResponse
import app.hapi.protocol.wire.QueueControlRequest
import app.hapi.protocol.wire.QueueControlResponse

/** Optional session capabilities, independent from basic chat transports. */
interface AgentControlApi {
    suspend fun controlQueue(sessionId: String, request: QueueControlRequest): QueueControlResponse
    suspend fun getDshModels(sessionId: String): DshModelsResponse
}

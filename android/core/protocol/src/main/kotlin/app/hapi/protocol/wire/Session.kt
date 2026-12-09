package app.hapi.protocol.wire

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/**
 * Full session row (`SessionSchema`, `shared/src/schemas.ts`). Sent by
 * `GET /api/sessions/:id` and as the "full session" variant of the
 * `session-updated` SSE event.
 */
@Serializable
data class Session(
    val hasConversationContent: Boolean = false,
    val id: String,
    val namespace: String,
    val seq: Long,
    val createdAt: Long,
    val updatedAt: Long,
    val lastUserMessageAt: Long? = null,
    val pinned: Boolean? = null,
    val globalPinned: Boolean? = null,
    val active: Boolean,
    val activeAt: Long = 0,
    val metadata: SessionMetadata? = null,
    val metadataVersion: Long,
    val agentState: AgentState? = null,
    val agentStateVersion: Long,
    val thinking: Boolean,
    val thinkingAt: Long,
    val activeTurnStartedAt: Long? = null,
    val backgroundTaskCount: Int? = null,
    val todos: List<TodoItem>? = null,
    val teamState: JsonElement? = null,
    val todosUpdatedAt: Long? = null,
    val teamStateUpdatedAt: Long? = null,
    val model: String? = null,
    val modelReasoningEffort: String? = null,
    val effort: String? = null,
    val serviceTier: String? = null,
    val permissionMode: String? = null,
    val collaborationMode: String? = null,
    val contentRevision: Long? = null,
    val readState: SessionReadState? = null,
    val queueControl: QueueControl? = null,
)

/**
 * One TodoWrite item (`TodoItemSchema`). zod defaults `priority` to
 * `'medium'` and `id` to `''`; replicated as Kotlin defaults.
 */
@Serializable
data class TodoItem(
    val content: String,
    /** `'pending' | 'in_progress' | 'completed'`. */
    val status: String,
    val priority: String = "medium",
    val id: String = "",
    val activeForm: String? = null,
)

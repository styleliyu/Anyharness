package app.hapi.protocol.wire

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/**
 * Atomic `{version, value}` pair used by structured `session-updated` patches
 * for `metadata` / `agentState` / `todos` / `teamState`.
 */
data class VersionedValue<T>(
    val version: Long,
    val value: T?,
)

/**
 * Decoded `SessionPatch` (`SessionPatchSchema`, `shared/src/schemas.ts`
 * — strict). Build via [SessionPatches.parse].
 */
data class SessionPatch(
    val active: Boolean? = null,
    val thinking: Boolean? = null,
    val activeTurnStartedAt: OptionalField<Long?> = OptionalField.Absent,
    val activeAt: Long? = null,
    val updatedAt: Long? = null,
    val lastUserMessageAt: Long? = null,
    val metadata: VersionedValue<SessionMetadata>? = null,
    val agentState: VersionedValue<AgentState>? = null,
    val todos: VersionedValue<List<TodoItem>>? = null,
    val teamState: VersionedValue<JsonElement>? = null,
    val model: OptionalField<String?> = OptionalField.Absent,
    val modelReasoningEffort: OptionalField<String?> = OptionalField.Absent,
    val effort: OptionalField<String?> = OptionalField.Absent,
    val serviceTier: OptionalField<String?> = OptionalField.Absent,
    val permissionMode: String? = null,
    val collaborationMode: String? = null,
    val backgroundTaskCount: Int? = null,
    val contentRevision: Long? = null,
    val readState: SessionReadState? = null,
)

object SessionPatches {
    private val KNOWN_KEYS = setOf(
        "contentRevision", "readState",
        "active", "thinking", "activeTurnStartedAt", "activeAt", "updatedAt", "lastUserMessageAt",
        "metadata", "agentState", "todos", "teamState",
        "model", "modelReasoningEffort", "effort", "serviceTier",
        "permissionMode", "collaborationMode",
        "backgroundTaskCount",
        // Legacy / web-only keys: accepted and ignored so patches don't trigger a full refetch.
        "scratchlistUpdatedAt",
        "backgroundTasks",
    )

    fun parse(element: JsonElement?): SessionPatch? {
        val obj = element as? JsonObject ?: return null
        if (obj.isEmpty() || obj.keys.any { it !in KNOWN_KEYS }) return null
        return try {
            SessionPatch(
                contentRevision = obj["contentRevision"]?.let { it.longOrNull?.takeIf { n -> n >= 0 } ?: return null },
                readState = obj["readState"]?.let { HapiJson.decodeFromJsonElement(SessionReadState.serializer(), it) },
                active = obj["active"]?.let { it.boolOrNull ?: return null },
                thinking = obj["thinking"]?.let { it.boolOrNull ?: return null },
                activeTurnStartedAt = optionalNullableLong(obj, "activeTurnStartedAt") ?: return null,
                activeAt = obj["activeAt"]?.let { it.longOrNull ?: return null },
                updatedAt = obj["updatedAt"]?.let { it.longOrNull ?: return null },
                lastUserMessageAt = obj["lastUserMessageAt"]?.let { it.longOrNull ?: return null },
                metadata = obj["metadata"]?.let { wrapper ->
                    versioned(wrapper) { value ->
                        if (value is JsonNull) null
                        else HapiJson.decodeFromJsonElement(SessionMetadata.serializer(), value)
                    } ?: return null
                },
                agentState = obj["agentState"]?.let { wrapper ->
                    versioned(wrapper) { value ->
                        if (value is JsonNull) null
                        else HapiJson.decodeFromJsonElement(AgentState.serializer(), value)
                    } ?: return null
                },
                todos = obj["todos"]?.let { wrapper ->
                    versioned(wrapper) { value ->
                        if (value !is JsonArray) throw IllegalArgumentException("todos.value must be an array")
                        value.map { HapiJson.decodeFromJsonElement(TodoItem.serializer(), it) }
                    } ?: return null
                },
                teamState = obj["teamState"]?.let { wrapper ->
                    versioned(wrapper) { value ->
                        when {
                            value is JsonNull -> null
                            value is JsonObject && value["teamName"].stringOrNull != null -> value
                            else -> throw IllegalArgumentException("teamState.value must be null or a team object")
                        }
                    } ?: return null
                },
                model = optionalNullableString(obj, "model") ?: return null,
                modelReasoningEffort = optionalNullableString(obj, "modelReasoningEffort") ?: return null,
                effort = optionalNullableString(obj, "effort") ?: return null,
                serviceTier = optionalNullableString(obj, "serviceTier") ?: return null,
                permissionMode = obj["permissionMode"]?.let { it.stringOrNull ?: return null },
                collaborationMode = obj["collaborationMode"]?.let { it.stringOrNull ?: return null },
                backgroundTaskCount = obj["backgroundTaskCount"]?.let { it.intOrNull ?: return null },
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun <T> versioned(wrapper: JsonElement, decodeValue: (JsonElement) -> T?): VersionedValue<T>? {
        val obj = wrapper as? JsonObject ?: return null
        val version = obj["version"].longOrNull ?: return null
        if (!obj.containsKey("value")) return null
        return try {
            VersionedValue(version, decodeValue(obj.getValue("value")))
        } catch (_: Exception) {
            null
        }
    }

    private fun optionalNullableLong(obj: JsonObject, key: String): OptionalField<Long?>? {
        val raw = obj[key] ?: return OptionalField.Absent
        if (raw is JsonNull) return OptionalField.Present(null)
        return raw.longOrNull?.let { OptionalField.Present(it) }
    }

    private fun optionalNullableString(obj: JsonObject, key: String): OptionalField<String?>? {
        val raw = obj[key] ?: return OptionalField.Absent
        if (raw is JsonNull) return OptionalField.Present(null)
        return raw.stringOrNull?.let { OptionalField.Present(it) }
    }
}

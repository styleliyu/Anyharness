package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.ChatToolCall
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** A spawn request describes intent. Neither the parent settings nor the tool result confirms the child's runtime. */
internal data class AgentLaunchRequest(
    val model: String?,
    val effort: String?,
    val serviceTier: String?,
    val context: String?,
)

private val efforts = setOf("none", "minimal", "low", "medium", "high", "xhigh", "max", "persistent")
private val serviceTiers = setOf("auto", "default", "standard", "fast", "priority", "flex", "scale", "batch")

private fun JsonElement?.literal(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.option(snake: String, camel: String, values: Set<String>): String? {
    val raw = this[snake] ?: this[camel] ?: return null
    if (raw == JsonNull) return null
    if (containsKey(snake) && containsKey(camel) && this[camel] != raw) return "未识别"
    return raw.literal()?.takeIf { it.length <= 24 && it.lowercase() in values } ?: "未识别"
}

internal fun agentLaunchRequest(tool: ChatToolCall): AgentLaunchRequest? {
    val input = tool.input as? JsonObject ?: return null
    when (tool.name) {
        "spawn_agent" -> Unit
        "CodexAgent" -> {
            if (input["type"].literal() != "collabAgentToolCall") return null
            when (input["tool"].literal()) {
                "spawnAgent", "spawn_agent", "spawn" -> Unit
                else -> return null
            }
        }
        else -> return null
    }
    val rawModel = input["model"]
    val model = when (rawModel) {
        null, JsonNull -> null
        else -> reportedModel(rawModel.literal()?.takeIf { it.length <= 96 && !it.trimStart().startsWith('[') }) ?: "未识别"
    }
    val fork = (input["fork_context"] ?: input["forkContext"]) as? JsonPrimitive
    val context = when {
        fork == null || fork == JsonNull -> null
        !fork.isString && fork.booleanOrNull == true -> "继承"
        !fork.isString && fork.booleanOrNull == false -> "不继承"
        fork.literal() == "all" -> "全部继承"
        fork.literal() == "none" -> "不继承"
        else -> "未识别"
    }
    return AgentLaunchRequest(
        model = model,
        effort = input.option("reasoning_effort", "reasoningEffort", efforts),
        serviceTier = input.option("service_tier", "serviceTier", serviceTiers),
        context = context,
    )
}

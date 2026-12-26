package app.hapi.protocol.chat

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private val agentIdPattern = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
private val resultIdKey = Regex("""[,{]\s*"(agentId|agent_id)"\s*:""")
private val escapedResultKey = Regex("""[,{]\s*"[^"\\]*\\""")
private val receiverFields = listOf("receiverThreadIds", "receiver_thread_ids", "targets")
private val stateFields = listOf("agentsStates", "agents_states")

private fun JsonElement?.agentIdLiteral(): String? =
    (this as? JsonPrimitive)?.takeIf { it.isString }?.content
        ?.takeIf { it.length in 1..128 && agentIdPattern.matches(it) }

fun JsonObject.confirmedAgentId(): String? {
    val id = (get("agentId") ?: get("agent_id")).agentIdLiteral() ?: return null
    if (containsKey("agent_id") && get("agent_id").agentIdLiteral() != id) return null
    return id
}

fun JsonObject.matchesSingleAgentTarget(id: String): Boolean {
    for (field in receiverFields) {
        if (!containsKey(field)) continue
        val targets = get(field) as? JsonArray ?: return false
        if (targets.singleOrNull().agentIdLiteral() != id) return false
    }
    for (field in stateFields) {
        if (!containsKey(field)) continue
        val states = get(field) as? JsonObject ?: return false
        if (states.isNotEmpty() && (states.size != 1 || !states.containsKey(id))) return false
    }
    return true
}

// V1 returns an object. V2 returns JSON text, which may instead be a large tool transcript.
private fun JsonElement?.spawnOutput(): JsonObject? {
    if (this is JsonObject) return this
    if (this !is JsonPrimitive || !isString || content.length > 4096) return null
    val json = content.trim()
    if (!json.startsWith('{') || !json.endsWith('}')) return null
    if (json.count { it == '{' || it == '[' } > 32) return null
    // JSON object decoding silently keeps the last duplicate. Require unambiguous literal keys.
    if (escapedResultKey.containsMatchIn(json)) return null
    val seen = mutableSetOf<String>()
    for (match in resultIdKey.findAll(json)) {
        if (!seen.add(match.groupValues[1])) return null
    }
    if (seen.isEmpty()) return null
    return try {
        Json.parseToJsonElement(json) as? JsonObject
    } catch (_: IllegalArgumentException) {
        null
    }
}

fun ChatToolCall.confirmedSpawnAgentId(): String? {
    if (name != "spawn_agent" || state != ToolState.COMPLETED) return null
    val output = result.spawnOutput() ?: return null
    if (output.containsKey("error") && output["error"] != JsonNull) return null
    if (output.containsKey("status") && output["status"] != JsonPrimitive("completed")) return null
    return output.confirmedAgentId()?.takeIf { output.matchesSingleAgentTarget(it) }
}

/** Scoped to one reduction. Never infer a launch from a permission, a result alone or a child timeline. */
internal class SpawnedAgents {
    private val calls = linkedMapOf<String, String?>()
    private val owners = linkedMapOf<String, String?>()

    fun onUse(id: String, name: String, firstUse: Boolean) {
        if (!firstUse) {
            invalidate(id)
            return
        }
        if (name != "spawn_agent" || id.length !in 1..512 || id.isBlank()) return
        if (calls.size == LIMIT) invalidate(calls.keys.first())
        calls[id] = null
    }

    fun onResult(tool: ChatToolCall) {
        if (tool.id !in calls) return
        val agentId = tool.confirmedSpawnAgentId()
        val previous = calls[tool.id]
        if (agentId == null || (previous != null && previous != agentId)) {
            invalidate(tool.id)
            return
        }
        if (previous == agentId) return
        calls[tool.id] = agentId
        // Two different launch calls claiming the same child cannot prove who started it.
        if (agentId in owners) {
            owners[agentId] = null
        } else {
            if (owners.size == LIMIT) owners.remove(owners.keys.first())
            owners[agentId] = tool.id
        }
    }

    private fun invalidate(call: String) {
        val agent = calls.remove(call) ?: return
        if (owners[agent] == call) owners.remove(agent)
    }

    operator fun contains(agentId: String): Boolean = owners[agentId] != null

    private companion object {
        const val LIMIT = 800
    }
}

package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolState
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.confirmedAgentId
import app.hapi.protocol.chat.confirmedSpawnAgentId
import app.hapi.protocol.chat.matchesSingleAgentTarget
import java.util.UUID
import kotlinx.serialization.json.JsonObject

internal enum class AgentRunStatus { RUNNING, PENDING, COMPLETED, FAILED, CANCELLED, UNKNOWN }

internal data class AgentRunRow(
    val id: String,
    val label: String,
    val status: AgentRunStatus,
    val request: AgentLaunchRequest?,
    val requestToolId: String?,
    val runToolId: String?,
)

private fun runStatus(reported: String?): AgentRunStatus {
    if (reported == null || reported.length > 16) return AgentRunStatus.UNKNOWN
    return when (reported) {
        "running" -> AgentRunStatus.RUNNING
        "pending" -> AgentRunStatus.PENDING
        "completed" -> AgentRunStatus.COMPLETED
        "failed", "error", "errored" -> AgentRunStatus.FAILED
        "cancelled", "canceled" -> AgentRunStatus.CANCELLED
        else -> AgentRunStatus.UNKNOWN
    }
}

private class AgentRun {
    private var status = AgentRunStatus.UNKNOWN
    private var runToolId: String? = null
    private var request: AgentLaunchRequest? = null
    private var requestToolId: String? = null
    private var directRequest: Boolean? = null

    fun recordRequest(block: ToolCallBlock, direct: Boolean) {
        if (!direct && directRequest == true) return
        val launch = agentLaunchRequest(block.tool)
        if (!direct && launch == null) return
        if (directRequest == direct) {
            if (request != launch) {
                request = null
                requestToolId = null
            }
            return
        }
        directRequest = direct
        request = launch
        requestToolId = block.id
        if (direct && block.tool.state == ToolState.ERROR) status = AgentRunStatus.FAILED
    }

    fun recordRun(block: ToolCallBlock, next: AgentRunStatus) {
        // A completed process may also have a stale wait or cleanup card.
        if (status.isTerminal() && !next.isTerminal()) return
        status = next
        runToolId = block.id
    }

    private fun AgentRunStatus.isTerminal() =
        this == AgentRunStatus.COMPLETED || this == AgentRunStatus.FAILED || this == AgentRunStatus.CANCELLED

    fun row(key: String, index: Int) = AgentRunRow(
        id = UUID.nameUUIDFromBytes(key.toByteArray()).toString(),
        label = "子代理 ${index + 1}",
        status = status,
        request = request,
        requestToolId = requestToolId,
        runToolId = runToolId,
    )
}

internal fun agentRunList(blocks: List<VisibleChatBlock>): List<AgentRunRow> {
    val tools = linkedMapOf<String, ToolCallBlock?>()
    fun collect(block: ToolCallBlock) {
        if (block.id.length !in 1..512 || block.id.isBlank()) return
        // An inspector takes only the block ID, so ambiguous targets must not become links.
        if (block.id !in tools) tools[block.id] = block
        else if (tools[block.id] !== block) tools[block.id] = null
    }
    for (block in blocks) {
        when (block) {
            is ToolCallBlock -> collect(block)
            is ToolGroupBlock -> block.tools.forEach(::collect)
            else -> Unit
        }
    }

    val runs = linkedMapOf<String, AgentRun>()
    for (block in tools.values) {
        if (block == null) continue
        val tool = block.tool
        when (tool.name) {
            "spawn_agent" -> {
                // Neither a pending tool nor a successful launch reports the child's runtime state.
                val id = tool.confirmedSpawnAgentId()
                val key = if (id == null) "launch:${block.id}" else "agent:$id"
                runs.getOrPut(key, ::AgentRun).recordRequest(block, direct = true)
            }
            "CodexAgent" -> {
                val input = tool.input as? JsonObject ?: continue
                val id = input.confirmedAgentId() ?: continue
                if (block.id.startsWith("codex-agent:") && block.id != "codex-agent:$id") continue
                val run = runs.getOrPut("agent:$id", ::AgentRun)
                run.recordRun(block, runStatus(tool.reportedAgentStatus))
                if (input.matchesSingleAgentTarget(id)) run.recordRequest(block, direct = false)
            }
        }
    }
    return runs.entries.mapIndexed { index, (key, run) -> run.row(key, index) }
}

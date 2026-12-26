package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/** GET /api/activity. Turn and wait endpoints can extend past the requested window. */
@Serializable
data class AgentActivityResponse(
    val since: Long,
    val until: Long,
    val generatedAt: Long,
    val sessions: List<AgentActivitySession>,
)

@Serializable
data class AgentActivitySession(
    val id: String,
    val flavor: String? = null,
    val agentSessionId: String? = null,
    val machineId: String? = null,
    val host: String? = null,
    val machineName: String? = null,
    val path: String? = null,
    val title: String? = null,
    val turns: List<AgentActivityTurn>,
    val waits: List<AgentActivityWait>,
)

/** A null end means the turn was still open at the Hub's snapshot time. */
@Serializable
data class AgentActivityTurn(
    val start: Long,
    val end: Long?,
    val endReason: String?,
    val startedBy: String,
)

@Serializable
data class AgentActivityWait(
    val start: Long,
    val end: Long?,
    val kind: String,
    val tool: String,
)

package app.hapi.companion.feature.home

import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.WorktreeMetadata

private data class Target(
    val createdAt: Long?,
    val machineId: String?,
    val path: String?,
    val worktree: WorktreeMetadata?,
)

private data class RequestKey(val id: String, val kind: String, val tool: String)

private data class ActivitySignal(
    val target: Target,
    val thinking: Boolean,
    val count: Int,
    val kinds: Set<String>,
    val requests: Set<RequestKey>?,
) {
    fun changeFrom(previous: ActivitySignal): ActivityKind? = when {
        count > 0 && previous.count == 0 -> when (kinds.singleOrNull()) {
            "permission" -> ActivityKind.APPROVAL
            "input" -> ActivityKind.QUESTION
            else -> ActivityKind.REQUESTED
        }
        count == 0 && previous.count > 0 -> ActivityKind.RESOLVED
        count != previous.count || kinds != previous.kinds -> ActivityKind.CHANGED
        requests != null && previous.requests != null && requests != previous.requests -> ActivityKind.CHANGED
        count > 0 || thinking == previous.thinking -> null
        thinking -> ActivityKind.STARTED
        else -> ActivityKind.FINISHED
    }
}

private fun SessionSummary.signal(): ActivitySignal? {
    if (!active || metadata?.lifecycleState == "archived" || pendingRequestsCount < 0) return null
    val target = Target(createdAt, metadata?.machineId, metadata?.path, metadata?.worktree)
    if (pendingRequestsCount == 0) return ActivitySignal(target, thinking, 0, emptySet(), emptySet())

    // Only the first five requests are projected. Neither their order nor the fallback 'since' is identity.
    val complete = pendingRequests.takeIf { it.size == pendingRequestsCount }
        ?.mapTo(mutableSetOf()) { RequestKey(it.id, it.kind, it.tool) }
    val kinds = pendingRequestKinds.toSet().ifEmpty { complete.orEmpty().mapTo(mutableSetOf()) { it.kind } }
    return ActivitySignal(target, false, pendingRequestsCount, kinds, complete)
}

internal class ActivityTracker {
    private data class Sample(val signal: ActivitySignal, val metadataVersion: Long, val agentStateVersion: Long)

    private var connection: Long? = null
    private var baseline = emptyMap<String, Sample>()

    fun observe(epoch: Long?, rows: List<SessionSummary>, now: Long): List<ActivityRecord> {
        val before = if (epoch == connection) baseline else emptyMap()
        connection = epoch
        val next = mutableMapOf<String, Sample>()
        val changes = mutableListOf<ActivityRecord>()
        if (epoch != null) for (row in rows) {
            val signal = row.signal() ?: continue
            val previous = before[row.id]
            if (previous != null && previous.signal.target == signal.target) {
                if (row.metadataVersion < previous.metadataVersion || row.agentStateVersion < previous.agentStateVersion) {
                    next[row.id] = previous
                    continue
                }
                signal.changeFrom(previous.signal)?.let { changes += ActivityRecord(row.id, it, now) }
            }
            next[row.id] = Sample(signal, row.metadataVersion, row.agentStateVersion)
        }
        baseline = next
        return changes
    }

    companion object {
        // The UI cache is a wake-up signal only. Pins, reads, titles and heartbeat timestamps must not trigger a fetch.
        fun fingerprint(rows: List<SessionSummary>): Map<String, *> = buildMap<String, ActivitySignal?> {
            for (row in rows) if (isSubstantiveSession(row)) put(row.id, row.signal())
        }
    }
}

package app.hapi.companion.feature.home

import app.hapi.companion.feature.sessions.SessionListSearch
import app.hapi.data.store.LastSeenState
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.SessionSearchHit
import app.hapi.protocol.wire.SessionSummary

enum class SearchTimeWindow(val labelZh: String, val maxAgeMs: Long?) {
    ALL("全部时间", null),
    TODAY("今天", 24L * 60L * 60L * 1000L),
    SEVEN_DAYS("近 7 天", 7L * 24L * 60L * 60L * 1000L),
}

data class WorkbenchFilterState(
    val selectedFlavors: Set<String> = emptySet(),
    val onlyRunning: Boolean = false,
    val onlyPending: Boolean = false,
    val onlyUnread: Boolean = false,
    val timeWindow: SearchTimeWindow = SearchTimeWindow.ALL,
) {
    val hasActiveFilters: Boolean
        get() = selectedFlavors.isNotEmpty() || onlyRunning || onlyPending || onlyUnread || timeWindow != SearchTimeWindow.ALL

    fun toggleFlavor(flavor: String?): WorkbenchFilterState {
        if (flavor == null) return copy(selectedFlavors = emptySet())
        val key = flavor.lowercase()
        val next = if (key in selectedFlavors) selectedFlavors - key else selectedFlavors + key
        return copy(selectedFlavors = next)
    }
}

data class MergedSearchRow(
    val session: SessionSummary,
    val snippet: String? = null,
    val matchStart: Int = -1,
    val matchEnd: Int = -1,
    val fromRemoteContent: Boolean = false,
)

/**
 * Pure Kotlin search merger & archive/filter helper for Home Workbench (FR-1.1 / FR-1.3 / v0.11.0 FR-1.5).
 */
object WorkbenchSearchMerger {

    fun isArchived(session: SessionSummary): Boolean =
        session.metadata?.lifecycleState == "archived"

    fun partitionArchived(sessions: List<SessionSummary>): Pair<List<SessionSummary>, List<SessionSummary>> {
        val archived = sessions.filter(::isArchived).sortedByDescending { it.updatedAt }
        val nonArchived = sessions.filter { !isArchived(it) }
        return nonArchived to archived
    }

    fun applyFilters(
        sessions: List<SessionSummary>,
        filter: WorkbenchFilterState,
        readState: LastSeenState,
        nowMs: Long = System.currentTimeMillis(),
    ): List<SessionSummary> {
        return sessions.filter { row ->
            if (filter.selectedFlavors.isNotEmpty()) {
                val rowFlavor = row.metadata?.flavor?.lowercase()
                if (rowFlavor == null || rowFlavor !in filter.selectedFlavors) {
                    return@filter false
                }
            }
            if (filter.onlyRunning && !(row.active && row.thinking && row.pendingRequestsCount == 0)) {
                return@filter false
            }
            if (filter.onlyPending && !(row.active && row.pendingRequestsCount > 0)) {
                return@filter false
            }
            if (filter.onlyUnread && !LastSeenStore.isUnread(row, readState)) {
                return@filter false
            }
            val maxAge = filter.timeWindow.maxAgeMs
            if (maxAge != null) {
                val ts = row.updatedAt.takeIf { it > 0L } ?: row.lastUserMessageAt ?: row.createdAt ?: 0L
                if (ts <= 0L || (nowMs - ts) > maxAge) return@filter false
            }
            true
        }
    }

    fun localMetadataMatches(
        sessions: List<SessionSummary>,
        query: String,
    ): List<SessionSummary> {
        val q = query.trim()
        if (q.isEmpty()) return sessions
        val scoreIndex = SessionListSearch.buildSessionSearchScoreIndex(sessions, q) { "" }
        return SessionListSearch.sortSessionsBySearchRelevance(
            sessions.filter { it.id in scoreIndex.matchedIds },
            scoreIndex,
        )
    }

    /**
     * Merges instant local metadata hits with debounced Hub full-text search excerpts.
     * Sessions matched in both retain their local ordering while attaching the remote excerpt.
     */
    fun mergeLocalAndRemote(
        localMatches: List<SessionSummary>,
        remoteHits: List<SessionSearchHit>,
        filter: WorkbenchFilterState,
        readState: LastSeenState,
        nowMs: Long = System.currentTimeMillis(),
    ): List<MergedSearchRow> {
        val remoteById = remoteHits.associateBy { it.session.id }
        val result = mutableListOf<MergedSearchRow>()
        val seen = mutableSetOf<String>()

        for (session in localMatches) {
            seen += session.id
            val remote = remoteById[session.id]
            result += MergedSearchRow(
                session = session,
                snippet = remote?.snippet?.takeIf { it.isNotBlank() },
                matchStart = remote?.matchStart ?: -1,
                matchEnd = remote?.matchEnd ?: -1,
                fromRemoteContent = remote?.source == "content",
            )
        }

        val extraRemoteSessions = remoteHits
            .filter { it.session.id !in seen }
            .filter { applyFilters(listOf(it.session), filter, readState, nowMs).isNotEmpty() }

        for (hit in extraRemoteSessions) {
            seen += hit.session.id
            result += MergedSearchRow(
                session = hit.session,
                snippet = hit.snippet.takeIf { it.isNotBlank() },
                matchStart = hit.matchStart,
                matchEnd = hit.matchEnd,
                fromRemoteContent = hit.source == "content",
            )
        }
        return result
    }
}

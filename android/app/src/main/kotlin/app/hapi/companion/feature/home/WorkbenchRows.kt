package app.hapi.companion.feature.home

import app.hapi.data.store.LastSeenState
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.SessionSearchHit
import app.hapi.protocol.wire.SessionSummary

internal data class WorkbenchRows(
    val phaseCounts: Map<WindowPhase, Int>,
    val focusCounts: Map<TaskFocus, Int>,
    val pending: List<SessionSummary>,
    val running: List<SessionSummary>,
    val history: List<SessionSummary>,
    val scheduled: List<SessionSummary>,
    val archived: List<SessionSummary>,
    val unavailableFollowUps: Set<String>,
    val search: List<MergedSearchRow>,
    val unread: List<SessionSummary>,
    val cleanup: List<SessionSummary>,
) {
    val preloadIds = (scheduled + pending + running + history.take(4)).take(8).map { it.id }
}

internal enum class FollowUpSubset(val label: String, val description: String) {
    ALL("全部", "全部跟进"),
    NOTES("有备注", "仅看有备注的跟进"),
    UNAVAILABLE("不可用", "仅看已归档或暂不可用的跟进"),
}

internal data class FollowUpMatch(
    val sessionId: String,
    val title: String,
    val status: String?,
    val updatedAt: Long,
)

// Keep note text out of both rendered rows and ordinary workbench search.
internal fun findLocalFollowUps(
    entries: Collection<FollowUpEntry>,
    sessions: Map<String, SessionSummary>,
    query: String,
    subset: FollowUpSubset,
): List<FollowUpMatch> {
    val term = query.trim()
    return entries.mapNotNull { entry ->
        val session = sessions[entry.sessionId]
        val available = session != null && isSubstantiveSession(session)
        if (subset == FollowUpSubset.UNAVAILABLE && available) return@mapNotNull null
        if (subset == FollowUpSubset.NOTES && entry.note.isBlank()) return@mapNotNull null
        val title = session?.let(::sessionShortTitle) ?: "本机跟进"
        if (term.isNotEmpty() && !entry.note.contains(term, true)) {
            val found = if (session != null) matchesSessionTitle(session, term)
                else title.contains(term, true) || "窗口 …${entry.sessionId.takeLast(6)}".contains(term, true)
            if (!found) return@mapNotNull null
        }
        val status = when {
            session == null -> "暂不可用"
            WorkbenchSearchMerger.isArchived(session) -> "已归档"
            !available -> "暂不可用"
            else -> sessionDirectoryName(session)?.takeUnless { it.equals(title, ignoreCase = true) }
        }
        FollowUpMatch(entry.sessionId, title, status, entry.updatedAt)
    }.sortedWith(compareByDescending<FollowUpMatch> { it.updatedAt }.thenBy { it.sessionId })
}

internal fun workbenchRows(
    sessions: List<SessionSummary>,
    filter: WorkbenchFilterState,
    readState: LastSeenState,
    query: String,
    remoteHits: List<SessionSearchHit>,
    nowMs: Long = System.currentTimeMillis(),
): WorkbenchRows {
    val searching = query.isNotBlank()
    val base = filter.copy(phase = WindowPhase.ALL, focus = TaskFocus.ALL)
    val (active, archived) = WorkbenchSearchMerger.partitionArchived(
        WorkbenchSearchMerger.applyFilters(sessions, base, readState, nowMs),
    )
    val windows = active.filter(::isSubstantiveSession)
    val inPhase = windows.filter(filter.phase::matches)
    val local = WorkbenchSearchMerger.localMetadataMatches(inPhase, query)
    val search = if (searching) {
        // The session store lists every window. A delayed search response must not resurrect a removed row.
        val current = sessions.associateBy { it.id }
        WorkbenchSearchMerger.mergeLocalAndRemote(
            local, remoteHits.filter { it.session.id in current }, filter.copy(focus = TaskFocus.ALL),
            readState, nowMs, current,
        )
    } else emptyList()
    val unavailable = if (searching || filter.copy(focus = TaskFocus.ALL).hasActiveFilters || filter.followUpIds.isEmpty()) {
        emptySet()
    } else {
        filter.followUpIds - windows.map { it.id }.toSet()
    }
    fun matchesFocus(row: SessionSummary) = filter.focus.matches(row, filter.followUpIds)
    val focused = local.filter(::matchesFocus)
    val bySchedule = filter.focus == TaskFocus.SCHEDULED
    val displayed = if (bySchedule) emptyList() else focused
    val priority = compareByDescending<SessionSummary> { it.pendingRequestsCount > 0 }
        .thenByDescending { TaskFocus.PINNED.matches(it) }
        .thenByDescending { it.updatedAt }
    val focusedHits = search.filter { matchesFocus(it.session) }
    return WorkbenchRows(
        phaseCounts = if (searching) emptyMap() else windows.filter(::matchesFocus).let { candidates ->
            WindowPhase.entries.associateWith { phase ->
                val extra = if (phase == WindowPhase.ALL && filter.focus == TaskFocus.FOLLOW_UP) unavailable.size else 0
                candidates.count(phase::matches) + extra
            }
        },
        focusCounts = TaskFocus.entries.associateWith { choice ->
            val extra = if (choice == TaskFocus.FOLLOW_UP) unavailable.size else 0
            if (searching) search.count { choice.matches(it.session, filter.followUpIds) }
            else inPhase.count { choice.matches(it, filter.followUpIds) } + extra
        },
        pending = displayed.filter(WindowPhase.PENDING::matches).sortedBy { it.pendingRequests.firstOrNull()?.since ?: it.updatedAt },
        running = displayed.filter(WindowPhase.RUNNING::matches).sortedWith(priority),
        history = displayed.filter(WindowPhase.HISTORY::matches).sortedWith(priority),
        scheduled = if (bySchedule) focused.sortedWith(WorkbenchSearchMerger.scheduledOrder) else emptyList(),
        archived = if (filter.phase == WindowPhase.ALL && filter.focus == TaskFocus.ALL) archived else emptyList(),
        unavailableFollowUps = if (filter.focus == TaskFocus.FOLLOW_UP) unavailable else emptySet(),
        search = if (bySchedule) focusedHits.sortedWith { a, b ->
            WorkbenchSearchMerger.scheduledOrder.compare(a.session, b.session)
        } else focusedHits,
        // Content excerpts can improve navigation, but must never expand a batch operation.
        unread = focused.filter { LastSeenStore.isUnread(it, readState) },
        cleanup = focused.filter { WorkbenchSearchMerger.canBulkDelete(it, filter.followUpIds) },
    )
}

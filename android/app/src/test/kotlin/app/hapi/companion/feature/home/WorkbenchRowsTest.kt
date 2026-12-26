package app.hapi.companion.feature.home

import app.hapi.data.store.LastSeenState
import app.hapi.protocol.wire.SessionSearchHit
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkbenchRowsTest {
    private val now = 1_800_000_000_000L
    private val base = SessionSummary(
        id = "plain", active = false, hasConversationContent = true, updatedAt = now - 3_600_000L,
        contentRevision = 9, metadata = SessionSummaryMetadata(path = "/repo", name = "Build", flavor = "codex"),
    )
    private val project = base.copy(id = "project", pinned = true)
    private val global = base.copy(id = "global", globalPinned = true, active = true, thinking = true)
    private val background = base.copy(id = "background", backgroundTaskCount = 2)
    private val later = base.copy(id = "later", futureScheduledMessageCount = 3, nextScheduledAt = now + 1_000)
    private val soon = base.copy(id = "soon", active = true, thinking = true, futureScheduledMessageCount = 1, nextScheduledAt = now + 100)
    private val pending = later.copy(id = "pending", pendingRequestsCount = 1, active = true, nextScheduledAt = now + 500)
    private val archived = project.copy(id = "archived", metadata = project.metadata!!.copy(lifecycleState = "archived"))
    private val corpus = listOf(base, project, global, background, later, soon, pending, archived)

    private fun select(
        focus: TaskFocus = TaskFocus.ALL,
        sessions: List<SessionSummary> = corpus,
        filter: WorkbenchFilterState = WorkbenchFilterState(focus = focus),
        seen: LastSeenState = LastSeenState(),
        query: String = "",
        remote: List<SessionSummary> = emptyList(),
    ) = workbenchRows(
        sessions, filter, seen, query, remote.map { SessionSearchHit(it, source = "content", snippet = "build") }, now,
    )

    @Test fun countsReflectOtherConditionsAndBothPinKinds() {
        val rows = select(TaskFocus.PINNED)
        assertTrue(WorkbenchFilterState(focus = TaskFocus.PINNED).hasActiveFilters)
        assertEquals(listOf(global), rows.running)
        assertEquals(listOf(project), rows.history)
        assertTrue(rows.archived.isEmpty())
        assertEquals(listOf(archived), select().archived)
        assertEquals(2, rows.phaseCounts[WindowPhase.ALL])
        assertEquals(1, rows.phaseCounts[WindowPhase.HISTORY])
        assertEquals(1, rows.phaseCounts[WindowPhase.RUNNING])
        assertEquals(0, rows.phaseCounts[WindowPhase.PENDING])
        assertEquals(
            mapOf(
                TaskFocus.ALL to 7, TaskFocus.PINNED to 2, TaskFocus.FOLLOW_UP to 0,
                TaskFocus.BACKGROUND to 1, TaskFocus.SCHEDULED to 3,
            ),
            rows.focusCounts,
        )
        val history = select(filter = WorkbenchFilterState(phase = WindowPhase.HISTORY, focus = TaskFocus.PINNED))
        assertEquals(1, history.focusCounts[TaskFocus.PINNED])
        assertEquals(4, history.focusCounts[TaskFocus.ALL])
        assertEquals(2, history.phaseCounts[WindowPhase.ALL])
    }

    @Test fun backgroundFocusCombinesAgentTimeReadStatusPhaseAndSearch() {
        val cases = listOf(
            background,
            background.copy(id = "old", updatedAt = now - 86_400_001L),
            background.copy(id = "seen"),
            background.copy(id = "running", active = true, thinking = true),
            background.copy(id = "agent", metadata = background.metadata!!.copy(flavor = "agy")),
            background.copy(id = "different", metadata = background.metadata!!.copy(name = "Design")),
            base,
        )
        val filter = WorkbenchFilterState(
            selectedFlavors = setOf("codex", "dsh"), focus = TaskFocus.BACKGROUND, phase = WindowPhase.HISTORY,
            timeWindow = SearchTimeWindow.TODAY, onlyUnread = true,
        )
        val rows = select(
            sessions = cases, filter = filter, seen = LastSeenState(lastSeen = mapOf("seen" to 9L)), query = "BUILD",
        )
        assertEquals(listOf(background), rows.search.map { it.session })
        assertEquals(listOf(background), rows.unread)
        assertEquals(2, rows.focusCounts[TaskFocus.ALL])
        assertEquals(1, rows.focusCounts[TaskFocus.BACKGROUND])
        assertTrue(rows.cleanup.isEmpty())
    }

    @Test fun scheduledOrderCrossesStatusGroupsWithMissingTimesLast() {
        val missing = later.copy(id = "missing", nextScheduledAt = null)
        val invalid = later.copy(id = "invalid", nextScheduledAt = -1)
        val tied = later.copy(id = "pin", globalPinned = true)
        val sessions = corpus + listOf(missing, invalid, tied)
        val rows = select(TaskFocus.SCHEDULED, sessions)
        val expected = listOf(soon, pending, tied, later, invalid, missing)
        assertEquals(expected, rows.scheduled)
        assertEquals(expected, select(TaskFocus.SCHEDULED, sessions, query = "build").search.map { it.session })
        assertEquals(expected.map { it.id }, rows.preloadIds)
        assertTrue(rows.pending.isEmpty() && rows.running.isEmpty() && rows.history.isEmpty())
        assertEquals(6, rows.focusCounts[TaskFocus.SCHEDULED])
        assertEquals(1, rows.phaseCounts[WindowPhase.PENDING])
        assertEquals(1, rows.phaseCounts[WindowPhase.RUNNING])
        assertEquals(4, rows.phaseCounts[WindowPhase.HISTORY])
    }

    @Test fun staleRemoteHitsCannotRestoreClearedSchedulesOrRemovedSessions() {
        val updated = soon.copy(nextScheduledAt = now + 2_000)
        val cleared = pending.copy(futureScheduledMessageCount = 0, nextScheduledAt = null)
        val removed = later.copy(id = "removed")
        val rows = select(
            TaskFocus.SCHEDULED, sessions = listOf(updated, cleared, later), query = "body-only",
            remote = listOf(removed, pending, soon, later, later),
        )
        assertEquals(listOf(later, updated), rows.search.map { it.session })
        assertEquals(2, rows.focusCounts[TaskFocus.SCHEDULED])
        assertEquals(3, rows.focusCounts[TaskFocus.ALL])
        assertTrue(rows.search.all { it.fromRemoteContent })
        assertTrue(rows.unread.isEmpty())
        assertTrue(rows.cleanup.isEmpty())
    }

    @Test fun batchTargetsContainOnlyUnprotectedLocalMatches() {
        val other = base.copy(id = "other", metadata = base.metadata!!.copy(name = "Design"))
        val rows = select(sessions = corpus + other, query = "build", remote = listOf(other, base))
        assertTrue(rows.search.any { it.session == other })
        assertFalse(other in rows.unread)
        assertEquals(listOf(base), rows.cleanup)
        assertFalse(WorkbenchSearchMerger.canBulkDelete(base.copy(nextScheduledAt = now + 1000)))
        for (focus in TaskFocus.entries - TaskFocus.ALL) assertTrue(select(focus).cleanup.isEmpty())
    }

    @Test fun followUpsAreIndependentOfPinsAndMetaSearchAndNeverBecomeCleanupTargets() {
        val ids = setOf(base.id, global.id, pending.id, archived.id, "missing")
        val filter = WorkbenchFilterState(followUpIds = ids)
        assertFalse(filter.hasActiveFilters)
        val all = select(filter = filter)
        assertEquals(5, all.focusCounts[TaskFocus.FOLLOW_UP])
        assertEquals(7, all.focusCounts[TaskFocus.ALL])
        assertEquals(2, all.focusCounts[TaskFocus.PINNED])
        assertFalse(base in all.cleanup)
        assertTrue(base in all.unread)
        val focused = select(filter = filter.copy(focus = TaskFocus.FOLLOW_UP))
        assertEquals(listOf(base), focused.history)
        assertEquals(listOf(global), focused.running)
        assertEquals(listOf(pending), focused.pending)
        assertEquals(setOf(archived.id, "missing"), focused.unavailableFollowUps)
        assertEquals(5, focused.phaseCounts[WindowPhase.ALL])
        assertEquals(1, focused.phaseCounts[WindowPhase.HISTORY])
        assertTrue(focused.cleanup.isEmpty())
        val running = select(filter = filter.copy(focus = TaskFocus.FOLLOW_UP, phase = WindowPhase.RUNNING))
        assertEquals(1, running.focusCounts[TaskFocus.FOLLOW_UP])
        assertTrue(running.unavailableFollowUps.isEmpty())
        val search = select(
            filter = filter.copy(focus = TaskFocus.FOLLOW_UP), query = "body-only",
            remote = listOf(archived, global, background, base),
        )
        assertEquals(listOf(global, base), search.search.map { it.session })
        assertEquals(2, search.focusCounts[TaskFocus.FOLLOW_UP])
        assertTrue(search.unavailableFollowUps.isEmpty())
        assertTrue(search.cleanup.isEmpty())
    }

    @Test fun followUpActionsExposeNoNoteAndPermitOnlyExistingMarksWhenOffline() {
        val entry = FollowUpEntry(base.id, "private text", now)
        val state = FollowUpState(namespace = "owner", loaded = true, entries = mapOf(base.id to entry))
        val opened = mutableListOf<String>()
        val offline = WindowFollowUps(state, null, null) { id, _ -> opened += id }
        assertFalse(offline.writable)
        assertEquals(null, offline.action(project))
        val marked = requireNotNull(offline.action(base))
        assertEquals("查看跟进", marked.label)
        marked.open()
        assertEquals(listOf(base.id), opened)
        val active = WindowFollowUps(state.copy(connectedEpoch = 9), null, null) { _, _ -> }
        assertEquals("稍后跟进", active.action(project)?.label)
        assertEquals(null, active.action(archived))
        assertTrue(deletionMessage("Build", true).contains("待跟进"))
        assertFalse(deletionMessage("Build", true).contains(entry.note))
        assertFalse(deletionMessage("Build", false).contains("待跟进"))
    }

    @Test fun privateLookupMatchesNotesWithoutAddingThemToWorkbenchSearchOrResults() {
        val secret = "private 复查 API"
        val entries = listOf(
            FollowUpEntry(base.id, secret, now),
            FollowUpEntry(global.id, "   ", now - 10),
            FollowUpEntry(project.id, "", now - 20),
        )
        val sessions = corpus.associateBy { it.id }
        val hits = findLocalFollowUps(entries, sessions, "  复查 api ", FollowUpSubset.ALL)
        assertEquals(listOf(base.id), hits.map { it.sessionId })
        assertEquals(now, hits.single().updatedAt)
        assertFalse(hits.toString().contains(secret))
        assertEquals(
            listOf(base.id), findLocalFollowUps(entries, sessions, "build", FollowUpSubset.NOTES).map { it.sessionId },
        )
        assertEquals(3, findLocalFollowUps(entries, sessions, "BUILD", FollowUpSubset.ALL).size)
        val filter = WorkbenchFilterState(focus = TaskFocus.FOLLOW_UP, followUpIds = entries.mapTo(mutableSetOf()) { it.sessionId })
        val ordinary = select(filter = filter, query = "复查")
        assertTrue(ordinary.search.isEmpty())
        assertTrue(ordinary.unread.isEmpty())
        assertTrue(ordinary.cleanup.isEmpty())
    }

    @Test fun followUpOpenRequiresAnOnlineMarkedAndStillAvailableSession() {
        val entry = FollowUpEntry(base.id, "private text", now)
        val state = FollowUpState(namespace = "owner", loaded = true, connectedEpoch = 2, entries = mapOf(base.id to entry))
        assertTrue(state.matchesWindow(base, listOf(base.copy(updatedAt = now, contentRevision = 10))))
        assertFalse(state.matchesWindow(base, emptyList()))
        assertFalse(state.matchesWindow(base, listOf(base, base)))
        assertFalse(state.matchesWindow(project, listOf(project)))
        for (invalid in listOf(
            state.copy(namespace = null), state.copy(connectedEpoch = null), state.copy(loaded = false),
            state.copy(loadFailed = true), state.copy(entries = emptyMap()),
        )) assertFalse(invalid.matchesWindow(base, listOf(base)))
        for (unavailable in listOf(
            base.copy(hasConversationContent = false),
            base.copy(metadata = base.metadata!!.copy(lifecycleState = "archived")),
        )) {
            assertFalse(state.matchesWindow(base, listOf(unavailable)))
            assertFalse(state.matchesWindow(unavailable, listOf(unavailable)))
        }
    }

    @Test fun aStaleFollowUpResultCannotOpenAReplacementWindowWithTheSameId() {
        val state = FollowUpState(
            namespace = "owner", loaded = true, connectedEpoch = 7,
            entries = mapOf(base.id to FollowUpEntry(base.id, "", now)),
        )
        val metadata = checkNotNull(base.metadata)
        for (changed in listOf(
            base.copy(createdAt = now), base.copy(metadataVersion = base.metadataVersion + 1),
            base.copy(metadata = metadata.copy(machineId = "different")),
            base.copy(metadata = metadata.copy(path = "/another-project")),
            base.copy(metadata = metadata.copy(agentSessionId = "different")),
        )) assertFalse(state.matchesWindow(base, listOf(changed)))
    }

    @Test fun unavailableLookupIncludesOldAndMissingSessionsEvenWhenWorkbenchHidesThem() {
        val empty = base.copy(id = "empty", hasConversationContent = false)
        val sessions = (corpus + empty).associateBy { it.id }
        val entries = listOf(
            FollowUpEntry(base.id, "active", now + 500),
            FollowUpEntry(archived.id, "archived", now - 100),
            FollowUpEntry("missing", "review old branch", now),
            FollowUpEntry(empty.id, "", now - 100),
        )
        val unavailable = findLocalFollowUps(entries, sessions, "", FollowUpSubset.UNAVAILABLE)
        assertEquals(listOf("missing", archived.id, empty.id), unavailable.map { it.sessionId })
        assertEquals(listOf("暂不可用", "已归档", "暂不可用"), unavailable.map { it.status })
        val query = findLocalFollowUps(entries, sessions, "old branch", FollowUpSubset.UNAVAILABLE)
        assertEquals("missing", query.single().sessionId)
        assertEquals("本机跟进", query.single().title)
        assertEquals(query, findLocalFollowUps(entries, sessions, "issing", FollowUpSubset.UNAVAILABLE))
        val filter = WorkbenchFilterState(
            focus = TaskFocus.FOLLOW_UP, phase = WindowPhase.RUNNING,
            followUpIds = entries.mapTo(mutableSetOf()) { it.sessionId },
        )
        assertTrue(select(filter = filter).unavailableFollowUps.isEmpty())
        val opened = mutableListOf<String>()
        val snapshot = FollowUpState(namespace = "owner", loaded = true, entries = entries.associateBy { it.sessionId })
        val actions = WindowFollowUps(snapshot, null, null) { id, _ -> opened += id }
        actions.viewMarked("not-followed", null)
        actions.viewMarked("missing", base)
        actions.viewMarked("missing", null)
        actions.viewMarked(archived.id, archived)
        assertEquals(listOf("missing", archived.id), opened)
    }
}

package app.hapi.companion.feature.home

import app.hapi.protocol.wire.PendingRequest
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import kotlin.test.Test
import kotlin.test.assertEquals

class ActivityTrackerTest {
    private val metadata = SessionSummaryMetadata(machineId = "pc", path = "D:/repo")
    private val idle = SessionSummary(
        id = "a", active = true, createdAt = 10, metadata = metadata, metadataVersion = 3, agentStateVersion = 5,
    )
    private val running = idle.copy(thinking = true)
    private val approval = PendingRequest("p", "permission", "Bash", 20)
    private val question = PendingRequest("q", "input", "AskUserQuestion", 21)
    private var now = 100L

    private fun waiting(vararg requests: PendingRequest) = idle.copy(
        pendingRequestsCount = requests.size,
        pendingRequestKinds = requests.map { it.kind }.distinct(),
        pendingRequests = requests.toList(),
    )

    private fun ActivityTracker.expect(row: SessionSummary?, kind: ActivityKind? = null, epoch: Long? = 1L) {
        now++
        val expected = kind?.let { listOf(ActivityRecord(requireNotNull(row).id, it, now)) }.orEmpty()
        assertEquals(expected, observe(epoch, listOfNotNull(row), now), "observation $now")
    }

    @Test fun onlyContinuousObservationsReportRunChanges() = with(ActivityTracker()) {
        expect(idle)
        expect(running, ActivityKind.STARTED)
        expect(running.copy(updatedAt = 77))
        expect(idle, ActivityKind.FINISHED)
        expect(running, epoch = null)
        expect(idle, epoch = null)
        expect(running)
        expect(idle, epoch = 2)
        expect(running, ActivityKind.STARTED, epoch = 2)
    }

    @Test fun disappearanceInactivityAndArchivingBreakContinuity() {
        for (gap in listOf(null, idle.copy(active = false), idle.copy(metadata = metadata.copy(lifecycleState = "archived")))) {
            with(ActivityTracker()) {
                expect(waiting(approval))
                expect(gap)
                expect(running)
                expect(idle, ActivityKind.FINISHED)
            }
        }
    }

    @Test fun aReusedSessionIdDoesNotTransferThePreviousTargetState() {
        val replacements = listOf(
            idle.copy(metadata = metadata.copy(machineId = "another")),
            idle.copy(metadata = metadata.copy(path = "D:/other")),
            idle.copy(createdAt = 11),
        )
        for (replacement in replacements) {
            with(ActivityTracker()) {
                expect(running)
                expect(replacement)
                expect(replacement.copy(thinking = true), ActivityKind.STARTED)
            }
        }
    }

    @Test fun aRollbackInEitherVersionDoesNotDisplaceTheLastValidObservation() = with(ActivityTracker()) {
        expect(waiting(approval))
        expect(idle.copy(metadataVersion = 2, agentStateVersion = 6))
        expect(idle.copy(metadataVersion = 4, agentStateVersion = 4))
        expect(idle.copy(agentStateVersion = 6), ActivityKind.RESOLVED)
    }

    @Test fun pendingTransitionsTakePrecedenceOverSimultaneousRunChanges() = with(ActivityTracker()) {
        expect(running)
        expect(waiting(approval), ActivityKind.APPROVAL)
        expect(waiting(approval).copy(thinking = true))
        expect(waiting(approval))
        expect(running, ActivityKind.RESOLVED)
        expect(waiting(question), ActivityKind.QUESTION)
        expect(idle, ActivityKind.RESOLVED)
        expect(waiting(approval, question), ActivityKind.REQUESTED)
    }

    @Test fun completeRequestsCompareIdentityKindAndToolRegardlessOfOrderOrTime() = with(ActivityTracker()) {
        expect(waiting(approval, question))
        expect(waiting(question.copy(since = 90), approval.copy(since = 91)))
        val replaced = approval.copy(id = "replacement")
        expect(waiting(replaced, question), ActivityKind.CHANGED)
        val edited = replaced.copy(tool = "Edit")
        expect(waiting(edited, question), ActivityKind.CHANGED)
        expect(waiting(edited.copy(kind = "input"), question.copy(kind = "permission")), ActivityKind.CHANGED)
    }

    @Test fun truncatedPreviewsOnlyReportChangesToAuthoritativeCountsAndKinds() = with(ActivityTracker()) {
        val requests = List(5) { approval.copy(id = "p$it") }
        val partial = waiting(approval).copy(pendingRequestsCount = 6, pendingRequests = requests)
        expect(partial)
        expect(partial.copy(pendingRequests = requests.drop(1) + approval))
        val more = partial.copy(pendingRequestsCount = 7)
        expect(more, ActivityKind.CHANGED)
        expect(more.copy(pendingRequestKinds = listOf("permission", "input")), ActivityKind.CHANGED)
    }

    @Test fun membershipAndRowOrderDoNotCrossWireWindowEvents() = with(ActivityTracker()) {
        val second = waiting(question).copy(id = "b")
        expect(idle)
        assertEquals(listOf(ActivityRecord("a", ActivityKind.STARTED, 123)), observe(1, listOf(second, running), 123))
        assertEquals(listOf(ActivityRecord("b", ActivityKind.RESOLVED, 124)), observe(1, listOf(idle.copy(id = "b")), 124))
    }
}

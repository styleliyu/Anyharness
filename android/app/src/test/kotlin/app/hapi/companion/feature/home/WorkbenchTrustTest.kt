package app.hapi.companion.feature.home

import app.hapi.data.store.LastSeenState
import app.hapi.companion.feature.settings.promptScope
import app.hapi.protocol.wire.*
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class WorkbenchTrustTest {
    private val pending = PendingRequest("r", "permission", "Bash", 1)
    private val metadata = SessionSummaryMetadata(path = "D:/Work/feature", machineId = "host-A", flavor = "codex")
    private val row = SessionSummary(
        "s", active = true, metadata = metadata, metadataVersion = 2,
        agentStateVersion = 5, pendingRequestsCount = 1, pendingRequests = listOf(pending),
    )
    private val request = AgentStateRequest("Bash")
    private val detail = Session(
        id = "s", namespace = "test", seq = 0, createdAt = 0, updatedAt = 0, active = true,
        metadata = SessionMetadata(path = metadata.path, host = "PC", machineId = "host-A", flavor = "codex"),
        metadataVersion = 2, agentState = AgentState(requests = mapOf("r" to request)),
        agentStateVersion = 5, thinking = true, thinkingAt = 0,
    )

    @Test fun directoryPromptsRequireMatchingDetailAndList() {
        assertEquals(metadata.path, detail.promptScope("hub", "test", row)?.path)
        assertNull(detail.promptScope("hub", "other", row))
        assertNull(detail.promptScope("hub", "test", row.copy(id = "another")))
        assertNull(detail.promptScope("hub", "test", row.copy(metadataVersion = 3)))
        assertNull(detail.promptScope("hub", "test", row.copy(metadata = metadata.copy(machineId = "other"))))
        assertNull(detail.promptScope("hub", "test", row.copy(metadata = metadata.copy(path = "D:/Work/other"))))
        assertNull(detail.promptScope("hub", "test", null))
    }

    @Test fun onlyCurrentPermissionCanBeApproved() {
        assertEquals(request, verifiedPermission(row, detail))
        assertNull(verifiedPermission(row, detail.copy(id = "wrong")))
        assertNull(verifiedPermission(row, detail.copy(active = false)))
        assertNull(verifiedPermission(row, detail.copy(agentStateVersion = 4)))
        assertNull(verifiedPermission(row, detail.copy(agentStateVersion = 6)))
        assertNull(verifiedPermission(row, detail.copy(agentState = null)))
        assertNull(verifiedPermission(row.copy(active = false), detail))
        assertNull(verifiedPermission(row.copy(pendingRequests = listOf(pending.copy(kind = "input"))), detail))
        assertNull(verifiedPermission(row.copy(pendingRequests = listOf(pending.copy(tool = "Edit"))), detail))
    }

    @Test fun onlyTheInspectedMachineAndExecutionDirectoryCanBeApproved() {
        val tree = WorktreeMetadata("D:/Work", "feature", "feature", "D:/Work/feature")
        val worktreeRow = row.copy(metadata = metadata.copy(worktree = tree))
        val worktreeDetail = detail.copy(metadata = detail.metadata!!.copy(worktree = tree))
        assertEquals("D:/Work/feature", worktreeRow.approvalTarget()?.path)
        assertEquals(request, verifiedPermission(worktreeRow, worktreeDetail))
        assertNull(verifiedPermission(worktreeRow, detail))
        assertNull(verifiedPermission(row, detail.copy(metadataVersion = 3)))
        assertNull(verifiedPermission(row, detail.copy(metadata = detail.metadata!!.copy(machineId = "other"))))
        assertNull(verifiedPermission(row, detail.copy(metadata = detail.metadata!!.copy(path = "D:/Work/other"))))
        assertNull(verifiedPermission(row, detail.copy(metadata = detail.metadata!!.copy(lifecycleState = "archived"))))
        assertNull(verifiedPermission(row.copy(metadata = null), detail.copy(metadata = null)))
        assertNull(row.copy(metadata = metadata.copy(machineId = " ")).approvalTarget())
        assertNull(row.copy(metadata = metadata.copy(path = "")).approvalTarget())
    }

    @Test fun aMatchingFreshDetailCannotReplaceTheReviewedTarget() {
        val changedRow = row.copy(metadataVersion = 3, metadata = metadata.copy(path = "D:/Other"))
        val changedDetail = detail.copy(metadataVersion = 3, metadata = detail.metadata!!.copy(path = "D:/Other"))
        assertEquals(request, verifiedPermission(changedRow, changedDetail))
        fun valid(current: SessionSummary? = row, fresh: Session = detail, online: Set<String> = setOf("host-A"), connected: Boolean = true) =
            canSubmitApproval(row, current, fresh, request, online, connected)
        assertTrue(valid())
        assertFalse(valid(changedRow, changedDetail))
        assertFalse(valid(null))
        assertFalse(valid(online = setOf("other")))
        assertFalse(valid(connected = false))
        assertFalse(valid(current = row.copy(pendingRequests = listOf(pending.copy(id = "changed")))))
        assertFalse(valid(fresh = detail.copy(agentState = AgentState(requests = mapOf("r" to request.copy(createdAt = 200))))))
    }

    @Test fun matchingNewSummaryAndDetailCannotTransferAnApproval() {
        val tree = WorktreeMetadata("D:/Work", "feature", "feature", metadata.path)
        val target = detail.metadata!!.copy(worktree = tree)
        val original = detail.copy(metadata = target)
        val reviewed = SummaryPatching.toSessionSummary(original)
        fun allowed(fresh: Session) = canSubmitApproval(
            reviewed, SummaryPatching.toSessionSummary(fresh), fresh, request, setOf("host-A", "host-B"), true,
        )

        assertTrue(allowed(original))
        assertFalse(allowed(original.copy(id = "other")))
        assertFalse(allowed(original.copy(metadata = target.copy(machineId = "host-B"))))
        assertFalse(allowed(original.copy(metadata = target.copy(path = tree.basePath))))
        assertFalse(allowed(original.copy(metadata = target.copy(worktree = tree.copy(branch = "main")))))
        assertFalse(allowed(original.copy(metadata = target.copy(flavor = "dsh"))))
        assertFalse(allowed(original.copy(metadataVersion = 3)))
        assertFalse(allowed(original.copy(agentStateVersion = 6)))
        assertFalse(allowed(original.copy(agentState = AgentState(requests = mapOf("replacement" to request)))))
    }

    @Test fun sameCommandWithDifferentArgumentsNeedsANewReview() {
        fun permission(directory: String) = request.copy(arguments = JsonObject(mapOf(
            "command" to JsonPrimitive("git status"),
            "cwd" to JsonPrimitive(directory),
        )))
        val reviewed = permission(metadata.path)
        fun allowed(current: AgentStateRequest): Boolean {
            val fresh = detail.copy(agentState = AgentState(requests = mapOf(pending.id to current)))
            return canSubmitApproval(row, row, fresh, reviewed, setOf("host-A"), true)
        }

        assertTrue(allowed(permission(metadata.path)))
        assertFalse(allowed(permission("D:/Other")))
    }

    @Test fun archivedOrWithdrawnSummaryInvalidatesStillActiveDetail() {
        fun allowed(latest: SessionSummary) = canSubmitApproval(row, latest, detail, request, setOf("host-A"), true)
        assertFalse(allowed(row.copy(metadata = metadata.copy(lifecycleState = "archived"))))
        assertFalse(allowed(row.copy(active = false)))
        assertFalse(allowed(row.copy(pendingRequestsCount = 0)))
        assertFalse(allowed(row.copy(pendingRequests = emptyList())))
    }

    @Test fun reconnectOrMachineFromAnotherNamespaceRequiresANewReview() {
        val reviewed = ApprovalConnection(1, "test")
        val machine = Machine(
            id = "host-A", namespace = "test", seq = 0, createdAt = 0, updatedAt = 0,
            active = true, activeAt = 0, metadataVersion = 1, runnerStateVersion = 1,
        )
        assertTrue(reviewed.matches(1, detail, machine))
        assertFalse(reviewed.matches(2, detail, machine))
        assertFalse(reviewed.matches(null, detail, machine))
        assertFalse(reviewed.matches(1, detail, null))
        assertFalse(reviewed.matches(1, detail, machine.copy(active = false)))
        assertFalse(reviewed.matches(1, detail, machine.copy(id = "host-B")))
        assertFalse(reviewed.matches(1, detail, machine.copy(namespace = "other")))
        assertFalse(reviewed.matches(1, detail.copy(namespace = "other"), machine))
    }

    @Test fun duplicateTapsStayBlockedUntilAnAuthoritativeRemoval() {
        val gate = ApprovalSubmissions()
        val key = ApprovalKey(row.id, pending.id)
        assertTrue(gate.begin(key))
        assertFalse(gate.begin(key))
        gate.finish(key, ApprovalStatus.SUBMITTED)
        gate.prune(listOf(row.copy(pendingRequestsCount = 7, pendingRequests = emptyList())))
        assertFalse(gate.begin(key))
        val other = key.copy(sessionId = "other")
        assertTrue(gate.begin(other))
        gate.finish(other, ApprovalStatus.VERIFY_RESULT)
        gate.prune(listOf(row.copy(pendingRequestsCount = 0, pendingRequests = emptyList())))
        assertTrue(gate.states.value.isEmpty())
    }

    @Test fun remoteSearchDeduplicatesAndRespectsNewerState() {
        val hits = listOf(row, row, row.copy(id = "b")).map { SessionSearchHit(it, source = "content", snippet = "task") }
        val merged = WorkbenchSearchMerger.mergeLocalAndRemote(emptyList(), hits, WorkbenchFilterState(phase = WindowPhase.PENDING),
            LastSeenState(), current = mapOf("b" to row.copy(id = "b", active = false, agentStateVersion = 6)))
        assertEquals(listOf("s"), merged.map { it.session.id })
    }
}

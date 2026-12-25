package app.hapi.companion.feature.home

import app.hapi.data.store.LastSeenState
import app.hapi.protocol.wire.*
import org.junit.Assert.*
import org.junit.Test

class WorkbenchTrustTest {
    private val pending = PendingRequest("r", "permission", "Bash", 1)
    private val row = SessionSummary("s", active = true, agentStateVersion = 5, pendingRequestsCount = 1, pendingRequests = listOf(pending))
    private val request = AgentStateRequest("Bash")
    private val detail = Session(
        id = "s", namespace = "test", seq = 0, createdAt = 0, updatedAt = 0, active = true,
        metadataVersion = 0, agentState = AgentState(requests = mapOf("r" to request)),
        agentStateVersion = 5, thinking = true, thinkingAt = 0,
    )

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

    @Test fun duplicateTapsStayBlockedUntilAnAuthoritativeRemoval() {
        val gate = ApprovalSubmissions()
        val key = ApprovalKey(row.id, pending.id)
        assertTrue(gate.begin(key))
        assertFalse(gate.begin(key))
        gate.prune(listOf(row.copy(pendingRequestsCount = 7, pendingRequests = emptyList())))
        assertFalse(gate.begin(key))
        assertTrue(gate.begin(key.copy(sessionId = "other")))
        gate.prune(listOf(row.copy(pendingRequestsCount = 0, pendingRequests = emptyList())))
        assertTrue(gate.states.isEmpty())
    }

    @Test fun remoteSearchDeduplicatesAndRespectsNewerState() {
        val hits = listOf(row, row, row.copy(id = "b")).map { SessionSearchHit(it, source = "content", snippet = "task") }
        val merged = WorkbenchSearchMerger.mergeLocalAndRemote(emptyList(), hits, WorkbenchFilterState(phase = WindowPhase.PENDING),
            LastSeenState(), current = mapOf("b" to row.copy(id = "b", active = false, agentStateVersion = 6)))
        assertEquals(listOf("s"), merged.map { it.session.id })
    }
}

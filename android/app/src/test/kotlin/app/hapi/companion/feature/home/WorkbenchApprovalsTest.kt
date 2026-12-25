@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.home

import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.PendingRequest
import app.hapi.protocol.wire.SessionSummary
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class WorkbenchApprovalsTest {
    private val key = ApprovalKey("session", "request")
    private val row = SessionSummary(
        id = key.sessionId, active = true, pendingRequestsCount = 1,
        pendingRequests = listOf(PendingRequest(key.requestId, "permission", "Bash", 1)),
    )
    private val permission = AgentStateRequest("Bash")
    private val connection = ApprovalConnection(1, "test")
    private val machine = Machine(
        id = "host", namespace = "test", seq = 0, createdAt = 0, updatedAt = 0,
        active = true, activeAt = 0, metadataVersion = 1, runnerStateVersion = 1,
    )

    private inner class FakeActions : ApprovalActions {
        override val sessions = MutableStateFlow(listOf(row))
        val verifiedTarget = CompletableDeferred<Boolean>()
        val writes = mutableListOf<String>()
        var failCheck = false
        var failApproval = false
        var failNote = false

        override suspend fun read(row: SessionSummary, connection: ApprovalConnection): ApprovalDetails {
            if (failCheck) throw IOException()
            return ApprovalDetails(permission, machine)
        }

        override suspend fun approve(key: ApprovalKey) {
            writes += "approve"
            if (failApproval) throw IOException()
        }

        override suspend fun deny(key: ApprovalKey) {
            writes += "deny"
            sessions.value = listOf(row.copy(pendingRequestsCount = 0, pendingRequests = emptyList()))
        }

        override suspend fun sendNoteIfCurrent(row: SessionSummary, connection: ApprovalConnection, text: String): Boolean {
            if (!verifiedTarget.await()) return false
            writes += text
            if (failNote) throw IOException()
            return true
        }

        override suspend fun refresh() = Unit
    }

    @Test fun leavingWorkbenchDoesNotCancelTheNoteOrAllowASecondTap() = runTest {
        val api = FakeActions()
        val approvals = WorkbenchApprovals(backgroundScope, api)
        val screen = launch { approvals.notices.receive() }
        approvals.submit(row, connection, permission, "  请先核对  ")
        runCurrent()
        screen.cancel()
        runCurrent()
        assertEquals(listOf("deny"), api.writes)
        assertEquals(ApprovalStatus.SUBMITTING, approvals.status(key))

        approvals.submit(row, connection, permission, null)
        api.verifiedTarget.complete(true)
        runCurrent()
        assertEquals(listOf("deny", "请先核对"), api.writes)
        assertNull(approvals.status(key))
        assertEquals("已打回请求", approvals.notices.tryReceive().getOrNull())
        assertTrue(approvals.notices.tryReceive().isFailure)
    }

    @Test fun switchingHubCancelsAnInFlightNote() = runTest {
        val api = FakeActions()
        val approvals = WorkbenchApprovals(backgroundScope, api)
        approvals.submit(row, connection, permission, "不要发送")
        runCurrent()
        backgroundScope.cancel()
        api.verifiedTarget.complete(true)
        runCurrent()
        assertEquals(listOf("deny"), api.writes)
        assertTrue(approvals.notices.tryReceive().isFailure)
    }

    @Test fun changedTargetSkipsTheNoteAndReportsThePartialResult() = runTest {
        val api = FakeActions()
        val approvals = WorkbenchApprovals(backgroundScope, api)
        approvals.submit(row, connection, permission, "不要发送")
        api.verifiedTarget.complete(false)
        runCurrent()
        assertEquals(listOf("deny"), api.writes)
        assertTrue(approvals.notices.tryReceive().getOrThrow().contains("附言未发送"))
        assertNull(approvals.status(key))
    }

    @Test fun aMissingNoteAcknowledgementDoesNotRetryTheDenialOrReportSuccess() = runTest {
        val api = FakeActions().apply { failNote = true }
        val approvals = WorkbenchApprovals(backgroundScope, api)
        api.verifiedTarget.complete(true)
        approvals.submit(row, connection, permission, "稍后再试")
        runCurrent()
        assertEquals(listOf("deny", "稍后再试"), api.writes)
        assertEquals("已打回，附言发送结果待核对。", approvals.notices.tryReceive().getOrNull())
        assertTrue(approvals.notices.tryReceive().isFailure)
    }

    @Test fun onlyFailuresBeforeTheWriteCanBeRetriedWithoutFreshEvidence() = runTest {
        val api = FakeActions()
        val approvals = WorkbenchApprovals(backgroundScope, api)
        api.failCheck = true
        approvals.submit(row, connection, permission, null)
        runCurrent()
        assertNull(approvals.status(key))
        assertTrue(api.writes.isEmpty())
        api.failCheck = false
        api.failApproval = true
        approvals.submit(row, connection, permission, null)
        runCurrent()
        assertEquals(ApprovalStatus.VERIFY_RESULT, approvals.status(key))
        approvals.submit(row, connection, permission, null)
        runCurrent()
        assertEquals(listOf("approve"), api.writes)
    }

    @Test fun longArgumentsKeepAHintAtTheEndAndShortArgumentsUseNoExtraSpace() {
        assertNull(approvalScrollHint(Int.MAX_VALUE, true))
        assertNull(approvalScrollHint(0, false))
        assertEquals("上滑查看后续参数", approvalScrollHint(80, true))
        assertEquals("已到参数末尾", approvalScrollHint(80, false))
    }
}

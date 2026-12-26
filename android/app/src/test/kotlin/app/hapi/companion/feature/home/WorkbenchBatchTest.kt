package app.hapi.companion.feature.home

import app.hapi.data.api.ApiError
import app.hapi.data.store.LastSeenState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import kotlin.coroutines.cancellation.CancellationException
import kotlin.test.assertFailsWith
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkbenchBatchTest {
    private val first = SessionSummary(
        id = "first", active = false, hasConversationContent = true, contentRevision = 12,
        createdAt = 1_700_000_000_000, updatedAt = 1_700_000_001_000, metadataVersion = 8, agentStateVersion = 16,
        metadata = SessionSummaryMetadata(name = "Report", path = "/work", flavor = "codex"),
    )
    private val second = first.copy(id = "second")
    private val added = first.copy(id = "added")
    private val reviewed = listOf(first, second)
    private val filter = WorkbenchFilterState(selectedFlavors = setOf("codex"), onlyUnread = true)
    private val review = CleanupReview(reviewed, filter, "Report", "owner", 4)

    @Test fun markReadNeverAdvancesPastTheDisplayedRevisionOrExpandsOnAnIncomingWindow() {
        val current = listOf(first, second.copy(contentRevision = 13), added)
        assertEquals(listOf(first), reviewedUnread(reviewed, current, filter, LastSeenState()))
        assertEquals(emptyList<SessionSummary>(), reviewedUnread(reviewed, current, filter, LastSeenState(mapOf("first" to 12L))))
        assertEquals(emptyList<SessionSummary>(), reviewedUnread(reviewed, current, filter.copy(focus = TaskFocus.PINNED), LastSeenState()))
    }

    @Test fun cleanupKeepsExactlyTheConfirmedIds() = runTest {
        val deleted = mutableListOf<String>()
        val rows = (reviewed + added).toMutableList()
        val fresh = rows.map { it.copy() }
        val progress = mutableListOf<Int>()
        val result = review.execute({ true }, { fresh }, { rows }, { LastSeenState() }, { progress.add(it) }) { expected ->
            assertSame(fresh.single { it.id == expected.id }, expected)
            deleted += expected.id
            rows.removeAll { it.id == expected.id }
        }
        assertEquals(CleanupResult(2, 2), result)
        assertEquals(listOf(0, 1, 2), progress)
        assertEquals(listOf("first", "second"), deleted)
        assertEquals(listOf(added), rows)
    }

    @Test fun cleanupRequiresTwoUnchangedRowsAndServerConfirmationBeforeFirstDelete() = runTest {
        val changed = listOf(
            second.copy(active = true),
            second.copy(thinking = true),
            second.copy(globalPinned = true),
            second.copy(pinned = true),
            second.copy(pendingRequestsCount = 1),
            second.copy(backgroundTaskCount = 1),
            second.copy(futureScheduledMessageCount = 1),
            second.copy(createdAt = first.createdAt!! + 1),
            second.copy(updatedAt = first.updatedAt + 1),
            second.copy(metadataVersion = first.metadataVersion + 1),
            second.copy(agentStateVersion = first.agentStateVersion + 1),
            second.copy(contentRevision = 14),
            second.copy(metadata = second.metadata!!.copy(path = "/different")),
            second.copy(metadata = second.metadata!!.copy(lifecycleState = "archived")),
        )
        for (replacement in changed) {
            assertEquals(0, review.execute({ true }, { listOf(first, replacement) }, { reviewed }, { LastSeenState() }) {
                throw AssertionError("Unexpected delete")
            }.confirmed)
        }
        assertEquals(0, review.copy(targets = listOf(first)).execute(
            { true }, { error("Expected no request") }, { reviewed }, { LastSeenState() },
            cleanup = { throw AssertionError("Unexpected delete") },
        ).confirmed)
    }

    @Test fun unsafeOrMissingVersionsOnEitherSidePreventTheEntireBatchFromStarting() = runTest {
        val invalid = mutableListOf(second.copy(createdAt = null), second.copy(contentRevision = null))
        for (value in listOf(-1L, 9_007_199_254_740_992L)) {
            invalid += listOf(
                second.copy(createdAt = value), second.copy(updatedAt = value),
                second.copy(metadataVersion = value), second.copy(agentStateVersion = value),
                second.copy(contentRevision = value),
            )
        }
        val rejected = CleanupResult(0, 2, CleanupStop.INVALID_VERSION)
        for (replacement in invalid) {
            val rows = listOf(first, replacement)
            val local = review.copy(targets = rows)
            assertFalse(local.hasVersions)
            assertEquals(rejected, local.execute(
                { true }, { throw AssertionError("Expected no request") }, { rows }, { LastSeenState() },
            ) { throw AssertionError("Unexpected cleanup") })
            assertEquals(rejected, review.execute(
                { true }, { rows }, { reviewed }, { LastSeenState() },
            ) { throw AssertionError("Must validate the second row before cleaning the first") })
        }
        val boundary = second.copy(createdAt = 0, agentStateVersion = 0, contentRevision = 9_007_199_254_740_991)
        assertTrue(review.copy(targets = listOf(first, boundary)).hasVersions)
    }

    @Test fun concurrentServerPinConflictsBeforeItsEventArrivesAndProtectsAllFollowingRows() = runTest {
        for (pinned in listOf(second.copy(pinned = true), second.copy(globalPinned = true))) {
            val targets = reviewed + added
            val phone = targets.toMutableList()
            val server = targets.associateBy { it.id }.toMutableMap()
            val attempts = mutableListOf<String>()
            val progress = mutableListOf<Int>()
            val result = review.copy(targets = targets).execute(
                stillCurrent = { true },
                confirm = { server.values.toList() },
                current = { phone },
                readState = { LastSeenState() },
                onProgress = { progress.add(it) },
            ) { expected ->
                attempts += expected.id
                val current = server.getValue(expected.id)
                if (!WorkbenchSearchMerger.canBulkDelete(current)) throw ApiError(409, "session_changed")
                server.remove(expected.id)
                phone.removeAll { it.id == expected.id }
                // Another device pins the second window while its SSE event is still in transit.
                if (expected.id == first.id) server[second.id] = pinned
            }
            assertEquals(CleanupResult(1, 3, CleanupStop.CHANGED), result)
            assertEquals(listOf(first.id, second.id), attempts)
            assertEquals(listOf(0, 1), progress)
            assertEquals(listOf(pinned, added), server.values.toList())
            assertTrue(result.message.contains("1/3"))
            assertTrue(result.message.contains("重新核对"))
        }
    }

    @Test fun unsupportedHubAndUncertainRepliesStopWithoutFallbackOrLeakingTheResponse() = runTest {
        for (status in listOf(404, 405, 501, 500, 403)) {
            var attempts = 0
            val result = review.execute({ true }, { reviewed }, { reviewed }, { LastSeenState() }) {
                attempts++
                throw ApiError(status, body = "private error")
            }
            val reason = if (status in setOf(404, 405, 501)) CleanupStop.UNSUPPORTED else CleanupStop.UNCONFIRMED
            assertEquals(CleanupResult(0, 2, reason), result)
            assertEquals(1, attempts)
            assertFalse(result.message.contains("private error"))
            assertTrue(result.message.contains("0/2"))
        }
        val noSnapshot = review.execute({ true }, { error("offline") }, { reviewed }, { LastSeenState() }) {
            throw AssertionError("No cleanup without fresh confirmation")
        }
        assertEquals(CleanupResult(0, 2, CleanupStop.UNCONFIRMED), noSnapshot)
    }

    @Test fun recheckBeforeEachDeleteStopsOnAccountConnectionStatusOrReadChanges() = runTest {
        for (cause in listOf("account", "new activity", "read", "pin")) {
            var active = true
            var current = reviewed
            var seen = LastSeenState()
            val result = review.execute({ active }, { reviewed }, { current }, { seen }) {
                when (cause) {
                    "account" -> active = false
                    "new activity" -> current = listOf(second.copy(futureScheduledMessageCount = 1))
                    "read" -> seen = LastSeenState(lastSeen = mapOf("second" to 12L))
                    "pin" -> current = listOf(second.copy(pinned = true))
                }
            }
            assertEquals(cause, CleanupResult(1, 2, CleanupStop.CHANGED), result)
        }
    }

    @Test fun noAutomaticRetryOnMissingReceiptAndCancellationPropagates() = runTest {
        var calls = 0
        assertEquals(CleanupResult(0, 2, CleanupStop.UNCONFIRMED), review.execute(
            { true }, { reviewed }, { reviewed }, { LastSeenState() },
        ) {
            calls++
            error("Lost response")
        })
        assertEquals(1, calls)
        assertFailsWith<CancellationException> {
            review.execute({ true }, { reviewed }, { reviewed }, { LastSeenState() }) { throw CancellationException() }
        }
    }

    @Test fun followUpBlocksDeletionEvenForAStaleReviewedList() = runTest {
        val protected = review.copy(filter = filter.copy(followUpIds = setOf(second.id)))
        val count = protected.execute({ true }, { reviewed }, { reviewed }, { LastSeenState() }) {
            throw AssertionError("Following a window must protect it from bulk cleanup")
        }
        assertEquals(CleanupResult(0, 2, CleanupStop.CHANGED), count)
        var stillCurrent = true
        assertEquals(0, review.execute(
            stillCurrent = { stillCurrent },
            confirm = { stillCurrent = false; reviewed },
            current = { reviewed },
            readState = { LastSeenState() },
            cleanup = { throw AssertionError("Follow-up version changed during confirmation") },
        ).confirmed)
    }
}

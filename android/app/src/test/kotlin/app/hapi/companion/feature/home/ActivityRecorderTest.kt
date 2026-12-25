package app.hapi.companion.feature.home

import app.hapi.companion.testPreferencesDataStore
import app.hapi.data.sse.ConnectionState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import java.io.File
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class ActivityRecorderTest {
    @get:Rule val tmp = TemporaryFolder()
    private val idle = SessionSummary("s", active = true, metadata = SessionSummaryMetadata(path = "D:/Repo", machineId = "pc"))
    private val run = idle.copy(thinking = true)
    private fun online(epoch: Long) = ConnectionState(ConnectionState.Phase.Connected, epoch = epoch)

    private inner class Fixture(scope: TestScope) {
        val prefs = testPreferencesDataStore(scope.backgroundScope, File(tmp.root, "record.preferences_pb"))
        val name = MutableStateFlow<String?>("first")
        val transport = MutableStateFlow(online(1))
        val cache = MutableStateFlow(listOf(run))
        var authenticated = "first"
        var remote: suspend () -> List<SessionSummary> = { listOf(idle) }
        var calls = 0
        fun store(account: String) = ActivityHistoryStore(prefs, "https://hub", account)
        val recorder = ActivityRecorder(
            scope.backgroundScope, name, transport, cache,
            authenticatedNamespace = { authenticated },
            confirmedSessions = { calls++; remote() },
            storeFor = ::store,
            now = { 100L },
        )
    }

    @Test fun cachedAndReplayedRowsAreOnlyTriggersAndChatNoiseMakesNoRequests() = runTest {
        val f = Fixture(this)
        runCurrent()
        val history = requireNotNull(f.recorder.history.value)
        f.cache.value = listOf(run.copy(updatedAt = 4, metadataVersion = 3, pinned = true))
        runCurrent()
        assertEquals(1, f.calls)
        f.cache.value = listOf(idle)
        runCurrent()
        assertEquals(emptyList(), history.store.records.first())
        f.remote = { listOf(run) }
        f.cache.value = listOf(run)
        runCurrent()
        assertEquals(listOf(ActivityRecord("s", ActivityKind.STARTED, 100)), history.store.records.first())
    }

    @Test fun reconnectDuringARequestDropsItsResultAndRestartsSilently() = runTest {
        val f = Fixture(this)
        runCurrent()
        val late = CompletableDeferred<List<SessionSummary>>()
        f.remote = { late.await() }
        f.cache.value = listOf(idle)
        runCurrent()
        assertEquals(2, f.calls)
        f.remote = { listOf(run) }
        f.transport.value = online(2)
        late.complete(listOf(run))
        runCurrent()
        assertEquals(emptyList(), f.store("first").records.first())
        f.remote = { listOf(idle) }
        f.cache.value = listOf(run)
        runCurrent()
        assertEquals(listOf(ActivityRecord("s", ActivityKind.FINISHED, 100)), f.store("first").records.first())
    }

    @Test fun aFailedRefreshCreatesAGapAndRetriesEvenWhenTheCacheStaysStill() = runTest {
        val f = Fixture(this)
        runCurrent()
        f.remote = { throw IOException("offline") }
        f.cache.value = listOf(idle)
        runCurrent()
        f.remote = { listOf(run) }
        advanceTimeBy(1_001)
        assertEquals(3, f.calls)
        assertEquals(emptyList(), f.store("first").records.first())
    }

    @Test fun restoringAnInactiveWindowExposesItsEarlierHistoryWithoutAddingAnEvent() = runTest {
        val f = Fixture(this)
        val stopped = idle.copy(active = false, hasConversationContent = true)
        val archived = stopped.copy(metadata = stopped.metadata?.copy(lifecycleState = "archived"))
        f.cache.value = listOf(archived)
        f.remote = { listOf(archived) }
        runCurrent()
        val history = requireNotNull(f.recorder.history.value)
        assertTrue(history.sessionIds.isEmpty())
        val record = ActivityRecord("s", ActivityKind.APPROVAL, 40)
        history.store.append(listOf(record))
        f.remote = { listOf(stopped) }
        f.cache.value = listOf(stopped)
        runCurrent()
        assertEquals(setOf("s"), f.recorder.history.value?.sessionIds)
        assertEquals(listOf(record), history.store.records.first())
    }

    @Test fun changedIdentityInvalidatesBothInFlightObservationAndClear() = runTest {
        val f = Fixture(this)
        runCurrent()
        val initial = requireNotNull(f.recorder.history.value)
        val record = ActivityRecord("s", ActivityKind.QUESTION, 50)
        initial.store.append(listOf(record))
        f.remote = {
            f.authenticated = "second"
            listOf(run)
        }
        f.cache.value = listOf(idle)
        runCurrent()
        assertNull(f.recorder.history.value)
        f.name.value = "second"
        runCurrent()
        val next = requireNotNull(f.recorder.history.value)
        assertEquals("second", next.namespace)
        assertFalse(f.recorder.clear(initial.store))
        assertEquals(listOf(record), initial.store.records.first())
        assertEquals(emptyList(), next.store.records.first())
        next.store.append(listOf(record))
        assertTrue(f.recorder.clear(next.store))
        assertEquals(emptyList(), next.store.records.first())
        assertEquals(listOf(record), initial.store.records.first())
    }

    @Test fun visibleHistorySearchesCurrentTitlesAndSkipsGoneOrUnverifiedWindows() {
        val now = idle.copy(metadata = idle.metadata?.copy(name = "更新后的标题", flavor = "codex"))
        val hidden = idle.copy(id = "a", metadata = idle.metadata?.copy(lifecycleState = "archived"))
        val sessions = listOf(now, hidden, idle.copy(id = "other"))
        val request = ActivityRecord("s", ActivityKind.APPROVAL, 4)
        val finished = ActivityRecord("s", ActivityKind.FINISHED, 3)
        val records = listOf(request, finished, request.copy(sessionId = "a"), request.copy(sessionId = "gone"),
            request.copy(sessionId = "other"))
        fun filter(term: String, only: Boolean = false) =
            activityRows(records, sessions, setOf("s", "a", "gone"), term, only)
        val visible = listOf(ActivityRow(request, now), ActivityRow(finished, now))
        for (term in listOf("", "标题", "Repo", "CODEX")) assertEquals(visible, filter(term))
        assertEquals(visible.take(1), filter("审批"))
        assertEquals(visible.take(1), filter("", true))
        assertEquals(emptyList(), filter("停止", true))
    }

    @Test fun duplicateTimestampsKeepDistinctKeysAndTheSameAnchorAfterPrepending() {
        val event = ActivityRecord("s", ActivityKind.STARTED, 20)
        fun keys(count: Int) = activityRows(
            List(count) { event }, listOf(idle), setOf("s"), "", false,
        ).map { it.key }
        assertEquals(3, keys(3).toSet().size)
        assertEquals(keys(2), keys(3).drop(1))
    }
}

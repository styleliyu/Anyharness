package app.hapi.companion.feature.home

import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.store.SessionListStore
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SyncEvent
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class HomeSessionActionsTest {
    @Test
    fun `successful archive remains successful when refreshing the list fails`() = runTest {
        val store = RecordingStore(refreshError = IllegalStateException("offline"))

        store.archiveHomeSession("session-1")

        assertEquals(listOf("archive:session-1", "refresh"), store.requests)
    }

    @Test
    fun `archive failure reaches the caller without refreshing the list`() = runTest {
        val failure = IllegalStateException("session unavailable")
        val store = RecordingStore(archiveError = failure)

        assertEquals(failure, assertFailsWith<IllegalStateException> { store.archiveHomeSession("session-1") })
        assertEquals(listOf("archive:session-1"), store.requests)
    }

    @Test
    fun `home pin toggles project pin on and off`() = runTest {
        val store = RecordingStore()

        store.toggleHomeSessionPin("session-1", pinned = false)
        store.toggleHomeSessionPin("session-1", pinned = true)

        assertEquals(listOf("pin:session-1:project", "pin:session-1:none"), store.requests)
    }

    private class RecordingStore(
        private val archiveError: Exception? = null,
        private val refreshError: Exception? = null,
    ) : SessionListStore {
        val requests = mutableListOf<String>()
        override val sessions = MutableStateFlow(emptyList<SessionSummary>())

        override suspend fun archiveSession(sessionId: String) {
            requests += "archive:$sessionId"
            archiveError?.let { throw it }
        }

        override suspend fun refresh() {
            requests += "refresh"
            refreshError?.let { throw it }
        }

        override suspend fun setPinMode(sessionId: String, mode: String) {
            requests += "pin:$sessionId:$mode"
        }

        override fun scheduleRefresh() = error("Unexpected scheduled refresh")
        override suspend fun fullResync() = error("Unexpected resync")
        override fun applySessionEvent(scope: SseSubscriptionKey, event: SyncEvent) = error("Unexpected event")
        override suspend fun renameSession(sessionId: String, name: String) = error("Unexpected rename")
        override suspend fun deleteSession(sessionId: String) = error("Unexpected deletion")
        override suspend fun reopenSession(sessionId: String) = error("Unexpected reopen")
    }
}

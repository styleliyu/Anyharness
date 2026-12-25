package app.hapi.companion.feature.chat.composer

import app.hapi.companion.feature.chat.blocks.QuestionAnswerDraft
import app.hapi.protocol.wire.HapiJson
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class QuestionDraftStorageTest {
    private fun answer(text: String) = QuestionAnswerDraft(texts = mapOf(0 to text))
    private fun encoded(text: String) = HapiJson.encodeToString(QuestionAnswerDraft.serializer(), answer(text))

    @Test fun delayedRestoreIsSharedAndNoViewWritesAnUneditedSnapshot() = runTest {
        val drafts = MemoryDrafts()
        val gate = CompletableDeferred<Unit>()
        drafts.readGate = gate
        drafts.data["s:question:q"] = encoded("original")
        val storage = QuestionDraftStorage(drafts, this)
        val thread = storage.session("s").open("q")
        runCurrent()
        val inspector = storage.session("s").open("q")
        assertSame(thread, inspector)
        thread.edit { answer("late callback while loading") }
        assertNull(inspector.state.value)
        thread.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(answer("original"), inspector.state.value?.draft)
        assertEquals(1, drafts.reads)
        inspector.close()
        runCurrent()
        assertEquals(emptyList<String>(), drafts.writes)
    }

    @Test fun lateWriteCoalescesEditsAcrossNavigationAndReleasesAfterLastSave() = runTest {
        val drafts = MemoryDrafts()
        val gate = CompletableDeferred<Unit>()
        drafts.writeGate = gate
        val session = QuestionDraftStorage(drafts, this).session("s")
        val thread = session.open("q")
        runCurrent()
        thread.edit { answer("old") }
        runCurrent()
        val detail = session.open("q")
        detail.edit { answer("intermediate") }
        thread.close()
        detail.edit { answer("latest") }
        detail.close()
        runCurrent()
        assertEquals(listOf(encoded("old")), drafts.writes)
        val capsule = session.open("q")
        assertSame(thread, capsule)
        assertEquals(answer("latest"), capsule.state.value?.draft)
        capsule.close()
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(encoded("old"), encoded("latest")), drafts.writes)
        val reopened = session.open("q")
        assertNotSame(thread, reopened)
        runCurrent()
        assertEquals(answer("latest"), reopened.state.value?.draft)
        reopened.close()
    }

    @Test fun failedReadsNeverOverwriteOriginalAndFailedWritesCanRetry() = runTest {
        val drafts = MemoryDrafts()
        drafts.failRead = true
        drafts.data["s:question:q"] = encoded("old")
        val session = QuestionDraftStorage(drafts, this).session("s")
        val entry = session.open("q")
        runCurrent()
        assertEquals(QuestionDraftStorage.Failure.Read, entry.state.value?.failure)
        drafts.failRead = false
        entry.retry()
        runCurrent()
        assertEquals(answer("old"), entry.state.value?.draft)
        drafts.failWrite = true
        entry.edit { answer("new") }
        runCurrent()
        assertEquals(QuestionDraftStorage.Failure.Write, entry.state.value?.failure)
        assertEquals(encoded("old"), drafts.data["s:question:q"])
        drafts.failWrite = false
        entry.retry()
        runCurrent()
        assertNull(entry.state.value?.failure)
        assertEquals(encoded("new"), drafts.data["s:question:q"])
        entry.close()

        drafts.data["s:question:q"] = "{"
        val damaged = session.open("q")
        runCurrent()
        damaged.edit { answer("one-off") }
        assertFalse(checkNotNull(damaged.state.value).canRetry)
        damaged.retry()
        runCurrent()
        assertEquals(answer("one-off"), damaged.state.value?.draft)
        damaged.close()
        runCurrent()
        assertEquals("{", drafts.data["s:question:q"])
    }

    @Test fun hubSwitchWaitsForBothInFlightAndCoalescedWritesBeforeCancellingTheHub() = runTest {
        val hub = CoroutineScope(coroutineContext + Job(coroutineContext[Job]))
        val drafts = MemoryDrafts()
        val first = CompletableDeferred<Unit>()
        val last = CompletableDeferred<Unit>()
        drafts.writeGate = first
        val storage = QuestionDraftStorage(drafts, hub)
        val entry = storage.session("s").open("q")
        runCurrent()
        entry.edit { answer("first") }
        runCurrent()
        entry.edit { answer("intermediate") }
        val switching = async {
            val success = storage.flushForClose()
            hub.cancel()
            success
        }
        runCurrent()
        assertFalse(switching.isCompleted)
        entry.edit { answer("last") }
        entry.close()
        drafts.writeGate = last
        first.complete(Unit)
        runCurrent()
        assertFalse(switching.isCompleted)
        assertEquals(encoded("first"), drafts.data["s:question:q"])
        assertEquals(listOf(encoded("first"), encoded("last")), drafts.writes)
        last.complete(Unit)
        assertTrue(switching.await())
        assertEquals(encoded("last"), drafts.data["s:question:q"])
    }

    @Test fun hubSwitchRetriesFailedWritesOnceAndNeverWritesOverAnUnreadDraft() = runTest {
        val drafts = MemoryDrafts()
        val storage = QuestionDraftStorage(drafts, this)
        drafts.data["s:question:broken"] = "{"
        val broken = storage.session("s").open("broken")
        val failed = storage.session("s").open("failed")
        runCurrent()
        broken.edit { answer("one-off") }
        drafts.failWrite = true
        failed.edit { answer("retry") }
        runCurrent()
        drafts.failWrite = false
        assertTrue(storage.flushForClose())
        assertEquals("{", drafts.data["s:question:broken"])
        assertEquals(encoded("retry"), drafts.data["s:question:failed"])
        assertEquals(List(2) { encoded("retry") }, drafts.writes)
    }

    @Test fun aPermanentFailureDuringHubSwitchIsReportedEvenAfterTheLastViewCloses() = runTest {
        val drafts = MemoryDrafts()
        val gate = CompletableDeferred<Unit>()
        drafts.writeGate = gate
        drafts.failWrite = true
        val storage = QuestionDraftStorage(drafts, this)
        val entry = storage.session("s").open("q")
        runCurrent()
        entry.edit { answer("unsaved") }
        entry.close()
        val switching = async { storage.flushForClose() }
        runCurrent()
        gate.complete(Unit)
        assertFalse(switching.await())
        assertEquals(2, drafts.writes.size)
        assertEquals(QuestionDraftStorage.Failure.Write, entry.state.value?.failure)
    }

    @Test fun hubsSessionsAndRequestsRemainIndependent() = runTest {
        val drafts = MemoryDrafts()
        val storage = QuestionDraftStorage(drafts, this)
        val first = storage.session("first").open("q")
        val second = storage.session("second").open("q")
        val other = storage.session("first").open("other")
        val remote = MemoryDrafts()
        val sameIds = QuestionDraftStorage(remote, this).session("first").open("q")
        runCurrent()
        first.edit { answer("first") }
        second.edit { answer("second") }
        other.edit { answer("other") }
        sameIds.edit { answer("another hub") }
        runCurrent()
        assertEquals(encoded("first"), drafts.data["first:question:q"])
        assertEquals(encoded("second"), drafts.data["second:question:q"])
        assertEquals(encoded("other"), drafts.data["first:question:other"])
        assertEquals(encoded("another hub"), remote.data["first:question:q"])
        first.close()
        second.close()
        other.close()
        sameIds.close()
    }

    private class MemoryDrafts : ChatDrafts {
        val data = mutableMapOf<String, String>()
        val writes = mutableListOf<String>()
        var reads = 0
        var readGate: CompletableDeferred<Unit>? = null
        var writeGate: CompletableDeferred<Unit>? = null
        var failRead = false
        var failWrite = false

        override suspend fun load(sessionId: String): String? {
            reads++
            readGate?.await()
            if (failRead) throw IOException("read")
            return data[sessionId]
        }

        override suspend fun save(sessionId: String, text: String) {
            writes += text
            writeGate?.await()
            if (failWrite) throw IOException("write")
            data[sessionId] = text
        }

        override fun hold(sessionId: String, draft: PendingDraft) = error("Unexpected composer operation")
        override fun resume(sessionId: String): PendingDraft? = error("Unexpected composer operation")
        override suspend fun clear(sessionId: String) = error("Unexpected clear")
        override suspend fun move(fromSessionId: String, toSessionId: String) = error("Unexpected move")
        override suspend fun appendSharedText(sessionId: String, requestId: String, currentText: String, text: String): String =
            error("Unexpected share")
    }
}

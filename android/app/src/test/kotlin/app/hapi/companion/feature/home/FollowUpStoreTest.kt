package app.hapi.companion.feature.home

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.companion.testPreferencesDataStore
import app.hapi.data.sse.ConnectionState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import java.io.File
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Rule
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class FollowUpStoreTest {
    @get:Rule val tmp = TemporaryFolder()
    private val window = SessionSummary(
        "s", active = false, hasConversationContent = true, createdAt = 42, metadataVersion = 3,
        metadata = SessionSummaryMetadata(path = "D:/Repo", machineId = "desktop", name = "private title"),
    )
    private fun online(epoch: Long) = ConnectionState(ConnectionState.Phase.Connected, epoch = epoch)

    private class Storage(private val disk: DataStore<Preferences>) : DataStore<Preferences> {
        var failRead = false
        var failWrite = false
        var beforeEdit: suspend () -> Unit = {}
        override val data: Flow<Preferences>
            get() = if (failRead) flow { throw IOException("read") } else disk.data

        override suspend fun updateData(transform: suspend (Preferences) -> Preferences): Preferences {
            if (failWrite) throw IOException("write")
            beforeEdit()
            return disk.updateData(transform)
        }
    }

    private inner class Fixture(private val scope: TestScope) {
        val prefs = Storage(testPreferencesDataStore(scope.backgroundScope, File(tmp.root, "follow.preferences_pb")))
        val namespace = MutableStateFlow<String?>("main")
        var authenticated: String? = "main"
        val connection = MutableStateFlow(online(1))
        val sessions = MutableStateFlow(listOf(window))
        var time = 100L
        fun store(hub: String = "https://hub:8443") = FollowUpStore(
            prefs, hub, scope.backgroundScope, namespace, connection, sessions,
            authenticatedNamespace = { authenticated }, now = { time },
        )
        val follow = store()
        val state get() = follow.state.value
        suspend fun key() = stringPreferencesKey(prefs.data.first().asMap().keys.single().name)
        suspend fun raw() = prefs.data.first().asMap().values.single() as String
    }

    @Test fun storesOnlyTheMarkAndOptionalNoteAndRejectsStaleEdits() = runTest {
        val f = Fixture(this)
        assertFalse(f.follow.isCurrent(f.state))
        runCurrent()
        val empty = f.state
        assertTrue(f.follow.isCurrent(empty))
        val note = "  私人备注\n回看  "
        assertNull(f.follow.save(window, note, empty))
        val saved = f.state
        assertEquals(FollowUpEntry("s", note, 100), saved.entries["s"])
        assertFalse(saved.toString().contains("私人备注"))
        val raw = Json.parseToJsonElement(f.raw()).jsonObject
        assertEquals(setOf("entries", "revision"), raw.keys)
        assertEquals(setOf("sessionId", "note", "updatedAt"), raw.getValue("entries").jsonArray.single().jsonObject.keys)
        assertFalse(f.raw().contains("private title"))
        assertNotNull(f.follow.save(window, "old", empty))
        f.time = 200L
        assertNull(f.follow.save(window, "", saved))
        assertNotNull(f.follow.complete(window.id, saved))
        assertNotNull(f.follow.clear(saved))
        val reopened = f.store().state.first { it.loaded }
        assertEquals(FollowUpEntry("s", "", 200), reopened.entries["s"])
        assertNotNull(f.follow.clear(reopened))
        assertNull(f.follow.clear(f.state))
        assertTrue(f.state.entries.isEmpty())
        assertTrue(f.state.revision > reopened.revision)
        assertFalse(f.raw().contains("私人备注"))
        assertNotNull(f.follow.save(window, "late", empty))
    }

    @Test fun sameSessionIdIsIsolatedByHubAndAccountIncludingDelimiters() = runTest {
        val f = Fixture(this)
        val second = f.store("https://hub")
        runCurrent()
        assertNull(f.follow.save(window, "first", f.state))
        val first = f.state
        f.namespace.value = "8443:main"
        f.authenticated = "8443:main"
        assertFalse(f.follow.isCurrent(first))
        runCurrent()
        assertTrue(second.state.value.entries.isEmpty())
        assertTrue(f.state.entries.isEmpty())
        assertNull(second.save(window, "other hub", second.state.value))
        assertNull(f.follow.save(window, "other account", f.state))
        assertNull(f.follow.clear(f.state))
        assertEquals("other hub", second.state.value.entries["s"]?.note)
        f.namespace.value = "main"
        f.authenticated = "main"
        runCurrent()
        assertEquals(first.entries, f.state.entries)
        assertNotNull(f.follow.clear(first))
        assertTrue(second.state.value.entries.isEmpty())
    }

    @Test fun onlyCurrentOnlineIdentityMayWriteEvenWhenTheOperationWasQueued() = runTest {
        val f = Fixture(this)
        runCurrent()
        assertNull(f.follow.save(window, "保留", f.state))
        val saved = f.state
        f.authenticated = null
        assertFalse(f.follow.isCurrent(saved))
        assertNotNull(f.follow.clear(saved))
        f.authenticated = "main"
        f.prefs.beforeEdit = { f.connection.value = online(2) }
        assertNotNull(f.follow.complete("s", saved))
        f.prefs.beforeEdit = {}
        runCurrent()
        assertNotNull(f.follow.clear(saved))
        f.connection.value = ConnectionState()
        runCurrent()
        assertTrue(f.follow.isCurrent(f.state))
        assertEquals(saved.entries, f.state.entries)
        assertNotNull(f.follow.save(window, "离线", f.state))
        assertNotNull(f.follow.complete("s", f.state))
        assertNotNull(f.follow.clear(f.state))
        f.connection.value = online(3)
        runCurrent()
        f.prefs.beforeEdit = { f.authenticated = "other" }
        assertNotNull(f.follow.clear(f.state))
        assertEquals(saved.entries, f.state.entries)
    }

    @Test fun changedAndMissingWindowsCannotBeEditedButExplicitCompletionIsAvailable() = runTest {
        val f = Fixture(this)
        runCurrent()
        assertNull(f.follow.save(window, "", f.state))
        val saved = f.state
        val metadata = requireNotNull(window.metadata)
        for (changed in listOf(
            window.copy(metadataVersion = 4), window.copy(createdAt = 43),
            window.copy(metadata = metadata.copy(path = "D:/Other")),
            window.copy(metadata = metadata.copy(machineId = "other")),
            window.copy(metadata = metadata.copy(lifecycleState = "archived")),
        )) {
            f.sessions.value = listOf(changed)
            assertNotNull(f.follow.save(window, "changed", saved))
        }
        f.sessions.value = emptyList()
        runCurrent()
        assertEquals(saved.entries, f.state.entries)
        assertNotNull(f.follow.save(window, "missing", saved))
        assertNotNull(f.follow.complete("not-marked", saved))
        assertNull(f.follow.complete(window.id, saved))
        assertTrue(f.state.entries.isEmpty())
    }

    @Test fun fullListNeverEvictsAndUnicodeNotesAreNeverCutShort() = runTest {
        val f = Fixture(this)
        runCurrent()
        val limit = FollowUpStore.NOTE_LIMIT
        val note = "🎯".repeat(limit)
        assertEquals(limit, FollowUpStore.noteLength(note))
        assertNotNull(f.follow.save(window, note + " ", f.state))
        assertNull(f.follow.save(window, note, f.state))
        assertEquals(note, f.state.entries["s"]?.note)
        val key = f.key()
        val entries = List(FollowUpStore.MAX_ENTRIES) { FollowUpEntry("s-$it", "", 1L) }
        val encoded = Json.encodeToString(ListSerializer(FollowUpEntry.serializer()), entries)
        f.prefs.edit { it[key] = """{"revision":2,"entries":$encoded}""" }
        runCurrent()
        val full = f.state
        assertEquals(FollowUpStore.MAX_ENTRIES, full.entries.size)
        assertNotNull(f.follow.save(window, "new", full))
        assertEquals(full.entries, f.state.entries)
        val existing = window.copy(id = "s-0")
        f.sessions.value = listOf(existing)
        assertNull(f.follow.save(existing, "edited", f.state))
        assertEquals("edited", f.state.entries["s-0"]?.note)
        assertEquals(full.entries.keys, f.state.entries.keys)
    }

    @Test fun brokenStorageDoesNotBecomeAnEmptyListAndRetryRestoresTheOriginal() = runTest {
        val f = Fixture(this)
        runCurrent()
        assertNull(f.follow.save(window, "original", f.state))
        val key = f.key()
        val raw = f.raw()
        val saved = f.state
        f.prefs.failWrite = true
        assertNotNull(f.follow.save(window, "edit", saved))
        assertEquals(saved, f.state)
        f.prefs.failWrite = false
        f.prefs.failRead = true
        f.follow.retry()
        runCurrent()
        assertTrue(f.state.loadFailed)
        assertFalse(f.state.loaded)
        assertFalse(f.follow.isCurrent(f.state))
        assertNotNull(f.follow.clear(saved))
        f.prefs.failRead = false
        f.follow.retry()
        runCurrent()
        assertEquals(saved.entries, f.state.entries)
        assertEquals(raw, f.raw())
        val entry = """{"sessionId":"s","note":"","updatedAt":10}"""
        for (broken in listOf("bad-json", """{"revision":2,"entries":[$entry,$entry]}""")) {
            f.prefs.edit { it[key] = broken }
            runCurrent()
            assertTrue(f.state.loadFailed)
            assertFalse(f.state.loaded)
            assertNotNull(f.follow.save(window, "overwrite", f.state))
            assertNotNull(f.follow.clear(f.state))
            assertEquals(broken, f.raw())
        }
    }

    @Test fun competingEditsToTheSameRevisionHaveOneWinner() = runTest {
        val f = Fixture(this)
        val other = f.store()
        runCurrent()
        val first = f.state
        val second = other.state.value
        val a = async { f.follow.save(window, "a", first) }
        val b = async { other.save(window, "b", second) }
        val results = listOf(a.await(), b.await())
        assertEquals(1, results.count { it == null })
        runCurrent()
        assertEquals(f.state.entries, other.state.value.entries)
        assertEquals(if (results.first() == null) "a" else "b", f.state.entries["s"]?.note)
    }

    @Test fun cleanupWaitsForPendingSavesAndBlocksChangesUntilItFinishes() = runTest {
        val f = Fixture(this)
        runCurrent()
        val reviewed = f.state
        val resumeWrite = CompletableDeferred<Unit>()
        f.prefs.beforeEdit = { resumeWrite.await() }
        val save = async { f.follow.save(window, "保留", reviewed) }
        runCurrent()
        val cleanup = async {
            f.follow.withCleanupLock {
                assertFalse(f.follow.isCurrent(reviewed))
                assertNotNull(f.follow.save(window, "edit", f.state))
                assertNotNull(f.follow.complete(window.id, f.state))
                assertNotNull(f.follow.clear(f.state))
            }
        }
        runCurrent()
        assertFalse(cleanup.isCompleted)
        resumeWrite.complete(Unit)
        assertNull(save.await())
        cleanup.await()
        assertEquals("保留", f.state.entries[window.id]?.note)
        assertNull(f.follow.complete(window.id, f.state))
    }
}

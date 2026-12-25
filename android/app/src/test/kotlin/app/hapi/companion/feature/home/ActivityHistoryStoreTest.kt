package app.hapi.companion.feature.home

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.companion.testPreferencesDataStore
import java.io.File
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class ActivityHistoryStoreTest {
    @get:Rule val tmp = TemporaryFolder()

    private suspend fun withStore(block: suspend (DataStore<Preferences>) -> Unit) {
        val job = SupervisorJob()
        val file = File(tmp.root, "history.preferences_pb")
        try {
            block(testPreferencesDataStore(CoroutineScope(Dispatchers.IO + job), file))
        } finally {
            job.cancelAndJoin()
        }
    }

    private fun history(store: DataStore<Preferences>) = ActivityHistoryStore(store, "https://hub:8443", "main")

    @Test fun newBatchesPrecedeOlderOnesAndKeepTheirOrderAfterRestart() = runTest {
        val old = ActivityRecord("a", ActivityKind.STARTED, 100)
        val next = listOf(
            ActivityRecord("a", ActivityKind.FINISHED, 150),
            ActivityRecord("b", ActivityKind.REQUESTED, 150),
        )
        withStore { store ->
            val history = history(store)
            history.append(emptyList())
            assertTrue(store.data.first().asMap().isEmpty())
            history.append(listOf(old))
            history.append(next)
            assertEquals(next + old, history.records.first())
        }
        withStore { store ->
            assertEquals(next + old, history(store).records.first())
        }
    }

    @Test fun clearingOnlyRemovesTheSelectedHubAndNamespaceEvenWithDelimiters() = runTest {
        val others = listOf("https://hub:8443" to "other", "https://other" to "main", "https://hub" to "8443:main")
        val event = ActivityRecord("same-id", ActivityKind.RESOLVED, 10)
        val unrelated = stringPreferencesKey("other_setting")
        withStore { store ->
            store.edit { it[unrelated] = "keep" }
            history(store).append(listOf(event))
            for ((hub, namespace) in others) {
                val other = ActivityHistoryStore(store, hub, namespace)
                assertEquals(emptyList(), other.records.first())
                other.append(listOf(event.copy(kind = ActivityKind.STARTED)))
            }
            assertEquals(listOf(event), history(store).records.first())
            history(store).clear()
        }
        withStore { store ->
            assertEquals(emptyList(), history(store).records.first())
            assertEquals("keep", store.data.first()[unrelated])
            for ((hub, namespace) in others) {
                val other = ActivityHistoryStore(store, hub, namespace)
                assertEquals(listOf(event.copy(kind = ActivityKind.STARTED)), other.records.first())
            }
        }
    }

    @Test fun oversizedAndSubsequentBatchesPersistAtMostTwoHundredRecords() = runTest {
        val batch = List(230) { ActivityRecord("s-$it", ActivityKind.STARTED, 1) }
        val recent = List(7) { ActivityRecord("s-$it", ActivityKind.FINISHED, 2) }
        val expected = (recent + batch).take(200)
        withStore { store ->
            val history = history(store)
            history.append(batch)
            assertEquals(batch.take(200), history.records.first())
            history.append(recent)
            val encoded = store.data.first().asMap().values.single() as String
            val stored = Json.parseToJsonElement(encoded) as JsonArray
            assertEquals(200, stored.size)
            val fields = setOf("sessionId", "kind", "observedAt")
            assertTrue(stored.all { it.jsonObject.keys == fields })
        }
        withStore { store ->
            assertEquals(expected, history(store).records.first())
        }
    }

    @Test fun concurrentAppendsPreserveBothCompleteBatches() = runTest {
        val first = List(3) { ActivityRecord("a$it", ActivityKind.REQUESTED, 100) }
        val second = List(4) { ActivityRecord("b$it", ActivityKind.STARTED, 100) }
        withStore { store ->
            val one = async { history(store).append(first) }
            val two = async { history(store).append(second) }
            one.await()
            two.await()
            val result = history(store).records.first()
            assertTrue(result == first + second || result == second + first)
        }
    }

    @Test fun unreadableHistoryIsPreservedUntilExplicitClear() = runTest {
        val batch = listOf(ActivityRecord("a", ActivityKind.STARTED, 100))
        withStore { store ->
            val history = history(store)
            history.append(batch)
            val key = stringPreferencesKey(store.data.first().asMap().keys.single().name)
            store.edit { it[key] = "invalid-json" }
            assertEquals(null, history.records.first())
            assertFailsWith<IOException> { history.append(batch) }
            assertEquals("invalid-json", store.data.first()[key])
            history.clear()
            history.append(batch)
            assertEquals(batch, history.records.first())
        }
    }
}

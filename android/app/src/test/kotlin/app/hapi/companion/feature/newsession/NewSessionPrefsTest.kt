package app.hapi.companion.feature.newsession

import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.companion.testPreferencesDataStore
import app.hapi.protocol.wire.HapiJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

/**
 * Launch-preference storage round-trips against a real temp-file Preferences
 * DataStore (pure JVM), including the cold-start reload, legacy-blob
 * tolerance (stored JSON without the new field) and corrupt-blob fallback —
 * the same degradation contract as the roster/theme prefs.
 */
class NewSessionPrefsTest {

    private val account = LaunchAccount("owner-a", "default")
    @get:Rule
    val tmp = TemporaryFolder()

    private fun newScope(): CoroutineScope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    private fun storeFile(name: String): File = File(tmp.root, "$name.preferences_pb")

    private fun sampleLaunchSettings(): Map<String, Map<String, PreferredLaunchSettings>> = mapOf(
        "m1" to mapOf(
            "claude" to PreferredLaunchSettings(model = "opus", effort = "high", permissionMode = "plan"),
            "codex" to PreferredLaunchSettings(
                model = "gpt-5.2-codex",
                modelReasoningEffort = "high",
                permissionMode = "read-only",
            ),
        ),
        "m2" to mapOf(
            "claude" to PreferredLaunchSettings(), // dimension isolation: m2 has no opinion yet
        ),
    )

    @Test
    fun `launch settings round-trip per machine and agent and survive a cold start`() = runTest {
        val file = storeFile("launch")
        val data = NewSessionPrefsData(
            lastMachineId = "m1",
            recentPaths = mapOf("m1" to listOf("/data/github/hapi")),
            launchSettings = sampleLaunchSettings(),
        )

        val firstScope = newScope()
        try {
            val prefs = DataStoreNewSessionPrefs(testPreferencesDataStore(firstScope, file), account)
            prefs.writePrefs(data)
            assertEquals(data, prefs.readPrefs())
        } finally {
            firstScope.coroutineContext[Job]?.cancelAndJoin()
        }

        // "Second process": a fresh DataStore over the same file.
        val secondScope = newScope()
        try {
            val prefs = DataStoreNewSessionPrefs(testPreferencesDataStore(secondScope, file), account)
            assertEquals(data, prefs.readPrefs())
        } finally {
            secondScope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `a late quick launch completion keeps the new full form permission and any newer draft`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("concurrent-launch"))
            val full = DataStoreNewSessionPrefs(dataStore, account)
            val quick = DataStoreNewSessionPrefs(dataStore, account)
            val before = QuickLaunchApproval.resolve(quick.readPrefs(), "m1", "codex")
            assertEquals("按需审批", before.description)
            val newer = NewSessionPrefsData(launchSettings = sampleLaunchSettings())
            val draft = NewSessionForm(machineId = "m1", directory = "/later", permissionMode = "yolo")
            full.writePrefs(newer)
            full.writeDraft(draft)
            val paths = mapOf("m1" to listOf("/first"))
            quick.updatePrefs { it.copy(recentPaths = paths) }
            assertEquals(newer.copy(recentPaths = paths), full.readPrefs())
            assertEquals("只读", QuickLaunchApproval.resolve(quick.readPrefs(), "m1", "codex").description)
            assertEquals(draft, full.readDraft())
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `unassigned draft and launch defaults stay intact without being claimed by either account`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("unassigned"))
            val oldPrefs = stringPreferencesKey("new_session_prefs")
            val oldDraft = stringPreferencesKey("new_session_draft")
            val config = """{"lastMachineId":"m1","recentPaths":{"m1":["/private"]}}"""
            val draft = """{"machineId":"m1","directory":"/private","permissionMode":"yolo"}"""
            dataStore.edit {
                it[oldPrefs] = config
                it[oldDraft] = draft
            }
            val a = DataStoreNewSessionPrefs(dataStore, account)
            val b = DataStoreNewSessionPrefs(dataStore, LaunchAccount("owner-b", "default"))
            assertTrue(a.hasUnassignedDraft())
            assertNull(a.readDraft())
            assertEquals(NewSessionPrefsData(), a.readPrefs())
            val form = NewSessionForm(machineId = "m1", directory = "/account-a")
            val prefs = NewSessionPrefsData(lastMachineId = "m1", launchSettings = sampleLaunchSettings())
            a.writeDraft(form)
            a.writePrefs(prefs)
            assertNull(b.readDraft())
            assertEquals(NewSessionPrefsData(), b.readPrefs())
            b.writeDraft(form.copy(directory = "/account-b"))
            b.clearDraft()
            assertEquals(form, a.readDraft())
            assertEquals(prefs, a.readPrefs())
            a.clearDraft()
            val stored = dataStore.data.first()
            assertEquals(config, stored[oldPrefs])
            assertEquals(draft, stored[oldDraft])
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `a detached holder cannot clear or overwrite its draft after switching away`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("changed"))
            var current = true
            val owner = DataStoreNewSessionPrefs(dataStore, account) { current }
            val draft = NewSessionForm(machineId = "one", directory = "/original")
            owner.writeDraft(draft)
            current = false
            owner.writeDraft(draft.copy(directory = "/late"))
            owner.writePrefs(NewSessionPrefsData(lastMachineId = "other"))
            owner.updatePrefs { error("a detached account must not apply late launch settings") }
            owner.clearDraft()
            val restored = DataStoreNewSessionPrefs(dataStore, account)
            assertEquals(draft, restored.readDraft())
            assertEquals(NewSessionPrefsData(), restored.readPrefs())
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `a scoped blob without launch settings decodes with empty defaults`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("legacy"))
            val prefs = DataStoreNewSessionPrefs(dataStore, account)
            // The pre-launch-prefs shape: no `launchSettings` field at all.
            dataStore.edit {
                it[prefs.prefsKey] =
                    """{"lastMachineId":"m1","recentPaths":{"m1":["/data/github/hapi"]}}"""
            }
            assertEquals("m1", prefs.readPrefs().lastMachineId)
            assertEquals(mapOf("m1" to listOf("/data/github/hapi")), prefs.readPrefs().recentPaths)
            assertEquals(emptyMap(), prefs.readPrefs().launchSettings)
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `corrupt prefs blob falls back to empty defaults`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("junk"))
            val prefs = DataStoreNewSessionPrefs(dataStore, account)
            // Garbage JSON, and a launchSettings shape that is not a map of
            // maps — both must degrade to the empty defaults, never crash.
            dataStore.edit {
                it[prefs.prefsKey] = """{"lastMachineId":"m1","launchSettings":"nope"}"""
            }
            assertEquals(NewSessionPrefsData(), prefs.readPrefs())

            dataStore.edit {
                it[prefs.prefsKey] = "not json {{{"
            }
            assertEquals(NewSessionPrefsData(), prefs.readPrefs())
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `corrupt launch entry inside the map falls back to empty defaults`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("entry"))
            val prefs = DataStoreNewSessionPrefs(dataStore, account)
            // A single malformed entry (model is a number) breaks the whole
            // blob decode → full defaults, matching the DirectoryExpandPrefs
            // degrade contract.
            dataStore.edit {
                it[prefs.prefsKey] =
                    """{"lastMachineId":"m1","launchSettings":{"m1":{"claude":{"model":42}}}}"""
            }
            assertEquals(NewSessionPrefsData(), prefs.readPrefs())
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `round-tripped launch entries decode with all four fields intact`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("fields"))
            val prefs = DataStoreNewSessionPrefs(dataStore, account)
            prefs.writePrefs(NewSessionPrefsData(launchSettings = sampleLaunchSettings()))
            val claude = prefs.readPrefs().launchSettings.getValue("m1").getValue("claude")
            assertEquals("opus", claude.model)
            assertEquals("high", claude.effort)
            assertEquals("default", claude.modelReasoningEffort)
            assertEquals("plan", claude.permissionMode)

            // The serialized shape keeps permissionMode absent (not
            // "default") for flavors that do not remember it — null
            // round-trips as null, and sentinel-only entries stay compact
            // (HapiJson encodes no defaults).
            val json = HapiJson.encodeToString(
                PreferredLaunchSettings.serializer(),
                PreferredLaunchSettings(model = "sonnet"),
            )
            assertEquals("""{"model":"sonnet"}""", json)
            assertEquals(
                PreferredLaunchSettings(model = "sonnet"),
                HapiJson.decodeFromString(PreferredLaunchSettings.serializer(), json),
            )
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }
}

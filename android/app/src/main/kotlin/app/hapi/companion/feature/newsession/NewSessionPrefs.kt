package app.hapi.companion.feature.newsession

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.protocol.wire.HapiJson
import java.io.IOException
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.serialization.Serializable

/**
 * Create-form persistence: last-used machine + per-machine recent paths
 * (web `useRecentPaths`, localStorage → DataStore here) and the in-progress
 * form draft (web `newSessionFormDraft.ts`, sessionStorage → DataStore) so
 * backing out of the screen loses nothing.
 */
@Serializable
data class NewSessionPrefsData(
    val lastMachineId: String? = null,
    /** Machine id → most-recent-first spawn directories (cap [NewSessionLogic.MAX_RECENT_PATHS]). */
    val recentPaths: Map<String, List<String>> = emptyMap(),
    /** Last successful full-form launch by computer and agent, independent of the current draft. */
    val launchSettings: Map<String, Map<String, PreferredLaunchSettings>> = emptyMap(),
)

/**
 * Remembered launch defaults for one `(machineId, agentFlavor)` pair — the
 * DataStore port of web `PreferredLaunchSettings`
 * (`web/src/components/NewSession/preferences.ts`). Field defaults mirror the
 * [NewSessionForm] sentinels; `cursorSelectedBase` is deliberately absent
 * (no Android picker — web-only field).
 */
@Serializable
data class PreferredLaunchSettings(
    /** `'auto'` = no explicit model. */
    val model: String = "auto",
    /** Claude launch effort; `'auto'` = omit. */
    val effort: String = "auto",
    /** Codex-family reasoning effort; `'default'` = omit. */
    val modelReasoningEffort: String = "default",
    /**
     * Only written for shared-permission-mode flavors
     * ([NewSessionLogic.usesSharedPermissionModeState]); null otherwise.
     */
    val permissionMode: String? = null,
)

interface NewSessionPrefs {
    suspend fun readPrefs(): NewSessionPrefsData
    suspend fun writePrefs(data: NewSessionPrefsData)
    suspend fun updatePrefs(change: (NewSessionPrefsData) -> NewSessionPrefsData): NewSessionPrefsData {
        val updated = change(readPrefs())
        writePrefs(updated)
        return updated
    }

    /** Null when no draft is stored (or it fails to decode). */
    suspend fun readDraft(): NewSessionForm?
    suspend fun writeDraft(draft: NewSessionForm)
    suspend fun clearDraft()
    suspend fun hasUnassignedDraft(): Boolean = false
}

/**
 * The old app-wide entries have no trustworthy account information. Leave them
 * intact without loading their paths, drafts or permission defaults into a new account.
 */
internal class DataStoreNewSessionPrefs(
    private val dataStore: DataStore<Preferences>,
    account: LaunchAccount,
    private val isCurrent: () -> Boolean = { true },
) : NewSessionPrefs {
    internal val prefsKey = stringPreferencesKey("new_session_prefs_v2:${account.key}")
    private val draftKey = stringPreferencesKey("new_session_draft_v2:${account.key}")

    override suspend fun hasUnassignedDraft(): Boolean = read(legacyDraftKey) != null

    override suspend fun readPrefs(): NewSessionPrefsData =
        decode(read(prefsKey), NewSessionPrefsData.serializer()) ?: NewSessionPrefsData()

    override suspend fun writePrefs(data: NewSessionPrefsData) {
        dataStore.edit {
            if (isCurrent()) it[prefsKey] = HapiJson.encodeToString(NewSessionPrefsData.serializer(), data)
        }
    }

    // Another launch may have updated permissions while the current request was in flight.
    override suspend fun updatePrefs(change: (NewSessionPrefsData) -> NewSessionPrefsData): NewSessionPrefsData {
        val serializer = NewSessionPrefsData.serializer()
        val result = dataStore.edit { values ->
            if (isCurrent()) {
                val latest = decode(values[prefsKey], serializer) ?: NewSessionPrefsData()
                values[prefsKey] = HapiJson.encodeToString(serializer, change(latest))
            }
        }
        return decode(result[prefsKey], serializer) ?: NewSessionPrefsData()
    }

    override suspend fun readDraft(): NewSessionForm? =
        decode(read(draftKey), NewSessionForm.serializer())

    override suspend fun writeDraft(draft: NewSessionForm) {
        dataStore.edit {
            if (isCurrent()) it[draftKey] = HapiJson.encodeToString(NewSessionForm.serializer(), draft)
        }
    }

    override suspend fun clearDraft() {
        dataStore.edit { if (isCurrent()) it.remove(draftKey) }
    }

    private suspend fun read(key: Preferences.Key<String>): String? =
        dataStore.data
            .catch { error -> if (error is IOException) emit(emptyPreferences()) else throw error }
            .first()[key]

    private fun <T> decode(raw: String?, serializer: kotlinx.serialization.KSerializer<T>): T? {
        if (raw.isNullOrEmpty()) return null
        return try {
            HapiJson.decodeFromString(serializer, raw)
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        private val legacyDraftKey = stringPreferencesKey("new_session_draft")
    }
}

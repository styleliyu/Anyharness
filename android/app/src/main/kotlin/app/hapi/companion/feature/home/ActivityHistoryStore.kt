package app.hapi.companion.feature.home

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import java.io.IOException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

internal class ActivityHistoryStore(
    private val dataStore: DataStore<Preferences>,
    hubUrl: String,
    namespace: String,
) {
    private val key = stringPreferencesKey(
        "activity_history_v1:" + Json.encodeToString(ListSerializer(String.serializer()), listOf(hubUrl, namespace)),
    )
    private val serializer = ListSerializer(ActivityRecord.serializer())

    val records: Flow<List<ActivityRecord>?> = dataStore.data
        .map { it[key] }
        .distinctUntilChanged()
        .map(::decode)
        .catch { error -> if (error is IOException) emit(null) else throw error }

    suspend fun append(batch: List<ActivityRecord>) {
        if (batch.isEmpty()) return
        val newest = batch.take(LIMIT)
        dataStore.edit { prefs ->
            val previous = decode(prefs[key]) ?: throw IOException("无法读取本机活动记录")
            val retained = newest + previous.take(LIMIT - newest.size)
            prefs[key] = Json.encodeToString(serializer, retained)
        }
    }

    suspend fun clear() {
        dataStore.edit { it.remove(key) }
    }

    private fun decode(encoded: String?): List<ActivityRecord>? {
        if (encoded == null) return emptyList()
        return try {
            Json.decodeFromString(serializer, encoded).take(LIMIT)
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    private companion object {
        const val LIMIT = 200
    }
}

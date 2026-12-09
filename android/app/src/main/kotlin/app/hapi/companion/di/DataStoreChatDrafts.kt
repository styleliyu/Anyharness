package app.hapi.companion.di

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.appendSharedText
import app.hapi.companion.feature.share.ShareInbox
import kotlinx.coroutines.flow.first

/**
 * Process-wide drafts DataStore. Separate from `hapi_prefs` so bursty
 * draft writes never contend with the hub roster file.
 */
internal val Context.chatDraftsDataStore: DataStore<Preferences> by preferencesDataStore(name = "chat_drafts")

/**
 * [ChatDrafts] over a Preferences DataStore, keys scoped `draft:<hub>:<id>`
 * so multiple paired hubs never collide on a session id.
 */
class DataStoreChatDrafts(
    private val dataStore: DataStore<Preferences>,
    private val hubKey: String,
) : ChatDrafts {
    override fun live(sessionId: String) = liveDrafts.getOrPut("$hubKey:$sessionId") {
        kotlinx.coroutines.flow.MutableStateFlow<app.hapi.companion.feature.chat.composer.SavedComposer?>(null)
    }

    companion object {
        private val liveDrafts = java.util.concurrent.ConcurrentHashMap<String,
            kotlinx.coroutines.flow.MutableStateFlow<app.hapi.companion.feature.chat.composer.SavedComposer?>>()
    }

    private fun key(sessionId: String): Preferences.Key<String> =
        stringPreferencesKey("draft:$hubKey:$sessionId")

    override suspend fun load(sessionId: String): String? =
        dataStore.data.first()[key(sessionId)]?.takeIf { it.isNotEmpty() }

    override suspend fun save(sessionId: String, text: String) {
        dataStore.edit { prefs ->
            if (text.isBlank()) prefs.remove(key(sessionId)) else prefs[key(sessionId)] = text
        }
    }

    override suspend fun clear(sessionId: String) {
        dataStore.edit { prefs ->
            prefs.remove(key(sessionId))
            prefs.remove(key("$sessionId:composer"))
            prefs.remove(key("$sessionId:task-control"))
            prefs.remove(key("$sessionId:queue-control"))
        }
        val liveKey = "$hubKey:$sessionId"
        liveDrafts.remove(liveKey)?.value = null
    }

    override suspend fun move(fromSessionId: String, toSessionId: String) {
        if (fromSessionId == toSessionId) return
        dataStore.edit { prefs ->
            // Never clobber a draft already typed in the target session.
            if (prefs[key(toSessionId)].isNullOrEmpty() && prefs[key("$toSessionId:composer")].isNullOrEmpty()) {
                prefs.asMap().filter { it.key == key(fromSessionId) || it.key == key("$fromSessionId:composer") }.forEach { (oldKey, value) ->
                    val suffix = oldKey.name.removePrefix(key(fromSessionId).name)
                    prefs[key("$toSessionId$suffix")] = value as String
                    prefs.remove(oldKey)
                }
                val prefix = "draftShare:$hubKey:$fromSessionId:"
                prefs.asMap().filter { it.key.name.startsWith(prefix) }.forEach { (receipt, timestamp) ->
                    prefs[longPreferencesKey("draftShare:$hubKey:$toSessionId:${receipt.name.removePrefix(prefix)}")] = timestamp as Long
                    prefs.remove(receipt)
                }
                live(toSessionId).value = live(fromSessionId).value
            }
        }
    }

    override suspend fun appendSharedText(sessionId: String, requestId: String, currentText: String, text: String): String {
        var result = currentText
        dataStore.edit { prefs ->
            val now = System.currentTimeMillis()
            prefs.asMap().filter {
                it.key.name.startsWith("draftShare:$hubKey:") && (it.value as? Long ?: Long.MAX_VALUE) < now - ShareInbox.RETENTION_MS
            }.keys.forEach { prefs.remove(it) }
            val receipt = longPreferencesKey("draftShare:$hubKey:$sessionId:$requestId")
            if (prefs[receipt] == null) {
                val snapshot = live(sessionId).value ?: prefs[key("$sessionId:composer")]?.let {
                    runCatching { app.hapi.protocol.wire.HapiJson.decodeFromString(app.hapi.companion.feature.chat.composer.SavedComposer.serializer(), it) }.getOrNull()
                }
                result = appendSharedText(snapshot?.current?.text ?: currentText, text)
                prefs[key(sessionId)] = result
                if (snapshot != null) {
                    val updated = snapshot.copy(current = snapshot.current.copy(text = result, selectionStart = result.length, selectionEnd = result.length))
                    prefs[key("$sessionId:composer")] = app.hapi.protocol.wire.HapiJson.encodeToString(app.hapi.companion.feature.chat.composer.SavedComposer.serializer(), updated)
                    live(sessionId).value = updated
                }
                prefs[receipt] = now
            }
        }
        return result
    }
}

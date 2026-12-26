package app.hapi.companion.feature.home

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.data.sse.ConnectionState
import app.hapi.protocol.wire.SessionSummary
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

@Serializable
internal data class FollowUpEntry(val sessionId: String, val note: String, val updatedAt: Long) {
    override fun toString() = "FollowUpEntry(updatedAt=$updatedAt)"
}

internal data class FollowUpState(
    val namespace: String? = null,
    val connectedEpoch: Long? = null,
    val loaded: Boolean = false,
    val loadFailed: Boolean = false,
    val entries: Map<String, FollowUpEntry> = emptyMap(),
    val revision: Long = 0,
    internal val generation: Long = 0,
)

@Serializable
private data class SavedFollowUps(val revision: Long, val entries: List<FollowUpEntry>)

internal class FollowUpStore(
    private val dataStore: DataStore<Preferences>,
    private val hubUrl: String,
    private val scope: CoroutineScope,
    private val namespace: StateFlow<String?>,
    private val connection: StateFlow<ConnectionState>,
    private val sessions: StateFlow<List<SessionSummary>>,
    private val authenticatedNamespace: () -> String?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val current = MutableStateFlow(FollowUpState())
    val state = current.asStateFlow()
    private val reload = MutableStateFlow(0L)
    private val mutation = Mutex()

    init {
        scope.launch {
            var generation = 0L
            combine(namespace, connection, reload) { account, network, attempt ->
                Triple(account, network.connectedEpoch, attempt)
            }.distinctUntilChanged().collectLatest { (account, epoch) ->
                val loading = FollowUpState(account, epoch, generation = ++generation)
                current.value = loading
                if (account.isNullOrBlank()) return@collectLatest
                val key = storageKey(account)
                val failed = loading.copy(loadFailed = true)
                try {
                    dataStore.data.map { it[key] }.distinctUntilChanged().collect { raw ->
                        val next = if (matchesAccount(loading)) decode(raw, loading) else null
                        current.update { previous ->
                            // A successful edit can publish before the observer drains an older emission.
                            if (next != null && previous.revision > next.revision) previous else next ?: failed
                        }
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: IOException) {
                    current.value = failed
                } catch (_: ClassCastException) {
                    current.value = failed
                }
            }
        }
    }

    fun retry() = reload.update { it + 1 }

    fun isCurrent(expected: FollowUpState): Boolean =
        expected === current.value && expected.loaded && matchesAccount(expected)

    /** Recheck the reviewed snapshot inside the lock, after any in-flight saves have finished. */
    suspend fun <T> withCleanupLock(block: suspend () -> T): T = mutation.withLock { block() }

    suspend fun save(session: SessionSummary, note: String, expected: FollowUpState): String? {
        if (noteLength(note) > NOTE_LIMIT) return "备注最多 $NOTE_LIMIT 个字"
        if (session.id !in expected.entries && expected.entries.size >= MAX_ENTRIES) {
            return "最多跟进 $MAX_ENTRIES 个窗口，请先完成部分跟进"
        }
        val entry = FollowUpEntry(session.id, note, now().coerceAtLeast(0L))
        return write(expected, expected.entries + (session.id to entry), session)
    }

    suspend fun complete(sessionId: String, expected: FollowUpState): String? {
        if (sessionId !in expected.entries) return CHANGED
        return write(expected, expected.entries - sessionId)
    }

    suspend fun clear(expected: FollowUpState): String? = write(expected, emptyMap())

    private fun matchesAccount(expected: FollowUpState): Boolean =
        scope.isActive && !expected.namespace.isNullOrBlank() && expected.namespace == namespace.value &&
            expected.connectedEpoch == connection.value.connectedEpoch && authenticatedNamespace() == expected.namespace

    private fun matchesTarget(session: SessionSummary): Boolean {
        if (session.id.isBlank()) return false
        val row = sessions.value.singleOrNull { it.id == session.id } ?: return false
        return isSubstantiveSession(row) && row.createdAt == session.createdAt &&
            row.metadataVersion == session.metadataVersion && row.metadata == session.metadata
    }

    private suspend fun write(
        expected: FollowUpState,
        entries: Map<String, FollowUpEntry>,
        session: SessionSummary? = null,
    ): String? {
        if (!isCurrent(expected) || expected.connectedEpoch == null) return CHANGED
        if (expected.revision == Long.MAX_VALUE) return "无法保存跟进，请检查本机存储"
        if (!mutation.tryLock()) return "正在处理跟进或清理历史，请稍后重试"
        try {
            return persist(expected, entries, session)
        } catch (_: IOException) {
            return "跟进未保存，请检查本机存储后重试"
        } catch (_: ClassCastException) {
            return "无法读取原有跟进，请重试"
        } finally {
            mutation.unlock()
        }
    }

    private suspend fun persist(
        expected: FollowUpState,
        entries: Map<String, FollowUpEntry>,
        session: SessionSummary?,
    ): String? {
        val key = storageKey(requireNotNull(expected.namespace))
        val next = expected.copy(entries = entries, revision = expected.revision + 1)
        // Keep the revision even after clearing, so a delayed edit cannot resurrect an old note.
        val saved = SavedFollowUps(next.revision, entries.values.toList())
        val encoded = Json.encodeToString(SavedFollowUps.serializer(), saved)
        var error: String? = null
        dataStore.edit { prefs ->
            error = when {
                decode(prefs[key], expected) != expected || !isCurrent(expected) -> CHANGED
                session != null && !matchesTarget(session) -> "窗口或执行目录已变化，请重新核对"
                else -> null
            }
            if (error == null) prefs[key] = encoded
        }
        if (error == null) current.update { if (it === expected) next else it }
        return error
    }

    private fun storageKey(account: String): Preferences.Key<String> {
        val identity = Json.encodeToString(ListSerializer(String.serializer()), listOf(hubUrl, account))
        return stringPreferencesKey("follow_ups_v1:$identity")
    }

    private fun decode(raw: String?, base: FollowUpState): FollowUpState? {
        if (raw == null) return base.copy(loaded = true, revision = 0, entries = emptyMap())
        val saved = try {
            Json.decodeFromString(SavedFollowUps.serializer(), raw)
        } catch (_: IllegalArgumentException) {
            return null
        }
        if (saved.revision <= 0 || saved.entries.size > MAX_ENTRIES) return null
        val entries = saved.entries.associateBy { it.sessionId }
        if (entries.size != saved.entries.size) return null
        if (saved.entries.any { it.sessionId.isBlank() || it.updatedAt < 0 || noteLength(it.note) > NOTE_LIMIT }) return null
        return base.copy(loaded = true, entries = entries, revision = saved.revision)
    }

    companion object {
        const val MAX_ENTRIES = 200
        const val NOTE_LIMIT = 160
        private const val CHANGED = "连接、账号或跟进已变化，请重新核对"

        fun noteLength(note: String): Int = note.codePointCount(0, note.length)
    }
}

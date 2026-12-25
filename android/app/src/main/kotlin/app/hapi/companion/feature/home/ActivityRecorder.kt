package app.hapi.companion.feature.home

import app.hapi.data.sse.ConnectionState
import app.hapi.protocol.wire.SessionSummary
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal data class ActivityHistory(
    val namespace: String,
    val store: ActivityHistoryStore,
    val sessionIds: Set<String>,
    val saveFailed: Boolean = false,
)

/** One observer per HubGraph. The global stream also stays active while a chat is open. */
internal class ActivityRecorder(
    scope: CoroutineScope,
    private val namespace: StateFlow<String?>,
    private val connection: StateFlow<ConnectionState>,
    private val sessions: StateFlow<List<SessionSummary>>,
    private val authenticatedNamespace: () -> String?,
    private val confirmedSessions: suspend () -> List<SessionSummary>,
    private val storeFor: (String) -> ActivityHistoryStore,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val current = MutableStateFlow<ActivityHistory?>(null)
    val history = current.asStateFlow()

    init {
        scope.launch {
            combine(namespace, connection) { account, state -> account to state.connectedEpoch }
                .distinctUntilChanged()
                .collectLatest { (account, epoch) ->
                    if (current.value?.namespace != account) current.value = null
                    if (account.isNullOrBlank() || epoch == null) return@collectLatest
                    val tracker = ActivityTracker()
                    val store = current.value?.store ?: storeFor(account)
                    sessions.map { ActivityTracker.fingerprint(it) }.distinctUntilChanged().collect {
                        capture(account, epoch, tracker, store)
                    }
                }
        }
    }

    suspend fun clear(store: ActivityHistoryStore): Boolean {
        val target = current.value?.takeIf { it.store === store } ?: return false
        if (namespace.value != target.namespace) return false
        store.clear()
        current.update { if (it?.store === store) it.copy(saveFailed = false) else it }
        return true
    }

    private suspend fun capture(account: String, epoch: Long, tracker: ActivityTracker, store: ActivityHistoryStore) {
        fun connected() = connection.value.connectedEpoch == epoch && namespace.value == account

        // SSE can replay an arbitrary number of old events after the connected frame.
        // Recheck current server state, including identity after a possible HTTP re-auth.
        var pause = 1_000L
        while (connected()) {
            val rows = try {
                if (authenticatedNamespace() == account) confirmedSessions() else null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            currentCoroutineContext().ensureActive()
            if (!connected()) return
            val verified = authenticatedNamespace() == account
            if (!verified) current.value = null
            if (rows == null || !verified) {
                tracker.observe(null, emptyList(), now())
                delay(pause)
                pause = (pause * 2).coerceAtMost(30_000L)
                continue
            }

            val changes = tracker.observe(epoch, rows, now())
            val ids = rows.filter(::isSubstantiveSession).mapTo(mutableSetOf()) { it.id }
            val failed = if (changes.isEmpty()) current.value?.saveFailed == true else try {
                store.append(changes)
                false
            } catch (_: IOException) {
                true
            }
            currentCoroutineContext().ensureActive()
            if (connected()) current.value = ActivityHistory(account, store, ids, failed)
            return
        }
    }
}

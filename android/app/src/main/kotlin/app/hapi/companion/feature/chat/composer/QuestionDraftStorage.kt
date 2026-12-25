package app.hapi.companion.feature.chat.composer

import androidx.compose.runtime.staticCompositionLocalOf
import app.hapi.companion.feature.chat.blocks.QuestionAnswerDraft
import app.hapi.protocol.wire.HapiJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch

internal val LocalQuestionDraftStorage = staticCompositionLocalOf<QuestionDraftStorage.Session?> { null }

/** One hub owns the outstanding questions shared by the thread, inspector and capsule. */
internal class QuestionDraftStorage(private val drafts: ChatDrafts, private val scope: CoroutineScope) {
    enum class Failure { Read, Write }

    data class State(val draft: QuestionAnswerDraft = QuestionAnswerDraft(), val failure: Failure? = null) {
        val canRetry get() = failure == Failure.Write || failure == Failure.Read && draft == QuestionAnswerDraft()
    }

    data class Session(private val storage: QuestionDraftStorage, private val id: String) {
        fun open(requestId: String) = storage.open(id to requestId)
    }

    fun session(sessionId: String) = Session(this, sessionId)

    private val active = mutableMapOf<Pair<String, String>, Entry>()
    private var closing = false
    private var closed = false

    /** A completed write may start another one for a newer edit. Seal only after the last one. */
    suspend fun flushForClose(): Boolean {
        val retried = mutableSetOf<Entry>()
        while (true) {
            val pending = synchronized(this) {
                closing = true
                val entries = active.values.toList()
                for (entry in entries) {
                    if (entry.state.value?.failure == Failure.Write && retried.add(entry)) entry.retry()
                }
                val writes = entries.mapNotNull { it.writeJob }.filterNot { it.isCompleted }
                if (writes.isEmpty()) {
                    closed = true
                    active.clear()
                    return entries.none { it.state.value?.failure == Failure.Write || it.writeJob?.isCancelled == true }
                }
                writes
            }
            pending.joinAll()
        }
    }

    @Synchronized
    private fun open(key: Pair<String, String>) = active.getOrPut(key) { Entry(key) }.also { it.attach() }

    inner class Entry internal constructor(private val key: Pair<String, String>) {
        private val mutable = MutableStateFlow<State?>(null)
        val state = mutable.asStateFlow()
        private var users = 0
        private var job: Job? = null
        internal val writeJob get() = job?.takeIf { mutable.value != null }
        private var saved: QuestionAnswerDraft? = null

        internal fun attach() {
            users++
            sync()
        }

        fun close() = synchronized(this@QuestionDraftStorage) {
            users--
            sync()
        }

        fun edit(change: (QuestionAnswerDraft) -> QuestionAnswerDraft) = synchronized(this@QuestionDraftStorage) {
            val current = mutable.value ?: return@synchronized
            if (closed || users == 0) return@synchronized
            val next = change(current.draft)
            if (next == current.draft) return@synchronized
            // A failed read permits a one-off answer, never overwriting the unread original.
            mutable.value = State(next, current.failure?.takeIf { it == Failure.Read })
            sync()
        }

        fun retry() = synchronized(this@QuestionDraftStorage) {
            val current = mutable.value ?: return@synchronized
            if (closed || (users == 0 && !closing) || !current.canRetry) return@synchronized
            mutable.value = if (current.failure == Failure.Read) null else State(current.draft)
            sync()
        }

        // At most one I/O in flight. Recheck the latest edit before releasing the last view.
        private fun sync() {
            if (closed || job != null) return
            val target = mutable.value
            if (target != null && (target.failure != null || target.draft == saved)) {
                if (users == 0 && !closing) active.remove(key)
                return
            }
            job = scope.launch(start = CoroutineStart.LAZY) {
                val slot = "question:${key.second}"
                val result = try {
                    if (target == null) {
                        drafts.loadState(key.first, slot)?.let {
                            HapiJson.decodeFromString(QuestionAnswerDraft.serializer(), it)
                        } ?: QuestionAnswerDraft()
                    } else {
                        drafts.saveState(key.first, slot, HapiJson.encodeToString(QuestionAnswerDraft.serializer(), target.draft))
                        target.draft
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    null
                }
                synchronized(this@QuestionDraftStorage) {
                    job = null
                    if (result != null) saved = result
                    if (target == null) {
                        mutable.value = if (result == null) State(failure = Failure.Read) else State(result)
                    } else if (result == null && mutable.value == target) {
                        mutable.value = target.copy(failure = Failure.Write)
                    }
                    sync()
                }
            }
            job?.start()
        }
    }
}

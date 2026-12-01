package app.hapi.companion.feature.chat.composer

/**
 * Per-session composer draft persistence (B-M3a). Production backing is a
 * Preferences DataStore ([app.hapi.companion.di.DataStoreChatDrafts], keys
 * scoped by hub); tests use an in-memory map.
 */
interface ChatDrafts {
    /** App chat and the overlay edit the same input while both are alive. */
    fun live(sessionId: String): kotlinx.coroutines.flow.MutableStateFlow<SavedComposer?>? = null
    suspend fun loadState(sessionId: String, slot: String): String? = load("$sessionId:$slot")
    suspend fun saveState(sessionId: String, slot: String, value: String) = save("$sessionId:$slot", value)
    /** The saved draft, or null when none. */
    suspend fun load(sessionId: String): String?

    /** Persist [text]; blank clears the key. */
    suspend fun save(sessionId: String, text: String)

    suspend fun clear(sessionId: String)

    /** Resume/reopen returned a different id: carry the draft across. */
    suspend fun move(fromSessionId: String, toSessionId: String)

    /** Append once, atomically persisting both the draft and the handoff receipt. */
    suspend fun appendSharedText(sessionId: String, requestId: String, currentText: String, text: String): String
}

fun appendSharedText(current: String, shared: String): String = when {
    shared.isBlank() -> current
    current.isBlank() -> shared
    else -> "${current.trimEnd()}\n$shared"
}

package app.hapi.companion.feature.chat.composer

import app.hapi.protocol.wire.HapiJson

/** Unsaved edits kept apart from the unread original when a chat holder is released. */
data class PendingDraft(val input: SavedInput, val prompts: List<String>)

/**
 * Per-session composer draft persistence (B-M3a). Production backing is a
 * Preferences DataStore ([app.hapi.companion.di.DataStoreChatDrafts], keys
 * scoped by hub); tests use an in-memory map.
 */
interface ChatDrafts {
    /** App chat and the overlay edit the same input while both are alive. */
    fun live(sessionId: String): kotlinx.coroutines.flow.MutableStateFlow<SavedComposer?>? = null
    fun hold(sessionId: String, draft: PendingDraft)
    fun resume(sessionId: String): PendingDraft?

    suspend fun loadState(sessionId: String, slot: String): String? = load("$sessionId:$slot")
    suspend fun saveState(sessionId: String, slot: String, value: String) = save("$sessionId:$slot", value)
    suspend fun loadComposer(sessionId: String): SavedComposer? =
        decodeComposerDraft(load(sessionId), loadState(sessionId, "composer"))

    suspend fun saveComposer(sessionId: String, saved: SavedComposer) {
        if (live(sessionId)?.value?.let { it != saved } == true) return
        save(sessionId, saved.current.text)
        saveState(sessionId, "composer", HapiJson.encodeToString(SavedComposer.serializer(), saved))
    }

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

internal fun decodeComposerDraft(text: String?, encoded: String?): SavedComposer? {
    val saved = encoded?.let { HapiJson.decodeFromString(SavedComposer.serializer(), it) }
    if (saved != null && (text == saved.current.text || (text.isNullOrBlank() && saved.current.text.isBlank()))) {
        return saved
    }
    return text?.let { SavedComposer(SavedInput(it)) }
}

fun appendSharedText(current: String, shared: String): String = when {
    shared.isBlank() -> current
    current.isBlank() -> shared
    else -> "${current.trimEnd()}\n$shared"
}

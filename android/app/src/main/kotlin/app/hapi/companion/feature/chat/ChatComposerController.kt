package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.attachments.ComposerAttachments
import app.hapi.companion.feature.chat.attachments.DraftAttachment
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.DraftQuote
import app.hapi.companion.feature.chat.composer.MentionSuggestion
import app.hapi.companion.feature.chat.composer.Mentions
import app.hapi.companion.feature.chat.composer.PendingDraft
import app.hapi.companion.feature.chat.composer.PendingSchedule
import app.hapi.companion.feature.chat.composer.SavedComposer
import app.hapi.companion.feature.chat.composer.SavedInput
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.companion.feature.chat.composer.SlashCommands
import app.hapi.companion.feature.chat.composer.appendSharedText
import app.hapi.companion.feature.settings.insertPrompt
import app.hapi.companion.feature.share.PendingShare
import app.hapi.companion.feature.share.SharedFile
import app.hapi.companion.feature.share.SharedFileStatus
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.store.SessionDetailStore
import app.hapi.protocol.wire.AttachmentMetadata
import app.hapi.protocol.wire.SlashCommand
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal data class ComposerDraftState(
    val text: String = "",
    val selectionStart: Int = 0,
    val selectionEnd: Int = 0,
)

internal enum class DraftRestore { Loading, Ready, Failed }

private sealed interface SlashFetchState {
    data object Idle : SlashFetchState
    data object Loading : SlashFetchState
    data class Loaded(val commands: List<SlashCommand>) : SlashFetchState
    data object Failed : SlashFetchState
}

/**
 * Pure state/business controller for the chat composer:
 * text/caret drafts, quotes, attachments tray, share imports, `@` mentions,
 * `/` slash commands, queued-edit draft parking, and pending schedule timer.
 * Zero Compose UI dependencies.
 */
internal class ChatComposerController(
    private val sessionId: String,
    private val api: ChatSessionApi,
    private val sessionStore: SessionDetailStore,
    private val scope: CoroutineScope,
    private val uiScope: CoroutineScope,
    private val drafts: ChatDrafts?,
    private val draftSaveDebounceMs: Long,
    private val now: () -> Long,
) {
    val composerDraft = MutableStateFlow(ComposerDraftState())
    val importingShare = MutableStateFlow(false)
    val composerFocusRequest = MutableStateFlow(0L)
    val editingQueue = MutableStateFlow(false)
    val hasQueueDraft = MutableStateFlow(false)
    val quotes = MutableStateFlow<List<DraftQuote>>(emptyList())
    val attachments = ComposerAttachments(api = api, sessionId = sessionId, scope = scope)

    private val mutableRestore = MutableStateFlow(DraftRestore.Loading)
    val draftRestore = mutableRestore.asStateFlow()
    private val draftReady get() = draftRestore.value == DraftRestore.Ready
    private val writeMutex = Mutex()
    private val mutableSaveFailed = MutableStateFlow(false)
    val draftSaveFailed = mutableSaveFailed.asStateFlow()
    private val pendingSavedPrompts = MutableStateFlow<List<String>>(emptyList())
    val pendingPrompts = pendingSavedPrompts.asStateFlow()
    private var resumedEdits = false

    private var parkedNormal: SavedInput? = null
    private var parkedEdit: SavedInput? = null
    @Volatile private var publishedDraft: SavedComposer? = null

    private val importedShares = mutableSetOf<String>()
    private val importedShareTexts = mutableSetOf<String>()
    private val importedSharedFiles = mutableSetOf<String>()
    private val shareImportMutex = Mutex()

    private val mutablePendingSchedule = MutableStateFlow<PendingSchedule?>(null)
    val pendingSchedule: StateFlow<PendingSchedule?> = mutablePendingSchedule.asStateFlow()
    val pendingScheduleRevision = AtomicLong(0L)
    val scheduleMutex = Mutex()
    private var pendingScheduleExpiryJob: Job? = null

    private val slashFetch = MutableStateFlow<SlashFetchState>(SlashFetchState.Idle)

    val slashSuggestions: StateFlow<List<SlashCommand>> = combine(
        composerDraft,
        slashFetch,
        sessionStore.sessionDetail(sessionId),
    ) { draft, fetch, detail ->
        val query = SlashCommands.queryOf(draft.text) ?: return@combine emptyList()
        val fetched = (fetch as? SlashFetchState.Loaded)?.commands
        SlashCommands.filter(SlashCommands.merge(detail?.metadata?.slashCommands, fetched), query)
    }.stateIn(scope, SharingStarted.Eagerly, emptyList())

    @OptIn(ExperimentalCoroutinesApi::class)
    val mentionSuggestions: StateFlow<List<MentionSuggestion>> = composerDraft
        .map { Mentions.mentionQueryOf(it.text, it.selectionStart, it.selectionEnd) }
        .distinctUntilChanged()
        .flatMapLatest { query ->
            if (query == null) {
                flowOf(emptyList())
            } else {
                val sessionFlow = sessionStore.sessions
                    .map { sessions -> Mentions.sessionSuggestions(sessions, query, excludeId = sessionId) }
                val fileFlow = sessionStore.sessionDetail(sessionId)
                    .map { detail -> detail?.metadata?.flavor }
                    .distinctUntilChanged()
                    .flatMapLatest { flavor ->
                        if (flavor == null || !Mentions.supportsFileMentions(flavor)) {
                            flowOf(emptyList())
                        } else {
                            flow {
                                emit(emptyList())
                                val files = try {
                                    val response = api.searchSessionFiles(sessionId, query, Mentions.FILE_SEARCH_LIMIT)
                                    if (response.success) response.files.orEmpty() else emptyList()
                                } catch (cancellation: CancellationException) {
                                    throw cancellation
                                } catch (_: Exception) {
                                    emptyList()
                                }
                                emit(files.map { Mentions.fileSuggestion(flavor, it) })
                            }
                        }
                    }
                combine(sessionFlow, fileFlow) { sessionHits, fileHits -> sessionHits + fileHits }
            }
        }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    init {
        uiScope.launch {
            draftRestore.first { it == DraftRestore.Ready }
            val live = drafts?.live(sessionId)
            if (live != null) {
                launch {
                    live.collect { saved ->
                        if (saved != null && saved != publishedDraft) {
                            publishedDraft = saved
                            if (saved != savedComposer()) applyComposer(saved)
                        }
                    }
                }
            }
            combine(composerDraft, attachments.items, quotes, editingQueue) { _, _, _, _ -> savedComposer() }
                .distinctUntilChanged()
                .collectLatest { saved ->
                    if (!publishIfCurrent(saved)) return@collectLatest
                    delay(draftSaveDebounceMs)
                    writeCurrent(saved)
                }
        }
    }

    fun savedInput(): SavedInput = SavedInput(
        composerDraft.value.text,
        attachments.snapshot(),
        quotes.value,
        composerDraft.value.selectionStart,
        composerDraft.value.selectionEnd,
    )

    fun applyInput(input: SavedInput) {
        replaceComposerTextRaw(input.text)
        attachments.restore(input.attachments)
        quotes.value = input.quotes
        if (input.selectionStart >= 0 && input.selectionEnd >= 0) {
            composerDraft.value = ComposerDraftState(
                input.text,
                input.selectionStart.coerceIn(0, input.text.length),
                input.selectionEnd.coerceIn(0, input.text.length),
            )
        }
    }

    private fun savedComposer(): SavedComposer =
        SavedComposer(savedInput(), editingQueue.value, parkedNormal, parkedEdit)

    fun shareDraft() {
        if (draftReady) publishIfCurrent(savedComposer())
    }

    private fun publishIfCurrent(saved: SavedComposer): Boolean {
        if (saved != savedComposer()) return false
        val live = drafts?.live(sessionId) ?: return true
        if (!live.compareAndSet(publishedDraft, saved)) return false
        publishedDraft = saved
        return true
    }

    private suspend fun writeCurrent(saved: SavedComposer): Boolean = writeMutex.withLock {
        val store = drafts ?: return@withLock true
        val live = store.live(sessionId)
        fun current() = (live == null || live.value == saved) && saved == savedComposer()
        if (!current()) return@withLock false
        val written = try {
            store.saveComposer(sessionId, saved)
            true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            false
        }
        // Another editor may have changed the draft while storage was busy.
        if (!current()) return@withLock false
        mutableSaveFailed.value = !written
        written
    }

    fun applyComposer(saved: SavedComposer) {
        applyInput(saved.current)
        parkedNormal = saved.normal
        parkedEdit = saved.edit
        editingQueue.value = saved.editing
        hasQueueDraft.value = saved.editing || saved.edit != null
    }

    suspend fun saveComposerState(): Boolean {
        if (!draftReady) return false
        val saved = savedComposer()
        return publishIfCurrent(saved) && writeCurrent(saved)
    }

    fun addQuote(text: String) {
        quotes.value += DraftQuote(UUID.randomUUID().toString(), text)
        scope.launch { saveComposerState() }
    }

    fun removeQuote(id: String) {
        quotes.value = quotes.value.filterNot { it.id == id }
        scope.launch { saveComposerState() }
    }

    fun switchQueueDraft() {
        if (editingQueue.value) {
            parkedEdit = savedInput()
            applyInput(parkedNormal ?: SavedInput())
            editingQueue.value = false
        } else if (parkedEdit != null) {
            parkedNormal = savedInput()
            applyInput(parkedEdit!!)
            editingQueue.value = true
        }
        scope.launch { saveComposerState() }
    }

    fun setComposerText(text: String) = setComposerText(text, text.length)

    private fun setComposerText(text: String, caret: Int) {
        if (importingShare.value) return
        val enteredSlashMode = SlashCommands.queryOf(text) != null &&
            SlashCommands.queryOf(composerDraft.value.text) == null
        if (text != composerDraft.value.text) {
            composerDraft.value = ComposerDraftState(text, caret, caret)
        }
        shareDraft()
        if (enteredSlashMode) loadSlashCommands()
    }

    fun onComposerChange(text: String, selectionStart: Int, selectionEnd: Int) {
        if (importingShare.value) return
        val enteredSlashMode = SlashCommands.queryOf(text) != null &&
            SlashCommands.queryOf(composerDraft.value.text) == null
        composerDraft.value = ComposerDraftState(text, selectionStart, selectionEnd)
        shareDraft()
        if (enteredSlashMode) loadSlashCommands()
    }

    fun replaceComposerTextRaw(text: String) {
        if (text == composerDraft.value.text) return
        val tail = text.length
        composerDraft.value = ComposerDraftState(text, tail, tail)
    }

    fun bumpFocusRequest() {
        composerFocusRequest.update { it + 1 }
    }

    suspend fun persistComposerDraft(): Boolean {
        if (draftRestore.first { it != DraftRestore.Loading } != DraftRestore.Ready) {
            return !hasEdits() && pendingPrompts.value.isEmpty()
        }
        return saveComposerState()
    }

    private fun hasEdits() = composerDraft.value.text.isNotEmpty() || quotes.value.isNotEmpty() || attachments.snapshot().isNotEmpty()

    fun flushPendingDraft() {
        val store = drafts ?: return
        if (!draftReady) {
            if (hasEdits() || (resumedEdits && pendingPrompts.value.isNotEmpty())) {
                store.hold(sessionId, PendingDraft(savedInput(), pendingPrompts.value))
            }
            pendingSavedPrompts.value = emptyList()
            mutableRestore.value = DraftRestore.Failed
            return
        }
        // Tray updates may not have reached combine yet. Only publish if no other holder has edited since.
        val saved = savedComposer()
        if (!publishIfCurrent(saved)) return
        scope.launch(Dispatchers.IO + NonCancellable) {
            writeCurrent(saved)
        }
    }

    suspend fun restoreComposerDraft() {
        if (draftReady) return
        mutableRestore.value = DraftRestore.Loading
        drafts?.resume(sessionId)?.let { pending ->
            resumedEdits = true
            applyInput(pending.input.withPendingEdits(savedInput()))
            pendingSavedPrompts.value = pending.prompts + pendingPrompts.value
        }
        val shared = drafts?.live(sessionId)
        val stored = try {
            shared?.value ?: withContext(scope.coroutineContext.minusKey(Job)) { drafts?.loadComposer(sessionId) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            resumedEdits = true
            mutableRestore.value = DraftRestore.Failed
            return
        }
        // Apply the complete snapshot and pending insertions on the UI dispatcher before allowing any writer.
        publishedDraft = shared?.value
        val saved = publishedDraft ?: stored
        if (saved != null) applyComposer(saved.copy(current = saved.current.withPendingEdits(savedInput())))
        pendingPrompts.value.forEach(::insertPromptAtCaret)
        pendingSavedPrompts.value = emptyList()
        mutableRestore.value = DraftRestore.Ready
        shareDraft()
    }

    private fun SavedInput.withPendingEdits(edits: SavedInput): SavedInput {
        val typing = edits.text.isNotEmpty()
        val prefix = if (typing && text.isNotEmpty() && text != edits.text) "$text\n" else ""
        return copy(
            text = if (typing) prefix + edits.text else text,
            selectionStart = if (typing) prefix.length + edits.selectionStart else selectionStart,
            selectionEnd = if (typing) prefix.length + edits.selectionEnd else selectionEnd,
            attachments = (attachments + edits.attachments).distinctBy { it.metadata.id },
            quotes = (quotes + edits.quotes).distinctBy { it.id },
        )
    }

    fun restoreBeforeDispatch(input: SavedInput) {
        applyInput(input.withPendingEdits(savedInput()))
        shareDraft()
    }

    suspend fun importShare(
        share: PendingShare,
        complete: suspend (ShareImportFailure?) -> Unit = {},
        prepare: suspend (SharedFile) -> PrepareResult,
    ): ShareImportFailure? = shareImportMutex.withLock {
        check(share.canImport)
        importingShare.value = true
        try {
            if (share.id in importedShares) {
                complete(null)
                return@withLock null
            }
            draftRestore.first { it == DraftRestore.Ready }
            if (share.text.isNotBlank() && share.id !in importedShareTexts) {
                val appended = drafts?.appendSharedText(sessionId, share.id, composerDraft.value.text, share.text)
                    ?: appendSharedText(composerDraft.value.text, share.text)
                replaceComposerTextRaw(appended)
                importedShareTexts += share.id
            }
            for (file in share.files) {
                if (file.id in importedSharedFiles) continue
                when (val result = prepare(file)) {
                    is PrepareResult.Ready -> {
                        attachments.add(result.attachment)
                        importedSharedFiles += file.id
                    }
                    is PrepareResult.TooLarge -> return@withLock ShareImportFailure(file.id, SharedFileStatus.TooLarge).also { complete(it) }
                    is PrepareResult.Unreadable -> return@withLock ShareImportFailure(file.id, SharedFileStatus.Unreadable).also { complete(it) }
                }
            }
            importedShares += share.id
            complete(null)
            composerFocusRequest.value += 1
            null
        } finally {
            importingShare.value = false
        }
    }

    fun insertSavedPrompt(body: String) {
        if (body.isBlank()) return
        if (drafts != null && !draftReady) {
            pendingSavedPrompts.value += body
            return
        }
        insertPromptAtCaret(body)
    }

    private fun insertPromptAtCaret(body: String) {
        val draft = composerDraft.value
        val edit = insertPrompt(draft.text, draft.selectionEnd, body)
        if (draftReady) {
            setComposerText(edit.text, edit.selection.end)
        } else {
            composerDraft.value = ComposerDraftState(edit.text, edit.selection.start, edit.selection.end)
        }
    }

    fun insertComposerText(text: String) {
        if (text.isBlank()) return
        val current = composerDraft.value.text
        setComposerText(if (current.isBlank()) text else "${current.trimEnd()}\n$text")
    }

    fun selectSlashCommand(command: SlashCommand) {
        setComposerText("/${command.name} ")
    }

    fun selectMentionSuggestion(suggestion: MentionSuggestion) {
        val draft = composerDraft.value
        val edit = Mentions.applySuggestion(draft.text, draft.selectionStart, draft.selectionEnd, suggestion.insertText)
        setComposerText(edit.text, edit.cursorPosition)
    }

    fun setPendingSchedule(pending: PendingSchedule?) {
        if (scheduleMutex.tryLock()) {
            try {
                applyPendingScheduleLocked(pending)
            } finally {
                scheduleMutex.unlock()
            }
        } else {
            scope.launch { scheduleMutex.withLock { applyPendingScheduleLocked(pending) } }
        }
    }

    fun applyPendingScheduleLocked(pending: PendingSchedule?) {
        if (pending != null && attachments.items.value.isNotEmpty()) return
        pendingScheduleExpiryJob?.cancel()
        pendingScheduleExpiryJob = null
        mutablePendingSchedule.value = pending
        val armedRevision = pendingScheduleRevision.incrementAndGet()
        if (!ScheduleSend.shouldAutoClearPendingSchedule(pending)) return
        val ms = (pending as PendingSchedule.Absolute).ms
        val remaining = ms - now()
        if (remaining <= 0) {
            mutablePendingSchedule.value = null
            return
        }
        pendingScheduleExpiryJob = scope.launch {
            delay(remaining)
            scheduleMutex.withLock {
                if (pendingScheduleRevision.get() != armedRevision) return@withLock
                mutablePendingSchedule.value = null
                pendingScheduleRevision.incrementAndGet()
            }
        }
    }

    fun discardAttachments() {
        attachments.discardAllDetached()
    }

    suspend fun beginQueuedEdit(
        composerAtEdit: String,
        editText: String,
        editAttachments: List<DraftAttachment>,
    ): Boolean {
        if (composerDraft.value.text == composerAtEdit) {
            if (!editingQueue.value) parkedNormal = savedInput()
            editingQueue.value = true
            hasQueueDraft.value = true
            attachments.restore(editAttachments)
            quotes.value = emptyList()
            setComposerText(editText)
            saveComposerState()
            return true
        }
        parkedEdit = SavedInput(editText, editAttachments)
        hasQueueDraft.value = true
        saveComposerState()
        return false
    }

    suspend fun finishQueuedEditAfterSend() {
        if (!editingQueue.value) return
        editingQueue.value = false
        hasQueueDraft.value = false
        parkedEdit = null
        val normal = parkedNormal ?: SavedInput()
        val newer = savedInput()
        applyInput(
            normal.copy(
                text = appendSharedText(normal.text, newer.text),
                attachments = (normal.attachments + newer.attachments).distinctBy { it.metadata.id },
                quotes = normal.quotes + newer.quotes,
            ),
        )
        parkedNormal = null
        persistComposerDraft()
    }

    suspend fun restoreUnsettledInput(text: String, sentAttachments: List<AttachmentMetadata>?) {
        replaceComposerTextRaw(appendSharedText(text, composerDraft.value.text))
        attachments.restore(
            (sentAttachments.orEmpty().map { DraftAttachment(it, false) } + attachments.snapshot())
                .distinctBy { it.metadata.id },
        )
        persistComposerDraft()
    }

    private fun loadSlashCommands() {
        if (slashFetch.value is SlashFetchState.Loading || slashFetch.value is SlashFetchState.Loaded) return
        slashFetch.value = SlashFetchState.Loading
        scope.launch {
            slashFetch.value = try {
                val response = api.getSlashCommands(sessionId)
                val commands = response.commands
                if (response.success && commands != null) SlashFetchState.Loaded(commands) else SlashFetchState.Failed
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                SlashFetchState.Failed
            }
        }
    }
}

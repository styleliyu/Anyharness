package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.attachments.ComposerAttachments
import app.hapi.companion.feature.chat.attachments.DraftAttachment
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.DraftQuote
import app.hapi.companion.feature.chat.composer.MentionSuggestion
import app.hapi.companion.feature.chat.composer.Mentions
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
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.SlashCommand
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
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
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal data class ComposerDraftState(
    val text: String = "",
    val selectionStart: Int = 0,
    val selectionEnd: Int = 0,
)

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

    val draftReady = CompletableDeferred<Unit>()
    private val pendingSavedPrompts = mutableListOf<String>()

    private var parkedNormal: SavedInput? = null
    private var parkedEdit: SavedInput? = null
    private var publishedDraft: SavedComposer? = null
    private var persistCollectorJob: Job? = null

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
            draftReady.await()
            val live = drafts?.live(sessionId)
            if (live != null) {
                launch {
                    live.collect { saved ->
                        if (saved != null && saved !== publishedDraft && saved != savedComposer()) {
                            applyComposer(saved)
                        }
                    }
                }
            }
            combine(composerDraft, attachments.items, quotes, editingQueue) { _, _, _, _ -> savedComposer() }
                .distinctUntilChanged()
                .collectLatest { saved ->
                    shareDraft()
                    delay(draftSaveDebounceMs)
                    drafts?.save(sessionId, saved.current.text)
                    drafts?.saveState(sessionId, "composer", HapiJson.encodeToString(SavedComposer.serializer(), saved))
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
        val live = drafts?.live(sessionId) ?: return
        live.value = savedComposer()
        publishedDraft = live.value
    }

    fun applyComposer(saved: SavedComposer) {
        applyInput(saved.current)
        parkedNormal = saved.normal
        parkedEdit = saved.edit
        editingQueue.value = saved.editing
        hasQueueDraft.value = saved.editing || saved.edit != null
    }

    suspend fun saveComposerState() {
        shareDraft()
        drafts?.saveState(sessionId, "composer", HapiJson.encodeToString(SavedComposer.serializer(), savedComposer()))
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

    fun cancelDraftJob() {
        persistCollectorJob?.cancel()
    }

    fun bumpFocusRequest() {
        composerFocusRequest.update { it + 1 }
    }

    suspend fun persistComposerDraft() {
        draftReady.await()
        drafts?.save(sessionId, composerDraft.value.text)
        saveComposerState()
    }

    fun flushPendingDraft() {
        pendingSavedPrompts.clear()
        val store = drafts ?: return
        if (!draftReady.isCompleted && drafts.live(sessionId)?.value == null &&
            composerDraft.value.text.isEmpty() && attachments.snapshot().isEmpty() && quotes.value.isEmpty()
        ) return
        val saved = drafts.live(sessionId)?.value ?: savedComposer()
        scope.launch(Dispatchers.IO + NonCancellable) {
            runCatching {
                store.save(sessionId, saved.current.text)
                store.saveState(sessionId, "composer", HapiJson.encodeToString(SavedComposer.serializer(), saved))
            }
        }
    }

    suspend fun restoreComposerDraft() {
        val draft = drafts?.load(sessionId)
        val shared = drafts?.live(sessionId)
        val stored = if (shared?.value == null) try {
            drafts?.loadState(sessionId, "composer")?.let { HapiJson.decodeFromString(SavedComposer.serializer(), it) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        } else null
        // Do not expose a half-restored draft to the stop-time flush while the second read is suspended.
        if (composerDraft.value.text.isEmpty() && draft != null) replaceComposerTextRaw(draft)
        val live = shared?.value
        val saved = live ?: stored
        if (saved != null && (live != null || composerDraft.value.text == saved.current.text ||
                (composerDraft.value.text.isBlank() && saved.current.text.isBlank()))
        ) {
            applyComposer(saved)
        }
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
            draftReady.await()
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
        if (drafts != null && !draftReady.isCompleted) {
            pendingSavedPrompts += body
            return
        }
        insertPromptAtCaret(body)
    }

    fun finishDraftRestore() {
        pendingSavedPrompts.forEach(::insertPromptAtCaret)
        pendingSavedPrompts.clear()
        draftReady.complete(Unit)
    }

    private fun insertPromptAtCaret(body: String) {
        val draft = composerDraft.value
        val edit = insertPrompt(draft.text, draft.selectionEnd, body)
        setComposerText(edit.text, edit.selection.end)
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

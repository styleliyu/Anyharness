package app.hapi.companion.feature.chat

import androidx.annotation.MainThread
import app.hapi.companion.feature.chat.attachments.ComposerAttachments
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.blocks.planProposalMarkdown
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.DraftQuote
import app.hapi.companion.feature.chat.composer.MentionSuggestion
import app.hapi.companion.feature.chat.composer.PendingSchedule
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.feature.sessions.formatReopenError
import app.hapi.companion.feature.share.PendingShare
import app.hapi.companion.feature.share.SharedFile
import app.hapi.companion.feature.share.SharedFileStatus
import app.hapi.companion.ui.markdown.MarkdownRenderCache
import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.permissionDenialDecision
import app.hapi.data.sse.SseEngine
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.sse.SyncEventRouter
import app.hapi.data.sse.SyncTargets
import app.hapi.data.store.ChatHistoryPagingState
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.MessageWindowStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.SessionDetailStore
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.Flavors
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.protocol.chat.NormalizedMessage
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolGroupingOptions
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.aggregateResponseGroups
import app.hapi.protocol.chat.buildVisibleChatBlocks
import app.hapi.protocol.chat.getInputStringAny
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.window.MessageViewMode
import app.hapi.protocol.window.MessageWindowState
import app.hapi.protocol.window.OlderLoadOutcome
import app.hapi.protocol.window.WindowMessage
import app.hapi.protocol.wire.AgentState
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.QueueControl
import app.hapi.protocol.wire.QueueControlRequest
import app.hapi.protocol.wire.SavedTaskControl
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionReadState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SlashCommand
import app.hapi.protocol.wire.objOrNull
import app.hapi.protocol.wire.stringOrNull
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Per-session chat coordinator composing:
 * - [SessionCapabilityController] (models, effort, permission modes, task control)
 * - [ChatComposerController] (drafts, quotes, attachments, share import, `@`/`/`, schedule)
 * - [ChatQueueController] (send, queue, steer, retry, cooldown resume, queue control)
 * while owning the SSE subscription, history paging, transcript pipeline, permissions,
 * and session lifecycle actions.
 */
class ChatViewModel(
    val sessionId: String,
    private val api: ChatSessionApi,
    private val sessionStore: SessionDetailStore,
    private val machineStore: MachineListStore,
    private val lastSeenStore: LastSeenStore,
    private val messageWindows: MessageWindowStores,
    private val sseEngine: SseEngine,
    syncTargets: SyncTargets,
    private val scope: CoroutineScope,
    private val drafts: ChatDrafts? = null,
    private val pipelineDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val pipelineIntervalMs: Long = PIPELINE_INTERVAL_MS,
    draftSaveDebounceMs: Long = DRAFT_SAVE_DEBOUNCE_MS,
    now: () -> Long = System::currentTimeMillis,
    localIdGenerator: () -> String = { "local-${UUID.randomUUID()}" },
    uiDispatcher: CoroutineDispatcher = Dispatchers.Main,
) {
    private val uiScope = CoroutineScope(scope.coroutineContext + uiDispatcher)
    private val workerContext = scope.coroutineContext.minusKey(Job)
    private val router = SyncEventRouter(syncTargets)
    private val subscriptionKey = SseSubscriptionKey.Session(sessionId)

    private val windowStore = MutableStateFlow<MessageWindowStore?>(messageWindows.peekSync(sessionId))
    private val detailLoadFailed = MutableStateFlow(false)

    private var sseJob: Job? = null
    private var initJob: Job? = null
    private var draftRestoreJob: Job? = null
    private var draftSaveRetry: Job? = null
    private var thinkingReconcileJob: Job? = null
    private var olderJob: Job? = null
    private var jumpJob: Job? = null
    private val mutableHistoryPaging = MutableStateFlow(ChatHistoryPagingState())
    val historyPaging: StateFlow<ChatHistoryPagingState> = mutableHistoryPaging.asStateFlow()
    private val mutableJumpToken = MutableStateFlow(0L)
    val jumpToken: StateFlow<Long> = mutableJumpToken.asStateFlow()
    private val mutableJumpingLatest = MutableStateFlow(false)
    val jumpingLatest: StateFlow<Boolean> = mutableJumpingLatest.asStateFlow()
    private var historyObserver: Job? = null
    private var historyRetryJob: Job? = null
    private var historyCancellation: Job? = null
    private var windowModeJob: Job? = null
    private var historyGate: AtomicBoolean? = null
    private var historyDemand = false
    private var readerFollowsTail = true
    private var transcriptVisible = true
    internal val inspection = ChatInspectionState()
    private val transcriptProjection = TranscriptProjection()
    private var historyPumpScheduled = false
    private var lastHistoryLayout: Pair<Long, Boolean>? = null
    private var lastHistoryEpoch: Long? = null
    private var started = false
    private var everStarted = false

    private val permissionOverrides = MutableStateFlow<Map<String, PermissionRowOverride>>(emptyMap())
    private val sessionOpPending = MutableStateFlow(false)
    private data class CodexPlanOperations(
        val pendingPlanId: String? = null,
        val implementedPlanIds: Set<String> = emptySet(),
        val continuedPlanIds: Set<String> = emptySet(),
        val errors: Map<String, CodexPlanFailure> = emptyMap(),
    )
    private val codexPlanOperations = MutableStateFlow(CodexPlanOperations())

    private val _events = MutableSharedFlow<ChatEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<ChatEvent> = _events.asSharedFlow()

    val reconnecting: StateFlow<Boolean> = sseEngine.reconnecting(subscriptionKey)
        .stateIn(scope, SharingStarted.Eagerly, false)

    private fun summaryFlow() = sessionStore.sessions
        .map { list -> list.firstOrNull { it.id == sessionId } }
        .distinctUntilChanged()

    private val capabilityController = SessionCapabilityController(
        sessionId = sessionId,
        api = api,
        sessionStore = sessionStore,
        scope = scope,
        drafts = drafts,
        summaryFlow = summaryFlow(),
        emitEvent = { _events.tryEmit(it) },
    )

    private val composerController = ChatComposerController(
        sessionId = sessionId,
        api = api,
        sessionStore = sessionStore,
        scope = scope,
        uiScope = uiScope,
        drafts = drafts,
        draftSaveDebounceMs = draftSaveDebounceMs,
        now = now,
    )

    private val queueController = ChatQueueController(
        sessionId = sessionId,
        api = api,
        sessionStore = sessionStore,
        messageWindows = messageWindows,
        scope = scope,
        uiScope = uiScope,
        drafts = drafts,
        now = now,
        localIdGenerator = localIdGenerator,
        capability = capabilityController,
        composer = composerController,
        awaitWindowStore = { awaitWindowStore() },
        isSessionThinking = { currentSessionState().thinking },
        emitEvent = { _events.tryEmit(it) },
    )

    // Public controller-backed state flows
    val editingQueue: MutableStateFlow<Boolean> get() = composerController.editingQueue
    internal val draftRestore get() = composerController.draftRestore
    internal val draftSaveFailed: StateFlow<Boolean> get() = composerController.draftSaveFailed
    val hasQueueDraft: MutableStateFlow<Boolean> get() = composerController.hasQueueDraft
    val quotes: MutableStateFlow<List<DraftQuote>> get() = composerController.quotes
    val attachments: ComposerAttachments get() = composerController.attachments
    val pendingSchedule: StateFlow<PendingSchedule?> get() = composerController.pendingSchedule
    val slashSuggestions: StateFlow<List<SlashCommand>> get() = composerController.slashSuggestions
    val mentionSuggestions: StateFlow<List<MentionSuggestion>> get() = composerController.mentionSuggestions
    val queueBusy: MutableStateFlow<Boolean> get() = queueController.queueBusy
    val queueControl: StateFlow<QueueControl?> get() = queueController.queueControl
    val bridgeMismatch: StateFlow<BridgeMismatchState?> get() = queueController.bridgeMismatch
    val agyBridgeOffline: StateFlow<AgyBridgeOfflineState?> get() = queueController.agyBridgeOffline
    val config: StateFlow<SessionConfigUi> get() = capabilityController.config

    // Pipeline memo state — guarded by pipelineLock so construction-time warm initialState()
    // and pipelineDispatcher never race on HashMap/previousGroups/markdownCache.
    private val pipelineLock = Any()
    private val normalizeCache = HashMap<String, NormalizeCacheEntry>()
    private var previousGroups: List<ToolGroupBlock> = emptyList()
    internal val markdownCache = MarkdownRenderCache()
    private var previousMarkdownSources = emptySet<String>()

    private class NormalizeCacheEntry(val source: WindowMessage, val normalized: NormalizedMessage?)

    private data class PipelineInputs(
        val window: MessageWindowState,
        val detail: Session?,
        val summary: SessionSummary?,
        val machines: List<Machine>,
        val detailLoadFailed: Boolean,
        val permissionOverrides: Map<String, PermissionRowOverride>,
    )

    @OptIn(ExperimentalCoroutinesApi::class)
    val uiState: StateFlow<ChatUiState> = windowStore
        .filterNotNull()
        .flatMapLatest { store ->
            combine(
                store.state,
                sessionStore.sessionDetail(sessionId),
                summaryFlow(),
                machineStore.machines,
                detailLoadFailed,
                permissionOverrides,
            ) { values: Array<Any?> -> pipelineInputs(values) }
        }
        .conflate()
        .transform { inputs ->
            emit(inputs)
            delay(pipelineIntervalMs)
        }
        .map(::buildUiState)
        .flowOn(pipelineDispatcher)
        .stateIn(scope, SharingStarted.Eagerly, initialState())

    val composer: StateFlow<ComposerUiState> = combine(
        composerController.composerDraft,
        combine(queueController.sendInFlight, composerController.pendingPrompts) { sending, prompts ->
            sending to prompts.isNotEmpty()
        },
        sessionStateFlow(),
        composerController.composerFocusRequest,
        composerController.importingShare,
    ) { draft, send, session, focusRequest, importing ->
        val (sending, awaitingPrompt) = send
        ComposerUiState(
            text = draft.text,
            isSending = sending,
            canSteer = session.thinking && session.active,
            sendBlocked = session.configurationBlocked || awaitingPrompt,
            focusRequest = focusRequest,
            isImportingShare = importing,
            caretPosition = draft.selectionEnd,
            selectionStart = draft.selectionStart,
        )
    }.stateIn(scope, SharingStarted.Eagerly, ComposerUiState(text = "", isSending = false, canSteer = false))

    @OptIn(ExperimentalCoroutinesApi::class)
    val queuedRows: StateFlow<List<QueuedRowUi>> = windowStore
        .filterNotNull()
        .flatMapLatest { store ->
            combine(store.state, queueController.queuedOpPending, sessionStateFlow()) { window, opPending, session ->
                queueController.buildQueuedRows(window, opPending, session.thinking)
            }
        }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    val codexPlanActions: StateFlow<CodexPlanActions> = combine(
        sessionStore.sessionDetail(sessionId),
        codexPlanOperations,
        queueController.sendInFlight,
        capabilityController.configOpPending,
    ) { detail, operations, sending, configuring ->
        buildCodexPlanActions(detail, operations, sending || configuring)
    }.stateIn(scope, SharingStarted.Eagerly, CodexPlanActions())

    // ------------------------------------------------------------ lifecycle --

    @MainThread
    internal fun setTranscriptVisible(visible: Boolean) {
        transcriptVisible = visible
        if (!visible) {
            historyDemand = false
            cancelHistory()
        }
    }

    @MainThread
    internal fun markDisplayed(revision: Long?, serverState: SessionReadState?) {
        val rendered = uiState.value
        if (!started || !transcriptVisible || !readerFollowsTail || revision == null ||
            rendered.isSyncingTail || rendered.isInitialLoading || rendered.loadFailed ||
            rendered.warning != null || rendered.requiresLatestReset
        ) return
        scope.launch {
            try {
                lastSeenStore.markSeen(sessionId, revision, serverState)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ReadStateFailed(error.message)))
            }
        }
    }

    internal fun markEntered() {
        scope.launch {
            initJob?.join()
            val detail = capabilityController.currentDetail() ?: return@launch
            if (!started || detailLoadFailed.value) return@launch
            val revision = detail.contentRevision ?: return@launch
            try {
                lastSeenStore.markSeen(sessionId, revision, detail.readState)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ReadStateFailed(failure.message)))
            }
        }
    }

    @MainThread
    internal fun beginInspection() {
        jumpJob?.cancel()
        jumpJob = null
        mutableJumpingLatest.value = false
        readingViewportChanged(followsTail = false, needsOlder = false)
        setTranscriptVisible(false)
    }

    @MainThread
    fun start() {
        if (started) return
        val preservingHistory = everStarted && (!readerFollowsTail || windowStore.value?.state?.value?.requiresLatestReset == true)
        started = true
        everStarted = true

        initJob = uiScope.launch {
            val store = withContext(workerContext) {
                messageWindows.open(sessionId).also {
                    if (preservingHistory) it.setViewMode(MessageViewMode.History) else it.activate()
                }
            }
            windowStore.value = store
            restoreDraftIfNeeded()
            historyObserver?.cancel()
            historyObserver = uiScope.launch {
                store.state.collect { window ->
                    mutableHistoryPaging.value = mutableHistoryPaging.value.refreshAvailability(window.hasMore)
                    val epoch = window.epoch
                    if (epoch != null) {
                        if (lastHistoryEpoch != null && lastHistoryEpoch != epoch) {
                            cancelHistory()
                            mutableJumpToken.value += 1
                        }
                        lastHistoryEpoch = epoch
                    }
                    scheduleHistoryPump()
                }
            }

            sseJob = scope.launch {
                sseEngine.events(subscriptionKey)
                    .onSubscription { sseEngine.subscribe(subscriptionKey, owner = this@ChatViewModel) }
                    .collect {
                        router.route(subscriptionKey, it)
                        if (it is app.hapi.data.sse.EngineEvent.Handshake &&
                            it.resume == app.hapi.data.sse.EngineEvent.Resume.Ok &&
                            !queueController.isSendInFlight() &&
                            store.queuedReconcileCandidateLocalIds().isNotEmpty()
                        ) {
                            launch(workerContext) { runCatching { store.reconcileQueuedState() } }
                        }
                        val event = (it as? app.hapi.data.sse.EngineEvent.Sync)?.event
                        if (event is app.hapi.protocol.wire.SyncEvent.HarnessChanged &&
                            event.resourceId == capabilityController.currentDetail()?.metadata?.harnessTask?.taskId
                        ) {
                            capabilityController.refreshTaskControl()
                        }
                    }
            }

            // Self-heal ghost queued rows whenever a turn finishes (thinking: true -> false) (B05).
            // Kept outside initJob so markEntered()'s initJob?.join() never deadlocks (F1).
            thinkingReconcileJob?.cancel()
            thinkingReconcileJob = scope.launch(workerContext) {
                var wasThinking = false
                sessionStateFlow()
                    .map { it.thinking }
                    .distinctUntilChanged()
                    .collect { isThinking ->
                        if (wasThinking && !isThinking && !queueController.isSendInFlight()) {
                            if (store.queuedReconcileCandidateLocalIds().isNotEmpty()) {
                                runCatching { store.reconcileQueuedState() }
                            }
                        }
                        wasThinking = isThinking
                    }
            }

            launch(workerContext) {
                if (preservingHistory) return@launch
                runCatching { store.syncTail() }
                if (store.queuedReconcileCandidateLocalIds().isNotEmpty()) {
                    runCatching { store.reconcileQueuedState() }
                }
            }
            launch(workerContext) {
                capabilityController.pendingTaskControl = readControl("task-control") {
                    HapiJson.decodeFromString(SavedTaskControl.serializer(), it)
                }
                queueController.pendingQueueRequest = readControl("queue-control") {
                    HapiJson.decodeFromString(QueueControlRequest.serializer(), it)
                }
            }
            withContext(workerContext) { loadDetail() }
            withContext(workerContext) { capabilityController.refreshTaskControl() }
        }
    }

    @MainThread
    fun stop() {
        if (!started) return
        started = false
        historyObserver?.cancel()
        historyObserver = null
        sseJob?.cancel()
        sseJob = null
        thinkingReconcileJob?.cancel()
        thinkingReconcileJob = null
        initJob?.cancel()
        draftRestoreJob?.cancel()
        draftSaveRetry?.cancel()
        cancelHistory()
        jumpJob?.cancel()
        jumpJob = null
        mutableJumpingLatest.value = false
        composerController.flushPendingDraft()
        sseEngine.unsubscribe(subscriptionKey, owner = this)
        sessionStore.releaseDetail(sessionId)
    }

    fun retry() {
        sseEngine.requestReconnect(subscriptionKey)
        scope.launch {
            loadDetail()
            windowStore.value?.let { store ->
                runCatching { store.syncTail(ensureAfterCurrent = true) }
                if (!queueController.isSendInFlight() && store.queuedReconcileCandidateLocalIds().isNotEmpty()) {
                    runCatching { store.reconcileQueuedState() }
                }
            }
        }
    }

    @MainThread
    fun loadOlder() {
        mutableHistoryPaging.value = mutableHistoryPaging.value.resume()
        historyDemand = true
        scheduleHistoryPump()
    }

    @MainThread
    fun readingViewportChanged(followsTail: Boolean, needsOlder: Boolean) {
        if (!transcriptVisible) return
        val changed = readerFollowsTail != followsTail
        readerFollowsTail = followsTail
        historyDemand = needsOlder
        val store = windowStore.value
        if (changed && !mutableJumpingLatest.value && store != null) {
            if (followsTail && store.state.value.requiresLatestReset) {
                jumpToLatest()
                return
            }
            val previous = windowModeJob
            windowModeJob = uiScope.launch {
                previous?.join()
                withContext(workerContext) {
                    store.setViewMode(if (followsTail) MessageViewMode.Tail else MessageViewMode.History)
                }
            }
        }
        if (!needsOlder && (olderJob != null || mutableHistoryPaging.value.phase == ChatHistoryPagingState.Phase.Retrying)) {
            cancelHistory()
        }
        scheduleHistoryPump()
    }

    @MainThread
    fun historyLaidOut(version: Long, madeProgress: Boolean) {
        val old = lastHistoryLayout
        lastHistoryLayout = version to (madeProgress || (old?.first == version && old.second))
        acknowledgeHistoryLayout()
    }

    private fun acknowledgeHistoryLayout() {
        val layout = lastHistoryLayout ?: return
        val old = mutableHistoryPaging.value
        val next = old.laidOut(layout.first, layout.second)
        mutableHistoryPaging.value = next
        if (next != old) scheduleHistoryPump()
    }

    private fun scheduleHistoryPump() {
        if (historyPumpScheduled) return
        historyPumpScheduled = true
        uiScope.launch {
            yield()
            historyPumpScheduled = false
            pumpHistory()
        }
    }

    private fun pumpHistory() {
        val store = windowStore.value ?: return
        val window = store.state.value
        if (!started || !transcriptVisible || mutableJumpingLatest.value || !historyDemand || !window.hasMore ||
            window.isSyncingTail || window.isLoadingMore || olderJob != null ||
            mutableHistoryPaging.value.phase != ChatHistoryPagingState.Phase.Idle
        ) return
        val request = mutableHistoryPaging.value.begin()
        mutableHistoryPaging.value = request
        val gate = AtomicBoolean(true)
        historyGate = gate
        val cancellation = historyCancellation
        val modeChange = windowModeJob
        olderJob = uiScope.launch {
            cancellation?.join()
            modeChange?.join()
            if (!gate.get()) return@launch
            val outcome = withContext(workerContext) { store.fetchOlder(onBeforeApply = { gate.get() }) }
            if (mutableHistoryPaging.value.generation != request.generation) return@launch
            olderJob = null
            historyGate = null
            mutableHistoryPaging.value = mutableHistoryPaging.value.received(outcome, request.generation)
            acknowledgeHistoryLayout()
            if (outcome == OlderLoadOutcome.Stopped(OlderLoadOutcome.StopReason.Invalidated) ||
                outcome == OlderLoadOutcome.Stopped(OlderLoadOutcome.StopReason.EpochReset)
            ) {
                scheduleHistoryPump()
            }
            mutableHistoryPaging.value.retryDelayMillis?.let { milliseconds ->
                historyRetryJob = uiScope.launch {
                    delay(milliseconds)
                    mutableHistoryPaging.value = mutableHistoryPaging.value.retryElapsed(request.generation)
                    scheduleHistoryPump()
                }
            }
        }
    }

    private fun cancelHistory() {
        historyGate?.set(false)
        historyGate = null
        olderJob?.cancel()
        olderJob = null
        historyRetryJob?.cancel()
        historyRetryJob = null
        mutableHistoryPaging.value = mutableHistoryPaging.value.cancel()
        lastHistoryLayout = null
        windowStore.value?.let { store ->
            val previous = historyCancellation
            historyCancellation = uiScope.launch {
                previous?.join()
                withContext(workerContext) { store.cancelOlderLoad() }
            }
        }
    }

    @MainThread
    fun jumpToLatest() {
        if (!started || mutableJumpingLatest.value) return
        val store = windowStore.value ?: return
        cancelHistory()
        historyDemand = false
        mutableJumpingLatest.value = true
        val cancellation = historyCancellation
        val modeChange = windowModeJob
        jumpJob = uiScope.launch {
            cancellation?.join()
            modeChange?.join()
            if (store.state.value.requiresLatestReset) {
                withContext(workerContext) { store.syncTail(ensureAfterCurrent = true, allowingHistoryReset = true) }
            }
            if (!started) return@launch
            if (store.state.value.requiresLatestReset) {
                mutableJumpingLatest.value = false
                jumpJob = null
                return@launch
            }
            withContext(workerContext) { store.setViewMode(MessageViewMode.Tail) }
            mutableJumpingLatest.value = false
            jumpJob = null
            readerFollowsTail = true
            mutableJumpToken.value += 1
        }
    }

    private suspend fun loadDetail() {
        try {
            sessionStore.loadSessionDetail(sessionId)
            detailLoadFailed.value = false
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            detailLoadFailed.value = true
        }
    }

    private suspend fun <T> readControl(slot: String, decode: (String) -> T): T? = try {
        drafts?.loadState(sessionId, slot)?.let(decode)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }

    @MainThread
    internal fun restoreDraftIfNeeded() {
        if (!started || draftRestoreJob?.isActive == true || draftRestore.value == DraftRestore.Ready) return
        draftRestoreJob = uiScope.launch { composerController.restoreComposerDraft() }
    }

    @MainThread
    internal fun retryDraftSave() {
        if (!started || !draftSaveFailed.value || draftSaveRetry?.isActive == true) return
        draftSaveRetry = uiScope.launch { composerController.saveComposerState() }
    }

    // ------------------------------------------------- controller delegations --

    fun addQuote(text: String) = composerController.addQuote(text)
    fun removeQuote(id: String) = composerController.removeQuote(id)
    fun switchQueueDraft() = composerController.switchQueueDraft()
    fun setComposerText(text: String) = composerController.setComposerText(text)
    fun onComposerChange(text: String, selectionStart: Int, selectionEnd: Int) =
        composerController.onComposerChange(text, selectionStart, selectionEnd)
    suspend fun persistComposerDraft() = composerController.persistComposerDraft()
    suspend fun importShare(
        share: PendingShare,
        complete: suspend (ShareImportFailure?) -> Unit = {},
        prepare: suspend (SharedFile) -> PrepareResult,
    ): ShareImportFailure? = composerController.importShare(share, complete, prepare)
    fun insertComposerText(text: String) = composerController.insertComposerText(text)
    @MainThread
    fun insertSavedPrompt(body: String) {
        if (started || !everStarted) composerController.insertSavedPrompt(body)
    }
    @MainThread
    internal fun insertReview(body: String): Boolean {
        if (!started || body.isBlank() || queueController.sendInFlight.value ||
            composerController.importingShare.value || draftRestore.value != DraftRestore.Ready) return false
        composerController.insertSavedPrompt(body)
        return true
    }
    private val returnToComposer = MutableStateFlow(false)
    internal val fileReferencePending = returnToComposer.asStateFlow()

    @MainThread
    internal fun insertFileReference(body: String): Boolean {
        if (returnToComposer.value || !insertReview(body)) return false
        returnToComposer.value = true
        return true
    }

    internal fun consumeFileReference(): Boolean = returnToComposer.compareAndSet(true, false)
    fun selectSlashCommand(command: SlashCommand) = composerController.selectSlashCommand(command)
    fun selectMentionSuggestion(suggestion: MentionSuggestion) = composerController.selectMentionSuggestion(suggestion)
    fun setPendingSchedule(pending: PendingSchedule?) = composerController.setPendingSchedule(pending)
    fun discardAttachments() = composerController.discardAttachments()

    fun controlQueue(action: String) = queueController.controlQueue(action)
    fun sendMessage(steer: Boolean = false) = queueController.sendMessage(steer)
    fun scheduleCooldownResume(delayMs: Long, prompt: String = "继续"): Boolean =
        queueController.scheduleCooldownResume(delayMs, prompt)
    fun retryFailedMessage(localId: String) = queueController.retryFailedMessage(localId)
    fun cancelQueuedMessage(messageId: String) = queueController.cancelQueuedMessage(messageId)
    fun retryIndeterminateMessage(messageId: String) = queueController.retryIndeterminateMessage(messageId)
    fun editQueuedMessage(messageId: String) = queueController.editQueuedMessage(messageId)
    fun steerQueuedMessage(messageId: String) = queueController.steerQueuedMessage(messageId)

    fun setPermissionMode(mode: PermissionMode) = capabilityController.setPermissionMode(mode)
    fun setModel(model: String?) = capabilityController.setModel(model)
    fun setEffort(effort: String?) = capabilityController.setEffort(effort)
    fun setExecutionMode(mode: String) = capabilityController.setExecutionMode(mode)
    fun setSandbox(enabled: Boolean) = capabilityController.setSandbox(enabled)
    fun startCodexDeviceAuth() = capabilityController.startCodexDeviceAuth()
    fun dismissDeviceAuth() = capabilityController.dismissDeviceAuth()
    fun confirmActualConfiguration() = capabilityController.confirmActualConfiguration()
    fun refreshModelOptions() = capabilityController.refreshModelOptions()
    fun loadModelOptions() = capabilityController.loadModelOptions()

    // ---------------------------------------------------------- session ops --

    fun abortSession() {
        if (capabilityController.currentDetail()?.metadata?.capabilities?.queueControl == true) {
            controlQueue("stop")
            return
        }
        scope.launch {
            try {
                api.abortSession(sessionId)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.AbortFailed(error.message)))
            }
        }
    }

    fun renameSession(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        scope.launch {
            try {
                sessionStore.renameSession(sessionId, trimmed)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.RenameFailed(error.message)))
            }
        }
    }

    fun deleteSession(force: Boolean = false) {
        if (!sessionOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                sessionStore.deleteSession(sessionId, force = force)
                _events.tryEmit(ChatEvent.SessionDeleted)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                val notice = if (error is ApiError && error.status == 409) {
                    ChatNotice.DeleteConflictActive
                } else {
                    ChatNotice.DeleteFailed(error.message)
                }
                _events.tryEmit(ChatEvent.Notice(notice))
            } finally {
                sessionOpPending.value = false
            }
        }
    }

    fun dismissBridgeMismatch() {
        queueController.dismissBridgeMismatch()
    }

    fun dismissAgyBridgeOffline() {
        queueController.dismissAgyBridgeOffline()
    }

    fun relaunchAgyBridge(forceHungTray: Boolean = false) {
        queueController.relaunchAgyBridge(forceHungTray)
    }

    fun fallbackToHeadlessCli() {
        queueController.dismissBridgeMismatch()
        reopenSession()
    }

    fun reopenSession() {
        if (!sessionOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                val response = sessionStore.reopenSession(sessionId)
                if (response.sessionId != sessionId) {
                    messageWindows.seed(sessionId, response.sessionId)
                    drafts?.let { runCatching { it.move(sessionId, response.sessionId) } }
                    _events.tryEmit(ChatEvent.SessionSuperseded(response.sessionId))
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ReopenFailed(formatReopenError(error))))
            } finally {
                sessionOpPending.value = false
            }
        }
    }

    // ---------------------------------------------------------- permissions --

    internal fun resolvePermission(requestId: String, action: PermissionAction, review: ChatPermissionReview) {
        if ((action == PermissionAction.AllowForSession || action == PermissionAction.AllowAllEdits) &&
            usesRequestScopedPermissions(review.displayed.metadata?.flavor)
        ) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.PermissionOnceOnly))
            return
        }
        permissionOverrides.update { current ->
            if (requestId in current) return
            current + (requestId to PermissionRowOverride.Resolving)
        }
        scope.launch {
            if (!verifyPermissionTarget(review, requestId)) {
                permissionOverrides.update { it - requestId }
                _events.tryEmit(ChatEvent.Notice(ChatNotice.PermissionRequestFailed(notSubmitted = true)))
                return@launch
            }
            try {
                when (action) {
                    PermissionAction.Abort -> api.denyPermission(sessionId, requestId, decision = "abort")
                    PermissionAction.Deny, is PermissionAction.DenyWithNote -> {
                        val decision = if (action is PermissionAction.DenyWithNote && action.abort) "abort"
                            else permissionDenialDecision(review.displayed.metadata?.flavor)
                        api.denyPermission(sessionId, requestId, decision)
                    }
                    else -> api.approvePermission(sessionId, requestId, approveBody(review.displayed, requestId, action))
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                val mismatch = with(ChatQueueController) { error.parseBridgeMismatch() }
                if (mismatch != null) {
                    permissionOverrides.update { it - requestId }
                    queueController.reportBridgeMismatch(mismatch)
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.BridgeUiMismatch(mismatch.message)))
                } else if (error is ApiError && (error.status == 404 || error.status == 409)) {
                    permissionOverrides.update { it + (requestId to PermissionRowOverride.AlreadyHandled) }
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.PermissionAlreadyHandled))
                } else {
                    permissionOverrides.update { it - requestId }
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.PermissionRequestFailed()))
                }
                return@launch
            }
            if (action is PermissionAction.DenyWithNote) sendDenialNote(action, review)
        }
    }

    private suspend fun verifyPermissionTarget(review: ChatPermissionReview, requestId: String?): Boolean = try {
        review.verify(sessionId, requestId) { sessionStore.currentDetail(sessionId) }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        false
    }

    private suspend fun sendDenialNote(action: PermissionAction.DenyWithNote, review: ChatPermissionReview) {
        val note = action.note.trim()
        if (note.isEmpty()) return
        val decision = if (action.abort) "已中止" else "已打回"
        if (!verifyPermissionTarget(review, requestId = null)) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.SendFailed("$decision，无法确认原执行目标，附言未发送。")))
            return
        }
        val confirmed = try {
            val sent = api.sendMessage(sessionId, SendMessageRequest(text = note, localId = UUID.randomUUID().toString()))
            sent.ok && (sent.sessionId == null || sent.sessionId == sessionId)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            false
        }
        if (!confirmed) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.SendFailed("$decision，附言发送结果待核对")))
        }
    }

    private fun approveBody(displayed: Session, requestId: String, action: PermissionAction): ApprovePermissionRequest {
        val flavor = displayed.metadata?.flavor
        val request = displayed.agentState?.requests?.get(requestId)
        val toolName = request?.tool
        val codexUx = !usesRequestScopedPermissions(flavor) && isCodexPermissionUx(flavor, toolName)
        return when (action) {
            PermissionAction.Allow ->
                if (codexUx) ApprovePermissionRequest(decision = "approved")
                else ApprovePermissionRequest()

            PermissionAction.AllowForSession ->
                if (flavor == "claude") {
                    val command = if (toolName == "Bash") {
                        getInputStringAny(request?.arguments, listOf("command", "cmd"))
                    } else null
                    val toolIdentifier = if (toolName == "Bash" && command != null) "Bash($command)" else toolName ?: ""
                    ApprovePermissionRequest(allowTools = listOf(toolIdentifier))
                } else {
                    ApprovePermissionRequest(decision = "approved_for_session")
                }

            PermissionAction.AllowAllEdits -> ApprovePermissionRequest(mode = "acceptEdits")

            is PermissionAction.FlatAnswers -> ApprovePermissionRequest(
                answers = buildJsonObject {
                    action.answers.forEach { (key, values) ->
                        put(key, JsonArray(values.map(::JsonPrimitive)))
                    }
                },
            )

            is PermissionAction.NestedAnswers -> ApprovePermissionRequest(
                answers = buildJsonObject {
                    action.answers.forEach { (key, values) ->
                        put(
                            key,
                            buildJsonObject {
                                put("answers", buildJsonArray { values.forEach { add(JsonPrimitive(it)) } })
                            },
                        )
                    }
                },
            )

            PermissionAction.Deny, PermissionAction.Abort, is PermissionAction.DenyWithNote ->
                error("deny actions do not build approve bodies")
        }
    }

    // ---------------------------------------------------- Codex plan actions --

    private fun buildCodexPlanActions(
        detail: Session?,
        operations: CodexPlanOperations,
        busy: Boolean,
    ): CodexPlanActions = CodexPlanActions(
        proposalId = detail?.agentState?.codexPlanProposalId?.takeIf {
            detail.active && detail.metadata?.flavor == "codex" &&
                detail.metadata?.capabilities?.concurrentClients == true &&
                it !in operations.implementedPlanIds &&
                it !in operations.continuedPlanIds
        },
        pendingPlanId = operations.pendingPlanId,
        disabled = busy || detail?.thinking == true,
        errors = operations.errors,
    )

    private fun currentCodexPlanActions() = buildCodexPlanActions(
        sessionStore.currentDetail(sessionId),
        codexPlanOperations.value,
        queueController.sendInFlight.value || capabilityController.configOpPending.value,
    )

    fun implementCodexPlan(planId: String) {
        val previous = codexPlanOperations.value
        if (!currentCodexPlanActions().forPlan(planId).canAct) return
        if (!codexPlanOperations.compareAndSet(
                previous,
                previous.copy(pendingPlanId = planId, errors = previous.errors - planId),
            )
        ) return
        scope.launch {
            try {
                try {
                    api.implementCodexPlan(sessionId, planId)
                    codexPlanOperations.update { it.copy(implementedPlanIds = it.implementedPlanIds + planId) }
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (error: Exception) {
                    val serverMessage = (error as? ApiError)?.body?.let {
                        runCatching { HapiJson.parseToJsonElement(it).objOrNull?.get("error").stringOrNull }.getOrNull()
                    }
                    codexPlanOperations.update {
                        it.copy(errors = it.errors + (planId to CodexPlanFailure(serverMessage ?: error.message)))
                    }
                }
                try {
                    sessionStore.loadSessionDetail(sessionId)
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) {
                    // Keep the last state; SSE/reconnection will refresh later.
                }
            } finally {
                codexPlanOperations.update { it.copy(pendingPlanId = null) }
            }
        }
    }

    fun continueCodexPlan(planId: String) {
        if (!currentCodexPlanActions().forPlan(planId).canAct) return
        codexPlanOperations.update {
            it.copy(continuedPlanIds = it.continuedPlanIds + planId, errors = it.errors - planId)
        }
        composerController.bumpFocusRequest()
    }

    // ------------------------------------------------------------- internals --

    private suspend fun awaitWindowStore(): MessageWindowStore =
        windowStore.filterNotNull().first()

    private class SessionLiveState(val active: Boolean, val thinking: Boolean, val configurationBlocked: Boolean = false)

    private fun currentSessionState(): SessionLiveState {
        val detail = capabilityController.currentDetail()
        if (detail != null) {
            return SessionLiveState(
                detail.active,
                detail.thinking,
                capabilityController.configurationBlocked(detail) || capabilityController.configOpPending.value,
            )
        }
        val summary = sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        return SessionLiveState(summary?.active ?: false, summary?.thinking ?: false)
    }

    private fun sessionStateFlow() = combine(
        sessionStore.sessionDetail(sessionId),
        summaryFlow(),
        capabilityController.configOpPending,
        capabilityController.taskControlState,
        queueController.queueBusy,
    ) { detail, summary, configuring, _, controlling ->
        SessionLiveState(
            active = detail?.active ?: summary?.active ?: false,
            thinking = detail?.thinking ?: summary?.thinking ?: false,
            configurationBlocked = capabilityController.configurationBlocked(detail) || configuring || controlling,
        )
    }

    private fun pipelineInputs(values: Array<Any?>): PipelineInputs {
        @Suppress("UNCHECKED_CAST")
        return PipelineInputs(
            window = values[0] as MessageWindowState,
            detail = values[1] as Session?,
            summary = values[2] as SessionSummary?,
            machines = values[3] as List<Machine>,
            detailLoadFailed = values[4] as Boolean,
            permissionOverrides = values[5] as Map<String, PermissionRowOverride>,
        )
    }

    // ------------------------------------------------------------- pipeline --

    private fun initialState(): ChatUiState {
        val detail = sessionStore.currentDetail(sessionId)
        val summary = sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        val machines = machineStore.machines.value
        val cachedWindow = windowStore.value?.state?.value
        if (cachedWindow != null && cachedWindow.messages.isNotEmpty()) {
            return buildUiState(
                PipelineInputs(
                    window = cachedWindow,
                    detail = detail,
                    summary = summary,
                    machines = machines,
                    detailLoadFailed = false,
                    permissionOverrides = emptyMap(),
                ),
            )
        }
        val placeholderInputs = PipelineInputs(
            window = cachedWindow ?: app.hapi.protocol.window.MessageWindowLogic.createState(sessionId),
            detail = detail,
            summary = summary,
            machines = machines,
            detailLoadFailed = false,
            permissionOverrides = emptyMap(),
        )
        return ChatUiState(
            managedIdentity = detail?.metadata?.harnessTask,
            sessionId = sessionId,
            header = buildHeader(placeholderInputs),
            flavor = detail?.metadata?.flavor ?: summary?.metadata?.flavor,
            basePath = detail?.metadata?.path ?: summary?.metadata?.path,
            blocks = emptyList(),
            permissionOverrides = emptyMap(),
            hasMore = cachedWindow?.hasMore ?: false,
            isLoadingOlder = false,
            isSyncingTail = cachedWindow?.isSyncingTail ?: true,
            isInitialLoading = true,
            loadFailed = false,
            warning = cachedWindow?.warning,
            tailRevision = cachedWindow?.tailRevision ?: 0,
        )
    }

    private fun buildUiState(inputs: PipelineInputs): ChatUiState = synchronized(pipelineLock) {
        val window = inputs.window
        val visibleMessages = window.messages.filter {
            !it.isQueuedForInvocation || queueController.shouldRenderInMainStream(it)
        }

        val normalized = ArrayList<NormalizedMessage>(visibleMessages.size)
        val seen = HashSet<String>(visibleMessages.size * 2)
        for (message in visibleMessages) {
            if (!seen.add(message.id)) continue
            val cached = normalizeCache[message.id]
            if (cached != null && cached.source === message) {
                cached.normalized?.let(normalized::add)
                continue
            }
            val bare = normalizeDecryptedMessage(message.wire)
            val rowStatus = message.status
            val next = if (bare is NormalizedMessage.User && rowStatus != null) {
                bare.copy(status = rowStatus.wire)
            } else {
                bare
            }
            normalizeCache[message.id] = NormalizeCacheEntry(message, next)
            next?.let(normalized::add)
        }
        normalizeCache.keys.retainAll(seen)

        val agentState = inputs.detail?.agentState
        val reduced = reduceChatBlocks(normalized, agentState)
        val visibleBlocks = buildVisibleChatBlocks(
            prepareChatBlocks(reduced.blocks, agentState?.requests),
            ToolGroupingOptions(hasMoreMessages = window.hasMore, previousGroups = previousGroups),
        ).distinctBy { it.stableId }
        previousGroups = visibleBlocks.filterIsInstance<ToolGroupBlock>()
        inspection.update(visibleBlocks, window.epoch)
        val sources = visibleBlocks.mapNotNull { block ->
            when (block) {
                is AgentTextBlock -> block.text
                is AgentReasoningBlock -> block.text
                is ToolCallBlock -> planProposalMarkdown(block.tool)
                else -> null
            }
        }.toSet()
        markdownCache.prepare(sources - previousMarkdownSources)
        previousMarkdownSources = sources

        prunePermissionOverrides(agentState, inputs.permissionOverrides)

        val isEmpty = visibleBlocks.isEmpty()
        val syncSettled = !window.isSyncingTail && window.syncGeneration > 0
        val flavor = inputs.detail?.metadata?.flavor ?: inputs.summary?.metadata?.flavor
        val contextUsage = ContextUsage.indicator(
            usage = reduced.latestUsage,
            sessionModel = inputs.detail?.model,
            flavor = flavor,
        )
        ChatUiState(
            managedIdentity = inputs.detail?.metadata?.harnessTask,
            sessionId = sessionId,
            header = buildHeader(inputs),
            flavor = flavor,
            basePath = inputs.detail?.metadata?.path ?: inputs.summary?.metadata?.path,
            blocks = transcriptProjection.project(visibleBlocks),
            messageAggregates = aggregateResponseGroups(visibleBlocks),
            processSteps = visibleBlocks.filterIsInstance<ToolCallBlock>().filter(::opensToolProcess)
                .associate { it.id to it.children.size },
            permissionOverrides = inputs.permissionOverrides,
            hasMore = window.hasMore,
            isLoadingOlder = window.isLoadingMore,
            isSyncingTail = window.isSyncingTail,
            isInitialLoading = isEmpty && !syncSettled && window.warning == null,
            loadFailed = isEmpty && syncSettled &&
                (window.warning != null || (inputs.detailLoadFailed && inputs.summary == null)),
            warning = window.warning,
            tailRevision = window.tailRevision,
            historyVersion = window.historyVersion,
            messagesVersion = window.messagesVersion,
            requiresLatestReset = window.requiresLatestReset,
            readThroughRevision = window.readThroughRevision,
            renderedReadState = SessionReadState.merge(inputs.detail?.readState, inputs.summary?.readState),
            contextUsage = contextUsage,
            approvalSession = inputs.detail?.takeUnless { agentState?.requests.isNullOrEmpty() },
        )
    }

    private fun prunePermissionOverrides(
        agentState: AgentState?,
        overrides: Map<String, PermissionRowOverride>,
    ) {
        if (overrides.isEmpty() || agentState == null) return
        val pendingIds = agentState.requests?.keys ?: emptySet()
        val stale = overrides.keys.filter { it !in pendingIds }
        if (stale.isEmpty()) return
        permissionOverrides.update { current -> current - stale.toSet() }
    }

    private fun buildHeader(inputs: PipelineInputs): ChatHeaderUi {
        val detail = inputs.detail
        val summary = inputs.summary
        val title = detail?.let(::detailTitle)
            ?: summary?.let(SessionListViewModel::sessionTitle)
            ?: "对话"
        val flavor = detail?.metadata?.flavor ?: summary?.metadata?.flavor
        val machineId = detail?.metadata?.machineId ?: summary?.metadata?.machineId
        val machineLabel = machineId?.let { id ->
            val metadata = inputs.machines.firstOrNull { it.id == id }?.metadata
            metadata?.displayName?.takeIf { it.isNotBlank() } ?: metadata?.host?.takeIf { it.isNotBlank() }
        }
        val worktree = (detail?.metadata?.worktree ?: summary?.metadata?.worktree)
            ?.let { it.name.ifBlank { it.branch } }
        val fullPath = detail?.metadata?.path ?: summary?.metadata?.path
        val baseDir = detail?.metadata?.worktree?.basePath
            ?: summary?.metadata?.worktree?.basePath
            ?: fullPath
        val projectName = baseDir
            ?.trimEnd('/', '\\')
            ?.substringAfterLast('/')
            ?.substringAfterLast('\\')
            ?.takeIf { it.isNotBlank() }
        val branch = (detail?.metadata?.worktree ?: summary?.metadata?.worktree)
            ?.branch?.takeIf { it.isNotBlank() }
        val sessionOrigin = detail?.metadata?.sessionOrigin ?: summary?.metadata?.sessionOrigin
        val bridgeChannel = detail?.metadata?.bridgeChannel ?: summary?.metadata?.bridgeChannel
        val bridgeTarget = detail?.metadata?.bridgeTarget ?: summary?.metadata?.bridgeTarget
        val meta = detail?.metadata
        val nativeSessionId = listOfNotNull(
            meta?.agySessionId,
            meta?.codexSessionId,
            meta?.dshSessionId,
            summary?.metadata?.agentSessionId,
        ).firstOrNull { it.isNotBlank() }
        val subtitle = listOfNotNull(flavor?.let(Flavors::label), machineLabel, worktree)
            .takeIf { it.isNotEmpty() }
            ?.joinToString(" · ")

        return ChatHeaderUi(
            title = title,
            subtitle = subtitle,
            flavor = flavor,
            name = detail?.metadata?.name ?: summary?.metadata?.name,
            active = detail?.active ?: summary?.active ?: false,
            thinking = detail?.thinking ?: summary?.thinking ?: false,
            projectName = projectName,
            fullPath = fullPath,
            branch = branch,
            sessionOrigin = sessionOrigin,
            nativeSessionId = nativeSessionId,
            bridgeChannel = bridgeChannel,
            bridgeTarget = bridgeTarget,
        )
    }

    private fun detailTitle(detail: Session): String? {
        val metadata = detail.metadata ?: return null
        metadata.name?.takeIf { it.isNotEmpty() }?.let { return it }
        metadata.summary?.text?.takeIf { it.isNotEmpty() }?.let { return it }
        return metadata.path.trimEnd('/', '\\')
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .takeIf { it.isNotEmpty() }
    }

    private companion object {
        const val PIPELINE_INTERVAL_MS: Long = 100
        const val DRAFT_SAVE_DEBOUNCE_MS: Long = 300

        fun isCodexPermissionUx(flavor: String?, toolName: String?): Boolean =
            Flavors.isCodexFamily(flavor) ||
                flavor == "cursor" ||
                toolName?.let { name ->
                    name.startsWith("Codex") || name.startsWith("Gemini") ||
                        name.startsWith("OpenCode") || name.startsWith("Copilot") ||
                        name.startsWith("Cursor")
                } == true
    }
}

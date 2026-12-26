package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.DraftAttachment
import app.hapi.companion.feature.chat.attachments.PreparedAttachment
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.DraftQuote
import app.hapi.companion.feature.chat.composer.PendingDraft
import app.hapi.companion.feature.chat.composer.PendingSchedule
import app.hapi.companion.feature.chat.composer.SavedComposer
import app.hapi.companion.feature.chat.composer.SavedInput
import app.hapi.companion.feature.share.PendingShare
import app.hapi.companion.feature.share.SharedFile
import app.hapi.companion.feature.share.SharedFileStatus
import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.MessagesQuery
import app.hapi.data.sse.SseEngine
import app.hapi.data.sse.SseRawEvent
import app.hapi.data.sse.SseTransport
import app.hapi.data.sse.TransportEvent
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.SessionDetailStore
import app.hapi.data.store.StoreSyncTargets
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.window.MessageStatus
import app.hapi.protocol.wire.AgentState
import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.AttachmentMetadata
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CapabilityExecutionModeOption
import app.hapi.protocol.wire.CapabilityModelOption
import app.hapi.protocol.wire.CapabilityPermissionModeOption
import app.hapi.protocol.chat.NormalizedMessage
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FileSearchItem
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.MessagesPage
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.OptionalField
import app.hapi.protocol.wire.QueuedStateResponse
import app.hapi.protocol.wire.ReopenSessionResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SendMessageResponse
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SessionCapabilities
import app.hapi.protocol.wire.SessionCapabilitiesCatalog
import app.hapi.protocol.wire.SessionCapabilitiesResponse
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SlashCommand
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.SyncEvent
import app.hapi.protocol.wire.UploadFileResponse
import kotlin.coroutines.cancellation.CancellationException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private const val IX_SESSION = "sess-1"

// ------------------------------------------------------------------ fakes --

private class InteractionSessionStore : SessionDetailStore {
    val summaries = MutableStateFlow<List<SessionSummary>>(emptyList())
    override val sessions: StateFlow<List<SessionSummary>> = summaries

    private val details = MutableStateFlow<Map<String, Session>>(emptyMap())
    var detailToLoad: Session? = null
    val calls = MutableStateFlow<List<String>>(emptyList())

    private fun record(call: String) {
        calls.value = calls.value + call
    }

    fun setDetail(session: Session) {
        details.value = details.value + (session.id to session)
    }

    override fun sessionDetail(sessionId: String): Flow<Session?> =
        details.map { it[sessionId] }.distinctUntilChanged()

    override fun currentDetail(sessionId: String): Session? = details.value[sessionId]

    override suspend fun loadSessionDetail(sessionId: String): Session {
        record("loadDetail:$sessionId")
        val session = detailToLoad ?: throw RuntimeException("no scripted detail")
        details.value = details.value + (sessionId to session.copy(id = sessionId))
        return session
    }

    override fun releaseDetail(sessionId: String) {
        details.value = details.value - sessionId
    }

    override fun updateDetailLocal(sessionId: String, transform: (Session) -> Session) {
        val current = details.value[sessionId] ?: return
        details.value = details.value + (sessionId to transform(current))
    }

    override suspend fun refresh() = record("refresh")
    override fun scheduleRefresh() = record("scheduleRefresh")
    override suspend fun fullResync() = record("fullResync")
    override fun applySessionEvent(scope: app.hapi.data.sse.SseSubscriptionKey, event: SyncEvent) = record("event")
    override suspend fun setPinMode(sessionId: String, mode: String) = record("pin")
    override suspend fun archiveSession(sessionId: String) = record("archive")

    var renameFailure: Exception? = null
    override suspend fun renameSession(sessionId: String, name: String) {
        record("rename:$sessionId:$name")
        renameFailure?.let { throw it }
    }

    var deleteFailure: Exception? = null
    override suspend fun deleteSession(sessionId: String) {
        record("delete:$sessionId")
        deleteFailure?.let { throw it }
    }

    var reopenResult: ReopenSessionResponse? = null
    var reopenFailure: Exception? = null
    override suspend fun reopenSession(sessionId: String): ReopenSessionResponse {
        record("reopen:$sessionId")
        reopenFailure?.let { throw it }
        return reopenResult ?: ReopenSessionResponse(sessionId = sessionId, resumed = true)
    }
}

private class InteractionMachineStore : MachineListStore {
    override val machines: StateFlow<List<Machine>> = MutableStateFlow(emptyList())
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override fun applyMachineEvent(event: SyncEvent.MachineUpdated) {}
}

/** Records every interaction call; failures/results are scriptable per endpoint. */
private class RecordingChatApi : ChatSessionApi {
    val sendCalls = MutableStateFlow<List<Pair<String, SendMessageRequest>>>(emptyList())
    val sendFailures = ArrayDeque<Exception?>()
    var clearGate: CompletableDeferred<Unit>? = null
    var sendOk = true
    var sendResponseSessionId: String? = null
    var lastSendJob: Job? = null

    var resumeResult: ResumeSessionResponse? = null
    val resumeCalls = MutableStateFlow<List<Pair<String, String?>>>(emptyList())

    var cancelResult: CancelMessageResponse = CancelMessageResponse(status = "cancelled")
    val cancelCalls = MutableStateFlow<List<String>>(emptyList())
    /** Hold cancel round-trips open to interleave schedule picks mid-edit. */
    var cancelGate: CompletableDeferred<Unit>? = null

    var steerResult: SteerQueuedMessageResponse = SteerQueuedMessageResponse(status = "steered")
    val steerCalls = MutableStateFlow<List<String>>(emptyList())

    val approveCalls = MutableStateFlow<List<Pair<String, ApprovePermissionRequest>>>(emptyList())
    var approveFailure: Exception? = null
    val denyCalls = MutableStateFlow<List<Pair<String, String?>>>(emptyList())
    var denyFailure: Exception? = null

    val configCalls = MutableStateFlow<List<String>>(emptyList())
    var configFailure: Exception? = null

    var codexModelsResult: CodexModelsResponse = CodexModelsResponse(success = false, error = "not scripted")
    var capabilitiesResult = SessionCapabilitiesResponse(success = false)

    override suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse =
        MessagesResponse(
            messages = emptyList(),
            page = MessagesPage(
                // Direction must match the query: a "latest" answer to an
                // after-query means reset and would wipe ingested rows.
                direction = when (query) {
                    is MessagesQuery.After -> "after"
                    is MessagesQuery.Before -> "before"
                    is MessagesQuery.Latest -> "latest"
                },
                limit = 200,
                epoch = 1,
                reset = false,
                hasMore = false,
            ),
        )

    override suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse =
        QueuedStateResponse(queuedLocalIds = localIds, invokedLocalMessages = emptyList())

    override suspend fun sendMessage(sessionId: String, message: SendMessageRequest): SendMessageResponse {
        lastSendJob = kotlin.coroutines.coroutineContext[Job]
        sendCalls.value = sendCalls.value + (sessionId to message)
        sendFailures.removeFirstOrNull()?.let { throw it }
        return SendMessageResponse(ok = sendOk, sessionId = sendResponseSessionId ?: sessionId)
    }

    override suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse {
        cancelCalls.value = cancelCalls.value + messageId
        cancelGate?.await()
        return cancelResult
    }

    override suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse =
        RetryIndeterminateMessageResponse(status = "retried", localId = messageId)

    override suspend fun steerMessage(sessionId: String, messageId: String): SteerQueuedMessageResponse {
        steerCalls.value = steerCalls.value + messageId
        return steerResult
    }

    override suspend fun abortSession(sessionId: String) {
        configCalls.value = configCalls.value + "abort:$sessionId"
    }

    override suspend fun clearConversation(sessionId: String): ResumeSessionResponse {
        clearGate?.await()
        error("Unexpected clear")
    }

    val planCalls = MutableStateFlow<List<Pair<String, String>>>(emptyList())
    var planGate: CompletableDeferred<Unit>? = null
    val planFailures = ArrayDeque<Exception?>()
    override suspend fun implementCodexPlan(sessionId: String, planId: String) {
        planCalls.value = planCalls.value + (sessionId to planId)
        planGate?.await()
        planFailures.removeFirstOrNull()?.let { throw it }
    }

    override suspend fun resumeSession(sessionId: String, permissionMode: String?): ResumeSessionResponse {
        resumeCalls.value = resumeCalls.value + (sessionId to permissionMode)
        return resumeResult ?: throw RuntimeException("resume not scripted")
    }

    override suspend fun approvePermission(sessionId: String, requestId: String, options: ApprovePermissionRequest) {
        approveCalls.value = approveCalls.value + (requestId to options)
        approveFailure?.let { throw it }
    }

    override suspend fun denyPermission(sessionId: String, requestId: String, decision: String?) {
        denyCalls.value = denyCalls.value + (requestId to decision)
        denyFailure?.let { throw it }
    }

    override suspend fun setPermissionMode(sessionId: String, mode: String) {
        configCalls.value = configCalls.value + "mode:$mode"
        configFailure?.let { throw it }
    }

    override suspend fun setModel(sessionId: String, model: String?) {
        configCalls.value = configCalls.value + "model:$model"
        configFailure?.let { throw it }
    }

    override suspend fun setEffort(sessionId: String, effort: String?) {
        configCalls.value = configCalls.value + "effort:$effort"
        configFailure?.let { throw it }
    }

    override suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?) {
        configCalls.value = configCalls.value + "modelReasoningEffort:$modelReasoningEffort"
        configFailure?.let { throw it }
    }

    override suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse = codexModelsResult

    override suspend fun getSessionCapabilities(sessionId: String, refresh: Boolean) = capabilitiesResult

    override suspend fun setExecutionMode(sessionId: String, executionMode: String) {
        configCalls.value = configCalls.value + "execution:$executionMode"
    }

    override suspend fun setSandbox(sessionId: String, enabled: Boolean) {
        configCalls.value = configCalls.value + "sandbox:$enabled"
    }

    var slashCommandsResult: SlashCommandsResponse = SlashCommandsResponse(success = false, error = "not scripted")
    val slashCommandsCalls = MutableStateFlow(0)
    override suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse {
        slashCommandsCalls.value += 1
        return slashCommandsResult
    }

    var fileSearchResult: FileSearchResponse = FileSearchResponse(success = false, error = "not scripted")
    var fileSearchFailure: Exception? = null
    /** Non-null ⇒ the file RPC records its call then parks until completed. */
    var fileSearchGate: CompletableDeferred<Unit>? = null
    val fileSearchCalls = MutableStateFlow<List<Triple<String, String, Int?>>>(emptyList())
    override suspend fun searchSessionFiles(sessionId: String, query: String, limit: Int?): FileSearchResponse {
        fileSearchCalls.value = fileSearchCalls.value + Triple(sessionId, query, limit)
        fileSearchGate?.await()
        fileSearchFailure?.let { throw it }
        return fileSearchResult
    }

    var uploadResult: UploadFileResponse = UploadFileResponse(success = true, path = "/uploads/ok")

    /** When set, uploads park here (in-flight chip tests). */
    var uploadGate: CompletableDeferred<Unit>? = null
    val uploadCalls = MutableStateFlow<List<String>>(emptyList())
    override suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
    ): UploadFileResponse {
        uploadCalls.value = uploadCalls.value + filename
        uploadGate?.await()
        return uploadResult
    }

    val deleteUploadCalls = MutableStateFlow<List<String>>(emptyList())
    override suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse {
        deleteUploadCalls.value = deleteUploadCalls.value + path
        return DeleteUploadResponse(success = true)
    }
}

private class FakeDrafts : ChatDrafts {
    private val paused = mutableMapOf<String, PendingDraft>()
    override fun hold(sessionId: String, draft: PendingDraft) { paused[sessionId] = draft }
    override fun resume(sessionId: String) = paused.remove(sessionId)
    var liveEnabled = false
    private val liveDraft = MutableStateFlow<app.hapi.companion.feature.chat.composer.SavedComposer?>(null)
    override fun live(sessionId: String) = if (liveEnabled) liveDraft else null
    val map = mutableMapOf<String, String>()
    val sharedReceipts = mutableSetOf<Pair<String, String>>()
    var loadGate: CompletableDeferred<Unit>? = null
    var loadGateKey: String? = null
    var failNextRead: String? = null
    var saveFailure: Exception? = null
    var delaySave: String? = null
    val saving = CompletableDeferred<Unit>()
    val releaseSave = CompletableDeferred<Unit>()
    val delayedSaveDone = CompletableDeferred<Unit>()
    override suspend fun saveComposer(sessionId: String, saved: SavedComposer) {
        val delay = delaySave == saved.current.text
        val failure = saveFailure
        if (delay) {
            saving.complete(Unit)
            releaseSave.await()
        }
        failure?.let { throw it }
        super.saveComposer(sessionId, saved)
        if (delay) delayedSaveDone.complete(Unit)
    }

    override suspend fun load(sessionId: String): String? {
        if (loadGateKey == null || sessionId == loadGateKey) loadGate?.await()
        if (sessionId == failNextRead) {
            failNextRead = null
            throw java.io.IOException("Draft unavailable")
        }
        return map[sessionId]
    }
    override suspend fun appendSharedText(sessionId: String, requestId: String, currentText: String, text: String): String {
        if (!sharedReceipts.add(sessionId to requestId)) return currentText
        return app.hapi.companion.feature.chat.composer.appendSharedText(currentText, text).also { save(sessionId, it) }
    }
    override suspend fun save(sessionId: String, text: String) {
        if (text.isBlank()) map.remove(sessionId) else map[sessionId] = text
    }

    override suspend fun clear(sessionId: String) {
        map.remove(sessionId)
    }

    override suspend fun move(fromSessionId: String, toSessionId: String) {
        val moved = map.remove(fromSessionId) ?: return
        if (map[toSessionId].isNullOrEmpty()) map[toSessionId] = moved
    }
}

private fun okTransport(): SseTransport = object : SseTransport {
    override fun open(url: String, lastEventId: String?) = flow<TransportEvent> {
        emit(TransportEvent.Connected)
        emit(
            TransportEvent.Event(
                SseRawEvent(
                    id = null,
                    data = """{"type":"connection-changed","data":{"status":"connected","subscriptionId":"sub-1","resume":"ok"}}""",
                ),
            ),
        )
        awaitCancellation()
    }
}

private fun detail(
    id: String = IX_SESSION,
    flavor: String = "claude",
    active: Boolean = true,
    thinking: Boolean = false,
    permissionMode: String? = "default",
    model: String? = null,
    effort: String? = null,
    agentState: AgentState? = null,
): Session = Session(
    id = id,
    namespace = "default",
    seq = 1,
    createdAt = 1,
    updatedAt = 1,
    active = active,
    metadata = SessionMetadata(path = "/repo/app", host = "devbox", flavor = flavor),
    metadataVersion = 1,
    agentState = agentState,
    agentStateVersion = 1,
    thinking = thinking,
    thinkingAt = 0,
    model = model,
    effort = effort,
    permissionMode = permissionMode,
)

private fun bashRequest(command: String = "rm -rf build") = AgentStateRequest(
    tool = "Bash",
    arguments = buildJsonObject { put("command", command) },
)

private class InteractionHarness(
    testScope: TestScope,
    detail: Session = detail(),
    val drafts: FakeDrafts = FakeDrafts(),
    val scope: CoroutineScope = testScope.backgroundScope,
) {
    val api = RecordingChatApi()
    val sessionStore = InteractionSessionStore().apply {
        detailToLoad = detail
        setDetail(detail)
    }
    val messageWindows = MessageWindowStores(api = api, scope = scope)
    val engine = SseEngine(
        baseUrl = "http://hub.test",
        transport = okTransport(),
        tokenProvider = { "jwt" },
        scope = scope,
    )
    var localIdCounter = 0
    val viewModel = ChatViewModel(
        sessionId = IX_SESSION,
        api = api,
        sessionStore = sessionStore,
        machineStore = InteractionMachineStore(),
        lastSeenStore = LastSeenStore(scope),
        messageWindows = messageWindows,
        sseEngine = engine,
        syncTargets = StoreSyncTargets(sessionStore, InteractionMachineStore(), scope, messageWindows),
        scope = scope,
        drafts = drafts,
        pipelineDispatcher = StandardTestDispatcher(testScope.testScheduler),
        uiDispatcher = StandardTestDispatcher(testScope.testScheduler),
        draftSaveDebounceMs = 10,
        now = { 1_000L },
        localIdGenerator = { "local-${++localIdCounter}" },
    )

    suspend fun window() = messageWindows.open(IX_SESSION)

    var permissionEpoch: Long? = 1L
    var readPermissionSession: suspend () -> Session? = { detail }
    private val review = ChatPermissionReview(
        displayed = detail,
        epoch = 1L,
        currentEpoch = { permissionEpoch },
        readSession = { readPermissionSession() },
    )

    fun resolvePermission(requestId: String, action: PermissionAction) =
        viewModel.resolvePermission(requestId, action, review)
}

// ------------------------------------------------------------------ tests --

class ChatViewModelInteractionTest {
    private fun FakeDrafts.seedDraft(): SavedInput {
        val original = SavedInput(
            text = "leftright",
            attachments = listOf(DraftAttachment(AttachmentMetadata("ref", "guide.md", "text/plain", 2, "/repo/guide.md"), computerReference = true)),
            quotes = listOf(DraftQuote("quote", "keep me")),
            selectionStart = 1,
            selectionEnd = 4,
        )
        liveEnabled = true
        map[IX_SESSION] = original.text
        map["$IX_SESSION:composer"] = HapiJson.encodeToString(SavedComposer(original))
        return original
    }

    @Test fun `failure of either control slot cannot block the composer or lose a pending prompt`() = runTest {
        for (slot in listOf("task-control", "queue-control")) {
            val harness = InteractionHarness(this)
            val original = harness.drafts.seedDraft()
            harness.drafts.failNextRead = "$IX_SESSION:$slot"
            val vm = harness.viewModel
            vm.insertSavedPrompt("inspect")
            vm.start()
            testScheduler.runCurrent()
            vm.persistComposerDraft()

            assertNull(harness.drafts.failNextRead)
            assertEquals(DraftRestore.Ready, vm.draftRestore.value)
            assertEquals("left\ninspect\nright", vm.composer.value.text)
            assertEquals(original.quotes, vm.quotes.value)
            assertEquals(original.attachments, vm.attachments.snapshot())
            assertEquals(vm.composer.value.text, harness.drafts.loadComposer(IX_SESSION)?.current?.text)
            assertTrue(harness.api.sendCalls.value.isEmpty())
            vm.stop()
        }
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun `failed text and structured reads block every writer until one successful retry`() = runTest {
        for (key in listOf(IX_SESSION, "$IX_SESSION:composer")) {
            val harness = InteractionHarness(this)
            val original = harness.drafts.seedDraft()
            val before = harness.drafts.map.toMap()
            harness.drafts.failNextRead = key
            val vm = harness.viewModel
            vm.insertSavedPrompt("inspect")
            vm.start()
            testScheduler.runCurrent()
            assertEquals(DraftRestore.Failed, vm.draftRestore.value)
            assertTrue(vm.composer.value.text.isEmpty())
            vm.addQuote("new quote")
            vm.persistComposerDraft()
            testScheduler.advanceTimeBy(30)
            testScheduler.runCurrent()
            assertNull(harness.drafts.live(IX_SESSION)?.value)
            assertEquals(before, harness.drafts.map)

            vm.restoreDraftIfNeeded()
            vm.restoreDraftIfNeeded()
            testScheduler.runCurrent()
            assertEquals(DraftRestore.Ready, vm.draftRestore.value)
            assertEquals("left\ninspect\nright", vm.composer.value.text)
            assertEquals(listOf("keep me", "new quote"), vm.quotes.value.map { it.text })
            assertEquals(original.attachments, vm.attachments.snapshot())
            vm.persistComposerDraft()
            assertEquals(harness.drafts.live(IX_SESSION)?.value, harness.drafts.loadComposer(IX_SESSION))
            assertTrue(harness.api.sendCalls.value.isEmpty())
            vm.stop()
        }
    }

    @Test fun `a broken structured read leaves storage untouched and resumes the prompt after repair`() = runTest {
        val harness = InteractionHarness(this)
        val original = harness.drafts.seedDraft()
        harness.drafts.map["$IX_SESSION:composer"] = "{"
        val vm = harness.viewModel
        vm.start()
        testScheduler.runCurrent()
        assertEquals(DraftRestore.Failed, vm.draftRestore.value)
        vm.insertSavedPrompt("after repair")
        vm.stop()
        testScheduler.runCurrent()
        assertEquals("{", harness.drafts.map["$IX_SESSION:composer"])
        assertEquals(original.text, harness.drafts.map[IX_SESSION])
        assertNull(harness.drafts.live(IX_SESSION)?.value)
        harness.drafts.seedDraft()
        vm.start()
        testScheduler.runCurrent()
        assertEquals("left\nafter repair\nright", vm.composer.value.text)
        assertEquals(original.quotes, vm.quotes.value)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        vm.stop()
    }

    @Test fun `retry keeps edits typed during recovery and inserts at their caret`() = runTest {
        val harness = InteractionHarness(this)
        val original = harness.drafts.seedDraft()
        harness.drafts.failNextRead = IX_SESSION
        val vm = harness.viewModel
        vm.start()
        testScheduler.runCurrent()
        vm.onComposerChange("more  text", 3, 6)
        vm.insertSavedPrompt("check")
        vm.restoreDraftIfNeeded()
        testScheduler.runCurrent()
        val expected = original.text + "\nmore  \ncheck"
        assertEquals("$expected\ntext", vm.composer.value.text)
        assertEquals(expected.length, vm.composer.value.caretPosition)
        assertEquals(original.quotes, vm.quotes.value)
        assertEquals(original.attachments, vm.attachments.snapshot())
        assertTrue(harness.api.sendCalls.value.isEmpty())
        vm.stop()
    }

    @Test fun `failed drafts block switching and survive a holder release without touching the original`() = runTest {
        val drafts = FakeDrafts()
        val original = drafts.seedDraft()
        val before = drafts.map.toMap()
        drafts.failNextRead = IX_SESSION
        val scope = CoroutineScope(backgroundScope.coroutineContext + SupervisorJob())
        val first = InteractionHarness(this, drafts = drafts, scope = scope).viewModel
        first.start()
        testScheduler.runCurrent()
        first.setComposerText("new")
        first.addQuote("new quote")
        first.attachments.addReference(AttachmentMetadata("extra", "a", "text/plain", 1, "/repo/a"))
        first.insertSavedPrompt("check")
        assertFalse(first.persistComposerDraft())
        first.stop()
        scope.cancel()
        assertEquals(before, drafts.map)
        assertNull(drafts.live(IX_SESSION)?.value)

        val next = InteractionHarness(this, drafts = drafts)
        next.viewModel.start()
        testScheduler.runCurrent()
        assertEquals(original.text + "\nnew\ncheck", next.viewModel.composer.value.text)
        assertEquals(listOf("keep me", "new quote"), next.viewModel.quotes.value.map { it.text })
        assertEquals(listOf("ref", "extra"), next.viewModel.attachments.snapshot().map { it.metadata.id })
        assertTrue(next.viewModel.persistComposerDraft())
        assertNull(drafts.resume(IX_SESSION))
        assertTrue(next.api.sendCalls.value.isEmpty())
        next.viewModel.stop()
    }

    @Test fun `neither send nor steer runs until a pending prompt is visible and explicitly sent again`() = runTest {
        val harness = InteractionHarness(this, detail(thinking = true))
        val gate = CompletableDeferred<Unit>()
        harness.drafts.loadGate = gate
        val vm = harness.viewModel
        vm.start()
        testScheduler.runCurrent()
        vm.setComposerText("run")
        vm.insertSavedPrompt("only inspect")
        vm.sendMessage()
        vm.sendMessage(steer = true)
        testScheduler.runCurrent()
        assertTrue(vm.composer.value.sendBlocked)
        assertEquals("run", vm.composer.value.text)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(harness.api.sendCalls.value.isEmpty())
        assertFalse(vm.composer.value.sendBlocked)
        assertEquals("run\nonly inspect", vm.composer.value.text)
        vm.sendMessage()
        testScheduler.runCurrent()
        assertEquals("run\nonly inspect", harness.api.sendCalls.value.single().second.text)
        vm.stop()
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun `an IO failure does not kill automatic saving or clear the current input`() = runTest {
        val drafts = FakeDrafts().apply { liveEnabled = true }
        val vm = InteractionHarness(this, drafts = drafts).viewModel
        vm.start()
        testScheduler.runCurrent()
        drafts.saveFailure = java.io.IOException("full")
        vm.onComposerChange("original", 1, 3)
        testScheduler.advanceTimeBy(20)
        testScheduler.runCurrent()
        assertTrue(vm.draftSaveFailed.value)
        assertEquals(DraftRestore.Ready, vm.draftRestore.value)
        assertEquals("original", vm.composer.value.text)
        assertNull(drafts.load(IX_SESSION))

        drafts.saveFailure = null
        vm.onComposerChange("updated", 2, 5)
        testScheduler.advanceTimeBy(20)
        testScheduler.runCurrent()
        assertFalse(vm.draftSaveFailed.value)
        assertEquals(SavedInput("updated", selectionStart = 2, selectionEnd = 5), drafts.loadComposer(IX_SESSION)?.current)
        vm.stop()
    }

    @Test fun `failed quote writes block navigation and retry saves only the latest text quotes and references`() = runTest {
        val drafts = FakeDrafts()
        val original = drafts.seedDraft()
        val vm = InteractionHarness(this, drafts = drafts).viewModel
        vm.start()
        testScheduler.runCurrent()
        drafts.saveFailure = java.io.IOException("full")
        vm.addQuote("new quote")
        testScheduler.runCurrent()
        assertTrue(vm.draftSaveFailed.value)
        vm.removeQuote(original.quotes.single().id)
        testScheduler.runCurrent()
        assertFalse(vm.persistComposerDraft())
        assertEquals(original, drafts.loadComposer(IX_SESSION)?.current)
        assertEquals(listOf("new quote"), vm.quotes.value.map { it.text })

        drafts.saveFailure = null
        vm.onComposerChange("keep these edits", 1, 7)
        vm.retryDraftSave()
        testScheduler.runCurrent()
        assertFalse(vm.draftSaveFailed.value)
        val saved = checkNotNull(drafts.loadComposer(IX_SESSION)).current
        assertEquals("keep these edits", saved.text)
        assertEquals(7, saved.selectionEnd)
        assertEquals(vm.quotes.value, saved.quotes)
        assertEquals(original.attachments, saved.attachments)
        vm.stop()
    }

    @Test fun `a delayed failure cannot mark a more recent edit as failed or roll it back`() = runTest {
        val drafts = FakeDrafts().apply { liveEnabled = true }
        val vm = InteractionHarness(this, drafts = drafts).viewModel
        vm.start()
        testScheduler.runCurrent()
        drafts.delaySave = "old"
        drafts.saveFailure = java.io.IOException("delayed failure")
        vm.setComposerText("old")
        val saving = async(start = CoroutineStart.UNDISPATCHED) { vm.persistComposerDraft() }
        drafts.saving.await()
        vm.setComposerText("new")
        drafts.saveFailure = null
        drafts.releaseSave.complete(Unit)
        assertFalse(saving.await())
        assertFalse(vm.draftSaveFailed.value)
        assertTrue(vm.persistComposerDraft())
        assertEquals("new", drafts.loadComposer(IX_SESSION)?.current?.text)
        vm.stop()
    }

    @Test fun `a cancelled pre-send draft write keeps the unsent input and does not dispatch`() = runTest {
        val drafts = FakeDrafts()
        val original = drafts.seedDraft()
        val harness = InteractionHarness(this, drafts = drafts)
        val vm = harness.viewModel
        vm.start()
        testScheduler.runCurrent()
        drafts.saveFailure = CancellationException("cancelled")
        vm.sendMessage()
        testScheduler.runCurrent()
        assertTrue(harness.api.sendCalls.value.isEmpty())
        assertFalse(vm.draftSaveFailed.value)
        assertEquals(original.text, vm.composer.value.text)
        assertEquals(original.quotes, vm.quotes.value)
        assertEquals(original.attachments, vm.attachments.snapshot())
        drafts.saveFailure = null
        assertTrue(vm.persistComposerDraft())
        vm.stop()
    }

    @Test fun `a cancelled draft write keeps the schedule and an in-flight edit wins after a successful write`() = runTest {
        for (cancelled in listOf(true, false)) {
            val harness = InteractionHarness(this)
            val vm = harness.viewModel
            vm.start()
            testScheduler.runCurrent()
            val original = PendingSchedule.Preset("+30m")
            val newer = PendingSchedule.Preset("+1h")
            vm.setPendingSchedule(original)
            vm.setComposerText("later")
            harness.drafts.delaySave = ""
            if (cancelled) harness.drafts.saveFailure = CancellationException("cancelled")
            vm.sendMessage()
            harness.drafts.saving.await()
            if (!cancelled) vm.setPendingSchedule(newer)
            harness.drafts.releaseSave.complete(Unit)
            testScheduler.runCurrent()
            if (cancelled) {
                assertEquals("later", vm.composer.value.text)
                assertTrue(harness.api.sendCalls.value.isEmpty())
                assertEquals(original, vm.pendingSchedule.value)
            } else {
                assertEquals(1_801_000L, harness.api.sendCalls.value.single().second.scheduledAt)
                assertEquals(newer, vm.pendingSchedule.value)
            }
            vm.stop()
        }
    }

    @Test fun `a delayed old stop cannot overwrite a newer holder after a cold read`() = runTest {
        val drafts = FakeDrafts().apply { liveEnabled = true; delaySave = "old" }
        val scope = CoroutineScope(backgroundScope.coroutineContext + SupervisorJob())
        val first = InteractionHarness(this, drafts = drafts, scope = scope).viewModel
        first.start()
        testScheduler.runCurrent()
        first.setComposerText("old")
        first.stop()
        scope.cancel()
        drafts.saving.await()
        val next = InteractionHarness(this, drafts = drafts).viewModel
        next.start()
        testScheduler.runCurrent()
        next.setComposerText("new")
        assertTrue(next.persistComposerDraft())
        drafts.releaseSave.complete(Unit)
        drafts.delayedSaveDone.await()
        assertEquals("new", drafts.load(IX_SESSION))
        assertEquals("new", drafts.loadComposer(IX_SESSION)?.current?.text)
        next.stop()
    }

    @Test fun `stop captures an unpublished reference but respects a newer edit from another holder`() = runTest {
        for (foreign in listOf(false, true)) {
            val drafts = FakeDrafts().apply { liveEnabled = true }
            val scope = CoroutineScope(backgroundScope.coroutineContext + SupervisorJob())
            val vm = InteractionHarness(this, drafts = drafts, scope = scope).viewModel
            vm.start()
            testScheduler.runCurrent()
            val file = AttachmentMetadata("ref", "file.md", "text/plain", 2, "/repo/file.md")
            vm.attachments.addReference(file)
            val live = checkNotNull(drafts.live(IX_SESSION))
            if (foreign) live.value = SavedComposer(SavedInput("remote"))
            vm.stop()
            scope.cancel()
            if (foreign) assertEquals("remote", live.value?.current?.text)
            else assertEquals(file, live.value?.current?.attachments?.single()?.metadata)
        }
    }

    @Test fun `review waits for an editable draft and never dispatches or overwrites a selection`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        val gate = CompletableDeferred<Unit>()
        harness.drafts.loadGate = gate
        vm.start()
        testScheduler.runCurrent()
        assertFalse(vm.insertReview("before restore"))
        gate.complete(Unit)
        testScheduler.runCurrent()

        vm.onComposerChange("before after", 0, 7)
        vm.addQuote("keep quote")
        val file = app.hapi.protocol.wire.AttachmentMetadata("ref", "notes.txt", "text/plain", 1, "/repo/notes.txt")
        vm.attachments.addReference(file)
        assertFalse(vm.insertReview(" "))
        assertTrue(vm.insertReview("change L2"))
        testScheduler.runCurrent()
        assertEquals("before \nchange L2\nafter", vm.composer.value.text)
        assertEquals(file, vm.attachments.snapshot().single().metadata)
        assertEquals("keep quote", vm.quotes.value.single().text)
        vm.stop()
        assertFalse(vm.insertReview("stale callback"))
        assertTrue(harness.api.sendCalls.value.isEmpty())
    }

    @Test fun `file viewer returns once to the same draft and ignores late callbacks`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        assertFalse(vm.insertFileReference("old.kt:2"))
        vm.start()
        testScheduler.runCurrent()
        vm.setComposerText("review")
        assertTrue(vm.insertFileReference("src/Main.kt:3\nverify"))
        assertFalse(vm.insertFileReference("duplicate.kt:4"))
        assertTrue(vm.consumeFileReference())
        assertFalse(vm.consumeFileReference())
        testScheduler.runCurrent()
        assertEquals("review\nsrc/Main.kt:3\nverify", vm.composer.value.text)
        vm.stop()
        assertFalse(vm.insertFileReference("late.kt:4"))
        assertTrue(harness.api.sendCalls.value.isEmpty())
    }

    @Test fun `saved prompt keeps selected draft text file and quote and never dispatches`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        vm.start()
        testScheduler.runCurrent()
        vm.onComposerChange("left  right ", 1, 6)
        vm.addQuote("review this")
        val file = app.hapi.protocol.wire.AttachmentMetadata("ref", "guide.md", "text/plain", 2, "/repo/guide.md")
        vm.attachments.addReference(file)
        vm.insertSavedPrompt("one\ntwo")
        testScheduler.runCurrent()
        assertEquals("left  \none\ntwo\nright ", vm.composer.value.text)
        assertEquals(14, vm.composer.value.caretPosition)
        assertEquals(file, vm.attachments.snapshot().single().metadata)
        assertEquals("review this", vm.quotes.value.single().text)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        vm.stop()
    }

    @Test fun `saved prompts wait for the original caret references and quotes before a window switch`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        val gate = CompletableDeferred<Unit>()
        val original = harness.drafts.seedDraft()
        harness.drafts.loadGate = gate

        vm.insertSavedPrompt("one")
        vm.start()
        testScheduler.runCurrent()
        vm.insertSavedPrompt("two")
        val switching = async(start = CoroutineStart.UNDISPATCHED) { vm.persistComposerDraft() }
        assertFalse(switching.isCompleted)
        assertNull(harness.drafts.live(IX_SESSION)?.value)
        assertEquals(original.text, harness.drafts.map[IX_SESSION])
        gate.complete(Unit)
        switching.await()
        testScheduler.runCurrent()

        val expected = original.copy(text = "left\none\ntwo\nright", selectionStart = 12, selectionEnd = 12)
        assertEquals(expected.text, vm.composer.value.text)
        assertEquals(expected.selectionEnd, vm.composer.value.caretPosition)
        assertEquals(expected.attachments, vm.attachments.snapshot())
        assertEquals(expected.quotes, vm.quotes.value)
        assertEquals(expected.text, harness.drafts.map[IX_SESSION])
        assertEquals(HapiJson.encodeToString(SavedComposer(expected)), harness.drafts.map["$IX_SESSION:composer"])
        assertTrue(harness.api.sendCalls.value.isEmpty())
        vm.stop()
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun `stopping during structured draft loading discards pending prompts without saving a partial draft`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        val gate = CompletableDeferred<Unit>()
        val saved = SavedComposer(SavedInput("untouched", quotes = listOf(DraftQuote("id", "quoted"))))
        harness.drafts.apply {
            map[IX_SESSION] = saved.current.text
            map["$IX_SESSION:composer"] = HapiJson.encodeToString(saved)
            loadGateKey = "$IX_SESSION:composer"
            loadGate = gate
        }

        vm.start()
        testScheduler.runCurrent()
        vm.insertSavedPrompt("waiting")
        vm.stop()
        vm.insertSavedPrompt("late callback")
        gate.complete(Unit)
        testScheduler.advanceTimeBy(20)
        testScheduler.runCurrent()
        assertEquals(saved.current.text, harness.drafts.map[IX_SESSION])
        assertEquals(HapiJson.encodeToString(saved), harness.drafts.map["$IX_SESSION:composer"])

        vm.start()
        testScheduler.runCurrent()
        assertEquals(saved.current.text, vm.composer.value.text)
        assertEquals(saved.current.quotes, vm.quotes.value)
        vm.insertSavedPrompt("current")
        testScheduler.runCurrent()
        assertEquals("untouched\ncurrent", vm.composer.value.text)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        vm.stop()
    }

    @Test fun `app and capsule share text references and quotes while both inputs are alive`() = runTest {
        val drafts = FakeDrafts().apply { liveEnabled = true }
        val appChat = InteractionHarness(this, drafts = drafts)
        val capsule = InteractionHarness(this, drafts = drafts)
        appChat.viewModel.start(); capsule.viewModel.start()
        testScheduler.runCurrent()
        appChat.viewModel.setComposerText("shared draft")
        appChat.viewModel.addQuote("shared quote")
        val file = app.hapi.protocol.wire.AttachmentMetadata("file", "notes.txt", "text/plain", 2, "/repo/app/notes.txt")
        appChat.viewModel.attachments.addReference(file)
        testScheduler.runCurrent()
        assertEquals("shared draft", capsule.viewModel.composer.value.text)
        assertEquals(file, capsule.viewModel.attachments.snapshot().single().metadata)
        assertEquals("shared quote", capsule.viewModel.quotes.value.single().text)
        capsule.viewModel.setComposerText("changed in capsule")
        testScheduler.runCurrent()
        assertEquals("changed in capsule", appChat.viewModel.composer.value.text)
        assertEquals(1, appChat.viewModel.attachments.snapshot().size)
        appChat.viewModel.stop(); capsule.viewModel.stop()
    }

    private fun planDetail(): Session = detail(
        flavor = "codex", agentState = AgentState(codexPlanProposalId = "plan-1"),
    ).copy(
        metadata = SessionMetadata(path = "/repo", host = "host", flavor = "codex",
                                   capabilities = SessionCapabilities(concurrentClients = true)),
        collaborationMode = "plan",
    )

    @Test fun `only the active shared current Codex proposal is actionable`() = runTest {
        val harness = InteractionHarness(this, planDetail())
        val vm = harness.viewModel
        testScheduler.runCurrent()
        assertTrue(vm.codexPlanActions.value.forPlan("plan-1").canAct)
        assertFalse(vm.codexPlanActions.value.forPlan("history").isVisible)
        assertFalse(vm.codexPlanActions.value.forPlan("child-plan").isVisible)
        for (session in listOf(
            planDetail().copy(active = false),
            planDetail().copy(metadata = planDetail().metadata!!.copy(flavor = "claude")),
            planDetail().copy(metadata = planDetail().metadata!!.copy(capabilities = null)),
            planDetail().copy(agentState = AgentState()),
            planDetail().copy(agentState = AgentState(codexPlanProposalId = "newer-plan")),
        )) {
            harness.sessionStore.setDetail(session)
            // Even before the combined flow catches up, callbacks check live state.
            vm.implementCodexPlan("plan-1")
            vm.continueCodexPlan("plan-1")
            testScheduler.runCurrent()
            assertFalse(vm.codexPlanActions.value.forPlan("plan-1").isVisible)
        }
        assertTrue(harness.api.planCalls.value.isEmpty())
        assertEquals(0L, vm.composer.value.focusRequest)
    }

    @Test fun `continue planning dismisses actions and preserves the draft and mode without a request`() = runTest {
        val harness = InteractionHarness(this, planDetail())
        harness.viewModel.setComposerText("Refine step two")
        harness.viewModel.continueCodexPlan("plan-1")
        testScheduler.runCurrent()
        assertEquals(1L, harness.viewModel.composer.value.focusRequest)
        assertEquals("Refine step two", harness.viewModel.composer.value.text)
        assertEquals("plan", harness.sessionStore.currentDetail(IX_SESSION)?.collaborationMode)
        assertTrue(harness.api.planCalls.value.isEmpty())
        assertTrue(harness.api.sendCalls.value.isEmpty())
        assertTrue(harness.api.approveCalls.value.isEmpty())
        assertTrue(harness.api.configCalls.value.isEmpty())
        assertFalse(harness.viewModel.codexPlanActions.value.forPlan("plan-1").isVisible)
        harness.viewModel.continueCodexPlan("plan-1")
        harness.viewModel.implementCodexPlan("plan-1")
        harness.sessionStore.setDetail(planDetail())
        testScheduler.runCurrent()
        assertEquals(1L, harness.viewModel.composer.value.focusRequest)
        assertTrue(harness.api.planCalls.value.isEmpty())
        assertFalse(harness.viewModel.codexPlanActions.value.forPlan("plan-1").isVisible)
        harness.sessionStore.setDetail(planDetail().copy(agentState = AgentState(codexPlanProposalId = "plan-2")))
        testScheduler.runCurrent()
        assertTrue(harness.viewModel.codexPlanActions.value.forPlan("plan-2").canAct)
    }

    @Test fun `plan implementation is single flight and acceptance survives stale refresh`() = runTest {
        val harness = InteractionHarness(this, planDetail())
        val vm = harness.viewModel
        harness.api.planGate = CompletableDeferred()
        vm.setComposerText("Keep this draft")
        vm.implementCodexPlan("plan-1")
        vm.implementCodexPlan("plan-1")
        vm.continueCodexPlan("plan-1")
        testScheduler.runCurrent()
        assertTrue(vm.codexPlanActions.value.forPlan("plan-1").pending)
        assertFalse(vm.codexPlanActions.value.forPlan("plan-1").canAct)
        assertEquals(0L, vm.composer.value.focusRequest)
        harness.sessionStore.setDetail(planDetail().copy(agentState = AgentState()))
        testScheduler.runCurrent()
        assertTrue(vm.codexPlanActions.value.forPlan("plan-1").pending)
        assertFalse(vm.codexPlanActions.value.forPlan("plan-1").available)
        harness.api.planGate!!.complete(Unit)
        testScheduler.runCurrent()
        // The refresh deliberately serves the old id: accepted actions stay hidden.
        assertFalse(vm.codexPlanActions.value.forPlan("plan-1").isVisible)
        vm.implementCodexPlan("plan-1")
        testScheduler.runCurrent()
        assertEquals(listOf(IX_SESSION to "plan-1"), harness.api.planCalls.value)
        assertEquals(1, harness.sessionStore.calls.value.count { it == "loadDetail:$IX_SESSION" })
        assertEquals("Keep this draft", vm.composer.value.text)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        assertTrue(harness.api.approveCalls.value.isEmpty())
        assertTrue(harness.api.configCalls.value.isEmpty())
    }

    @Test fun `plan errors survive withdrawal and do not automatically resubmit`() = runTest {
        for ((status, code) in listOf(409 to "stale_plan", 409 to "unavailable", 502 to "failed", 503 to "indeterminate")) {
            val harness = InteractionHarness(this, planDetail())
            harness.api.planFailures.add(ApiError.from(status, """{"ok":false,"code":"$code","error":"Not confirmed"}"""))
            harness.sessionStore.detailToLoad = planDetail().copy(agentState = AgentState())
            harness.viewModel.implementCodexPlan("plan-1")
            testScheduler.runCurrent()
            val state = harness.viewModel.codexPlanActions.value.forPlan("plan-1")
            assertEquals("Not confirmed", state.error?.detail)
            assertTrue(state.isVisible)
            assertFalse(state.available || state.canAct || state.pending)
            assertEquals(1, harness.api.planCalls.value.size)
            assertEquals(1, harness.sessionStore.calls.value.count { it == "loadDetail:$IX_SESSION" })
            assertEquals("plan", harness.sessionStore.currentDetail(IX_SESSION)?.collaborationMode)
        }
    }

    @Test fun `confirmed failure allows an explicit retry and clears its error`() = runTest {
        val harness = InteractionHarness(this, planDetail())
        harness.api.planFailures.add(ApiError.from(502, """{"code":"failed","error":"Try again"}"""))
        harness.viewModel.implementCodexPlan("plan-1")
        testScheduler.runCurrent()
        assertTrue(harness.viewModel.codexPlanActions.value.forPlan("plan-1").canAct)
        harness.api.planGate = CompletableDeferred()
        harness.viewModel.implementCodexPlan("plan-1")
        testScheduler.runCurrent()
        assertNull(harness.viewModel.codexPlanActions.value.forPlan("plan-1").error)
        harness.api.planGate!!.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(harness.viewModel.codexPlanActions.value.forPlan("plan-1").isVisible)
        assertEquals(2, harness.api.planCalls.value.size)
    }

    // ---------------------------------------------------------------- send --

    @Test
    fun `optimistic send happy path posts queue delivery and settles to sent`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.setComposerText("hello agent")
        harness.viewModel.sendMessage()

        val (sessionId, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertEquals(IX_SESSION, sessionId)
        assertEquals("hello agent", request.text)
        assertEquals("local-1", request.localId)
        assertEquals("queue", request.deliveryMode)
        assertNull(request.scheduledAt)

        val row = harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }.messages.single()
        assertEquals("local-1", row.id) // optimistic until the SSE echo replaces it
        assertEquals(0, harness.viewModel.composer.value.text.length)
        assertNull(harness.drafts.map[IX_SESSION])
    }

    @Test
    fun `send while thinking settles to queued and steer intent rides the wire`() = runTest {
        val harness = InteractionHarness(this, detail(thinking = true))
        harness.viewModel.start()

        harness.viewModel.setComposerText("steer this")
        harness.viewModel.sendMessage(steer = true)

        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertEquals("steer", request.deliveryMode)
        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Queued }
        }
    }

    @Test
    fun `failed send marks the row failed and retry re-fires with the same localId`() = runTest {
        val harness = InteractionHarness(this)
        harness.api.sendFailures += RuntimeException("boom")
        harness.viewModel.start()

        harness.viewModel.setComposerText("try me")
        harness.viewModel.sendMessage()
        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Failed }
        }

        harness.viewModel.retryFailedMessage("local-1")
        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }
        val requests = harness.api.sendCalls.value.map { it.second }
        assertEquals(2, requests.size)
        assertEquals("try me", requests[1].text)
        assertEquals("local-1", requests[1].localId)
        // Retry never re-binds a steer intent; durable queue only.
        assertEquals("queue", requests[1].deliveryMode)
    }

    @Test
    fun `session_inactive resumes once and retries against the same id`() = runTest {
        val harness = InteractionHarness(this, detail(active = false, permissionMode = "acceptEdits"))
        harness.api.sendFailures += ApiError(409, code = "session_inactive")
        harness.api.resumeResult = ResumeSessionResponse(sessionId = IX_SESSION)
        harness.viewModel.start()
        // Entry loading crosses the UI/worker boundary; finish it before
        // testing an action that intentionally changes the server snapshot.
        harness.sessionStore.calls.first { "loadDetail:$IX_SESSION" in it }

        harness.viewModel.setComposerText("wake up")
        harness.viewModel.sendMessage()

        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }
        assertEquals(listOf(IX_SESSION to "acceptEdits"), harness.api.resumeCalls.value)
        assertEquals(2, harness.api.sendCalls.value.size)
        assertEquals(IX_SESSION, harness.api.sendCalls.value[1].first)
        // Resume success reflects activity locally.
        assertTrue(harness.sessionStore.currentDetail(IX_SESSION)!!.active)
    }

    @Test
    fun `resuming DSH never replays a stored permission mode`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "dsh", active = false, permissionMode = "auto"))
        harness.api.sendFailures += ApiError(409, code = "session_inactive")
        harness.api.resumeResult = ResumeSessionResponse(sessionId = IX_SESSION)
        harness.viewModel.start()
        harness.sessionStore.calls.first { "loadDetail:$IX_SESSION" in it }
        harness.viewModel.setComposerText("resume")
        harness.viewModel.sendMessage()
        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }
        assertEquals(IX_SESSION to null, harness.api.resumeCalls.value.single())
        assertEquals(2, harness.api.sendCalls.value.size)
    }

    @Test
    fun `session_inactive resume with a superseding id migrates the send and emits the event`() = runTest {
        val harness = InteractionHarness(this, detail(active = false))
        harness.api.sendFailures += ApiError(409, code = "session_inactive")
        harness.api.resumeResult = ResumeSessionResponse(sessionId = "sess-2")
        harness.viewModel.start()

        var superseded: String? = null
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            superseded = harness.viewModel.events
                .filterIsInstance<ChatEvent.SessionSuperseded>()
                .first()
                .sessionId
        }

        harness.viewModel.setComposerText("follow me")
        harness.viewModel.sendMessage()
        collector.join()

        assertEquals("sess-2", superseded)
        // The retry targeted the superseding session…
        assertEquals("sess-2", harness.api.sendCalls.value[1].first)
        // …and the optimistic row lives (settled) in the new window only.
        val newWindow = harness.messageWindows.open("sess-2")
        newWindow.state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }
        val oldRows = harness.window().state.value.messages.filter { it.localId == "local-1" }
        assertTrue(oldRows.isEmpty())
    }

    @Test
    fun `BRIDGE_UI_MISMATCH blocks wrong-window send restores draft and supports one-tap CLI fallback`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "agy"))
        harness.api.sendFailures += ApiError(
            status = 409,
            message = "目标对话与桌面当前激活窗口不匹配，已阻止发送以防发错窗口",
            code = "bridge_ui_mismatch",
        )
        harness.viewModel.start()
        testScheduler.runCurrent()

        val noticeDeferred = async(start = CoroutineStart.UNDISPATCHED) {
            harness.viewModel.events
                .filterIsInstance<ChatEvent.Notice>()
                .first()
                .notice
        }

        harness.viewModel.setComposerText("发给项目 A 的指令")
        harness.viewModel.sendMessage()
        testScheduler.runCurrent()

        val mismatch = harness.viewModel.bridgeMismatch.first { it != null }
        assertNotNull(mismatch)
        assertEquals("bridge_ui_mismatch", mismatch.code)
        assertTrue(mismatch.isConversationMismatch)
        assertTrue(mismatch.message.contains("激活窗口"))
        assertEquals("发给项目 A 的指令", harness.viewModel.composer.value.text)
        assertTrue(harness.window().state.value.messages.none { it.localId == "local-1" })
        assertIs<ChatNotice.BridgeUiMismatch>(noticeDeferred.await())

        harness.viewModel.fallbackToHeadlessCli()
        testScheduler.runCurrent()
        assertNull(harness.viewModel.bridgeMismatch.value)
        assertTrue("reopen:$IX_SESSION" in harness.sessionStore.calls.value)
    }

    // --------------------------------------------------------- attachments --

    private fun preparedShot(id: String = "att-1", filename: String = "shot.jpg") = PreparedAttachment(
        id = id,
        filename = filename,
        mimeType = "image/jpeg",
        bytes = byteArrayOf(1, 2, 3),
        previewBytes = byteArrayOf(7, 7),
    )

    private suspend fun InteractionHarness.awaitAttachmentsReady() {
        viewModel.attachments.items.first { list ->
            list.isNotEmpty() && list.all { it.status == ComposerAttachmentStatus.Ready }
        }
    }

    private fun sharedBatch() = PendingShare("share-1", 1_000, "shared text", listOf(
        SharedFile("shared-1", "content://one", "one.jpg", status = SharedFileStatus.Ready),
        SharedFile("shared-2", "content://two", "two.jpg", status = SharedFileStatus.Ready),
    ))

    @Test fun `entering the share picker commits unsaved text before a superseding session migration`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        vm.start()
        testScheduler.runCurrent()
        vm.setComposerText("latest keystrokes")
        assertNull(harness.drafts.map[IX_SESSION])
        vm.persistComposerDraft()
        harness.drafts.move(IX_SESSION, "replacement")
        assertEquals("latest keystrokes", harness.drafts.map["replacement"])
    }

    @Test fun `share waits for draft restore and handoff before allowing an explicit send`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        val loadGate = CompletableDeferred<Unit>()
        val handoffGate = CompletableDeferred<Unit>()
        harness.drafts.map[IX_SESSION] = "existing draft"
        harness.drafts.loadGate = loadGate
        vm.start()
        vm.attachments.add(preparedShot("existing"))
        val prepared = mutableListOf<String>()
        val importing = async {
            vm.importShare(sharedBatch(), complete = { handoffGate.await() }) { file ->
                prepared += file.id
                PrepareResult.Ready(preparedShot(file.id, file.filename))
            }
        }
        testScheduler.runCurrent()
        assertTrue(vm.composer.value.isImportingShare)
        assertTrue(prepared.isEmpty())
        vm.sendMessage()
        assertTrue(harness.api.sendCalls.value.isEmpty())
        loadGate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("existing draft\nshared text", vm.composer.value.text)
        vm.sendMessage()
        assertTrue(harness.api.sendCalls.value.isEmpty(), "the inbox handoff has not committed yet")
        handoffGate.complete(Unit)
        assertNull(importing.await())
        vm.attachments.items.first { it.size == 3 && it.all { chip -> chip.status == ComposerAttachmentStatus.Ready } }
        assertTrue(harness.api.sendCalls.value.isEmpty(), "import never sends automatically")
        vm.sendMessage()
        val request = harness.api.sendCalls.first { it.isNotEmpty() }.single().second
        assertEquals("existing draft\nshared text", request.text)
        assertEquals(setOf("existing", "shared-1", "shared-2"), request.attachments!!.map { it.id }.toSet())
        vm.importShare(sharedBatch()) { error("already accepted share must not prepare again") }
        assertEquals(1, harness.api.sendCalls.value.size)
    }

    @Test fun `partial share failure and retry do not duplicate text or successful attachments`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        harness.drafts.map[IX_SESSION] = "existing"
        vm.start()
        val prepared = mutableListOf<String>()
        val failure = vm.importShare(sharedBatch()) { file ->
            prepared += file.id
            if (file.id == "shared-2") PrepareResult.Unreadable(file.filename)
            else PrepareResult.Ready(preparedShot(file.id, file.filename))
        }
        assertEquals(ShareImportFailure("shared-2", SharedFileStatus.Unreadable), failure)
        vm.importShare(sharedBatch()) { file ->
            prepared += file.id
            PrepareResult.Ready(preparedShot(file.id, file.filename))
        }
        assertEquals(listOf("shared-1", "shared-2", "shared-2"), prepared)
        assertEquals("existing\nshared text", vm.composer.first { !it.isImportingShare }.text)
        assertEquals(setOf("shared-1", "shared-2"), vm.attachments.items.first { it.size == 2 }.map { it.id }.toSet())
        assertTrue(harness.api.sendCalls.value.isEmpty())
    }

    @Test fun `canceled import can resume on the same holder without replaying its text`() = runTest {
        val harness = InteractionHarness(this)
        val vm = harness.viewModel
        vm.start()
        val gate = CompletableDeferred<Unit>()
        val importing = launch {
            vm.importShare(sharedBatch()) { file ->
                gate.await()
                PrepareResult.Ready(preparedShot(file.id, file.filename))
            }
        }
        testScheduler.runCurrent()
        assertEquals("shared text", vm.composer.value.text)
        importing.cancel()
        importing.join()
        vm.importShare(sharedBatch()) { file -> PrepareResult.Ready(preparedShot(file.id, file.filename)) }
        assertEquals("shared text", vm.composer.first { !it.isImportingShare }.text)
        assertTrue(harness.api.sendCalls.value.isEmpty())
    }

    @Test
    fun `send rides ready attachments as wire metadata and the optimistic row carries them`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.attachments.add(preparedShot())
        harness.awaitAttachmentsReady()
        harness.viewModel.setComposerText("see the screenshot")
        harness.viewModel.sendMessage()

        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        val metadata = request.attachments!!.single()
        assertEquals("att-1", metadata.id)
        assertEquals("shot.jpg", metadata.filename)
        assertEquals("image/jpeg", metadata.mimeType)
        assertEquals(3L, metadata.size)
        assertEquals("/uploads/ok", metadata.path)
        assertTrue(metadata.previewUrl!!.startsWith("data:image/jpeg;base64,"))
        assertNull(request.scheduledAt)

        // The optimistic row carries the attachments — thumbnails render
        // before the SSE echo replaces it.
        val row = harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }.messages.single()
        val normalized = normalizeDecryptedMessage(row.wire) as NormalizedMessage.User
        assertEquals(listOf("shot.jpg"), normalized.attachments?.map { it.filename })

        // The tray was consumed by the send (items is derived — await it).
        harness.viewModel.attachments.items.first { it.isEmpty() }
    }

    @Test
    fun `attachments-only send posts empty text (wire allows text OR attachments)`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.attachments.add(preparedShot())
        harness.awaitAttachmentsReady()
        harness.viewModel.sendMessage()

        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertEquals("", request.text)
        assertEquals(1, request.attachments!!.size)
    }

    @Test
    fun `send refuses while an attachment upload is unsettled`() = runTest {
        val harness = InteractionHarness(this)
        harness.api.uploadGate = CompletableDeferred()
        harness.viewModel.start()

        var notice: ChatNotice? = null
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            notice = harness.viewModel.events
                .filterIsInstance<ChatEvent.Notice>()
                .first()
                .notice
        }

        harness.viewModel.attachments.add(preparedShot())
        harness.api.uploadCalls.first { it.isNotEmpty() } // parked on the gate
        harness.viewModel.setComposerText("hold on")
        harness.viewModel.sendMessage()
        collector.join()

        assertEquals(ChatNotice.AttachmentsUploading, notice)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        // The draft text and the chip both survive the refused send.
        assertEquals("hold on", harness.viewModel.composer.first { it.text.isNotEmpty() }.text)
        assertEquals(1, harness.viewModel.attachments.items.first { it.isNotEmpty() }.size)

        // Once the upload settles, the same send goes through with metadata.
        harness.api.uploadGate!!.complete(Unit)
        harness.awaitAttachmentsReady()
        harness.viewModel.sendMessage()
        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertEquals("hold on", request.text)
        assertEquals(1, request.attachments!!.size)
    }

    @Test
    fun `failed send retry re-sends the same attachments from the wire row`() = runTest {
        val harness = InteractionHarness(this)
        harness.api.sendFailures += RuntimeException("boom")
        harness.viewModel.start()

        harness.viewModel.attachments.add(preparedShot())
        harness.awaitAttachmentsReady()
        harness.viewModel.setComposerText("try again")
        harness.viewModel.sendMessage()
        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Failed }
        }

        harness.viewModel.retryFailedMessage("local-1")
        harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }

        val requests = harness.api.sendCalls.value.map { it.second }
        assertEquals(2, requests.size)
        // Attachments round-tripped through the optimistic row's wire JSON.
        assertEquals(requests[0].attachments, requests[1].attachments)
        assertEquals("/uploads/ok", requests[1].attachments!!.single().path)
    }

    @Test
    fun `removing a ready chip deletes the hub upload and discard drops the rest`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.attachments.add(preparedShot(id = "att-1", filename = "a.jpg"))
        harness.awaitAttachmentsReady()
        harness.viewModel.attachments.remove("att-1")
        harness.api.deleteUploadCalls.first { it.size == 1 }
        harness.viewModel.attachments.items.first { it.isEmpty() }

        // Un-sent leftovers are discarded when the screen goes away for good.
        harness.viewModel.attachments.add(preparedShot(id = "att-2", filename = "b.jpg"))
        harness.awaitAttachmentsReady()
        harness.viewModel.discardAttachments()
        harness.api.deleteUploadCalls.first { it.size == 2 }
        harness.viewModel.attachments.items.first { it.isEmpty() }
    }

    // ---------------------------------------------------------- queued bar --

    /** Server-echoed queued row (id != localId, explicit `invokedAt: null`). */
    private fun queuedServerRow(
        id: String,
        localId: String,
        text: String,
        scheduledAt: Long? = null,
    ): DecryptedMessage =
        DecryptedMessage(
            id = id,
            seq = 7,
            localId = localId,
            createdAt = 500,
            invokedAt = OptionalField.Present(null),
            scheduledAt = scheduledAt,
            content = buildJsonObject {
                put("role", "user")
                putJsonObject("content") {
                    put("type", "text")
                    put("text", text)
                }
            },
        )

    @Test
    fun `queued cancel invoked-race ingests the authoritative row as sent`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        val window = harness.window()
        window.ingestSseMessages(
            listOf(app.hapi.protocol.window.WindowMessage(queuedServerRow("srv-1", "l-1", "queued text"))),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-1" && it.canAct } }

        harness.api.cancelResult = CancelMessageResponse(
            status = "invoked",
            message = queuedServerRow("srv-1", "l-1", "queued text")
                .copy(invokedAt = OptionalField.Present(900)),
        )
        harness.viewModel.cancelQueuedMessage("srv-1")

        harness.viewModel.queuedRows.first { it.isEmpty() }
        val row = window.state.first { state ->
            state.messages.any { it.localId == "l-1" && it.status == MessageStatus.Sent }
        }.messages.single { it.localId == "l-1" }
        assertEquals(900L, row.invokedAtOrNull)
        assertEquals(listOf("srv-1"), harness.api.cancelCalls.value)
    }

    @Test
    fun `steer posts and an invoked answer reconciles a missed consume`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex", thinking = true))
        harness.viewModel.start()
        val window = harness.window()
        window.ingestSseMessages(
            listOf(app.hapi.protocol.window.WindowMessage(queuedServerRow("srv-2", "l-2", "steer me"))),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-2" && it.canSteer } }

        harness.api.steerResult = SteerQueuedMessageResponse(
            status = "invoked",
            message = queuedServerRow("srv-2", "l-2", "steer me").copy(invokedAt = OptionalField.Present(950)),
        )
        harness.viewModel.steerQueuedMessage("srv-2")

        val row = window.state.first { state ->
            state.messages.any { it.localId == "l-2" && it.invokedAtOrNull == 950L }
        }.messages.single { it.localId == "l-2" }
        assertNotNull(row)
        assertEquals(listOf("srv-2"), harness.api.steerCalls.value)
    }

    @Test
    fun `edit cancels and prefills the composer`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(app.hapi.protocol.window.WindowMessage(queuedServerRow("srv-3", "l-3", "edit me"))),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-3" } }
        val original = app.hapi.protocol.wire.AttachmentMetadata("original", "notes.txt", "text/plain", 5, "/repo/app/notes.txt")
        harness.viewModel.setComposerText("ordinary draft")
        harness.viewModel.addQuote("ordinary quote")
        harness.viewModel.attachments.addReference(original)

        harness.viewModel.editQueuedMessage("srv-3")
        harness.viewModel.composer.first { it.text == "edit me" }
        assertEquals(listOf("srv-3"), harness.api.cancelCalls.value)
        assertTrue(harness.viewModel.editingQueue.value)
        assertTrue(harness.viewModel.quotes.value.isEmpty())
        assertTrue(harness.viewModel.attachments.snapshot().isEmpty())
        harness.viewModel.setComposerText("revised queue draft")
        harness.viewModel.switchQueueDraft()
        harness.viewModel.composer.first { it.text == "ordinary draft" }
        assertEquals("ordinary quote", harness.viewModel.quotes.value.single().text)
        assertEquals(original, harness.viewModel.attachments.snapshot().single().metadata)
        harness.viewModel.switchQueueDraft()
        harness.viewModel.composer.first { it.text == "revised queue draft" }
        assertTrue(harness.viewModel.quotes.value.isEmpty())
    }

    // ------------------------------------------------------ scheduled send --

    @Test
    fun `scheduled send resolves the preset at the send instant and clears the pick`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.setComposerText("later please")
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+30m"))
        assertEquals(PendingSchedule.Preset("+30m"), harness.viewModel.pendingSchedule.value)
        harness.viewModel.sendMessage()

        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        // The now() fixture is 1_000 — a preset anchors to the Send tap.
        assertEquals(1_801_000L, request.scheduledAt)
        assertEquals("queue", request.deliveryMode)
        assertNull(harness.viewModel.pendingSchedule.value)

        val row = harness.window().state.first { state ->
            state.messages.any { it.localId == "local-1" && it.status == MessageStatus.Sent }
        }.messages.single()
        assertEquals(1_801_000L, row.wire.scheduledAt)
    }

    @Test
    fun `pending schedule downgrades a steer long-press to durable queue`() = runTest {
        val harness = InteractionHarness(this, detail(thinking = true))
        harness.viewModel.start()

        harness.viewModel.setComposerText("steer later")
        harness.viewModel.setPendingSchedule(PendingSchedule.Absolute(50_000))
        harness.viewModel.sendMessage(steer = true)

        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertEquals(50_000L, request.scheduledAt)
        // The wire forbids scheduledAt + steer; the web forces the send
        // intent to 'default' while a schedule is pending.
        assertEquals("queue", request.deliveryMode)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `absolute pending pick auto-clears on the virtual clock and presets never do`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        // now() fixture is 1_000 → this pick is 4_000 ms out.
        harness.viewModel.setPendingSchedule(PendingSchedule.Absolute(5_000))
        assertEquals(PendingSchedule.Absolute(5_000), harness.viewModel.pendingSchedule.value)
        testScheduler.advanceTimeBy(3_999)
        testScheduler.runCurrent()
        assertEquals(PendingSchedule.Absolute(5_000), harness.viewModel.pendingSchedule.value)
        testScheduler.advanceTimeBy(2)
        testScheduler.runCurrent()
        assertNull(harness.viewModel.pendingSchedule.value)

        // Presets are send-relative; they never expire on a timer.
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+5m"))
        testScheduler.advanceTimeBy(60_000_000)
        testScheduler.runCurrent()
        assertEquals(PendingSchedule.Preset("+5m"), harness.viewModel.pendingSchedule.value)
    }

    @Test
    fun `within-grace past absolute pick clears immediately`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        // 500 < now() = 1_000, but within the 30 s validation grace: the
        // web's `remaining <= 0` branch clears it the moment it is picked.
        harness.viewModel.setPendingSchedule(PendingSchedule.Absolute(500))
        assertNull(harness.viewModel.pendingSchedule.value)
    }

    @Test
    fun `edit of a scheduled queued row re-arms the pending schedule`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(
                app.hapi.protocol.window.WindowMessage(
                    queuedServerRow("srv-4", "l-4", "scheduled edit", scheduledAt = 99_999),
                ),
            ),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-4" } }

        harness.viewModel.editQueuedMessage("srv-4")
        harness.viewModel.composer.first { it.text == "scheduled edit" }
        assertEquals(PendingSchedule.Absolute(99_999), harness.viewModel.pendingSchedule.value)
        assertEquals(listOf("srv-4"), harness.api.cancelCalls.value)
    }

    @Test
    fun `edit of an unscheduled row clears any pending pick`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(app.hapi.protocol.window.WindowMessage(queuedServerRow("srv-5", "l-5", "plain edit"))),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-5" } }
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+1h"))

        // The web restores unconditionally (computeEditPendingSchedule(null)
        // → null), so the re-send goes out immediately.
        harness.viewModel.editQueuedMessage("srv-5")
        harness.viewModel.composer.first { it.text == "plain edit" }
        harness.viewModel.pendingSchedule.first { it == null }
    }

    @Test
    fun `edit drops the schedule restore while attachments sit in the tray`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(
                app.hapi.protocol.window.WindowMessage(
                    queuedServerRow("srv-6", "l-6", "with tray", scheduledAt = 77_777),
                ),
            ),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-6" } }
        // Any chip (even mid-upload) blocks the restore: the clock button is
        // disabled with a non-empty tray, so an armed pick would be invisible
        // and un-clearable, and the send would trip the scheduled+attachments
        // wire invariant.
        harness.viewModel.attachments.add(preparedShot())

        // Subscribe before the edit so the zero-replay event flow keeps it.
        val notice = async {
            harness.viewModel.events.filterIsInstance<ChatEvent.Notice>().first().notice
        }
        harness.viewModel.editQueuedMessage("srv-6")
        harness.viewModel.composer.first { it.text == "with tray" }
        assertNull(harness.viewModel.pendingSchedule.value)
        assertEquals(ChatNotice.QueuedEditScheduleDropped, notice.await())
    }

    @Test
    fun `edit keeps a schedule pick re-made while the edit is in flight`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(
                app.hapi.protocol.window.WindowMessage(
                    queuedServerRow("srv-7", "l-7", "mid-flight pick", scheduledAt = 88_888),
                ),
            ),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-7" } }

        // The edit snapshots the pick at tap time (null); the operator
        // re-picks on the clock while the cancel round-trip is in flight.
        harness.viewModel.editQueuedMessage("srv-7")
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+1h"))

        harness.viewModel.composer.first { it.text == "mid-flight pick" }
        assertEquals(PendingSchedule.Preset("+1h"), harness.viewModel.pendingSchedule.value)
    }

    @Test fun `a failed new window keeps both the command and edits made during the request`() = runTest {
        val concurrent = detail().copy(metadata = SessionMetadata(
            path = "/repo/app", host = "devbox", flavor = "claude",
            capabilities = SessionCapabilities(concurrentClients = true),
        ))
        val harness = InteractionHarness(this, concurrent)
        harness.viewModel.start()
        val notices = harness.recordNotices()
        val gate = CompletableDeferred<Unit>()
        harness.api.clearGate = gate
        harness.viewModel.setComposerText("/new")
        harness.viewModel.sendMessage()
        testScheduler.runCurrent()
        assertEquals("", harness.viewModel.composer.value.text)
        harness.viewModel.setComposerText("新增的草稿")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("/new\n新增的草稿", harness.viewModel.composer.value.text)
        assertEquals(listOf<ChatNotice>(ChatNotice.NewWindowUnconfirmed), notices)
        assertTrue(harness.api.sendCalls.value.isEmpty())
    }

    @Test
    fun `a scheduled clear queues instead of the concurrent shortcut`() = runTest {
        val concurrent = detail().copy(
            metadata = SessionMetadata(
                path = "/repo/app", host = "devbox", flavor = "claude",
                capabilities = SessionCapabilities(concurrentClients = true),
            ),
        )
        val harness = InteractionHarness(this, concurrent)
        harness.viewModel.start()

        harness.viewModel.setComposerText("/clear")
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+5m"))
        harness.viewModel.sendMessage()

        // With a schedule pending the /clear goes out as a queued scheduled
        // message (web gates the shortcut on scheduledAt == null); the fake's
        // clearConversation throws, so a regression would surface as no send.
        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertNotNull(request.scheduledAt)
        assertEquals("queue", request.deliveryMode)
    }

    // ------------------------------------------- schedule x attachments gate --

    @Test
    fun `schedule picks are rejected while attachments sit in the tray`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        // The open-picker scenario: the panel stays interactive after "+"
        // drops a chip; the ViewModel transition — not the disabled clock
        // button — must refuse to arm over the tray.
        harness.viewModel.attachments.add(preparedShot())
        harness.awaitAttachmentsReady()

        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+30m"))
        assertNull(harness.viewModel.pendingSchedule.value)
        harness.viewModel.setPendingSchedule(PendingSchedule.Absolute(999_999))
        assertNull(harness.viewModel.pendingSchedule.value)

        // Clearing stays allowed over a non-empty tray (it only disarms).
        harness.viewModel.setPendingSchedule(null)
        assertNull(harness.viewModel.pendingSchedule.value)

        // A rejected pick never leaks into the attachment send.
        harness.viewModel.setComposerText("plain attachment send")
        harness.viewModel.sendMessage()
        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertNull(request.scheduledAt)
        assertEquals(1, request.attachments?.size)
    }

    @Test
    fun `a scheduled send over tray chips blocks before consuming the draft or uploads`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.viewModel.setComposerText("with chips")
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+5m"))
        // The reverse order (pick armed first, chip lands after — share
        // import or the still-open panel) must refuse BEFORE the draft
        // clears or the tray consumes, keeping both recoverable instead of
        // crashing later on the wire invariant.
        harness.viewModel.attachments.add(preparedShot())
        harness.awaitAttachmentsReady()

        val notices = mutableListOf<ChatNotice>()
        val collector = launch { harness.viewModel.events.collect { if (it is ChatEvent.Notice) notices += it.notice } }
        testScheduler.runCurrent()
        harness.viewModel.sendMessage()
        testScheduler.runCurrent()
        collector.cancel()

        assertEquals<List<ChatNotice>>(listOf(ChatNotice.ScheduleAttachmentConflict), notices)
        assertEquals("with chips", harness.viewModel.composer.value.text)
        assertEquals(PendingSchedule.Preset("+5m"), harness.viewModel.pendingSchedule.value)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        assertEquals(1, harness.viewModel.attachments.items.value.size, "the refused send must not consume the chip")
    }

    // ---------------------------------------------- schedule serialization --

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `rapid consecutive absolute picks keep only the newest expiry alive`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        // now() fixture is 1_000 → first pick fires at t+4_000, second at
        // t+8_000. Registration is one critical section: the second apply
        // always observes and cancels the first timer, and the revision
        // guard is the second layer if it ever raced through.
        harness.viewModel.setPendingSchedule(PendingSchedule.Absolute(5_000))
        harness.viewModel.setPendingSchedule(PendingSchedule.Absolute(9_000))
        assertEquals(PendingSchedule.Absolute(9_000), harness.viewModel.pendingSchedule.value)

        testScheduler.advanceTimeBy(4_000)
        testScheduler.runCurrent()
        assertEquals(PendingSchedule.Absolute(9_000), harness.viewModel.pendingSchedule.value)

        testScheduler.advanceTimeBy(4_001)
        testScheduler.runCurrent()
        assertNull(harness.viewModel.pendingSchedule.value)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `a preset picked after a restored absolute survives the restore's deadline`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(
                app.hapi.protocol.window.WindowMessage(
                    queuedServerRow("srv-8", "l-8", "stale deadline", scheduledAt = 5_000),
                ),
            ),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-8" } }

        // The edit re-arms the row's absolute pick (deadline t+4_000), then
        // the operator re-picks a preset. The restored pick's timer must not
        // clear the newer preset at its deadline — the review's "next Send
        // goes out immediately despite the newer preset" symptom.
        harness.viewModel.editQueuedMessage("srv-8")
        harness.viewModel.pendingSchedule.first { it == PendingSchedule.Absolute(5_000) }
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+5m"))

        testScheduler.advanceTimeBy(4_100)
        testScheduler.runCurrent()
        assertEquals(PendingSchedule.Preset("+5m"), harness.viewModel.pendingSchedule.value)

        // And the send under it still resolves the preset, not immediate.
        harness.viewModel.setComposerText("still scheduled")
        harness.viewModel.sendMessage()
        val (_, request) = harness.api.sendCalls.first { it.isNotEmpty() }.single()
        assertNotNull(request.scheduledAt)
    }

    @Test
    fun `edit restore loses to a pick and explicit clear made mid-flight`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(
                app.hapi.protocol.window.WindowMessage(
                    queuedServerRow("srv-9", "l-9", "pick then clear", scheduledAt = 99_999),
                ),
            ),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-9" } }

        // Edit taps with no pending pick; while the cancel round-trip hangs,
        // the operator picks a preset and explicitly clears it. The slot is
        // null again — value equality would call it "unchanged" and restore
        // the row's old schedule over the explicit clear.
        harness.api.cancelGate = CompletableDeferred()
        harness.viewModel.editQueuedMessage("srv-9")
        testScheduler.runCurrent()
        assertEquals(listOf("srv-9"), harness.api.cancelCalls.value)
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+1h"))
        harness.viewModel.setPendingSchedule(null)
        harness.api.cancelGate!!.complete(Unit)

        harness.viewModel.composer.first { it.text == "pick then clear" }
        testScheduler.runCurrent()
        assertNull(harness.viewModel.pendingSchedule.value)
    }

    @Test
    fun `edit restore loses to a clear and same-preset reselection made mid-flight`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.window().ingestSseMessages(
            listOf(
                app.hapi.protocol.window.WindowMessage(
                    queuedServerRow("srv-10", "l-10", "reselect same", scheduledAt = 88_888),
                ),
            ),
        )
        harness.viewModel.queuedRows.first { rows -> rows.any { it.id == "srv-10" } }

        // The slot starts AND ends at Preset("+1h") — value equal — but the
        // clear→reselect interactions in between are newer than the Edit
        // tap, so the revision must keep the restore off the slot.
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+1h"))
        harness.viewModel.editQueuedMessage("srv-10")
        harness.viewModel.setPendingSchedule(null)
        harness.viewModel.setPendingSchedule(PendingSchedule.Preset("+1h"))

        harness.viewModel.composer.first { it.text == "reselect same" }
        testScheduler.runCurrent()
        assertEquals(PendingSchedule.Preset("+1h"), harness.viewModel.pendingSchedule.value)
    }

    // --------------------------------------------------------- permissions --

    private fun approvedBodies(harness: InteractionHarness): List<String> =
        harness.api.approveCalls.value.map { (_, body) -> HapiJson.encodeToString(body) }

    private fun InteractionHarness.recordNotices(): List<ChatNotice> {
        val notices = mutableListOf<ChatNotice>()
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            viewModel.events.filterIsInstance<ChatEvent.Notice>().collect { notices += it.notice }
        }
        return notices
    }

    @Test fun `approval rejects a lost or replaced connection before and during the detail read`() = runTest {
        val original = detail(agentState = AgentState(requests = mapOf("r" to bashRequest("git status"))))
        for (epoch in listOf(null, 2L)) {
            for (duringRead in listOf(false, true)) {
                val harness = InteractionHarness(this, original)
                harness.viewModel.start()
                testScheduler.runCurrent()
                var reads = 0
                harness.readPermissionSession = {
                    reads++
                    harness.permissionEpoch = epoch
                    original
                }
                if (!duringRead) harness.permissionEpoch = epoch
                harness.resolvePermission("r", PermissionAction.DenyWithNote("check"))
                testScheduler.runCurrent()
                assertEquals(if (duringRead) 1 else 0, reads)
                assertTrue(harness.api.denyCalls.value.isEmpty())
                assertTrue(harness.api.sendCalls.value.isEmpty())
                harness.viewModel.stop()
            }
        }
    }

    private enum class DetailChange { LOCAL_BEFORE_READ, LOCAL_DURING_READ, SERVER }

    @Test fun `approval rejects changed remote or local targets even when request id and versions match`() = runTest {
        val original = detail(agentState = AgentState(requests = mapOf("r" to bashRequest("git status"))))
        val changes = mapOf(
            "session" to original.copy(id = "sess-2"),
            "namespace" to original.copy(namespace = "other"),
            "directory" to original.copy(metadata = original.metadata!!.copy(path = "/repo/other")),
            "arguments" to original.copy(agentState = AgentState(requests = mapOf("r" to bashRequest("git diff")))),
            "withdrawn" to original.copy(agentState = AgentState(requests = emptyMap())),
        )
        for ((reason, changed) in changes) {
            for (change in DetailChange.entries) {
                val harness = InteractionHarness(this, original)
                harness.viewModel.start()
                testScheduler.runCurrent()
                if (change == DetailChange.LOCAL_BEFORE_READ) harness.sessionStore.updateDetailLocal(IX_SESSION) { changed }
                val response = CompletableDeferred<Session>()
                var reads = 0
                harness.readPermissionSession = {
                    reads++
                    response.await()
                }
                harness.resolvePermission("r", PermissionAction.Allow)
                testScheduler.runCurrent()
                assertEquals(if (change == DetailChange.LOCAL_BEFORE_READ) 0 else 1, reads, "$reason, $change")
                if (change == DetailChange.LOCAL_DURING_READ) harness.sessionStore.updateDetailLocal(IX_SESSION) { changed }
                response.complete(if (change == DetailChange.SERVER) changed else original)
                testScheduler.runCurrent()
                assertTrue(harness.api.approveCalls.value.isEmpty(), "$reason, $change")
                harness.viewModel.stop()
            }
        }
    }

    @Test fun `changed target or connection after denial skips the note and never repeats the decision`() = runTest {
        val original = detail(agentState = AgentState(requests = mapOf("r" to bashRequest())))
        val moved = original.copy(metadata = original.metadata!!.copy(path = "/repo/other"))
        for (disconnect in listOf(false, true)) {
            val harness = InteractionHarness(this, original)
            val notices = harness.recordNotices()
            var reads = 0
            harness.readPermissionSession = {
                if (++reads == 1) original else {
                    if (disconnect) harness.permissionEpoch = null
                    if (disconnect) original else moved
                }
            }
            harness.viewModel.start()
            harness.resolvePermission("r", PermissionAction.DenyWithNote("check"))
            testScheduler.runCurrent()
            assertEquals(2, reads)
            assertTrue(assertIs<ChatNotice.SendFailed>(notices.single()).detail.orEmpty().contains("附言未发送"))
            harness.permissionEpoch = 1L
            harness.readPermissionSession = { original }
            harness.resolvePermission("r", PermissionAction.Allow)
            harness.resolvePermission("r", PermissionAction.DenyWithNote("duplicate"))
            testScheduler.runCurrent()
            assertEquals(listOf("r" to null), harness.api.denyCalls.value)
            assertTrue(harness.api.approveCalls.value.isEmpty())
            assertTrue(harness.api.sendCalls.value.isEmpty())
            harness.viewModel.stop()
        }
    }

    @Test fun `a settled request permits a note only to the reviewed session and a mismatched acknowledgement is uncertain`() = runTest {
        val original = detail(agentState = AgentState(requests = mapOf("r" to bashRequest())))
        val settled = original.copy(agentState = AgentState(requests = emptyMap()), agentStateVersion = 2)
        for (acknowledged in listOf(IX_SESSION, "sess-2")) {
            val harness = InteractionHarness(this, original)
            val notices = harness.recordNotices()
            harness.api.sendResponseSessionId = acknowledged
            var reads = 0
            harness.readPermissionSession = {
                if (++reads == 1) original else settled.also { harness.sessionStore.setDetail(it) }
            }
            harness.viewModel.start()
            testScheduler.runCurrent()
            harness.resolvePermission("r", PermissionAction.DenyWithNote("check"))
            testScheduler.runCurrent()
            assertEquals(2, reads)
            assertEquals(listOf("r" to null), harness.api.denyCalls.value)
            assertTrue(harness.api.approveCalls.value.isEmpty())
            val (sessionId, note) = harness.api.sendCalls.value.single()
            assertEquals(IX_SESSION, sessionId)
            assertEquals("check", note.text)
            if (acknowledged == IX_SESSION) assertTrue(notices.isEmpty())
            else assertTrue(assertIs<ChatNotice.SendFailed>(notices.single()).detail.orEmpty().contains("附言发送结果待核对"))
            harness.viewModel.stop()
        }
    }

    @Test
    fun `claude approve bodies match the web PermissionFooter exactly`() = runTest {
        val requests = mapOf(
            "r-allow" to bashRequest(),
            "r-session" to bashRequest("git push"),
            "r-edits" to AgentStateRequest(tool = "Edit", arguments = buildJsonObject { put("file_path", "/a") }),
            "r-deny" to bashRequest(),
        )
        val harness = InteractionHarness(this, detail(flavor = "claude", agentState = AgentState(requests = requests)))
        harness.viewModel.start()

        harness.resolvePermission("r-allow", PermissionAction.Allow)
        harness.api.approveCalls.first { it.size == 1 }
        harness.resolvePermission("r-session", PermissionAction.AllowForSession)
        harness.api.approveCalls.first { it.size == 2 }
        harness.resolvePermission("r-edits", PermissionAction.AllowAllEdits)
        harness.api.approveCalls.first { it.size == 3 }
        harness.resolvePermission("r-deny", PermissionAction.Deny)
        harness.api.denyCalls.first { it.size == 1 }

        assertEquals(
            listOf(
                """{}""",
                """{"allowTools":["Bash(git push)"]}""",
                """{"mode":"acceptEdits"}""",
            ),
            approvedBodies(harness),
        )
        assertEquals(listOf("r-deny" to null), harness.api.denyCalls.value)
    }

    @Test fun `DSH rejects stale persistent grants without consuming the one time decision`() = runTest {
        val state = AgentState(requests = mapOf("r" to bashRequest("git status")))
        val harness = InteractionHarness(this, detail(flavor = "dsh", agentState = state))
        val notices = harness.recordNotices()
        harness.viewModel.start()
        testScheduler.runCurrent()
        for (action in listOf(PermissionAction.AllowForSession, PermissionAction.AllowAllEdits)) {
            harness.resolvePermission("r", action)
            testScheduler.runCurrent()
        }
        assertEquals(2, notices.count { it == ChatNotice.PermissionOnceOnly })
        assertTrue(harness.api.approveCalls.value.isEmpty())
        assertTrue(harness.api.denyCalls.value.isEmpty())
        assertTrue(harness.api.sendCalls.value.isEmpty())

        harness.resolvePermission("r", PermissionAction.Allow)
        testScheduler.runCurrent()
        assertEquals(listOf("{}"), approvedBodies(harness))
        harness.viewModel.stop()
    }

    @Test
    fun `codex family approve and abort bodies use decisions`() = runTest {
        val requests = mapOf(
            "r-yes" to AgentStateRequest(tool = "CodexBash", arguments = buildJsonObject { put("command", "ls") }),
            "r-yes-session" to AgentStateRequest(tool = "CodexBash"),
            "r-abort" to AgentStateRequest(tool = "CodexBash"),
        )
        val harness = InteractionHarness(this, detail(flavor = "codex", agentState = AgentState(requests = requests)))
        harness.viewModel.start()

        harness.resolvePermission("r-yes", PermissionAction.Allow)
        harness.api.approveCalls.first { it.size == 1 }
        harness.resolvePermission("r-yes-session", PermissionAction.AllowForSession)
        harness.api.approveCalls.first { it.size == 2 }
        harness.resolvePermission("r-abort", PermissionAction.Abort)
        harness.api.denyCalls.first { it.size == 1 }

        assertEquals(
            listOf(
                """{"decision":"approved"}""",
                """{"decision":"approved_for_session"}""",
            ),
            approvedBodies(harness),
        )
        assertEquals(listOf("r-abort" to "abort"), harness.api.denyCalls.value)
    }

    @Test fun `only Codex needs an explicit rejection and abort always cancels the turn`() = runTest {
        val actions = linkedMapOf(
            "reject" to PermissionAction.Deny,
            "reject-note" to PermissionAction.DenyWithNote("inspect first"),
            "abort" to PermissionAction.Abort,
            "abort-note" to PermissionAction.DenyWithNote("stop here", abort = true),
        )
        val state = AgentState(requests = actions.mapValues { bashRequest() })
        for (flavor in listOf("codex", "agy", "dsh")) {
            val harness = InteractionHarness(this, detail(flavor = flavor, agentState = state))
            harness.viewModel.start()
            for ((id, action) in actions) {
                harness.resolvePermission(id, action)
                testScheduler.runCurrent()
            }
            val rejection = if (flavor == "codex") "denied" else null
            assertEquals(
                listOf("reject" to rejection, "reject-note" to rejection, "abort" to "abort", "abort-note" to "abort"),
                harness.api.denyCalls.value,
            )
            assertEquals(listOf("inspect first", "stop here"), harness.api.sendCalls.value.map { it.second.text })
            assertTrue(harness.api.approveCalls.value.isEmpty())
            harness.viewModel.stop()
        }
    }

    @Test fun `a failed denial note reports uncertainty without reopening the completed decision`() = runTest {
        for ((abort, failure) in listOf(false to java.io.IOException("offline"), true to ApiError(409), false to null)) {
            val state = AgentState(requests = mapOf("note" to bashRequest()))
            val harness = InteractionHarness(this, detail(agentState = state))
            if (failure != null) harness.api.sendFailures += failure else harness.api.sendOk = false
            val vm = harness.viewModel
            val notices = mutableListOf<ChatNotice>()
            val collector = launch(start = CoroutineStart.UNDISPATCHED) {
                vm.events.filterIsInstance<ChatEvent.Notice>().collect { notices += it.notice }
            }
            vm.start()
            harness.resolvePermission("note", PermissionAction.DenyWithNote("  check again  ", abort))
            testScheduler.runCurrent()
            harness.resolvePermission("note", PermissionAction.Allow)
            harness.resolvePermission("note", PermissionAction.DenyWithNote("duplicate", abort))
            testScheduler.runCurrent()

            val decision = if (abort) "已中止" else "已打回"
            assertEquals(listOf<ChatNotice>(ChatNotice.SendFailed("$decision，附言发送结果待核对")), notices)
            assertEquals(listOf("note" to if (abort) "abort" else null), harness.api.denyCalls.value)
            assertTrue(harness.api.approveCalls.value.isEmpty())
            assertEquals("check again", harness.api.sendCalls.value.single().second.text)
            collector.cancel()
            vm.stop()
        }
    }

    @Test fun `cancelling a denial note cancels its job without a false failure notice or replay`() = runTest {
        val state = AgentState(requests = mapOf("note" to bashRequest()))
        val harness = InteractionHarness(this, detail(agentState = state))
        harness.api.sendFailures += CancellationException("leaving")
        val notices = mutableListOf<ChatNotice>()
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            harness.viewModel.events.filterIsInstance<ChatEvent.Notice>().collect { notices += it.notice }
        }
        harness.viewModel.start()
        harness.resolvePermission("note", PermissionAction.DenyWithNote("check"))
        testScheduler.runCurrent()
        assertTrue(checkNotNull(harness.api.lastSendJob).isCancelled)
        assertTrue(notices.isEmpty())
        assertEquals(1, harness.api.denyCalls.value.size)
        assertEquals(1, harness.api.sendCalls.value.size)
        collector.cancel()
        harness.viewModel.stop()
    }

    @Test fun `a failed denial or a blank note never submits a follow-up message`() = runTest {
        val state = AgentState(requests = mapOf("note" to bashRequest()))
        val harness = InteractionHarness(this, detail(agentState = state))
        harness.api.denyFailure = java.io.IOException("offline")
        harness.viewModel.start()
        harness.resolvePermission("note", PermissionAction.DenyWithNote("check"))
        testScheduler.runCurrent()
        harness.api.denyFailure = null
        harness.resolvePermission("note", PermissionAction.DenyWithNote("  "))
        testScheduler.runCurrent()
        assertEquals(2, harness.api.denyCalls.value.size)
        assertTrue(harness.api.sendCalls.value.isEmpty())
        harness.viewModel.stop()
    }

    @Test
    fun `answers post flat for AskUserQuestion and nested for request_user_input`() = runTest {
        val requests = mapOf(
            "r-ask" to AgentStateRequest(tool = "AskUserQuestion"),
            "r-input" to AgentStateRequest(tool = "request_user_input"),
        )
        val harness = InteractionHarness(this, detail(flavor = "claude", agentState = AgentState(requests = requests)))
        harness.viewModel.start()

        harness.resolvePermission(
            "r-ask",
            PermissionAction.FlatAnswers(linkedMapOf("0" to listOf("Option A", "free text"))),
        )
        harness.api.approveCalls.first { it.size == 1 }
        harness.resolvePermission(
            "r-input",
            PermissionAction.NestedAnswers(linkedMapOf("field1" to listOf("Yes", "user_note: extra note"))),
        )
        harness.api.approveCalls.first { it.size == 2 }

        assertEquals(
            listOf(
                """{"answers":{"0":["Option A","free text"]}}""",
                """{"answers":{"field1":{"answers":["Yes","user_note: extra note"]}}}""",
            ),
            approvedBodies(harness),
        )
    }

    @Test
    fun `permission 404 becomes the benign already-handled override`() = runTest {
        val requests = mapOf("r-gone" to bashRequest())
        val harness = InteractionHarness(this, detail(agentState = AgentState(requests = requests)))
        harness.api.approveFailure = ApiError(404, code = "Request not found")
        harness.viewModel.start()

        harness.resolvePermission("r-gone", PermissionAction.Allow)
        harness.viewModel.uiState.first {
            it.permissionOverrides["r-gone"] == PermissionRowOverride.AlreadyHandled
        }
    }

    @Test
    fun `successful resolve keeps the row resolving until the agentState patch settles it`() = runTest {
        val requests = mapOf("r-live" to bashRequest())
        val harness = InteractionHarness(this, detail(agentState = AgentState(requests = requests)))
        harness.viewModel.start()

        harness.resolvePermission("r-live", PermissionAction.Allow)
        harness.viewModel.uiState.first {
            it.permissionOverrides["r-live"] == PermissionRowOverride.Resolving
        }

        // The agentState patch lands (request moved to completedRequests).
        harness.sessionStore.setDetail(detail(agentState = AgentState(requests = emptyMap())))
        harness.viewModel.uiState.first { it.permissionOverrides.isEmpty() }
    }

    // -------------------------------------------------------------- config --

    @Test
    fun `DSH ignores stale execution capabilities while retaining model and effort changes`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "dsh", permissionMode = "plan"))
        val vm = harness.viewModel
        fun checkPermissions(config: SessionConfigUi) {
            assertNull(config.permissionMode)
            assertTrue(config.permissionModes.isEmpty())
            assertFalse(config.canChoosePermissionMode)
            assertNull(config.executionMode)
            assertTrue(config.executionModes.isEmpty())
            assertFalse(config.sandboxSupported)
            assertFalse(config.sandboxEnabled)
        }
        checkPermissions(vm.config.value)
        harness.api.capabilitiesResult = SessionCapabilitiesResponse(
            success = true,
            capabilities = SessionCapabilitiesCatalog(
                flavor = "dsh",
                models = listOf(CapabilityModelOption("deepseek", "DeepSeek")),
                effortLevels = listOf("high"),
                permissionModes = listOf(CapabilityPermissionModeOption("auto", "Auto")),
                executionModes = listOf(CapabilityExecutionModeOption("plan", "Plan")),
                currentExecutionMode = "plan",
                sandboxSupported = true,
                sandboxEnabled = true,
            ),
        )
        vm.start()
        harness.sessionStore.calls.first { "loadDetail:$IX_SESSION" in it }
        vm.refreshModelOptions()
        val loaded = vm.config.first { it.modelOptions?.isNotEmpty() == true }
        checkPermissions(loaded)
        assertEquals("deepseek", loaded.modelOptions?.single()?.value)
        assertEquals("high", loaded.effortOptions?.single()?.value)

        vm.setPermissionMode(PermissionMode.Auto)
        testScheduler.runCurrent()
        vm.setExecutionMode("plan")
        testScheduler.runCurrent()
        vm.setSandbox(true)
        testScheduler.runCurrent()
        assertTrue(harness.api.configCalls.value.isEmpty())
        assertEquals("plan", harness.sessionStore.currentDetail(IX_SESSION)?.permissionMode)

        vm.setModel("deepseek")
        testScheduler.runCurrent()
        vm.setEffort("high")
        testScheduler.runCurrent()
        assertEquals(listOf("model:deepseek", "effort:high"), harness.api.configCalls.value)
        checkPermissions(vm.config.value)
    }

    @Test
    fun `permission mode switch applies optimistically and rolls back to server truth on error`() = runTest {
        val harness = InteractionHarness(this, detail(permissionMode = "default"))
        harness.api.configFailure = ApiError(409, code = "apply_failed")
        harness.viewModel.start()
        harness.sessionStore.calls.first { "loadDetail:$IX_SESSION" in it }

        var notice: ChatNotice? = null
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            notice = harness.viewModel.events.filterIsInstance<ChatEvent.Notice>().first().notice
        }

        harness.viewModel.setPermissionMode(PermissionMode.Plan)
        // Optimistic flip is visible synchronously in the detail cache.
        assertEquals("plan", harness.sessionStore.currentDetail(IX_SESSION)?.permissionMode)

        collector.join()
        assertIs<ChatNotice.ConfigUpdateFailed>(notice)
        // Rollback = reload server truth (scripted detail carries "default").
        assertEquals("default", harness.sessionStore.currentDetail(IX_SESSION)?.permissionMode)
        assertTrue(harness.sessionStore.calls.value.count { it == "loadDetail:$IX_SESSION" } >= 2)
        assertEquals(listOf("mode:plan"), harness.api.configCalls.value)
    }

    @Test
    fun `permission mode switch stays available for shared Codex sessions`() = runTest {
        val sharedClients = detail(
            flavor = "codex",
            permissionMode = "read-only",
            agentState = AgentState(controlledByUser = true),
        ).copy(
            metadata = SessionMetadata(
                path = "/repo", host = "devbox", flavor = "codex",
                capabilities = SessionCapabilities(concurrentClients = true),
            ),
        )
        val harness = InteractionHarness(this, sharedClients)
        harness.viewModel.start()
        harness.sessionStore.calls.first { "loadDetail:$IX_SESSION" in it }

        harness.viewModel.setPermissionMode(PermissionMode.Yolo)
        harness.api.configCalls.first { "mode:yolo" in it }
        testScheduler.advanceUntilIdle()

    }

    @Test
    fun `permission mode switch stays available for inactive sessions`() = runTest {
        val harness = InteractionHarness(this, detail(active = false, permissionMode = "default"))
        harness.viewModel.start()
        harness.sessionStore.calls.first { "loadDetail:$IX_SESSION" in it }

        harness.viewModel.setPermissionMode(PermissionMode.Plan)
        harness.api.configCalls.first { "mode:plan" in it }
    }

    @Test
    fun `model and effort switches route per flavor`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "claude", model = "sonnet", effort = null))
        harness.viewModel.start()
        // Let the open-time detail load land first, or it would overwrite the
        // optimistic writes below with the scripted detail.
        harness.sessionStore.calls.first { calls -> calls.any { it.startsWith("loadDetail") } }

        harness.viewModel.setModel("opus")
        harness.api.configCalls.first { "model:opus" in it }
        assertEquals("opus", harness.sessionStore.currentDetail(IX_SESSION)?.model)

        harness.viewModel.setEffort("high")
        harness.api.configCalls.first { "effort:high" in it }
        assertEquals("high", harness.sessionStore.currentDetail(IX_SESSION)?.effort)
    }

    @Test
    fun `codex effort routes to model-reasoning-effort`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex"))
        harness.viewModel.start()

        harness.viewModel.setEffort("medium")
        harness.api.configCalls.first { "modelReasoningEffort:medium" in it }
    }

    @Test
    fun `codex model options load through the session catalog endpoint`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex", model = "gpt-5.3-codex"))
        harness.api.codexModelsResult = CodexModelsResponse(
            success = true,
            models = listOf(
                app.hapi.protocol.wire.CodexModelSummary(
                    id = "gpt-5.3-codex",
                    displayName = "GPT-5.3 Codex",
                    isDefault = true,
                    supportedReasoningEfforts = listOf("low", "medium", "high"),
                ),
            ),
        )
        harness.viewModel.start()

        harness.viewModel.loadModelOptions()
        val config = harness.viewModel.config.first { it.modelOptions?.isNotEmpty() == true }
        assertEquals("gpt-5.3-codex", config.modelOptions?.single()?.value)
        assertEquals(listOf(null, "low", "medium", "high"), config.effortOptions?.map { it.value })
    }

    // --------------------------------------------------------------- misc --

    @Test
    fun `draft persists on typing and restores on open`() = runTest {
        val harness = InteractionHarness(this)
        harness.drafts.map[IX_SESSION] = "restored draft"
        harness.viewModel.start()

        harness.viewModel.composer.first { it.text == "restored draft" }

        harness.viewModel.setComposerText("newer draft")
        // Debounced persist (virtual time).
        harness.viewModel.composer.first { it.text == "newer draft" }
        kotlinx.coroutines.delay(50)
        assertEquals("newer draft", harness.drafts.map[IX_SESSION])
    }

    @Test
    fun `abort posts confirm-free`() = runTest {
        val harness = InteractionHarness(this, detail(thinking = true))
        harness.viewModel.start()
        harness.viewModel.abortSession()
        harness.api.configCalls.first { "abort:$IX_SESSION" in it }
    }

    // -------------------------------------------------------- session ops --

    @Test
    fun `explicit reopen with a superseding id migrates the draft and emits the event`() = runTest {
        val harness = InteractionHarness(this, detail(active = false))
        harness.sessionStore.reopenResult =
            ReopenSessionResponse(sessionId = "sess-2", resumed = false)
        harness.drafts.map[IX_SESSION] = "carry me over"
        harness.viewModel.start()

        var superseded: String? = null
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            superseded = harness.viewModel.events
                .filterIsInstance<ChatEvent.SessionSuperseded>()
                .first()
                .sessionId
        }

        harness.viewModel.reopenSession()
        collector.join()

        assertEquals("sess-2", superseded)
        assertEquals("carry me over", harness.drafts.map["sess-2"])
        assertNull(harness.drafts.map[IX_SESSION])
        assertTrue(harness.sessionStore.calls.value.any { it == "reopen:$IX_SESSION" })
    }

    @Test
    fun `reopen returning the same id stays put`() = runTest {
        val harness = InteractionHarness(this, detail(active = false))
        harness.sessionStore.reopenResult =
            ReopenSessionResponse(sessionId = IX_SESSION, resumed = true)
        harness.viewModel.start()

        val events = mutableListOf<ChatEvent>()
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            harness.viewModel.events.collect { events += it }
        }

        harness.viewModel.reopenSession()
        harness.sessionStore.calls.first { calls -> calls.any { it == "reopen:$IX_SESSION" } }
        testScheduler.advanceUntilIdle()

        assertTrue(events.none { it is ChatEvent.SessionSuperseded })
    }

    @Test
    fun `reopen 422 surfaces the missing-metadata notice`() = runTest {
        val harness = InteractionHarness(this, detail(active = false))
        harness.sessionStore.reopenFailure = ApiError(
            422,
            code = "reopen_missing_metadata",
            body = """{"error":"Cannot reopen","missing":["cursorSessionId"]}""",
        )
        harness.viewModel.start()

        var notice: ChatNotice? = null
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            notice = harness.viewModel.events.filterIsInstance<ChatEvent.Notice>().first().notice
        }

        harness.viewModel.reopenSession()
        collector.join()

        assertEquals(ChatNotice.ReopenFailed("会话信息不完整，请在电脑上检查原窗口。"), notice)
    }

    @Test
    fun `delete emits SessionDeleted on success and a 409 notice while active`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        val deleted = launch(start = CoroutineStart.UNDISPATCHED) {
            harness.viewModel.events.first { it is ChatEvent.SessionDeleted }
        }
        harness.viewModel.deleteSession()
        deleted.join()

        harness.sessionStore.deleteFailure = ApiError(409, code = "session_active")
        var notice: ChatNotice? = null
        val noticeJob = launch(start = CoroutineStart.UNDISPATCHED) {
            notice = harness.viewModel.events.filterIsInstance<ChatEvent.Notice>().first().notice
        }
        harness.viewModel.deleteSession()
        noticeJob.join()

        assertEquals(2, harness.sessionStore.calls.value.count { it == "delete:$IX_SESSION" })
        assertEquals(ChatNotice.DeleteConflictActive, notice)
    }

    @Test
    fun `rename trims, calls the store, and surfaces failure as a notice`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.renameSession("  New title  ")
        harness.sessionStore.calls.first { calls -> calls.any { it == "rename:$IX_SESSION:New title" } }

        harness.viewModel.renameSession("   ")
        harness.sessionStore.calls.first { calls -> calls.count { it.startsWith("rename:") } == 1 }

        var notice: ChatNotice? = null
        val collector = launch(start = CoroutineStart.UNDISPATCHED) {
            notice = harness.viewModel.events.filterIsInstance<ChatEvent.Notice>().first().notice
        }
        harness.sessionStore.renameFailure = RuntimeException("nope")
        harness.viewModel.renameSession("Other")
        collector.join()
        assertEquals(ChatNotice.RenameFailed("nope"), notice)
    }

    // ------------------------------------------------------ slash commands --

    @Test
    fun `slash mode merges metadata names with the RPC list and filters while typing`() = runTest {
        val metadata = SessionMetadata(
            path = "/repo/app",
            host = "devbox",
            flavor = "claude",
            slashCommands = listOf("deploy", "compact"),
        )
        val harness = InteractionHarness(this, detail().copy(metadata = metadata))
        harness.api.slashCommandsResult = SlashCommandsResponse(
            success = true,
            commands = listOf(
                SlashCommand(name = "compact", description = "Compact the thread", source = "builtin"),
                SlashCommand(name = "code-review", description = null, source = "project"),
            ),
        )
        harness.viewModel.start()

        harness.viewModel.setComposerText("/")
        val all = harness.viewModel.slashSuggestions.first { it.size == 3 }
        // RPC "compact" overrides the bare metadata name and carries the description.
        assertEquals("Compact the thread", all.first { it.name == "compact" }.description)
        assertEquals(1, harness.api.slashCommandsCalls.value)

        harness.viewModel.setComposerText("/co")
        val filtered = harness.viewModel.slashSuggestions.first { it.size == 2 }
        assertEquals(listOf("compact", "code-review"), filtered.map { it.name })
        // Typing within slash mode must not refetch.
        assertEquals(1, harness.api.slashCommandsCalls.value)

        harness.viewModel.setComposerText("/co bar")
        harness.viewModel.slashSuggestions.first { it.isEmpty() }
    }

    @Test
    fun `selecting a command inserts the slash token ready for arguments`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()

        harness.viewModel.selectSlashCommand(SlashCommand(name = "compact", source = "builtin"))

        harness.viewModel.composer.first { it.text == "/compact " }
    }

    @Test
    fun `RPC failure still serves the metadata names`() = runTest {
        val metadata = SessionMetadata(
            path = "/repo/app",
            host = "devbox",
            flavor = "claude",
            slashCommands = listOf("deploy"),
        )
        val harness = InteractionHarness(this, detail().copy(metadata = metadata))
        harness.api.slashCommandsResult = SlashCommandsResponse(success = false, error = "cli wedged")
        harness.viewModel.start()

        harness.viewModel.setComposerText("/")
        val suggestions = harness.viewModel.slashSuggestions.first { it.isNotEmpty() }
        assertEquals(listOf("deploy"), suggestions.map { it.name })
    }

    // ------------------------------------------------------------- mentions --

    private fun peerSummary(
        id: String,
        name: String? = "Peer chat",
        hasContent: Boolean = true,
    ): SessionSummary = SessionSummary(
        id = id,
        active = false,
        updatedAt = 200,
        hasConversationContent = hasContent,
        metadata = name?.let {
            SessionSummaryMetadata(path = "/work/peer", name = it)
        },
    )

    @Test
    fun `at-query merges session rows ahead of file hits and searches files once`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex"))
        harness.sessionStore.summaries.value = listOf(
            peerSummary("sess-peer-01"),
            // Current session and empty stubs are never mentionable.
            peerSummary(IX_SESSION, name = "this chat"),
            peerSummary("sess-husk", name = "Husk", hasContent = false),
        )
        harness.api.fileSearchResult = FileSearchResponse(
            success = true,
            files = listOf(
                FileSearchItem(fileName = "notes.md", filePath = "docs", fullPath = "docs/notes.md", fileType = "file"),
            ),
        )
        harness.viewModel.start()

        harness.viewModel.setComposerText("check @peer")
        val suggestions = harness.viewModel.mentionSuggestions.first { it.size == 2 }

        // Sessions first (web `[...sessionHits, ...fileHits]`), husk/current excluded.
        assertEquals("session:sess-peer-01", suggestions[0].key)
        assertEquals("@Peer chat", suggestions[0].label)
        assertEquals("@\"docs/notes.md\"", suggestions[1].key)
        assertEquals("@notes.md", suggestions[1].label)
        assertEquals(listOf(Triple(IX_SESSION, "peer", 50)), harness.api.fileSearchCalls.value)

        // Retyping the query refires the file RPC once per distinct query.
        harness.viewModel.setComposerText("check @Peer")
        harness.api.fileSearchCalls.first { it.size == 2 }
        assertEquals(
            listOf(Triple(IX_SESSION, "peer", 50), Triple(IX_SESSION, "Peer", 50)),
            harness.api.fileSearchCalls.value,
        )
        harness.viewModel.mentionSuggestions.first { rows -> rows.size == 2 && rows[0].label == "@Peer chat" }
    }

    @Test
    fun `file mentions fire for agy and other workspace flavors`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "agy"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.api.fileSearchResult = FileSearchResponse(
            success = true,
            files = listOf(FileSearchItem(fileName = "notes.md", filePath = "docs/notes.md", fullPath = "docs/notes.md", fileType = "file")),
        )
        harness.viewModel.start()

        harness.viewModel.setComposerText("@peer")
        val suggestions = harness.viewModel.mentionSuggestions.first { it.size == 2 }

        assertEquals(listOf("session:sess-peer-01", "@docs/notes.md"), suggestions.map { it.key })
        assertEquals(listOf(Triple(IX_SESSION, "peer", 50)), harness.api.fileSearchCalls.value)
    }

    @Test
    fun `file RPC failure degrades silently to session-only rows`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.api.fileSearchFailure = RuntimeException("hub says no")
        harness.viewModel.start()

        harness.viewModel.setComposerText("@peer")
        testScheduler.advanceUntilIdle()
        val suggestions = harness.viewModel.mentionSuggestions.first { it.isNotEmpty() }

        assertEquals(listOf("session:sess-peer-01"), suggestions.map { it.key })
        assertEquals(listOf(Triple(IX_SESSION, "peer", 50)), harness.api.fileSearchCalls.value)
    }

    @Test
    fun `selecting a mention replaces the word and closes the dropdown`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "claude"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.viewModel.start()

        harness.viewModel.setComposerText("check @peer")
        val row = harness.viewModel.mentionSuggestions.first { it.isNotEmpty() }.single()

        harness.viewModel.selectMentionSuggestion(row)

        val expected = "check " + row.insertText + " "
        harness.viewModel.composer.first { it.text == expected }
        harness.viewModel.mentionSuggestions.first { it.isEmpty() }
    }

    @Test
    fun `mid-word prefix never queries or fires the file RPC`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.viewModel.start()

        harness.viewModel.setComposerText("foo@peer")
        testScheduler.advanceUntilIdle()

        assertEquals(emptyList(), harness.viewModel.mentionSuggestions.value)
        assertEquals(emptyList(), harness.api.fileSearchCalls.value)
    }

    @Test
    fun `mention detection follows the caret instead of the text tail`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.viewModel.start()

        // Draft whose tail is plain text — tail-only detection would miss it.
        harness.viewModel.onComposerChange("a @peer b", 7, 7) // caret right after "@peer"
        val rows = harness.viewModel.mentionSuggestions.first { it.isNotEmpty() }
        assertEquals(listOf("session:sess-peer-01"), rows.map { it.key })

        // Caret moves inside the word keep the same query (no refire)…
        harness.viewModel.onComposerChange("a @peer b", 5, 5)
        // …stepping off it (the space before '@') closes the dropdown…
        harness.viewModel.onComposerChange("a @peer b", 2, 2)
        harness.viewModel.mentionSuggestions.first { it.isEmpty() }
        // …and a selected range suppresses detection entirely (web rule).
        harness.viewModel.onComposerChange("a @peer b", 3, 8)
        harness.viewModel.mentionSuggestions.first { it.isEmpty() }
        testScheduler.advanceUntilIdle()
        // One caret-anchored query only — caret moves inside the word do not refire.
        assertEquals(listOf(Triple(IX_SESSION, "peer", 50)), harness.api.fileSearchCalls.value)
    }

    @Test
    fun `selecting a mention mid-draft swaps that word and rests the caret after it`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "claude"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.viewModel.start()

        harness.viewModel.onComposerChange("a @peer b", 7, 7)
        val row = harness.viewModel.mentionSuggestions.first { it.isNotEmpty() }.single()

        harness.viewModel.selectMentionSuggestion(row)

        val expected = "a " + row.insertText + " b"
        val state = harness.viewModel.composer.first { it.text == expected }
        // Caret rests right after the inserted prose — before the pre-existing
        // space, not teleported to the draft tail.
        assertEquals(expected.length - 2, state.caretPosition)
        harness.viewModel.mentionSuggestions.first { it.isEmpty() }
    }

    @Test
    fun `query change drops the previous query's file rows before the new RPC settles`() = runTest {
        val harness = InteractionHarness(this, detail(flavor = "codex"))
        harness.sessionStore.summaries.value = listOf(peerSummary("sess-peer-01"))
        harness.api.fileSearchResult = FileSearchResponse(
            success = true,
            files = listOf(
                FileSearchItem(fileName = "notes.md", filePath = "docs", fullPath = "docs/notes.md", fileType = "file"),
            ),
        )
        harness.viewModel.start()

        harness.viewModel.setComposerText("@peer")
        harness.viewModel.mentionSuggestions.first { it.size == 2 }

        // Retype with the next file RPC held in flight: the previous query's
        // file row must vanish immediately (session-only interim state), and
        // the new file row only lands once the RPC settles.
        val gate = CompletableDeferred<Unit>()
        harness.api.fileSearchGate = gate
        harness.viewModel.setComposerText("@Peer")
        val interim = harness.viewModel.mentionSuggestions.first { rows ->
            rows.isNotEmpty() && rows.none { it.key == "@\"docs/notes.md\"" }
        }
        assertEquals(listOf("session:sess-peer-01"), interim.map { it.key })

        gate.complete(Unit)
        harness.viewModel.mentionSuggestions.first { rows -> rows.size == 2 && rows[1].key == "@\"docs/notes.md\"" }
        assertEquals(
            listOf(Triple(IX_SESSION, "peer", 50), Triple(IX_SESSION, "Peer", 50)),
            harness.api.fileSearchCalls.value,
        )
    }

    @Test
    fun `insertComposerText sets an empty composer and appends on a new line otherwise`() = runTest {
        val harness = InteractionHarness(this)

        harness.viewModel.insertComposerText("first note")
        harness.viewModel.composer.first { it.text == "first note" }

        harness.viewModel.insertComposerText("second note")
        harness.viewModel.composer.first { it.text == "first note\nsecond note" }
    }

    @Test
    fun `scheduleCooldownResume submits Hub scheduledAt message without clearing current draft`() = runTest {
        val harness = InteractionHarness(this)
        harness.viewModel.start()
        harness.viewModel.setComposerText("unfinished draft")
        harness.viewModel.composer.first { it.text == "unfinished draft" }

        val delayMs = 5 * 3_600_000L
        assertTrue(harness.viewModel.scheduleCooldownResume(delayMs, "继续"))
        val calls = harness.api.sendCalls.first { it.isNotEmpty() }

        val sent = calls.last().second
        assertEquals("继续", sent.text)
        assertEquals(1_000L + delayMs, sent.scheduledAt)
        assertEquals("queue", sent.deliveryMode)
        // User's unsent composer draft stays completely untouched
        assertEquals("unfinished draft", harness.viewModel.composer.value.text)
        harness.viewModel.stop()
    }
}

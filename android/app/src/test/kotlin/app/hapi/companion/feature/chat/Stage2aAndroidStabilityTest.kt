@file:OptIn(ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.chat

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import app.hapi.companion.di.DataStoreChatDrafts
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.PendingDraft
import app.hapi.companion.feature.chat.composer.SavedComposer
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.MessagesQuery
import app.hapi.data.sse.SseEngine
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.sse.SseTransport
import app.hapi.data.sse.TransportEvent
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.SessionDetailStore
import app.hapi.data.store.StoreSyncTargets
import app.hapi.protocol.window.WindowMessage
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FileSearchResponse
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
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.SyncEvent
import app.hapi.protocol.wire.UploadFileResponse
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private class Stage2aFakeSessionStore : SessionDetailStore {
    val summaries = MutableStateFlow<List<SessionSummary>>(emptyList())
    override val sessions: StateFlow<List<SessionSummary>> = summaries
    private val details = MutableStateFlow<Map<String, Session>>(emptyMap())
    var detailToLoad: Session? = null

    fun setDetail(session: Session) {
        details.value = details.value + (session.id to session)
    }

    override fun sessionDetail(sessionId: String): Flow<Session?> =
        details.map { it[sessionId] }.distinctUntilChanged()

    override suspend fun loadSessionDetail(sessionId: String): Session {
        val s = detailToLoad ?: error("no detail")
        details.value = details.value + (sessionId to s)
        return s
    }

    override fun currentDetail(sessionId: String): Session? = details.value[sessionId]
    override fun releaseDetail(sessionId: String) {
        details.value = details.value - sessionId
    }

    override fun updateDetailLocal(sessionId: String, transform: (Session) -> Session) {
        val cur = details.value[sessionId] ?: return
        details.value = details.value + (sessionId to transform(cur))
    }

    override suspend fun refresh() = Unit
    override fun scheduleRefresh() = Unit
    override suspend fun fullResync() = Unit
    override fun applySessionEvent(scope: SseSubscriptionKey, event: SyncEvent) = Unit
    override suspend fun setPinMode(sessionId: String, mode: String) = Unit
    override suspend fun archiveSession(sessionId: String) = Unit
    override suspend fun renameSession(sessionId: String, name: String) = Unit
    override suspend fun deleteSession(sessionId: String) = Unit
    override suspend fun reopenSession(sessionId: String): ReopenSessionResponse =
        ReopenSessionResponse(sessionId = sessionId, resumed = true)
}

private class Stage2aFakeMachineStore : MachineListStore {
    override val machines: StateFlow<List<Machine>> = MutableStateFlow(emptyList())
    override suspend fun refresh() = Unit
    override fun scheduleRefresh() = Unit
    override fun applyMachineEvent(event: SyncEvent.MachineUpdated) = Unit
}

private class Stage2aFakeApi : ChatSessionApi {
    override suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse =
        MessagesResponse(
            messages = emptyList(),
            page = MessagesPage(
                direction = "latest",
                limit = 50,
                epoch = 1,
                reset = false,
                nextBeforeAt = null,
                nextBeforeSeq = null,
                snapshotHeadAt = null,
                snapshotHeadSeq = null,
                hasMore = false,
            ),
        )

    override suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse =
        QueuedStateResponse(queuedLocalIds = emptyList(), invokedLocalMessages = emptyList())

    override suspend fun sendMessage(sessionId: String, message: SendMessageRequest): SendMessageResponse =
        SendMessageResponse(ok = true, sessionId = sessionId)

    override suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse =
        CancelMessageResponse(status = "cancelled", localId = messageId)

    override suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse =
        RetryIndeterminateMessageResponse(status = "retried", localId = messageId)

    override suspend fun steerMessage(sessionId: String, messageId: String): SteerQueuedMessageResponse =
        SteerQueuedMessageResponse(status = "steered", localId = messageId)

    override suspend fun abortSession(sessionId: String) = Unit
    override suspend fun clearConversation(sessionId: String): ResumeSessionResponse = ResumeSessionResponse(sessionId)
    override suspend fun implementCodexPlan(sessionId: String, planId: String) = Unit
    override suspend fun resumeSession(sessionId: String, permissionMode: String?): ResumeSessionResponse =
        ResumeSessionResponse(sessionId)

    override suspend fun approvePermission(sessionId: String, requestId: String, options: ApprovePermissionRequest) = Unit
    override suspend fun denyPermission(sessionId: String, requestId: String, decision: String?) = Unit
    override suspend fun setPermissionMode(sessionId: String, mode: String) = Unit
    override suspend fun setModel(sessionId: String, model: String?) = Unit
    override suspend fun setEffort(sessionId: String, effort: String?) = Unit
    override suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?) = Unit
    override suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse =
        CodexModelsResponse(success = false, error = "not scripted")

    override suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse =
        SlashCommandsResponse(success = false, error = "not scripted")

    override suspend fun searchSessionFiles(sessionId: String, query: String, limit: Int?): FileSearchResponse =
        FileSearchResponse(success = false, error = "not scripted")

    override suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
    ): UploadFileResponse = UploadFileResponse(success = true, path = "/uploads/$filename")

    override suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse =
        DeleteUploadResponse(success = true)
}

private class Stage2aIdleSseTransport : SseTransport {
    override fun open(url: String, lastEventId: String?): Flow<TransportEvent> = flow {
        awaitCancellation()
    }
}

private class CountingDrafts : ChatDrafts {
    private val paused = mutableMapOf<String, PendingDraft>()
    override fun hold(sessionId: String, draft: PendingDraft) { paused[sessionId] = draft }
    override fun resume(sessionId: String) = paused.remove(sessionId)
    val saveCalls = AtomicInteger(0)
    val saveStateCalls = AtomicInteger(0)
    private val map = mutableMapOf<String, String>()
    override suspend fun load(sessionId: String): String? = map[sessionId]
    override suspend fun save(sessionId: String, text: String) {
        saveCalls.incrementAndGet()
        map[sessionId] = text
    }

    override suspend fun saveState(sessionId: String, slot: String, value: String) {
        saveStateCalls.incrementAndGet()
        map["$sessionId:$slot"] = value
    }

    override suspend fun loadState(sessionId: String, slot: String): String? = map["$sessionId:$slot"]
    override suspend fun clear(sessionId: String) {
        map.remove(sessionId)
    }

    override suspend fun move(fromSessionId: String, toSessionId: String) = Unit
    override suspend fun appendSharedText(sessionId: String, requestId: String, currentText: String, text: String): String =
        "$currentText$text"
}

class Stage2aAndroidStabilityTest {

    @Test
    fun `F1 markEntered does not deadlock behind infinite thinking collector inside initJob`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val vmScope = CoroutineScope(SupervisorJob() + dispatcher)
        val tempDir = Files.createTempDirectory("stage2a-f1").toFile()
        try {
            val sessionStore = Stage2aFakeSessionStore()
            sessionStore.detailToLoad = Session(
                id = "sess-f1",
                namespace = "default",
                seq = 1,
                createdAt = 1000L,
                updatedAt = 2000L,
                active = true,
                activeAt = 2000L,
                metadataVersion = 1,
                agentStateVersion = 1,
                thinking = false,
                thinkingAt = 0L,
                contentRevision = 42L,
            )
            val machineStore = Stage2aFakeMachineStore()
            val lastSeenStore = LastSeenStore(vmScope, tempDir)
            val api = Stage2aFakeApi()
            val messageWindows = MessageWindowStores(api, vmScope)
            val sseEngine = SseEngine(
                baseUrl = "https://hub.test",
                transport = Stage2aIdleSseTransport(),
                tokenProvider = { "jwt" },
                scope = vmScope,
            )
            val targets = StoreSyncTargets(sessionStore, machineStore, vmScope, messageWindows)

            val vm = ChatViewModel(
                sessionId = "sess-f1",
                api = api,
                sessionStore = sessionStore,
                machineStore = machineStore,
                lastSeenStore = lastSeenStore,
                messageWindows = messageWindows,
                sseEngine = sseEngine,
                syncTargets = targets,
                scope = vmScope,
                pipelineDispatcher = dispatcher,
                pipelineIntervalMs = 0L,
                uiDispatcher = dispatcher,
            )
            vm.start()
            vm.markEntered()
            advanceTimeBy(500L)
            runCurrent()
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                kotlinx.coroutines.withTimeout(2_000L) {
                    lastSeenStore.state.first { it.lastSeen["sess-f1"] == 42L }
                }
            }

            assertEquals(
                42L,
                lastSeenStore.state.value.lastSeen["sess-f1"],
                "markEntered() must complete and record contentRevision without deadlocking on initJob",
            )
            vm.stop()
        } finally {
            vmScope.cancel()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `F2 idle-sent message stays rendered in main stream when server SSE echoes queued row before messages-consumed`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val vmScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val sessionStore = Stage2aFakeSessionStore()
            sessionStore.setDetail(
                Session(
                    id = "sess-f2",
                    namespace = "default",
                    seq = 1,
                    createdAt = 1000L,
                    updatedAt = 2000L,
                    active = true,
                    activeAt = 2000L,
                    metadataVersion = 1,
                    agentStateVersion = 1,
                    thinking = false,
                    thinkingAt = 0L,
                ),
            )
            val api = Stage2aFakeApi()
            val messageWindows = MessageWindowStores(api, vmScope)
            val cap = SessionCapabilityController(
                sessionId = "sess-f2",
                api = api,
                sessionStore = sessionStore,
                scope = vmScope,
                drafts = null,
                summaryFlow = sessionStore.sessions.map { it.firstOrNull() },
                emitEvent = {},
            )
            val composer = ChatComposerController(
                sessionId = "sess-f2",
                api = api,
                sessionStore = sessionStore,
                scope = vmScope,
                uiScope = vmScope,
                drafts = null,
                draftSaveDebounceMs = 50L,
                now = { 1000L },
            )
            composer.restoreComposerDraft()
            val queue = ChatQueueController(
                sessionId = "sess-f2",
                api = api,
                sessionStore = sessionStore,
                messageWindows = messageWindows,
                scope = vmScope,
                uiScope = vmScope,
                drafts = null,
                now = { 1000L },
                localIdGenerator = { "local-idle-1" },
                capability = cap,
                composer = composer,
                awaitWindowStore = { messageWindows.open("sess-f2") },
                isSessionThinking = { false },
                emitEvent = {},
            )

            composer.setComposerText("hello idle")
            queue.sendMessage(steer = false)
            runCurrent()

            val echoedRow = WindowMessage(
                wire = DecryptedMessage(
                    id = "srv-msg-1",
                    seq = 10,
                    localId = "local-idle-1",
                    content = buildJsonObject {
                        put("role", "user")
                        putJsonObject("content") {
                            put("type", "text")
                            put("text", "hello idle")
                        }
                    },
                    createdAt = 1000L,
                    invokedAt = OptionalField.Present(null),
                ),
                status = null,
            )
            assertFalse(echoedRow.isOptimistic)
            assertTrue(echoedRow.isQueuedForInvocation)
            assertTrue(
                queue.shouldRenderInMainStream(echoedRow),
                "Server-echoed row for an idle-sent localId must remain rendered in main stream until consumed",
            )
        } finally {
            vmScope.cancel()
        }
    }

    @Test
    fun `ChatComposerController merges double debounce into at most one draft save per window`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val vmScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val sessionStore = Stage2aFakeSessionStore()
            val api = Stage2aFakeApi()
            val drafts = CountingDrafts()
            val composer = ChatComposerController(
                sessionId = "sess-draft",
                api = api,
                sessionStore = sessionStore,
                scope = vmScope,
                uiScope = vmScope,
                drafts = drafts,
                draftSaveDebounceMs = 300L,
                now = { testScheduler.currentTime },
            )
            composer.restoreComposerDraft()
            runCurrent()

            composer.onComposerChange("a", 1, 1)
            composer.onComposerChange("ab", 2, 2)
            composer.onComposerChange("abc", 3, 3)

            advanceTimeBy(400L)
            runCurrent()
            assertEquals(1, drafts.saveCalls.get(), "Expected a single debounced drafts.save call, not double-debounced writes")
        } finally {
            vmScope.cancel()
        }
    }

    @Test
    fun `DataStoreChatDrafts clear removes auxiliary composer keys and liveDrafts`() = kotlinx.coroutines.runBlocking {
        val dir = Files.createTempDirectory("stage2a-ds").toFile()
        val tempFile = java.io.File(dir, "drafts.preferences_pb")
        val dsScope = CoroutineScope(SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
        try {
            val ds = app.hapi.companion.testPreferencesDataStore(dsScope, tempFile)
            val drafts = DataStoreChatDrafts(ds, hubKey = "https://hub.test")
            drafts.save("s-clear", "hello")
            drafts.saveState("s-clear", "composer", "{}")
            drafts.saveState("s-clear", "task-control", "{}")
            drafts.saveState("s-clear", "queue-control", "{}")
            drafts.live("s-clear").value = SavedComposer()

            drafts.clear("s-clear")

            assertNull(drafts.load("s-clear"))
            assertNull(drafts.loadState("s-clear", "composer"))
            assertNull(drafts.loadState("s-clear", "task-control"))
            assertNull(drafts.loadState("s-clear", "queue-control"))
            assertNull(drafts.live("s-clear").value)
        } finally {
            dsScope.cancel()
            dir.deleteRecursively()
        }
    }

    @Test
    fun `AppCacheInventory pruneExpired deletes stale files while keeping fresh ones`() {
        val root = Files.createTempDirectory("stage2a-cache").toFile()
        try {
            val updates = java.io.File(root, "updates").apply { mkdirs() }
            val staleApk = java.io.File(updates, "old.apk").apply {
                writeBytes(ByteArray(16))
                setLastModified(System.currentTimeMillis() - 8L * 24 * 60 * 60 * 1000)
            }
            val freshApk = java.io.File(updates, "fresh.apk").apply {
                writeBytes(ByteArray(16))
            }
            app.hapi.companion.feature.settings.AppCacheInventory.pruneExpired(root)
            assertFalse(staleApk.exists(), "stale file older than TTL must be pruned")
            assertTrue(freshApk.exists(), "fresh file within TTL must be retained")
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun `TaskWatchService exposes dedicated ACTION_RELEASE_OVERLAY distinct from ACTION_STOP`() {
        assertEquals(
            "app.hapi.companion.watch.RELEASE_OVERLAY",
            app.hapi.companion.feature.taskwatch.TaskWatchService.ACTION_RELEASE_OVERLAY,
        )
    }
}

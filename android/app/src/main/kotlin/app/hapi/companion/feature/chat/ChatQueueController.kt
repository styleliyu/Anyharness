package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.attachments.DraftAttachment
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.data.api.AgentControlApi
import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.HapiApi
import app.hapi.data.api.HarnessApi
import app.hapi.data.store.MessageWindowStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.SessionDetailStore
import app.hapi.protocol.catalog.SteeringSupport
import app.hapi.protocol.chat.NormalizedMessage
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.window.MessageStatus
import app.hapi.protocol.window.MessageWindowState
import app.hapi.protocol.window.WindowMessage
import app.hapi.protocol.window.asWindowMessage
import app.hapi.protocol.wire.AttachmentMetadata
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HarnessTaskControlRequest
import app.hapi.protocol.wire.QueueControl
import app.hapi.protocol.wire.QueueControlRequest
import app.hapi.protocol.wire.SavedTaskControl
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.arrayOrNull
import app.hapi.protocol.wire.objOrNull
import app.hapi.protocol.wire.stringOrNull
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.builtins.ListSerializer

/**
 * Pure state/business controller for outbound message delivery, queued rows,
 * steering, retry, scheduled cooldown auto-resume, and queue/task control.
 * Zero Compose UI dependencies.
 */
internal class ChatQueueController(
    private val sessionId: String,
    private val api: ChatSessionApi,
    private val sessionStore: SessionDetailStore,
    private val messageWindows: MessageWindowStores,
    private val scope: CoroutineScope,
    private val uiScope: CoroutineScope,
    private val drafts: ChatDrafts?,
    private val now: () -> Long,
    private val localIdGenerator: () -> String,
    private val capability: SessionCapabilityController,
    private val composer: ChatComposerController,
    private val awaitWindowStore: suspend () -> MessageWindowStore,
    private val isSessionThinking: () -> Boolean,
    private val emitEvent: (ChatEvent) -> Unit,
) {
    val sendInFlight = MutableStateFlow(false)
    val queuedOpPending = MutableStateFlow(false)
    val queueBusy = MutableStateFlow(false)
    val queueControl: StateFlow<QueueControl?> = sessionStore.sessionDetail(sessionId)
        .map { it?.queueControl }
        .stateIn(scope, SharingStarted.Eagerly, null)

    var pendingQueueRequest: QueueControlRequest? = null

    fun controlQueue(action: String) {
        val taskId = capability.currentDetail()?.metadata?.harnessTask?.taskId
        if (taskId != null && api is HarnessApi && capability.currentDetail()?.metadata?.harnessTask?.role != "worker") {
            controlTaskQueue(taskId, action, api)
            return
        }
        val endpoint = api as? AgentControlApi ?: return
        if (queueBusy.value) return
        val state = capability.currentDetail()?.queueControl ?: return
        val request = pendingQueueRequest ?: QueueControlRequest(
            if (!state.settled) state.action ?: action else action,
            if (!state.settled) state.operationId ?: UUID.randomUUID().toString() else UUID.randomUUID().toString(),
            state.revision,
            state.runtimeId,
            state.turnId,
        )
        queueBusy.value = true
        scope.launch {
            try {
                pendingQueueRequest = request
                drafts?.saveState(sessionId, "queue-control", HapiJson.encodeToString(QueueControlRequest.serializer(), request))
                val result = endpoint.controlQueue(sessionId, request).queueControl
                sessionStore.updateDetailLocal(sessionId) { detail ->
                    if (result.revision >= (detail.queueControl?.revision ?: -1)) detail.copy(queueControl = result) else detail
                }
                if (result.settled) {
                    pendingQueueRequest = null
                    drafts?.saveState(sessionId, "queue-control", "")
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (error is ApiError && error.status == 409) {
                    pendingQueueRequest = null
                    drafts?.saveState(sessionId, "queue-control", "")
                    try {
                        sessionStore.loadSessionDetail(sessionId)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        // The original conflict still needs to be shown.
                    }
                }
                emitEvent(ChatEvent.Notice(ChatNotice.AbortFailed(error.message)))
            } finally {
                queueBusy.value = false
            }
        }
    }

    private fun controlTaskQueue(taskId: String, action: String, endpoint: HarnessApi) {
        if (queueBusy.value || !composer.draftReady.isCompleted) return
        val displayedTurnId = capability.currentDetail()?.queueControl?.turnId
        queueBusy.value = true
        scope.launch {
            try {
                val read = endpoint.getHarnessTaskControl(taskId)
                capability.taskControlState.value = read.control
                if (action == "query") {
                    if (read.control.phase == "synced") {
                        capability.pendingTaskControl = null
                        drafts?.saveState(sessionId, "task-control", "")
                    }
                    sessionStore.loadSessionDetail(sessionId)
                    return@launch
                }
                val main = read.mainMember ?: error("任务运行绑定尚未确认")
                val native = capability.currentDetail()?.queueControl ?: error("任务队列尚未就绪")
                check(main.runtimeId == native.runtimeId && main.sessionId == sessionId) { "运行绑定已变化，请重新打开任务" }
                val saved = if (action == "stop-new") null else capability.pendingTaskControl
                check(saved == null || saved.taskId == taskId) { "原控制操作属于另一任务，请重新打开原任务核对" }
                val request = saved?.request ?: if (read.control.phase != "synced" && action != "stop-new") {
                    read.request ?: error("原任务控制结果待确认，暂不创建新的停止或恢复操作")
                } else {
                    HarnessTaskControlRequest(
                        UUID.randomUUID().toString(),
                        if (action == "stop-new") "stop" else action,
                        read.control.revision,
                        main.runtimeId ?: error("任务运行端尚未就绪"),
                        read.control.executionId,
                        main.bindingRevision,
                        displayedTurnId,
                    )
                }
                val nextSaved = SavedTaskControl(taskId, request)
                capability.pendingTaskControl = nextSaved
                drafts?.saveState(sessionId, "task-control", HapiJson.encodeToString(SavedTaskControl.serializer(), nextSaved))
                val result = endpoint.controlHarnessTask(taskId, request)
                val observed = endpoint.getHarnessTaskControl(taskId).control
                capability.taskControlState.value = observed
                if (result.operation.state == "succeeded" || (observed.phase == "synced" && observed.operationId == request.operationId)) {
                    capability.pendingTaskControl = null
                    drafts?.saveState(sessionId, "task-control", "")
                } else {
                    emitEvent(ChatEvent.Notice(ChatNotice.AbortFailed("任务控制结果待确认，草稿已保留。可再次点击查询原操作。")))
                }
                sessionStore.loadSessionDetail(sessionId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (error is ApiError && error.status in listOf(400, 404, 409, 422)) {
                    capability.pendingTaskControl = null
                    drafts?.saveState(sessionId, "task-control", "")
                    try {
                        capability.taskControlState.value = endpoint.getHarnessTaskControl(taskId).control
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        // Preserve the rejected request's current state.
                    }
                }
                emitEvent(ChatEvent.Notice(ChatNotice.AbortFailed(error.message)))
            } finally {
                queueBusy.value = false
            }
        }
    }

    fun sendMessage(steer: Boolean = false) {
        sendMessageChecked(steer, false)
    }

    fun scheduleCooldownResume(delayMs: Long, prompt: String = "继续"): Boolean {
        if (delayMs < 60_000L) return false
        if (capability.configOpPending.value || capability.configurationBlocked(capability.currentDetail())) return false
        val cleanPrompt = prompt.trim().ifEmpty { "继续" }
        val targetAt = now() + delayMs
        scope.launch {
            performSend(
                text = cleanPrompt,
                localId = localIdGenerator(),
                createdAt = now(),
                deliveryMode = "queue",
                attachments = null,
                scheduledAt = targetAt,
                isRetry = false,
            )
        }
        return true
    }

    private fun sendMessageChecked(steer: Boolean, referencesChecked: Boolean) {
        if (capability.configOpPending.value || capability.configurationBlocked(capability.currentDetail())) return
        if (queueBusy.value || capability.currentDetail()?.queueControl?.settled == false) return
        if (sendInFlight.value || composer.importingShare.value) return
        if (composer.attachments.hasUnsettled()) {
            emitEvent(ChatEvent.Notice(ChatNotice.AttachmentsUploading))
            return
        }
        val input = composer.savedInput()
        val references = input.attachments.filter { it.computerReference }
        val concreteApi = api as? HapiApi
        if (!referencesChecked && references.isNotEmpty() && concreteApi != null) {
            verifyComputerReferencesAndSend(input, references, concreteApi, steer)
            return
        }

        val text = (listOf(composer.composerDraft.value.text.trim()) +
            composer.quotes.value.map { quote -> quote.text.lines().joinToString("\n") { "> $it" } })
            .filter { it.isNotBlank() }
            .joinToString("\n\n")
        val scheduledAt = ScheduleSend.resolvePendingSchedule(composer.pendingSchedule.value, now())
        if (scheduledAt != null && composer.attachments.items.value.isNotEmpty()) {
            emitEvent(ChatEvent.Notice(ChatNotice.ScheduleAttachmentConflict))
            return
        }
        val attachmentMetadata = composer.attachments.consume()
        if (text.isEmpty() && attachmentMetadata == null) return
        val deliveryMode = if (steer && scheduledAt == null) "steer" else "queue"

        composer.replaceComposerTextRaw("")
        composer.quotes.value = emptyList()
        composer.shareDraft()
        composer.setPendingSchedule(null)
        composer.cancelDraftJob()
        sendInFlight.value = true
        scope.launch {
            try {
                runCatching { composer.persistComposerDraft() }
                if (attachmentMetadata == null && scheduledAt == null &&
                    (text == "/clear" || text == "/new") &&
                    sessionStore.sessionDetail(sessionId).first()?.metadata?.capabilities?.concurrentClients == true
                ) {
                    try {
                        val result = api.clearConversation(sessionId)
                        emitEvent(ChatEvent.SessionSuperseded(result.sessionId))
                    } catch (cancellation: CancellationException) {
                        throw cancellation
                    } catch (error: Exception) {
                        composer.replaceComposerTextRaw(text)
                        emitEvent(ChatEvent.Notice(ChatNotice.ReopenFailed(error.message)))
                    }
                    return@launch
                }
                performSend(
                    text = text,
                    localId = localIdGenerator(),
                    createdAt = now(),
                    deliveryMode = deliveryMode,
                    attachments = attachmentMetadata,
                    scheduledAt = scheduledAt,
                    isRetry = false,
                )
            } finally {
                sendInFlight.value = false
            }
        }
    }

    private fun verifyComputerReferencesAndSend(
        input: app.hapi.companion.feature.chat.composer.SavedInput,
        references: List<DraftAttachment>,
        concreteApi: HapiApi,
        steer: Boolean,
    ) {
        sendInFlight.value = true
        uiScope.launch {
            var valid = false
            try {
                val base = capability.currentDetail()?.metadata?.path.orEmpty().replace('\\', '/').trimEnd('/')
                for (reference in references) {
                    val path = reference.metadata.path.replace('\\', '/')
                    check(path.startsWith("$base/")) {
                        "Computer attachment is outside the task directory: ${reference.metadata.filename}"
                    }
                    val relative = path.removePrefix("$base/")
                    val directory = concreteApi.listSessionDirectory(sessionId, relative.substringBeforeLast('/', ""))
                    check(directory.success && directory.entries.orEmpty().any {
                        it.type == "file" && it.name == relative.substringAfterLast('/')
                    }) {
                        "Computer attachment is unavailable: ${reference.metadata.filename}"
                    }
                }
                valid = composer.savedInput() == input
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                emitEvent(ChatEvent.Notice(ChatNotice.AbortFailed(failure.message)))
            } finally {
                sendInFlight.value = false
            }
            if (valid) sendMessageChecked(steer, true)
        }
    }

    fun retryFailedMessage(localId: String) {
        if (sendInFlight.value) return
        scope.launch {
            val store = awaitWindowStore()
            val row = store.state.value.messages
                .firstOrNull { it.localId == localId && it.status == MessageStatus.Failed }
                ?: return@launch
            val payload = sendPayloadOf(row) ?: return@launch
            performSend(
                text = payload.text,
                localId = localId,
                createdAt = row.createdAt,
                deliveryMode = "queue",
                attachments = payload.attachments,
                scheduledAt = row.wire.scheduledAt,
                isRetry = true,
            )
        }
    }

    private class SendPayload(val text: String, val attachments: List<AttachmentMetadata>?)

    private fun sendPayloadOf(row: WindowMessage): SendPayload? {
        val inner = row.wire.content.objOrNull?.get("content").objOrNull ?: return null
        val text = inner["text"].stringOrNull ?: return null
        val attachments = inner["attachments"].arrayOrNull?.let { array ->
            runCatching {
                HapiJson.decodeFromJsonElement(ListSerializer(AttachmentMetadata.serializer()), array)
            }.getOrNull()
        }?.takeIf { it.isNotEmpty() }
        return SendPayload(text, attachments)
    }

    private suspend fun performSend(
        text: String,
        localId: String,
        createdAt: Long,
        deliveryMode: String,
        attachments: List<AttachmentMetadata>? = null,
        scheduledAt: Long? = null,
        isRetry: Boolean,
    ) {
        check(scheduledAt == null || attachments.isNullOrEmpty()) {
            "scheduled sends cannot carry attachments"
        }
        sendInFlight.value = true
        try {
            val store = awaitWindowStore()
            if (isRetry) {
                store.updateStatus(localId, MessageStatus.Sending)
            } else {
                store.appendOptimistic(
                    localId = localId,
                    text = text,
                    attachments = attachments,
                    scheduledAt = scheduledAt,
                    deliveryMode = deliveryMode,
                    createdAt = createdAt,
                )
            }
            val request = SendMessageRequest(
                text = text,
                localId = localId,
                attachments = attachments,
                scheduledAt = scheduledAt,
                deliveryMode = deliveryMode,
            )
            try {
                api.sendMessage(sessionId, request)
                composer.finishQueuedEditAfterSend()
                store.updateStatus(localId, successStatus())
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                when {
                    error is ApiError && error.code == "control_unsettled" -> {
                        store.removeMessage(localId)
                        composer.restoreUnsettledInput(text, attachments)
                        emitEvent(ChatEvent.Notice(ChatNotice.AbortFailed("Queue control is not yet confirmed; input retained.")))
                    }
                    error.isSessionInactive() -> resumeAndRetry(store, request, localId)
                    else -> store.updateStatus(localId, MessageStatus.Failed)
                }
            }
        } finally {
            sendInFlight.value = false
        }
    }

    private fun successStatus(): MessageStatus =
        if (isSessionThinking()) MessageStatus.Queued else MessageStatus.Sent

    private suspend fun resumeAndRetry(
        store: MessageWindowStore,
        request: SendMessageRequest,
        localId: String,
    ) {
        val targetSessionId = try {
            api.resumeSession(sessionId, capability.currentDetail()?.permissionMode).sessionId
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            store.updateStatus(localId, MessageStatus.Failed)
            emitEvent(ChatEvent.Notice(ChatNotice.ResumeFailed))
            return
        }

        val optimisticRow = store.state.value.messages.firstOrNull { it.localId == localId }
        var targetStore = store
        if (targetSessionId != sessionId) {
            messageWindows.seed(sessionId, targetSessionId)
            targetStore = messageWindows.open(targetSessionId)
            if (optimisticRow != null) {
                targetStore.appendOptimistic(optimisticRow)
                store.removeMessage(localId)
            }
            drafts?.let { runCatching { it.move(sessionId, targetSessionId) } }
        }

        sessionStore.updateDetailLocal(sessionId) { it.copy(active = true) }
        sessionStore.scheduleRefresh()

        try {
            api.sendMessage(targetSessionId, request)
            targetStore.updateStatus(localId, successStatus())
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            targetStore.updateStatus(localId, MessageStatus.Failed)
        }
        if (targetSessionId != sessionId) {
            emitEvent(ChatEvent.SessionSuperseded(targetSessionId))
        }
    }

    fun cancelQueuedMessage(messageId: String) {
        scope.launch { cancelQueuedInternal(messageId) }
    }

    private suspend fun cancelQueuedInternal(messageId: String): String? {
        val store = awaitWindowStore()
        val row = store.state.value.messages.firstOrNull { it.id == messageId } ?: return null
        if (!canActOnQueuedRow(row)) return null
        if (!queuedOpPending.compareAndSet(expect = false, update = true)) return null
        val localId = row.localId ?: row.id
        store.removeMessage(localId)
        return try {
            val response = api.cancelMessage(sessionId, messageId)
            val invokedMessage = response.message
            if (response.status == "invoked" && invokedMessage != null) {
                store.appendOptimistic(invokedMessage.asWindowMessage(MessageStatus.Sent))
            } else if (response.status == "busy") {
                store.appendOptimistic(row.copy(status = MessageStatus.Indeterminate))
                runCatching { store.reconcileQueuedState() }
            }
            response.status
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            store.appendOptimistic(row)
            emitEvent(ChatEvent.Notice(ChatNotice.CancelQueuedFailed(error.message)))
            null
        } finally {
            queuedOpPending.value = false
        }
    }

    fun retryIndeterminateMessage(messageId: String) {
        if (!queuedOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                val response = api.retryIndeterminateMessage(sessionId, messageId)
                val message = response.message
                if (response.status == "invoked" && message != null) {
                    val localId = message.localId
                    val invokedAt = message.invokedAtOrNull
                    if (localId != null && invokedAt != null) {
                        awaitWindowStore().markConsumed(listOf(localId), invokedAt)
                    }
                }
                when (response.status) {
                    "retried", "already-queued" -> response.localId?.let { awaitWindowStore().markRequeued(listOf(it)) }
                    "not-found" -> {
                        awaitWindowStore().removeMessage(messageId)
                        emitEvent(ChatEvent.Notice(ChatNotice.CancelQueuedFailed("Message is no longer available")))
                    }
                    "retry-unavailable" -> {
                        emitEvent(ChatEvent.Notice(ChatNotice.CancelQueuedFailed("Delivery is still being resolved")))
                    }
                }
            } catch (error: Exception) {
                emitEvent(ChatEvent.Notice(ChatNotice.CancelQueuedFailed(error.message)))
            } finally {
                queuedOpPending.value = false
            }
        }
    }

    fun editQueuedMessage(messageId: String) {
        val revisionAtEdit = composer.pendingScheduleRevision.get()
        scope.launch {
            val store = awaitWindowStore()
            val row = store.state.value.messages.firstOrNull { it.id == messageId } ?: return@launch
            val preview = queuedPreview(row)
            val editText = preview.text.ifEmpty { preview.attachmentNames.joinToString(", ") }
            val restoredSchedule = ScheduleSend.computeEditPendingSchedule(row.wire.scheduledAt, now())
            val composerAtEdit = composer.composerDraft.value.text
            when (cancelQueuedInternal(messageId)) {
                "cancelled" -> {
                    val editAttachments = sendPayloadOf(row)?.attachments.orEmpty().map { DraftAttachment(it, false) }
                    val appliedInline = composer.beginQueuedEdit(composerAtEdit, editText, editAttachments)
                    if (!appliedInline) {
                        emitEvent(ChatEvent.Notice(ChatNotice.QueuedEditKeptDraft))
                    }
                    composer.scheduleMutex.withLock {
                        if (composer.pendingScheduleRevision.get() != revisionAtEdit) return@withLock
                        if (restoredSchedule != null && composer.attachments.items.value.isNotEmpty()) {
                            emitEvent(ChatEvent.Notice(ChatNotice.QueuedEditScheduleDropped))
                        } else {
                            composer.applyPendingScheduleLocked(restoredSchedule)
                        }
                    }
                }
                "invoked" -> emitEvent(ChatEvent.Notice(ChatNotice.QueuedAlreadyDelivered))
                else -> Unit
            }
        }
    }

    fun steerQueuedMessage(messageId: String) {
        scope.launch {
            val store = awaitWindowStore()
            val row = store.state.value.messages.firstOrNull { it.id == messageId } ?: return@launch
            if (!canActOnQueuedRow(row) || row.wire.scheduledAt != null) return@launch
            if (!queuedOpPending.compareAndSet(expect = false, update = true)) return@launch
            try {
                val response = api.steerMessage(sessionId, messageId)
                when (response.status) {
                    "failed" -> emitEvent(ChatEvent.Notice(ChatNotice.SteerFailed(response.error)))
                    "invoked" -> {
                        val message = response.message
                        val invokedLocalId = message?.localId
                        val invokedAt = message?.invokedAtOrNull
                        if (invokedLocalId != null && invokedAt != null) {
                            store.markConsumed(listOf(invokedLocalId), invokedAt)
                        }
                    }
                    else -> Unit
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                emitEvent(ChatEvent.Notice(ChatNotice.SteerFailed(error.message)))
            } finally {
                queuedOpPending.value = false
            }
        }
    }

    private fun canActOnQueuedRow(row: WindowMessage): Boolean {
        val hasServerEcho = row.localId == null || row.id != row.localId
        return hasServerEcho && !queuedOpPending.value
    }

    private class QueuedPreview(val text: String, val attachmentNames: List<String>)

    private fun queuedPreview(row: WindowMessage): QueuedPreview {
        val normalized = normalizeDecryptedMessage(row.wire) as? NormalizedMessage.User
            ?: return QueuedPreview("", emptyList())
        return QueuedPreview(
            text = normalized.text.trim(),
            attachmentNames = normalized.attachments?.map { it.filename } ?: emptyList(),
        )
    }

    fun buildQueuedRows(
        window: MessageWindowState,
        opPending: Boolean,
        thinking: Boolean,
    ): List<QueuedRowUi> {
        val queued = window.messages.filter { it.isQueuedForInvocation }
        val sorted = queued.sortedWith(
            compareBy<WindowMessage> { it.wire.scheduledAt != null }
                .thenBy { it.wire.scheduledAt ?: it.createdAt },
        )
        return sorted.map { row ->
            val preview = queuedPreview(row)
            val hasServerEcho = row.localId == null || row.id != row.localId
            val canAct = hasServerEcho && !opPending
            QueuedRowUi(
                id = row.id,
                localId = row.localId,
                text = preview.text,
                attachmentNames = preview.attachmentNames,
                scheduledAt = row.wire.scheduledAt,
                canAct = canAct,
                canSteer = SteeringSupport.isSupported(capability.currentDetail()?.metadata) &&
                    canAct &&
                    thinking &&
                    row.wire.scheduledAt == null &&
                    row.status != MessageStatus.Indeterminate,
                indeterminate = row.status == MessageStatus.Indeterminate,
            )
        }
    }

    private companion object {
        fun Exception.isSessionInactive(): Boolean =
            this is ApiError && status == 409 && code == "session_inactive"
    }
}

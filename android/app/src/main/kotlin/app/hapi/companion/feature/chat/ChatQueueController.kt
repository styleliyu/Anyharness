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
import kotlinx.coroutines.flow.asStateFlow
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
    private val _bridgeMismatch = MutableStateFlow<BridgeMismatchState?>(null)
    val bridgeMismatch: StateFlow<BridgeMismatchState?> = _bridgeMismatch.asStateFlow()
    private val _agyBridgeOffline = MutableStateFlow<AgyBridgeOfflineState?>(null)
    val agyBridgeOffline: StateFlow<AgyBridgeOfflineState?> = _agyBridgeOffline.asStateFlow()

    fun dismissBridgeMismatch() {
        _bridgeMismatch.value = null
    }

    fun reportBridgeMismatch(mismatch: BridgeMismatchState) {
        _bridgeMismatch.value = mismatch
    }

    fun dismissAgyBridgeOffline() {
        _agyBridgeOffline.value = null
    }

    fun relaunchAgyBridge(forceHungTray: Boolean = false) {
        val current = _agyBridgeOffline.value ?: return
        if (current.relaunching) return
        val machineId = current.machineId?.takeIf { it.isNotBlank() }
            ?: capability.currentDetail()?.metadata?.machineId?.takeIf { it.isNotBlank() }
        if (machineId == null) {
            _agyBridgeOffline.value = current.copy(
                statusHint = "缺少目标电脑标识，请在电脑端以直连模式手动重启 Antigravity。",
            )
            return
        }
        _agyBridgeOffline.value = current.copy(
            relaunching = true,
            requiresForceConfirm = false,
            statusHint = if (forceHungTray) "正在强制清理托盘残留并重挂 ${current.port} 调试端口…" else "正在优雅重启电脑端 Antigravity 并重挂 ${current.port} 调试端口…",
        )
        scope.launch {
            try {
                val res = api.relaunchAgyBridge(
                    machineId = machineId,
                    confirmed = true,
                    forceHungTray = forceHungTray,
                    port = current.port,
                )
                when {
                    res.ok && res.ready -> {
                        _agyBridgeOffline.value = null
                        sessionStore.scheduleRefresh()
                        emitEvent(
                            ChatEvent.Notice(
                                ChatNotice.AgyBridgeRelaunched(
                                    res.message?.takeIf { it.isNotBlank() }
                                        ?: "Antigravity ${res.port ?: current.port} 调试端口已就绪，草稿已保留可直接发送",
                                ),
                            ),
                        )
                    }
                    res.requiresForceConfirm -> {
                        _agyBridgeOffline.value = current.copy(
                            relaunching = false,
                            requiresForceConfirm = true,
                            statusHint = res.error ?: res.message ?: "优雅退出超时，检测到托盘驻留进程，需二次确认强制清理。",
                        )
                    }
                    else -> {
                        val err = res.error ?: res.message ?: "远程重挂失败，请在电脑端手动重启 Antigravity。"
                        _agyBridgeOffline.value = current.copy(
                            relaunching = false,
                            requiresForceConfirm = false,
                            statusHint = err,
                        )
                        emitEvent(ChatEvent.Notice(ChatNotice.AgyBridgeRelaunchFailed(err)))
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                val err = error.message ?: "远程重挂请求失败"
                _agyBridgeOffline.value = current.copy(
                    relaunching = false,
                    requiresForceConfirm = false,
                    statusHint = err,
                )
                emitEvent(ChatEvent.Notice(ChatNotice.AgyBridgeRelaunchFailed(err)))
            }
        }
    }

    var pendingQueueRequest: QueueControlRequest? = null

    fun controlQueue(action: String) {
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

    fun sendMessage(steer: Boolean = false) {
        sendMessageChecked(steer, false)
    }

    fun scheduleCooldownResume(delayMs: Long, prompt: String = "继续"): Boolean {
        if (delayMs < 60_000L) return false
        if (capability.configOpPending.value || capability.configurationBlocked(capability.currentDetail())) return false
        if (!sendInFlight.compareAndSet(expect = false, update = true)) return false
        val cleanPrompt = prompt.trim().ifEmpty { "继续" }
        val targetAt = now() + delayMs
        scope.launch {
            try {
                performSend(
                    text = cleanPrompt,
                    localId = localIdGenerator(),
                    createdAt = now(),
                    deliveryMode = "queue",
                    attachments = null,
                    scheduledAt = targetAt,
                    isRetry = false,
                )
            } finally {
                sendInFlight.value = false
            }
        }
        return true
    }

    private fun sendMessageChecked(steer: Boolean, referencesChecked: Boolean) {
        if (capability.configOpPending.value || capability.configurationBlocked(capability.currentDetail())) return
        if (queueBusy.value || capability.currentDetail()?.queueControl?.settled == false) return
        if (sendInFlight.value || composer.importingShare.value || composer.pendingPrompts.value.isNotEmpty()) return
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
        val scheduleRevision = composer.pendingScheduleRevision.get()
        val scheduledAt = ScheduleSend.resolvePendingSchedule(composer.pendingSchedule.value, now())
        if (scheduledAt != null && composer.attachments.items.value.isNotEmpty()) {
            emitEvent(ChatEvent.Notice(ChatNotice.ScheduleAttachmentConflict))
            return
        }
        if (!sendInFlight.compareAndSet(expect = false, update = true)) return
        val attachmentMetadata = composer.attachments.consume()
        if (text.isEmpty() && attachmentMetadata == null) {
            sendInFlight.value = false
            return
        }
        val deliveryMode = if (steer && scheduledAt == null) "steer" else "queue"

        composer.replaceComposerTextRaw("")
        composer.quotes.value = emptyList()
        composer.shareDraft()
        scope.launch {
            try {
                try {
                    composer.persistComposerDraft()
                    composer.scheduleMutex.withLock {
                        if (composer.pendingScheduleRevision.get() == scheduleRevision) {
                            composer.applyPendingScheduleLocked(null)
                        }
                    }
                } catch (cancelled: CancellationException) {
                    composer.restoreBeforeDispatch(input)
                    throw cancelled
                }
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
        if (!sendInFlight.compareAndSet(expect = false, update = true)) return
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
        if (!sendInFlight.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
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
            } finally {
                sendInFlight.value = false
            }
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

    /**
     * Bounded TTL registry of localIds sent while idle so both the optimistic row and the
     * subsequent server-echoed queued row stay rendered in the main transcript until consumed (F2).
     */
    private val idleOptimisticLocalIds = LinkedHashMap<String, Long>()

    private fun recordIdleOptimistic(localId: String) {
        val currentMs = now()
        synchronized(idleOptimisticLocalIds) {
            val iter = idleOptimisticLocalIds.entries.iterator()
            while (iter.hasNext()) {
                val entry = iter.next()
                if (currentMs - entry.value > IDLE_OPTIMISTIC_TTL_MS) iter.remove()
            }
            idleOptimisticLocalIds[localId] = currentMs
            while (idleOptimisticLocalIds.size > MAX_IDLE_OPTIMISTIC_IDS) {
                val oldestKey = idleOptimisticLocalIds.keys.firstOrNull() ?: break
                idleOptimisticLocalIds.remove(oldestKey)
            }
        }
    }

    private fun removeIdleOptimistic(localId: String) {
        synchronized(idleOptimisticLocalIds) {
            idleOptimisticLocalIds.remove(localId)
        }
    }

    fun isSendInFlight(): Boolean = sendInFlight.value

    fun shouldRenderInMainStream(row: WindowMessage): Boolean {
        if (row.wire.scheduledAt != null) return false
        val localId = row.localId ?: return false
        if (row.status == MessageStatus.Failed) return false
        if (row.status != null && row.status != MessageStatus.Sending && row.status != MessageStatus.Sent) {
            return false
        }
        val currentMs = now()
        return synchronized(idleOptimisticLocalIds) {
            val recordedAt = idleOptimisticLocalIds[localId] ?: return@synchronized false
            if (currentMs - recordedAt > IDLE_OPTIMISTIC_TTL_MS) {
                idleOptimisticLocalIds.remove(localId)
                false
            } else {
                true
            }
        }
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
        // Snapshot thinking state BEFORE POST so SSE turn-start never causes a Sent -> Queued regression (B05/B06).
        val wasThinkingBeforeSend = isSessionThinking()
        if (!wasThinkingBeforeSend && scheduledAt == null) {
            recordIdleOptimistic(localId)
        } else {
            removeIdleOptimistic(localId)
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
            val wasActive = capability.currentDetail()?.active == true
            try {
                val response = api.sendMessage(sessionId, request)
                _bridgeMismatch.value = null
                _agyBridgeOffline.value = null
                composer.finishQueuedEditAfterSend()
                val resolvedSessionId = response.sessionId?.takeIf { it.isNotBlank() } ?: sessionId
                val postStatus = successStatus(wasThinkingBeforeSend)
                if (resolvedSessionId != sessionId) {
                    val optimisticRow = store.state.value.messages.firstOrNull { it.localId == localId }
                    messageWindows.seed(sessionId, resolvedSessionId)
                    val targetStore = messageWindows.open(resolvedSessionId)
                    if (optimisticRow != null) {
                        targetStore.appendOptimistic(optimisticRow)
                        store.removeMessage(localId)
                    }
                    drafts?.let { runCatching { it.move(sessionId, resolvedSessionId) } }
                    targetStore.updateStatus(localId, postStatus)
                    sessionStore.updateDetailLocal(sessionId) { it.copy(active = true) }
                    sessionStore.scheduleRefresh()
                    emitEvent(ChatEvent.SessionSuperseded(resolvedSessionId))
                } else {
                    store.updateStatus(localId, postStatus)
                    if (!wasActive) {
                        sessionStore.updateDetailLocal(sessionId) { it.copy(active = true) }
                        sessionStore.scheduleRefresh()
                    }
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                val agyOffline = error.parseAgyBridgeOffline(capability.currentDetail()?.metadata?.machineId)
                val mismatch = error.parseBridgeMismatch()
                when {
                    agyOffline != null -> {
                        removeIdleOptimistic(localId)
                        store.removeMessage(localId)
                        composer.restoreUnsettledInput(text, attachments)
                        _agyBridgeOffline.value = agyOffline
                    }
                    mismatch != null -> {
                        removeIdleOptimistic(localId)
                        store.removeMessage(localId)
                        composer.restoreUnsettledInput(text, attachments)
                        _bridgeMismatch.value = mismatch
                        emitEvent(ChatEvent.Notice(ChatNotice.BridgeUiMismatch(mismatch.message)))
                    }
                    error is ApiError && error.code == "control_unsettled" -> {
                        removeIdleOptimistic(localId)
                        store.removeMessage(localId)
                        composer.restoreUnsettledInput(text, attachments)
                        emitEvent(ChatEvent.Notice(ChatNotice.AbortFailed("Queue control is not yet confirmed; input retained.")))
                    }
                    error.isSessionInactive() -> resumeAndRetry(store, request, localId)
                    else -> {
                        removeIdleOptimistic(localId)
                        store.updateStatus(localId, MessageStatus.Failed)
                        emitEvent(ChatEvent.Notice(ChatNotice.SendFailed(error.userReadableSendError())))
                    }
                }
            }
        } finally {
            sendInFlight.value = false
        }
    }

    private fun successStatus(wasThinkingBeforeSend: Boolean): MessageStatus =
        if (wasThinkingBeforeSend) MessageStatus.Queued else MessageStatus.Sent

    private suspend fun resumeAndRetry(
        store: MessageWindowStore,
        request: SendMessageRequest,
        localId: String,
    ) {
        val targetSessionId = try {
            api.resumeSession(sessionId, capability.currentDetail()?.permissionMode).sessionId
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            store.updateStatus(localId, MessageStatus.Failed)
            emitEvent(ChatEvent.Notice(ChatNotice.ResumeFailed(error.userReadableSendError())))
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
            targetStore.updateStatus(localId, successStatus(wasThinkingBeforeSend = false))
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            removeIdleOptimistic(localId)
            targetStore.updateStatus(localId, MessageStatus.Failed)
            emitEvent(ChatEvent.Notice(ChatNotice.SendFailed(error.userReadableSendError())))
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
            } catch (cancellation: CancellationException) {
                throw cancellation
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
        val queued = window.messages.filter { it.isQueuedForInvocation && !shouldRenderInMainStream(it) }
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

    internal companion object {
        fun Exception.isSessionInactive(): Boolean =
            this is ApiError && status == 409 && code == "session_inactive"

        fun Exception.userReadableSendError(): String? {
            if (this is ApiError) {
                val msg = message?.trim().orEmpty()
                val codeSuffix = code?.trim()?.takeIf { it.isNotEmpty() && !msg.contains(it, ignoreCase = true) }
                return when {
                    msg.isNotEmpty() && codeSuffix != null -> "发送失败（HTTP $status · $codeSuffix）：$msg"
                    msg.isNotEmpty() -> "发送失败（HTTP $status）：$msg"
                    codeSuffix != null -> "发送失败（HTTP $status · $codeSuffix）"
                    else -> "发送失败（HTTP $status）"
                }
            }
            val detail = message?.trim().orEmpty()
            return if (detail.isNotEmpty()) "发送失败：$detail" else null
        }

        fun Exception.parseBridgeMismatch(): BridgeMismatchState? {
            val apiError = this as? ApiError ?: return null
            val rawCode = apiError.code.orEmpty()
            val rawMsg = apiError.message.orEmpty()
            val isUiMismatch = rawCode.equals("bridge_ui_mismatch", ignoreCase = true)
                || rawCode.equals("bridge_conversation_mismatch", ignoreCase = true)
                || rawMsg.contains("bridge_ui_mismatch", ignoreCase = true)
            if (!isUiMismatch) return null
            val isConvMismatch = rawCode.equals("bridge_conversation_mismatch", ignoreCase = true)
                || rawMsg.contains("conversation_mismatch", ignoreCase = true)
                || rawMsg.contains("激活窗口")
                || rawMsg.contains("发错窗口")
            val message = rawMsg.trim().ifEmpty {
                if (isConvMismatch) {
                    "目标对话与桌面当前激活窗口不匹配，已阻止发送以防发错窗口，草稿已保留。"
                } else {
                    "桌面窗口界面元素不匹配或已更新（bridge_ui_mismatch），已阻止误触，草稿已保留。"
                }
            }
            return BridgeMismatchState(
                code = rawCode.ifBlank { "bridge_ui_mismatch" }.lowercase(),
                message = message,
                isConversationMismatch = isConvMismatch,
            )
        }

        const val IDLE_OPTIMISTIC_TTL_MS: Long = 5 * 60 * 1000L
        const val MAX_IDLE_OPTIMISTIC_IDS: Int = 64

        fun Exception.parseAgyBridgeOffline(fallbackMachineId: String? = null): AgyBridgeOfflineState? {
            val apiError = this as? ApiError ?: return null
            val rawCode = apiError.code.orEmpty()
            val rawBody = apiError.body.orEmpty()
            val rawMsg = apiError.message.orEmpty()
            val matched = rawCode.equals("AGY_DESKTOP_BRIDGE_OFFLINE", ignoreCase = true) ||
                rawBody.contains("AGY_DESKTOP_BRIDGE_OFFLINE", ignoreCase = true) ||
                rawMsg.contains("AGY_DESKTOP_BRIDGE_OFFLINE", ignoreCase = true)
            if (!matched) return null

            val parsedObj = runCatching {
                HapiJson.parseToJsonElement(rawBody).objOrNull
            }.getOrNull()
            val port = parsedObj?.get("port")?.let { runCatching { it.toString().toInt() }.getOrNull() } ?: 9333
            val processRunning = parsedObj?.get("processRunning")?.toString() == "true"
            val machineId = parsedObj?.get("machineId").stringOrNull?.takeIf { it.isNotBlank() } ?: fallbackMachineId
            val detail = parsedObj?.get("error").stringOrNull
                ?: parsedObj?.get("reason").stringOrNull
                ?: rawMsg.takeIf { it.isNotBlank() }
                ?: "Antigravity 桌面调试端口（$port）未就绪，已保留原桌面会话身份与输入草稿。"
            return AgyBridgeOfflineState(
                port = port,
                processRunning = processRunning,
                machineId = machineId,
                message = detail,
            )
        }
    }
}

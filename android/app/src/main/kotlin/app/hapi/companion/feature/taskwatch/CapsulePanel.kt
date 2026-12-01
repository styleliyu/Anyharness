package app.hapi.companion.feature.taskwatch

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.*
import app.hapi.companion.feature.chat.blocks.QuestionAnswerFormView
import app.hapi.companion.feature.chat.composer.ChatComposer
import app.hapi.companion.feature.chat.composer.LocalQuestionDraftStorage
import app.hapi.companion.feature.chat.composer.QuestionDraftStorage
import app.hapi.companion.feature.chat.composer.QueuedMessagesBar
import app.hapi.companion.ui.markdown.LocalMarkdownRenderCache
import app.hapi.protocol.chat.*
import app.hapi.protocol.wire.*
import kotlinx.coroutines.launch


@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CapsulePanel(
    hub: HubGraph, model: ChatViewModel, watch: TaskWatchState, status: String, sync: String,
    expanded: Boolean, onExpand: (Boolean) -> Unit, onOpen: () -> Unit, onHide: () -> Unit,
    onStop: () -> Unit, onSelect: (String) -> Unit, onDrag: (Int, Int) -> Unit,
    onBackHandler: (() -> Boolean) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val prefs = remember { HarnessPrefs(context) }
    val readKey = "${hub.hubUrl}:${model.sessionId}"
    val savedReading = remember(readKey) { prefs.reading(readKey) }
    val transcriptList = androidx.compose.foundation.lazy.rememberLazyListState(savedReading.first, savedReading.second)
    val reading = remember(readKey) { TranscriptReadingState(savedReading.third) }
    LaunchedEffect(transcriptList, reading) {
        snapshotFlow { Triple(transcriptList.firstVisibleItemIndex, transcriptList.firstVisibleItemScrollOffset, reading.followsTail) }.collect {
            prefs.saveReading(readKey, it.first, it.second, it.third)
        }
    }
    val state by model.uiState.collectAsState()
    val composer by model.composer.collectAsState()
    val attachments by model.attachments.items.collectAsState()
    val queue by model.queuedRows.collectAsState()
    val control by model.queueControl.collectAsState()
    val controlBusy by model.queueBusy.collectAsState()
    val editing by model.editingQueue.collectAsState()
    val hasQueueDraft by model.hasQueueDraft.collectAsState()
    val slashSuggestions by model.slashSuggestions.collectAsState()
    val config by model.config.collectAsState()
    val paging by model.historyPaging.collectAsState()
    val jump by model.jumpToken.collectAsState()
    val jumping by model.jumpingLatest.collectAsState()
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val detail by hub.sessionStore.sessionDetail(model.sessionId).collectAsState(initial = null)
    var module by remember(model.sessionId) { mutableStateOf("") }
    var inspection by remember { mutableStateOf<Pair<String, String>?>(null) }
    SideEffect { onBackHandler {
        when {
            inspection != null -> { inspection = null; true }
            module.isNotEmpty() -> { module = ""; true }
            else -> false
        }
    } }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var selectedRequest by remember { mutableStateOf<String?>(null) }
    var showTitle by remember { mutableStateOf(false) }
    var quoteSelection by remember { mutableStateOf<String?>(null) }
    val quotes by model.quotes.collectAsState()
    var newTask by remember { mutableStateOf<NewTaskChoice?>(null) }
    var actions by remember { mutableStateOf(prefs.list("capsule", HarnessPrefs.CAPSULE_ACTIONS)) }
    val pending = detail?.agentState?.requests.orEmpty().entries.sortedBy { it.value.createdAt ?: 0 }
    val activeRequest = pending.firstOrNull { it.key == selectedRequest } ?: pending.firstOrNull()
    val ready = watch.stage !in listOf(WatchStage.Disconnected, WatchStage.Syncing, WatchStage.Unavailable) &&
        control?.settled != false && !controlBusy
    fun action(block: suspend () -> Unit) { scope.launch {
        try { error = null; block() } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.message ?: "Operation failed" }
    } }
    LaunchedEffect(model) {
        model.events.collect { event -> when (event) {
            is ChatEvent.SessionSuperseded -> onSelect(event.sessionId)
            ChatEvent.SessionDeleted -> module = "tasks"
            is ChatEvent.Notice -> notice = chatNoticeText(context, event.notice)
        } }
    }
    LaunchedEffect(expanded, state.readThroughRevision, state.isSyncingTail, state.warning) {
        if (expanded && state.blocks.isEmpty() && !state.hasMore) model.markDisplayed(state.readThroughRevision, state.renderedReadState)
    }
    LaunchedEffect(model, expanded, ready) { if (expanded && ready) model.markEntered() }
    LaunchedEffect(activeRequest?.key, composer.text, attachments.size, quotes.size) {
        if (activeRequest != null && composer.text.isBlank() && attachments.isEmpty() && quotes.isEmpty() && module.isEmpty()) module = "request"
        if (activeRequest == null && module == "request") module = ""
    }
    val screenHeight = LocalConfiguration.current.screenHeightDp.dp
    val keyboardHeight = with(LocalDensity.current) { WindowInsets.ime.getBottom(this).toDp() }
    val capHeight = minOf(screenHeight * .67f, (screenHeight - keyboardHeight - 32.dp).coerceAtLeast(180.dp))
    val interaction = remember(state, model) { ChatInteractions(state.flavor, state.permissionOverrides, model::resolvePermission, model::retryFailedMessage,
        quoteText = { quoteSelection = it }) }
    val inspectionActions = remember(model) { object : ChatInspectionActions {
        override fun openTool(id: String) { model.inspection.retainTool(id); inspection = "tool" to id }
        override fun openGroup(id: String) { model.inspection.retainGroup(id); inspection = "group" to id }
        override fun openMessage(id: String) { model.inspection.retainMessage(id); inspection = "message" to id }
    } }
    val inspectionRevision by model.inspection.revision.collectAsState()
    inspection?.let { (kind, id) ->
        val close = { inspection = null }
        AlertDialog(onDismissRequest = close, confirmButton = { TextButton(onClick = close) { Text(stringResource(R.string.harness_return)) } },
            text = {
                app.hapi.companion.ui.components.OverlayDialogWindow()
                Box(Modifier.heightIn(max = capHeight * .8f)) {
                when (kind) {
                    "group" -> { val group = remember(id, inspectionRevision) { model.inspection.group(id) }
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            if (group == null) Text(stringResource(R.string.harness_record_missing))
                            group?.value?.tools?.forEach { tool -> TextButton(onClick = { inspectionActions.openTool(tool.id) }) { Text("${tool.tool.name} · ${tool.tool.state}") } }
                        }
                    }
                    "message" -> SelectionContainer { Text(model.inspection.message(id)?.value?.text ?: stringResource(R.string.harness_record_missing), Modifier.verticalScroll(rememberScrollState())) }
                    else -> { val tool = remember(id, inspectionRevision) { model.inspection.tool(id)?.value?.tool }
                        SelectionContainer { Text(tool?.let { "${it.name} · ${it.state}\n${it.input}\n${it.result ?: ""}" } ?: stringResource(R.string.harness_record_missing), Modifier.verticalScroll(rememberScrollState())) }
                    }
                }
            } })
    }
    quoteSelection?.let { app.hapi.companion.feature.chat.composer.QuotePicker(it, { quoteSelection = null }, model::addQuote) }
    newTask?.let { choice -> NewTaskDialog(choice, prefs, onDismiss = { newTask = null }) { agent ->
        newTask = null
        action {
            val id = createDirectoryTask(context, hub, prefs, choice, agent)
            onSelect(id)
        }
    } }
    CompositionLocalProvider(LocalChatInteractions provides interaction, LocalChatInspection provides inspectionActions, LocalMarkdownRenderCache provides model.markdownCache,
        LocalQuestionDraftStorage provides QuestionDraftStorage(hub.chatDrafts, model.sessionId),
        LocalChatMedia provides ChatMedia(hub.imageLoader, { hub.generatedImageUrl(model.sessionId, it) })) {
        Column(Modifier.fillMaxWidth().height(if (expanded) capHeight else 46.dp).background(Color(0x12151518), RoundedCornerShape(22.dp)).padding(10.dp)) {
            Row(Modifier.fillMaxWidth()
                .pointerInput(Unit) { detectDragGesturesAfterLongPress { change, offset -> change.consume(); onDrag(offset.x.toInt(), offset.y.toInt()) } }
                .pointerInput(model.sessionId, sessions) { var moved = 0f; detectHorizontalDragGestures(
                    onDragEnd = {
                        if (kotlin.math.abs(moved) > 80) {
                            val peers = sessions.filter { it.metadata?.path == detail?.metadata?.path && it.metadata?.machineId == detail?.metadata?.machineId && it.metadata?.lifecycleState != "archived" }
                                .sortedWith(compareByDescending<SessionSummary> { it.pinned == true }.thenByDescending { it.lastUserMessageAt ?: it.createdAt ?: 0 })
                            val index = peers.indexOfFirst { it.id == model.sessionId }
                            peers.getOrNull(index + if (moved < 0) 1 else -1)?.let { onSelect(it.id) }
                        }; moved = 0f
                    }, onHorizontalDrag = { _, delta -> moved += delta }) }, verticalAlignment = Alignment.CenterVertically) {
                Text(watch.title, Modifier.weight(1f).clickable { if (expanded) showTitle = !showTitle else onExpand(true) },
                    maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 14.sp)
                Text(status, color = Color(0xFFB4BDC8), fontSize = 11.sp, modifier = Modifier.padding(horizontal = 5.dp))
                if (expanded) {
                    TextButton(onClick = { module = if (module == "tasks") "" else "tasks" }) { Text("⇄") }
                    TextButton(onClick = { if (module.isNotEmpty()) module = "" else onExpand(false) }) { Text("⌃") }
                }
            }
            if (expanded) {
                if (showTitle) Text("${watch.title}\n${detail?.metadata?.path.orEmpty()}\n$sync", fontSize = 12.sp, maxLines = 3)
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp, maxLines = 2) }
                notice?.let { Text(it, Modifier.clickable { notice = null }, fontSize = 12.sp, maxLines = 2) }
                Box(Modifier.weight(1f)) {
                if (module == "tasks") {
                    TaskSelector(hub, sessions, machines, prefs, onSelect, onBack = { module = "" },
                        selectedSessionId = model.sessionId, initialDirectory = detail?.metadata?.let { it.machineId.orEmpty() to it.path }, onNew = { machine, path ->
                        action {
                            val available = hub.session.api.getMachineAgentAvailability(machine).agents.filter { it.available }
                            newTask = NewTaskChoice(machine, path, available.map { it.agent })
                        }
                    })
                } else Column(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxWidth().weight(if (module.isBlank()) 1f else .7f)) {
                        ChatTranscript(state, paging, jump, jumping, model::readingViewportChanged, model::historyLaidOut,
                            model::loadOlder, model::jumpToLatest, onTailDisplayed = model::markDisplayed,
                            listState = transcriptList, readingState = reading)
                    }
                    val used = state.contextUsage?.usedPercent
                    if (used != null) LinearProgressIndicator(progress = { used / 100f }, modifier = Modifier.fillMaxWidth().height(3.dp).clickable { module = "context" },
                        color = Color.LightGray, trackColor = Color(0x334F5660))
                    else Text(stringResource(R.string.harness_context_unknown), fontSize = 10.sp, modifier = Modifier.clickable { module = "context" })
                    if (activeRequest != null && module != "request") TextButton(onClick = { module = "request" }) { Text(stringResource(R.string.harness_requests)) }
                    if (module.isNotEmpty()) {
                        TextButton(onClick = { module = "" }) { Text(stringResource(R.string.harness_back_input)) }
                        Box(Modifier.fillMaxWidth().weight(1.5f)) {
                            when (module) {
                                "queue" -> Column {
                                    if (control?.policy == "held" || control?.settled == false) TextButton(enabled = !controlBusy, onClick = { model.controlQueue("resume") }) {
                                        Text(if (control?.settled == false) stringResource(R.string.harness_verify_operation) else stringResource(R.string.harness_resume_queue))
                                    }
                                    QueuedMessagesBar(queue, model::steerQueuedMessage, model::retryIndeterminateMessage, model::editQueuedMessage, model::cancelQueuedMessage)
                                }
                                "model", "modes" -> Column {
                                    Text(stringResource(R.string.harness_model_note), fontSize = 12.sp)
                                    SessionConfigSheetContent(config, model::setPermissionMode, { chosen ->
                                        prefs.saveModel(state.flavor ?: "", chosen); model.setModel(chosen)
                                    }, model::setEffort)
                                }
                                "files" -> ComputerFiles(hub, model) { module = "" }
                                "agent" -> AgentMenu(hub, model, prefs, onSettings = { module = "settings" }, onSelected = { module = "" })
                                "settings" -> CapsuleSettings(hub, model, prefs) { actions = prefs.list("capsule", HarnessPrefs.CAPSULE_ACTIONS) }
                                "context" -> Text(stringResource(R.string.harness_context_detail, state.contextUsage?.used?.toString() ?: stringResource(R.string.harness_unknown), state.contextUsage?.budget?.toString() ?: stringResource(R.string.harness_window_unknown)), Modifier.padding(10.dp))
                                "usage" -> CapsuleUsage(hub)
                                "request" -> activeRequest?.let { entry ->
                                    val request = entry.value
                                    val tool = ChatToolCall(entry.key, request.tool, "running", request.arguments, request.createdAt ?: 0, description = null)
                                    val submitting = state.permissionOverrides.containsKey(entry.key)
                                    Column(Modifier.verticalScroll(rememberScrollState())) {
                                        if (pending.size > 1) FlowRow { pending.forEach { item -> TextButton(onClick = { selectedRequest = item.key }) { Text(item.value.tool, maxLines = 1) } } }
                                        if (isAskUserQuestionToolName(request.tool) || isRequestUserInputToolName(request.tool)) {
                                            QuestionAnswerFormView(tool, entry.key, ready, submitting, null, { model.resolvePermission(entry.key, it) })
                                        } else {
                                            SelectionContainer { Text("${request.tool}\n${request.arguments}", fontSize = 12.sp) }
                                            Row {
                                                TextButton(enabled = ready && !submitting, onClick = { model.resolvePermission(entry.key, PermissionAction.Allow) }) { Text(stringResource(R.string.harness_allow_once)) }
                                                TextButton(enabled = ready && !submitting, onClick = { model.resolvePermission(entry.key, PermissionAction.Deny) }) { Text(stringResource(R.string.harness_deny)) }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        if (hasQueueDraft) TextButton(onClick = model::switchQueueDraft) { Text(if (editing) stringResource(R.string.harness_editing_return) else stringResource(R.string.harness_editing_continue)) }
                        app.hapi.companion.feature.chat.composer.QuoteDraftBar(model)
                        ChatComposer(composer.copy(isSending = composer.isSending || !ready), model::onComposerChange,
                            { model.sendMessage() }, { model.sendMessage() }, model::abortSession,
                            attachments = attachments, onAddAttachment = { module = "menu" },
                            onAttachmentRemove = model.attachments::remove, onAttachmentRetry = model.attachments::retry,
                            compact = true, referencesPresent = quotes.isNotEmpty(),
                            slashSuggestions = slashSuggestions.filter { it.name in prefs.list("commands:${state.flavor.orEmpty()}") },
                            onSlashCommandSelected = model::selectSlashCommand)
                    }
                    if (module == "menu") FlowRow {
                        actions.forEach { item -> TextButton(onClick = { module = item; if (item == "model") model.loadModelOptions() }) { Text(actionLabel(item)) } }
                        TextButton(onClick = { module = "queue" }) { Text(stringResource(R.string.harness_queue)) }
                        TextButton(onClick = { module = "settings" }) { Text(stringResource(R.string.harness_settings)) }
                    }
                }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(onClick = onHide) { Text(stringResource(R.string.harness_hide)) }
                    TextButton(onClick = onOpen) { Text(stringResource(R.string.harness_app)) }
                    TextButton(onClick = onStop) { Text(stringResource(R.string.harness_end_following)) }
                }
            }
        }
    }
}

@Composable
internal fun actionLabel(action: String) = when (action) {
    "files" -> stringResource(R.string.harness_files); "model" -> stringResource(R.string.harness_model); "agent" -> stringResource(R.string.harness_agent); "modes" -> stringResource(R.string.harness_modes); "usage" -> stringResource(R.string.harness_usage)
    "open" -> stringResource(R.string.harness_open); "reply" -> stringResource(R.string.harness_reply); "approval" -> stringResource(R.string.harness_approval); "stop" -> stringResource(R.string.harness_stop); "resume" -> stringResource(R.string.harness_resume); else -> action
}

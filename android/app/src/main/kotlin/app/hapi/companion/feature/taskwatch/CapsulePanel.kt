package app.hapi.companion.feature.taskwatch

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.foundation.shape.CircleShape
import app.hapi.companion.feature.chat.composer.MentionAtGlyph
import app.hapi.companion.feature.chat.composer.PhotoGlyph
import app.hapi.companion.feature.chat.composer.PlusGlyph
import app.hapi.companion.feature.chat.composer.WindowStatusGlyph
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.HapiApp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.ChatEvent
import app.hapi.companion.feature.chat.ChatInspectionActions
import app.hapi.companion.feature.chat.ChatInteractions
import app.hapi.companion.feature.chat.ChatMedia
import app.hapi.companion.feature.chat.ChatTranscript
import app.hapi.companion.feature.chat.ChatViewModel
import app.hapi.companion.feature.chat.LocalChatInspection
import app.hapi.companion.feature.chat.LocalChatInteractions
import app.hapi.companion.feature.chat.LocalChatMedia
import app.hapi.companion.feature.chat.SessionConfigSheetContent
import app.hapi.companion.feature.chat.TranscriptReadingState
import app.hapi.companion.feature.chat.blocks.isQuestionDetailsTool
import app.hapi.companion.feature.chat.chatNoticeText
import app.hapi.companion.feature.chat.rememberChatPermissionReview
import app.hapi.companion.feature.chat.samePendingRequest
import app.hapi.companion.feature.chat.composer.ChatComposer
import app.hapi.companion.feature.chat.composer.LocalQuestionDraftStorage
import app.hapi.companion.feature.chat.composer.QueuedMessagesBar
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.home.agentDisplayName
import app.hapi.companion.feature.home.sessionDisplayStatus
import app.hapi.companion.feature.newsession.isCurrentLaunchAccount
import app.hapi.companion.feature.newsession.launchAccount
import app.hapi.companion.feature.newsession.QuickLaunchPermissionChanged
import app.hapi.companion.feature.newsession.onlineTarget
import app.hapi.companion.ui.markdown.LocalMarkdownRenderCache
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.SessionSummary
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private fun stageColor(stage: WatchStage): Color = when (stage) {
    WatchStage.Approval, WatchStage.Input -> AnyHarnessColors.Amber
    WatchStage.Running -> AnyHarnessColors.IceBlue
    WatchStage.Idle -> AnyHarnessColors.Emerald
    WatchStage.Error -> AnyHarnessColors.CoralRed
    WatchStage.Disconnected, WatchStage.Unavailable -> AnyHarnessColors.OfflineGray
    WatchStage.Stopped, WatchStage.Syncing -> AnyHarnessColors.MutedSlate
}

@Composable
internal fun CapsulePanel(
    hub: HubGraph,
    model: ChatViewModel,
    watch: TaskWatchState,
    status: String,
    sync: String,
    expanded: Boolean,
    onExpand: (Boolean) -> Unit,
    onOpen: () -> Unit,
    onHide: () -> Unit,
    onStop: () -> Unit,
    onSelect: (String, Boolean) -> Unit,
    onDragStart: () -> Unit = {},
    onDrag: (Int, Int) -> Unit,
    onDragEnd: () -> Unit = {},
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
    val detail by remember(hub, model) { hub.sessionStore.sessionDetail(model.sessionId) }.collectAsState(initial = null)
    val sessionConnection = remember(hub, model) {
        hub.sseEngine.connectionState(SseSubscriptionKey.Session(model.sessionId))
    }
    val connection by sessionConnection.collectAsState()
    val namespace by hub.namespace.collectAsState()

    var module by remember(model.sessionId) { mutableStateOf("") }
    var popoverMenuOpen by remember(model.sessionId) { mutableStateOf(false) }
    var inspection by remember { mutableStateOf<Pair<String, String>?>(null) }
    SideEffect {
        onBackHandler {
            when {
                inspection != null -> { inspection = null; true }
                popoverMenuOpen -> { popoverMenuOpen = false; true }
                module.isNotEmpty() -> { module = ""; true }
                else -> false
            }
        }
    }
    var error by remember(hub, model) { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var selectedRequest by remember(model.sessionId) { mutableStateOf<String?>(null) }
    var showTitle by remember { mutableStateOf(false) }
    val quotes by model.quotes.collectAsState()
    val graph = (context.applicationContext as HapiApp).appGraph
    val account = remember(hub, namespace) { namespace?.let { launchAccount(hub) } }
    val latestModel by rememberUpdatedState(model)
    var newTask by remember(hub, account, model) { mutableStateOf<NewTaskChoice?>(null) }
    fun currentLaunch() = scope.isActive && model === latestModel && account != null &&
        isCurrentLaunchAccount(graph, hub, account)

    val pending = detail?.agentState?.requests.orEmpty().entries.sortedBy { it.value.createdAt ?: 0 }
    val activeRequest = pending.firstOrNull { it.key == selectedRequest } ?: pending.firstOrNull()
    val reviewing = module == "request" && activeRequest != null
    val ready = watch.stage !in listOf(WatchStage.Disconnected, WatchStage.Syncing, WatchStage.Unavailable) &&
        control?.settled != false && !controlBusy
    val reviewed = detail
    val epoch = connection.connectedEpoch
    val review = rememberChatPermissionReview(hub, if (reviewing) reviewed else state.approvalSession)
    val approvalProblem = capsuleApprovalProblem(
        reviewed, model.sessionId, namespace, epoch, ready && watch.stage != WatchStage.Stopped,
    ) ?: if (reviewing && review == null) stringResource(R.string.chat_approval_unavailable) else null
    val flavorLabel = agentDisplayName(watch.flavor ?: state.flavor ?: detail?.metadata?.flavor)
    val accentColor = stageColor(watch.stage)

    fun action(block: suspend () -> Unit) {
        scope.launch {
            try { error = null; block() }
            catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) { error = "未能确认操作结果，请打开窗口核对。" }
        }
    }

    fun chooseTaskAgent(machine: String, path: String) {
        action {
            val owner = checkNotNull(account)
            check(currentLaunch() && path.isNotBlank())
            val target = checkNotNull(hub.machineStore.machines.value.onlineTarget(machine, owner.namespace))
            val available = hub.session.api.getMachineAgentAvailability(machine).agents.filter { it.available }
            if (currentLaunch() && hub.machineStore.machines.value.onlineTarget(machine, owner.namespace)?.createdAt == target.createdAt) {
                newTask = NewTaskChoice(machine, path, available.map { it.agent }, target.createdAt)
            }
        }
    }

    LaunchedEffect(model) {
        model.events.collect { event ->
            when (event) {
                is ChatEvent.SessionSuperseded -> onSelect(event.sessionId, expanded)
                ChatEvent.SessionDeleted -> module = "tasks"
                is ChatEvent.Notice -> notice = chatNoticeText(context, event.notice)
            }
        }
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
    val capsuleUiPrefs = remember(context) { context.getSharedPreferences("anyharness_capsule_ui", android.content.Context.MODE_PRIVATE) }
    var heightTier by remember {
        mutableStateOf(capsuleUiPrefs.getInt("height_tier", 0).coerceIn(0, 2))
    }
    val heightFraction = when (heightTier) {
        1 -> 0.56f
        2 -> 0.72f
        else -> 0.42f
    }
    val capHeight = minOf(screenHeight * heightFraction, (screenHeight - keyboardHeight - 36.dp).coerceAtLeast(210.dp))

    val interaction = remember(state, model, review, epoch, approvalProblem) {
        ChatInteractions(
            state.flavor,
            state.permissionOverrides,
            resolvePermission = { requestId, decision ->
                val latest = hub.sessionStore.currentDetail(model.sessionId)
                val liveEpoch = sessionConnection.value.connectedEpoch
                val issue = approvalProblem ?: capsuleApprovalProblem(
                    latest, model.sessionId, hub.namespace.value, liveEpoch,
                    hub.scope.isActive && !model.queueBusy.value && model.queueControl.value?.settled != false,
                )
                if (issue != null || review == null || !samePendingRequest(review.displayed, latest, requestId, epoch, liveEpoch)) {
                    notice = issue ?: "连接、目录或请求已变化，请重新核对"
                } else {
                    model.resolvePermission(requestId, decision, review)
                }
            },
            retryFailedMessage = model::retryFailedMessage,
            quoteText = model::addQuote,
            permissionsEnabled = approvalProblem == null && review != null,
        )
    }
    val inspectionActions = remember(model) {
        object : ChatInspectionActions {
            override fun openTool(id: String) { model.inspection.retainTool(id); inspection = "tool" to id }
            override fun openGroup(id: String) { model.inspection.retainGroup(id); inspection = "group" to id }
            override fun openMessage(id: String) { model.inspection.retainMessage(id); inspection = "message" to id }
        }
    }
    val inspectionRevision by model.inspection.revision.collectAsState()

    inspection?.let { (kind, id) ->
        val close = { inspection = null }
        AlertDialog(
            onDismissRequest = close,
            confirmButton = { TextButton(onClick = close) { Text(stringResource(R.string.harness_return)) } },
            text = {
                app.hapi.companion.ui.components.OverlayDialogWindow()
                Box(Modifier.heightIn(max = capHeight * .8f)) {
                    when (kind) {
                        "group" -> {
                            val group = remember(id, inspectionRevision) { model.inspection.group(id) }
                            Column(Modifier.verticalScroll(rememberScrollState())) {
                                if (group == null) Text(stringResource(R.string.harness_record_missing))
                                group?.value?.tools?.forEach { tool ->
                                    TextButton(onClick = { inspectionActions.openTool(tool.id) }) {
                                        Text("${tool.tool.name} · ${tool.tool.state}")
                                    }
                                }
                            }
                        }
                        "message" -> SelectionContainer {
                            Text(
                                model.inspection.message(id)?.value?.text ?: stringResource(R.string.harness_record_missing),
                                Modifier.verticalScroll(rememberScrollState()),
                            )
                        }
                        else -> {
                            val tool = remember(id, inspectionRevision) { model.inspection.tool(id)?.value?.tool }
                            SelectionContainer {
                                Text(
                                    tool?.let { "${it.name} · ${it.state}\n${it.input}\n${it.result ?: ""}" }
                                        ?: stringResource(R.string.harness_record_missing),
                                    Modifier.verticalScroll(rememberScrollState()),
                                )
                            }
                        }
                    }
                }
            },
        )
    }
    newTask?.let { choice ->
        val owner = account ?: return@let
        val storage = remember(hub, owner) { graph.newSessionPrefs(hub, owner) }
        NewTaskDialog(choice, prefs, storage, onDismiss = { newTask = null }) { approval ->
            if (newTask != choice || !currentLaunch()) return@NewTaskDialog
            newTask = null
            action {
                try {
                    val id = createDirectoryTask(context, hub, prefs, choice, approval, owner, ::currentLaunch)
                    if (currentLaunch()) onSelect(id, true)
                } catch (_: QuickLaunchPermissionChanged) {
                    if (currentLaunch()) error = "启动权限已变化，请重新选择助手并核对权限。"
                }
            }
        }
    }

    val shape = RoundedCornerShape(if (expanded) 24.dp else 28.dp)
    val glassBrush = Brush.verticalGradient(
        colors = listOf(Color(0xF81A1816), Color(0xFC141311)),
    )
    val islandProseColor = Color(0xFFEFE9DD)

    CompositionLocalProvider(
        LocalContentColor provides islandProseColor,
        LocalChatInteractions provides interaction,
        LocalChatInspection provides inspectionActions,
        LocalMarkdownRenderCache provides model.markdownCache,
        LocalQuestionDraftStorage provides remember(hub, model.sessionId) { hub.questionDrafts.session(model.sessionId) },
        LocalChatMedia provides ChatMedia(hub.imageLoader, { hub.generatedImageUrl(model.sessionId, it) }),
    ) {
        val gestureModifier = Modifier
            .pointerInput(Unit) {
                detectDragGesturesAfterLongPress(
                    onDragStart = { onDragStart() },
                    onDragEnd = { onDragEnd() },
                    onDragCancel = { onDragEnd() },
                    onDrag = { change, offset ->
                        change.consume()
                        onDrag(offset.x.toInt(), offset.y.toInt())
                    },
                )
            }
            .pointerInput(model.sessionId, sessions, expanded) {
                var moved = 0f
                detectHorizontalDragGestures(
                    onDragEnd = {
                        if (kotlin.math.abs(moved) > 72) {
                            val activePeers = sessions
                                .filter { it.active && it.metadata?.lifecycleState != "archived" }
                                .sortedWith(
                                    compareBy<SessionSummary> { sessionDisplayStatus(it).priority }
                                        .thenByDescending { it.pinned == true }
                                        .thenByDescending { it.updatedAt },
                                )
                            if (activePeers.any { it.id != model.sessionId }) {
                                val currentIdx = activePeers.indexOfFirst { it.id == model.sessionId }
                                val targetSession = if (currentIdx < 0) {
                                    activePeers.firstOrNull()
                                } else {
                                    val nextIndex = (currentIdx + if (moved < 0) 1 else -1 + activePeers.size) % activePeers.size
                                    activePeers.getOrNull(nextIndex)
                                }
                                targetSession?.let { onSelect(it.id, expanded) }
                            }
                        }
                        moved = 0f
                    },
                    onHorizontalDrag = { _, delta -> moved += delta },
                )
            }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .then(when {
                    !expanded -> Modifier.heightIn(min = 42.dp)
                    reviewing -> Modifier.heightIn(max = capHeight)
                    else -> Modifier.height(capHeight)
                })
                .clip(shape)
                .background(glassBrush, shape)
                .border(1.dp, AnyHarnessColors.GlassBorder, shape),
        ) {
            if (!expanded) {
                // ================================================= State 1: Compact Pill ==
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(gestureModifier)
                        .clickable { onExpand(true) }
                        .padding(start = 14.dp, end = 6.dp, top = 7.dp, bottom = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(accentColor),
                    )
                    Text(
                        text = watch.title,
                        color = Color(0xFFF5F0E6),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Text("·", color = Color(0x70EFE9DD), fontSize = 12.sp)
                    Text(
                        text = status,
                        color = accentColor,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                    )
                    if (watch.otherPendingCount > 0 && watch.otherPendingSessionId != null) {
                        Surface(
                            onClick = { onSelect(watch.otherPendingSessionId, true) },
                            shape = RoundedCornerShape(50),
                            color = AnyHarnessColors.AmberTint,
                            border = BorderStroke(0.75.dp, AnyHarnessColors.Amber.copy(alpha = 0.65f)),
                        ) {
                            Text(
                                text = "${watch.otherPendingCount} 待批",
                                color = AnyHarnessColors.Amber,
                                fontSize = 10.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            )
                        }
                    } else if (watch.otherRunningCount > 0 && watch.otherRunningSessionId != null && watch.stage != WatchStage.Running && watch.stage != WatchStage.Approval && watch.stage != WatchStage.Input) {
                        Surface(
                            onClick = { onSelect(watch.otherRunningSessionId, false) },
                            shape = RoundedCornerShape(50),
                            color = AnyHarnessColors.Terracotta.copy(alpha = 0.22f),
                            border = BorderStroke(0.75.dp, AnyHarnessColors.Terracotta.copy(alpha = 0.65f)),
                        ) {
                            Text(
                                text = "${watch.otherRunningCount} 运行",
                                color = Color(0xFFF3B7A2),
                                fontSize = 10.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .clickable(onClick = onStop),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("✕", color = Color(0x99EFE9DD), fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                }
            } else {
                // ============================================ States 2–5: Expanded Glass ==
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = if (reviewing) 6.dp else 12.dp),
                ) {
                    if (module != "tasks") {
                        Row(
                            modifier = Modifier.fillMaxWidth().then(gestureModifier),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .clickable { showTitle = !showTitle },
                            ) {
                                Text(
                                    text = watch.title,
                                    color = Color(0xFFF5F0E6),
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = status,
                                        color = accentColor,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                    )
                                    Text(
                                        text = buildString {
                                            append(" · ").append(flavorLabel)
                                            if (!reviewing || detail?.metadata?.path.isNullOrBlank()) {
                                                watch.directoryName?.let { append(" · ").append(it) }
                                            }
                                        },
                                        color = Color(0xFFA79E91),
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            if (watch.otherPendingCount > 0 && watch.otherPendingSessionId != null) {
                                Surface(
                                    onClick = { onSelect(watch.otherPendingSessionId, true) },
                                    shape = RoundedCornerShape(50),
                                    color = AnyHarnessColors.AmberTint,
                                    border = BorderStroke(0.75.dp, AnyHarnessColors.Amber.copy(alpha = 0.55f)),
                                    modifier = Modifier.padding(end = 4.dp),
                                ) {
                                    Text(
                                        "${watch.otherPendingCount} 待批",
                                        color = AnyHarnessColors.Amber,
                                        fontSize = 10.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                    )
                                }
                            }
                            GlassHeaderIcon("↕") {
                                heightTier = (heightTier + 1) % 3
                                capsuleUiPrefs.edit().putInt("height_tier", heightTier).apply()
                            }
                            GlassHeaderIcon("⇄") { popoverMenuOpen = false; module = "tasks" }
                            GlassHeaderIcon("↗") { onOpen() }
                            GlassHeaderIcon("—") {
                                if (popoverMenuOpen) popoverMenuOpen = false
                                else if (module.isNotEmpty()) module = ""
                                else onExpand(false)
                            }
                            GlassHeaderIcon("✕", tint = Color(0xFFE08C7E)) { onStop() }
                        }

                        if (showTitle) {
                            Text(
                                if (reviewing) sync else "${detail?.metadata?.path.orEmpty()}\n$sync",
                                color = Color(0xFFA79E91),
                                fontSize = 11.sp,
                                maxLines = 2,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        HorizontalDivider(color = Color(0x1EEFE9DD))
                    }

                    error?.let {
                        Text(it, color = AnyHarnessColors.CoralRed, fontSize = 12.sp, maxLines = 2, modifier = Modifier.padding(top = 4.dp))
                    }
                    notice?.let {
                        Text(it, color = AnyHarnessColors.IceBlue, fontSize = 12.sp, maxLines = 2, modifier = Modifier.clickable { notice = null }.padding(top = 4.dp))
                    }

                    Box(modifier = Modifier.weight(1f, fill = !reviewing).fillMaxWidth()) {
                        when (module) {
                            // ======================== State 5: Task Switcher ==
                            "tasks" -> TaskSelector(
                                hub = hub,
                                sessions = sessions,
                                machines = machines,
                                prefs = prefs,
                                onSelect = { id -> onSelect(id, true) },
                                onBack = { module = "" },
                                onCollapse = { onExpand(false) },
                                onClose = onStop,
                                selectedSessionId = model.sessionId,
                                initialDirectory = detail?.metadata?.let { it.machineId.orEmpty() to it.path },
                                onNew = ::chooseTaskAgent,
                            )

                            "request" -> activeRequest?.let { entry ->
                                val metadata = detail?.metadata
                                key(model.sessionId, entry.key, entry.value, metadata?.machineId, metadata?.path, metadata?.worktree) {
                                    Column(Modifier.fillMaxWidth()) {
                                        CapsuleApprovalLocation(metadata)
                                        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                                            CapsuleRequestPanel(
                                                pending = pending,
                                                selected = entry,
                                                codex = (metadata?.flavor ?: state.flavor).equals("codex", ignoreCase = true),
                                                problem = approvalProblem,
                                                override = state.permissionOverrides[entry.key],
                                                maxHeight = maxHeight,
                                                onSelect = { selectedRequest = it },
                                                onBack = { module = "" },
                                                onAction = { action -> interaction.resolvePermission(entry.key, action) },
                                            )
                                        }
                                    }
                                }
                            }

                            // ======================== Secondary Tool Drawers ==
                            "queue", "model", "modes", "files", "agent", "settings", "context", "usage" -> Column(Modifier.fillMaxSize()) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    TextButton(onClick = { module = "" }, contentPadding = PaddingValues(horizontal = 4.dp)) {
                                        Text("← 返回对话", color = AnyHarnessColors.IceBlue, fontSize = 13.sp)
                                    }
                                }
                                Box(Modifier.weight(1f).fillMaxWidth()) {
                                    when (module) {
                                        "queue" -> Column {
                                            QueuedMessagesBar(queue, model::steerQueuedMessage, model::retryIndeterminateMessage, model::editQueuedMessage, model::cancelQueuedMessage)
                                        }
                                        "model", "modes" -> Column {
                                            Text(stringResource(R.string.harness_model_note), fontSize = 12.sp, color = Color(0xFF94A3B8))
                                            SessionConfigSheetContent(
                                                config,
                                                model::setPermissionMode,
                                                { chosen ->
                                                    prefs.saveModel(state.flavor ?: "", chosen)
                                                    model.setModel(chosen)
                                                },
                                                model::setEffort,
                                            )
                                        }
                                        "files" -> ComputerFiles(hub, model) { module = "" }
                                        "agent" -> AgentMenu(hub, model, prefs, onSettings = { module = "settings" }, onSelected = { module = "" })
                                        "settings" -> CapsuleSettings(hub, model, prefs) {}
                                        "context" -> Text(
                                            stringResource(
                                                R.string.harness_context_detail,
                                                state.contextUsage?.used?.toString() ?: stringResource(R.string.harness_unknown),
                                                state.contextUsage?.budget?.toString() ?: stringResource(R.string.harness_window_unknown),
                                            ),
                                            Modifier.padding(10.dp),
                                        )
                                        "usage" -> CapsuleUsage(hub)
                                    }
                                }
                            }

                            // ======================== States 2 & 3: Overview / Input ==
                            else -> Box(Modifier.fillMaxSize()) {
                                Column(Modifier.fillMaxSize()) {
                                    Box(Modifier.fillMaxWidth().weight(1f)) {
                                        ChatTranscript(
                                            state, paging, jump, jumping,
                                            model::readingViewportChanged, model::historyLaidOut,
                                            model::loadOlder, model::jumpToLatest,
                                            onTailDisplayed = model::markDisplayed,
                                            listState = transcriptList, readingState = reading,
                                        )
                                    }
                                    state.contextUsage?.usedPercent?.let { used ->
                                        LinearProgressIndicator(
                                            progress = { used / 100f },
                                            modifier = Modifier.fillMaxWidth().height(2.5.dp).clickable { module = "context" },
                                            color = AnyHarnessColors.IceBlue.copy(alpha = 0.8f),
                                            trackColor = Color(0x28FFFFFF),
                                        )
                                    }
                                    if (activeRequest != null) {
                                        Surface(
                                            onClick = { module = "request" },
                                            shape = RoundedCornerShape(10.dp),
                                            color = AnyHarnessColors.AmberTint,
                                            border = BorderStroke(1.dp, AnyHarnessColors.Amber.copy(alpha = 0.55f)),
                                            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                                        ) {
                                            Text(
                                                (if (isQuestionDetailsTool(activeRequest.value.tool)) "等待回答" else "等待审批") +
                                                    " · ${activeRequest.value.tool} · 点击处理",
                                                color = AnyHarnessColors.Amber,
                                                fontSize = 12.sp,
                                                fontWeight = FontWeight.SemiBold,
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                            )
                                        }
                                    }
                                    val scheduledCooldownRows = remember(queue) { queue.filter { it.scheduledAt != null } }
                                    val regularQueuedRows = remember(queue) { queue.filter { it.scheduledAt == null } }
                                    if (scheduledCooldownRows.isNotEmpty()) {
                                        app.hapi.companion.feature.chat.composer.CooldownCountdownBar(
                                            rows = scheduledCooldownRows,
                                            onCancel = model::cancelQueuedMessage,
                                        )
                                    }
                                    if (regularQueuedRows.isNotEmpty()) {
                                        QueuedMessagesBar(
                                            rows = regularQueuedRows,
                                            onSteer = model::steerQueuedMessage,
                                            onRetry = model::retryIndeterminateMessage,
                                            onEdit = model::editQueuedMessage,
                                            onCancel = model::cancelQueuedMessage,
                                        )
                                    }
                                    if (hasQueueDraft) {
                                        TextButton(onClick = model::switchQueueDraft, contentPadding = PaddingValues(horizontal = 4.dp)) {
                                            Text(if (editing) stringResource(R.string.harness_editing_return) else stringResource(R.string.harness_editing_continue), fontSize = 12.sp)
                                        }
                                    }
                                    app.hapi.companion.feature.chat.composer.QuoteDraftBar(model)
                                    HorizontalDivider(color = Color(0x18FFFFFF), modifier = Modifier.padding(bottom = 6.dp))
                                    val allowedSlash = remember(state.flavor) { prefs.list("commands:${state.flavor.orEmpty()}") }
                                    val effectiveSlashSuggestions = remember(slashSuggestions, allowedSlash) {
                                        if (allowedSlash.isEmpty()) slashSuggestions
                                        else slashSuggestions.filter { it.name in allowedSlash }
                                    }
                                    ChatComposer(
                                        state = composer.copy(isSending = composer.isSending || !ready),
                                        supportsSteer = config.supportsSteer,
                                        onTextChange = model::onComposerChange,
                                        onSend = { popoverMenuOpen = false; model.sendMessage() },
                                        onSendSteer = { popoverMenuOpen = false; model.sendMessage(steer = true) },
                                        onAbort = model::abortSession,
                                        attachments = attachments,
                                        onAddAttachment = { popoverMenuOpen = !popoverMenuOpen },
                                        onAttachmentRemove = model.attachments::remove,
                                        onAttachmentRetry = model.attachments::retry,
                                        compact = true,
                                        referencesPresent = quotes.isNotEmpty(),
                                        slashSuggestions = effectiveSlashSuggestions,
                                        onSlashCommandSelected = model::selectSlashCommand,
                                    )
                                }

                                // Clean 4-item linear vector `+` popover menu (DESIGN.md #arch-island §7.3)
                                if (popoverMenuOpen) {
                                    Surface(
                                        shape = RoundedCornerShape(16.dp),
                                        color = Color(0xF51E1C19),
                                        border = BorderStroke(0.75.dp, Color(0x2EEFE9DD)),
                                        shadowElevation = 10.dp,
                                        modifier = Modifier
                                            .align(Alignment.BottomStart)
                                            .padding(bottom = 54.dp, start = 2.dp)
                                            .width(204.dp),
                                    ) {
                                        Column(Modifier.padding(vertical = 4.dp)) {
                                            PopoverVectorMenuRow(PhotoGlyph, "发图片 / 截图") {
                                                popoverMenuOpen = false
                                                onOpen()
                                            }
                                            HorizontalDivider(color = Color(0x18EFE9DD))
                                            PopoverVectorMenuRow(MentionAtGlyph, "引用目录文件 (@)") {
                                                popoverMenuOpen = false
                                                module = "files"
                                            }
                                            HorizontalDivider(color = Color(0x18EFE9DD))
                                            PopoverVectorMenuRow(WindowStatusGlyph, "切换模型 / 权限") {
                                                popoverMenuOpen = false
                                                model.loadModelOptions()
                                                module = "model"
                                            }
                                            HorizontalDivider(color = Color(0x18EFE9DD))
                                            PopoverVectorMenuRow(PlusGlyph, "同目录新建窗口") {
                                                popoverMenuOpen = false
                                                val machine = detail?.metadata?.machineId
                                                val path = detail?.metadata?.path
                                                if (!machine.isNullOrBlank() && !path.isNullOrBlank()) {
                                                    chooseTaskAgent(machine, path)
                                                } else {
                                                    module = "tasks"
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun GlassHeaderIcon(symbol: String, tint: Color = Color(0xFFE6DFD3), onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(symbol, color = tint, fontSize = 15.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun PopoverVectorMenuRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    tint: Color = Color(0xFFEFE9DD),
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = tint.copy(alpha = 0.85f),
            modifier = Modifier.size(16.dp),
        )
        Text(label, color = tint, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Text("›", color = Color(0x66EFE9DD), fontSize = 14.sp)
    }
}

@Composable
internal fun actionLabel(action: String) = when (action) {
    "files" -> stringResource(R.string.harness_files); "model" -> stringResource(R.string.harness_model); "agent" -> stringResource(R.string.harness_agent); "modes" -> stringResource(R.string.harness_modes); "usage" -> stringResource(R.string.harness_usage)
    "open" -> stringResource(R.string.harness_open); "reply" -> stringResource(R.string.harness_reply); "approval" -> stringResource(R.string.harness_approval); "stop" -> stringResource(R.string.harness_stop); "resume" -> stringResource(R.string.harness_resume); else -> action
}

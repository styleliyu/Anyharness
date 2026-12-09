package app.hapi.companion.feature.chat

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import app.hapi.companion.R
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.diff.SessionDiffPanel
import app.hapi.companion.feature.diff.fetchSessionGitChanges
import app.hapi.companion.feature.home.AgentFlavorBadge
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.home.taskStatusLabel
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchDialog
import app.hapi.companion.feature.taskwatch.TaskWatchRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchService
import app.hapi.protocol.catalog.ModelCatalog
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.companion.feature.chat.attachments.AttachmentPreparer
import app.hapi.companion.feature.chat.attachments.CameraCapture
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.composer.ChatComposer
import app.hapi.companion.feature.chat.composer.GitBranchGlyph
import app.hapi.companion.feature.chat.composer.QueuedMessagesBar
import app.hapi.companion.feature.chat.composer.WindowStatusGlyph
import app.hapi.companion.feature.files.FolderGlyph
import app.hapi.companion.feature.sessions.DeleteSessionDialog
import app.hapi.companion.feature.sessions.RenameSessionDialog
import app.hapi.companion.ui.markdown.LocalMarkdownRenderCache
import app.hapi.companion.ui.markdown.LocalMarkdownLinkHandler
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.wire.HarnessTask
import app.hapi.protocol.chat.buildMessageMetadataLabels
import app.hapi.protocol.chat.messageMetadataForBlock
import java.io.File
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Pending camera capture across rotation/process death: uri + scratch path. */
private val CameraCaptureSaver = listSaver<CameraCapture?, String>(
    save = { capture ->
        if (capture == null) emptyList() else listOf(capture.uri.toString(), capture.file.absolutePath)
    },
    restore = { saved ->
        if (saved.size < 2) null else CameraCapture(Uri.parse(saved[0]), File(saved[1]))
    },
)

/** Conversation destination. ChatHost owns the shared session and reader navigation. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatScreen(
    viewModel: ChatViewModel,
    media: ChatMedia,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    snackbarHostState: SnackbarHostState = remember { SnackbarHostState() },
    /** Top-bar folder icon → session files browser (B-M4c). */
    onOpenFiles: () -> Unit = {},
    /** Markdown file citations → file viewer (full mode; optional line hint). */
    onOpenFile: (path: String, line: Int?) -> Unit = { _, _ -> },
    transcriptList: androidx.compose.foundation.lazy.LazyListState = androidx.compose.foundation.lazy.rememberLazyListState(),
    readingState: TranscriptReadingState = rememberTranscriptReadingState(viewModel.sessionId),
    task: HarnessTask? = null,
    hub: HubGraph? = null,
    onOpenProjectTask: (HarnessTask) -> Unit = {},
    onOpenRequestSession: (String) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsState()
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycleState.isAtLeast(Lifecycle.State.RESUMED)
    val reconnecting by viewModel.reconnecting.collectAsState()
    val historyPaging by viewModel.historyPaging.collectAsState()
    val jumpToken by viewModel.jumpToken.collectAsState()
    val jumpingLatest by viewModel.jumpingLatest.collectAsState()
    val codexPlanActions by viewModel.codexPlanActions.collectAsState()
    val queuedRows by viewModel.queuedRows.collectAsState()
    val configState by viewModel.config.collectAsState()
    val toolbarHeight = maxOf(60.dp, with(LocalDensity.current) { 22.sp.toDp() + 16.sp.toDp() } + 14.dp)
    var configSheetSection by remember { mutableStateOf<ConfigSheetSection?>(null) }
    var windowPopoverOpen by remember { mutableStateOf(false) }
    var renameDialogOpen by remember { mutableStateOf(false) }
    var deleteDialogOpen by remember { mutableStateOf(false) }
    var archiveConfirmOpen by remember { mutableStateOf(false) }
    var chatSearchOpen by rememberSaveable(viewModel.sessionId) { mutableStateOf(false) }
    var chatSearchQuery by rememberSaveable(viewModel.sessionId) { mutableStateOf("") }
    var chatSearchCursor by remember(viewModel.sessionId, chatSearchQuery) { mutableStateOf(0) }
    var watchDialogOpen by remember { mutableStateOf(false) }
    var projectTasksOpen by remember { mutableStateOf(false) }
    var resultsOpen by remember { mutableStateOf(false) }
    var cooldownDialogOpen by remember { mutableStateOf(false) }
    var projectFilePickerOpen by remember { mutableStateOf(false) }
    var inlineImagePreview by remember(viewModel.sessionId) {
        mutableStateOf<app.hapi.companion.feature.chat.attachments.InlineImagePreviewState?>(null)
    }
    val onOpenInlinePreview = remember(viewModel.sessionId) {
        { preview: app.hapi.companion.feature.chat.attachments.InlineImagePreviewState ->
            inlineImagePreview = preview
        }
    }
    var showChangesTab by rememberSaveable(viewModel.sessionId) { mutableStateOf(false) }
    // Intercept system back inside Changes/Diff or in-chat search so it returns to conversation first (B14).
    BackHandler(enabled = showChangesTab || chatSearchOpen) {
        if (showChangesTab) {
            showChangesTab = false
        } else if (chatSearchOpen) {
            chatSearchOpen = false
            chatSearchQuery = ""
        }
    }
    var gitChanges by remember(viewModel.sessionId) { mutableStateOf<GitStatusFiles?>(null) }
    var gitChangesLoading by remember(viewModel.sessionId) { mutableStateOf(false) }
    var gitChangesError by remember(viewModel.sessionId) { mutableStateOf<String?>(null) }
    var gitRefreshTick by remember(viewModel.sessionId) { mutableStateOf(0) }
    val queueBusy by viewModel.queueBusy.collectAsState()
    val bridgeMismatch by viewModel.bridgeMismatch.collectAsState()
    val agyBridgeOffline by viewModel.agyBridgeOffline.collectAsState()
    var agyRelaunchConfirmOpen by remember { mutableStateOf(false) }
    val editingQueue by viewModel.editingQueue.collectAsState()
    val hasQueueDraft by viewModel.hasQueueDraft.collectAsState()
    val appGraph = LocalAppGraph.current
    val quickPrompts by appGraph.quickPrompts.collectAsState()
    val activeHubGraph by appGraph.activeHubGraph.collectAsState()
    val chatSearchMatches = remember(state.blocks, chatSearchQuery, chatSearchOpen) {
        if (!chatSearchOpen || chatSearchQuery.isBlank()) emptyList()
        else TranscriptExporter.findMatchingBlockIndices(state.blocks, chatSearchQuery)
    }
    val pendingApprovalIndex = remember(state.blocks) {
        TranscriptExporter.findFirstPendingApprovalIndex(state.blocks)
    }
    val effectiveHub = hub ?: activeHubGraph
    var cachedUsageSummary by remember(effectiveHub?.hubUrl) {
        mutableStateOf<Pair<Long, app.hapi.protocol.wire.UsageSummaryResponse>?>(null)
    }
    LaunchedEffect(windowPopoverOpen, effectiveHub) {
        val currentHub = effectiveHub ?: return@LaunchedEffect
        if (!windowPopoverOpen) return@LaunchedEffect
        val now = System.currentTimeMillis()
        val cached = cachedUsageSummary
        if (cached != null && now - cached.first < 60_000L) return@LaunchedEffect
        runCatching {
            currentHub.session.api.getUsageSummary(
                range = "7d",
                timeZone = java.util.TimeZone.getDefault().id,
            )
        }.onSuccess { summary ->
            cachedUsageSummary = System.currentTimeMillis() to summary
        }
    }
    val islandEnabled by HarnessPrefsRuntime.islandEnabled.collectAsState()
    val watchTarget by TaskWatchRuntime.target.collectAsState()
    val isWatchedOnIsland = islandEnabled && activeHubGraph != null &&
        watchTarget?.hubUrl == activeHubGraph?.hubUrl &&
        watchTarget?.sessionId == viewModel.sessionId
    LaunchedEffect(effectiveHub, viewModel.sessionId, showChangesTab, gitRefreshTick) {
        val currentHub = effectiveHub ?: return@LaunchedEffect
        // Never fire a git-status RPC on initial chat open; fetch lazily only when viewing the Changes tab.
        if (!showChangesTab) return@LaunchedEffect
        if (gitChanges != null && gitRefreshTick == 0) return@LaunchedEffect
        gitChangesLoading = true
        val (status, err) = fetchSessionGitChanges(currentHub, viewModel.sessionId)
        gitChanges = status
        gitChangesError = err
        gitChangesLoading = false
    }
    if (watchDialogOpen) activeHubGraph?.let { active ->
        TaskWatchDialog(active.hubUrl, viewModel.sessionId, task?.taskId) { watchDialogOpen = false }
    }

    DisposableEffect(viewModel) {
        viewModel.setTranscriptVisible(true)
        onDispose { viewModel.setTranscriptVisible(false) }
    }
    LaunchedEffect(viewModel, foreground) { if (foreground) viewModel.markEntered() }

    LaunchedEffect(foreground, state.readThroughRevision, state.isSyncingTail, state.warning) {
        if (foreground && state.blocks.isEmpty() && !state.hasMore) {
            viewModel.markDisplayed(state.readThroughRevision, state.renderedReadState)
        }
    }

    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    // --------------------------------------------------------- attachments --
    val preparer = remember { AttachmentPreparer(context) }

    /** Read + policy-apply one pick, then hand it to the upload tray. */
    suspend fun ingestUri(uri: Uri) {
        when (val result = preparer.prepare(uri)) {
            is PrepareResult.Ready -> viewModel.attachments.add(result.attachment)
            is PrepareResult.TooLarge -> snackbarHostState.showSnackbar(
                context.getString(R.string.chat_notice_attachment_too_large, result.filename),
            )
            is PrepareResult.Unreadable -> snackbarHostState.showSnackbar(
                context.getString(R.string.chat_notice_attachment_unreadable, result.filename),
            )
        }
    }

    fun ingestUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        scope.launch { uris.forEach { ingestUri(it) } }
    }

    val photoPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(),
    ) { uris -> ingestUris(uris) }
    val documentPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris -> ingestUris(uris) }

    // The camera app may rotate/kill us while open — keep the scratch target.
    var pendingCapture by rememberSaveable(stateSaver = CameraCaptureSaver) {
        mutableStateOf<CameraCapture?>(null)
    }
    val takePictureLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture(),
    ) { success ->
        val capture = pendingCapture
        pendingCapture = null
        if (capture == null) return@rememberLauncherForActivityResult
        if (!success) {
            capture.discard()
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            ingestUri(capture.uri)
            capture.discard()
        }
    }

    fun launchCamera() {
        val capture = preparer.newCameraCapture()
        pendingCapture = capture
        takePictureLauncher.launch(capture.uri)
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            launchCamera()
        } else {
            scope.launch {
                snackbarHostState.showSnackbar(context.getString(R.string.chat_notice_camera_permission))
            }
        }
    }
    val onTakePhoto: () -> Unit = {
        // The manifest declares CAMERA (QR pairing), which makes the runtime
        // grant mandatory for ACTION_IMAGE_CAPTURE too.
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) launchCamera() else cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
    }

    val interactions = remember(state.flavor, state.permissionOverrides, codexPlanActions, viewModel) {
        ChatInteractions(
            flavor = state.flavor,
            permissionOverrides = state.permissionOverrides,
            resolvePermission = viewModel::resolvePermission,
            retryFailedMessage = viewModel::retryFailedMessage,
            codexPlanActions = codexPlanActions,
            implementCodexPlan = viewModel::implementCodexPlan,
            continueCodexPlan = viewModel::continueCodexPlan,
            quoteText = viewModel::addQuote,
        )
    }

    val changeCount = (gitChanges?.totalStaged ?: 0) + (gitChanges?.totalUnstaged ?: 0)
    val modelPillLabel = remember(configState) { buildModelPillLabel(configState) }
    val activePermissionMode = remember(configState) { resolveActivePermissionMode(configState) }
    val permissionSwitchWithheld = configState.flavor == "copilot" && configState.controlledByUser
    val permissionPillLabel = remember(configState, activePermissionMode, permissionSwitchWithheld) {
        if (configState.permissionModes.isEmpty() || permissionSwitchWithheld) null
        else activePermissionMode?.let(::compactPermissionLabel) ?: (configState.permissionMode ?: "默认审批")
    }

    fun copyToClipboard(label: String, text: String) {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        clipboard?.setPrimaryClip(ClipData.newPlainText(label, text))
        scope.launch { snackbarHostState.showSnackbar("已复制$label") }
    }

    fun exportMarkdownTranscript() {
        val markdown = TranscriptExporter.exportToMarkdown(
            title = state.header.title,
            flavor = state.flavor,
            blocks = state.blocks,
        )
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = "text/markdown"
            putExtra(Intent.EXTRA_SUBJECT, "${state.header.title}.md")
            putExtra(Intent.EXTRA_TEXT, markdown)
        }
        val chooser = Intent.createChooser(shareIntent, "分享 / 导出对话 (.md)")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(chooser) }
            .onFailure { copyToClipboard("对话 Markdown", markdown) }
    }

    fun toggleWatchOnIsland(enabled: Boolean) {
        val active = activeHubGraph ?: return
        if (!enabled || !islandEnabled) {
            TaskWatchService.stop(context)
            return
        }
        val canOverlay = Settings.canDrawOverlays(context)
        val canNotify = NotificationManagerCompat.from(context).areNotificationsEnabled()
        if (canOverlay && canNotify) {
            runCatching {
                TaskWatchService.start(context, active.hubUrl, viewModel.sessionId, overlay = true, taskId = task?.taskId)
                Toast.makeText(context, "灵动岛已开启，切到后台自动浮现", Toast.LENGTH_SHORT).show()
            }.onFailure {
                watchDialogOpen = true
            }
        } else {
            watchDialogOpen = true
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TopAppBar(
                expandedHeight = toolbarHeight,
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    titleContentColor = MaterialTheme.colorScheme.onBackground,
                ),
                navigationIcon = {
                    IconButton(
                        onClick = {
                            when {
                                showChangesTab -> showChangesTab = false
                                chatSearchOpen -> {
                                    chatSearchOpen = false
                                    chatSearchQuery = ""
                                }
                                else -> onBack()
                            }
                        },
                    ) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.chat_back))
                    }
                },
                title = {
                    val header = task?.let { state.header.copy(title = it.title, subtitle = taskStatusLabel(it.status)) } ?: state.header
                    ChatTitle(header, state.flavor, reconnecting, viewModel::retry)
                },
                actions = {
                    if (effectiveHub != null) {
                        ChatModePill(
                            label = if (showChangesTab) "返回对话" else if (changeCount > 0) "改动 $changeCount" else "改动",
                            selected = showChangesTab,
                            onClick = {
                                showChangesTab = !showChangesTab
                                if (showChangesTab) gitRefreshTick++
                            },
                        )
                        Spacer(Modifier.width(4.dp))
                    }
                    Box(modifier = Modifier.padding(end = 6.dp)) {
                        Surface(
                            onClick = { windowPopoverOpen = true },
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Box(
                                modifier = Modifier.size(34.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = WindowStatusGlyph,
                                    contentDescription = stringResource(R.string.chat_session_actions),
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                        WindowStatusPopover(
                            expanded = windowPopoverOpen,
                            onDismiss = { windowPopoverOpen = false },
                            header = state.header,
                            flavor = state.flavor,
                            gitChanges = gitChanges,
                            contextUsage = state.contextUsage,
                            usageSummary = cachedUsageSummary?.second,
                            islandEnabled = islandEnabled,
                            isWatchedOnIsland = isWatchedOnIsland,
                            onToggleWatchOnIsland = ::toggleWatchOnIsland,
                            onCopyPath = { path -> copyToClipboard("完整路径", path) },
                            onCopySessionId = { id -> copyToClipboard("会话 ID", id) },
                            onOpenFiles = {
                                windowPopoverOpen = false
                                onOpenFiles()
                            },
                            onOpenChatSearch = {
                                windowPopoverOpen = false
                                showChangesTab = false
                                chatSearchOpen = true
                            },
                            onJumpToTop = {
                                windowPopoverOpen = false
                                showChangesTab = false
                                readingState.followsTail = false
                                scope.launch { runCatching { transcriptList.animateScrollToItem(0) } }
                            },
                            onJumpToPendingApproval = pendingApprovalIndex?.let { idx ->
                                {
                                    windowPopoverOpen = false
                                    showChangesTab = false
                                    readingState.followsTail = false
                                    scope.launch { runCatching { transcriptList.animateScrollToItem(idx) } }
                                }
                            },
                            onExportMarkdown = {
                                windowPopoverOpen = false
                                exportMarkdownTranscript()
                            },
                            onArchive = if (effectiveHub != null && state.header.active) {
                                {
                                    windowPopoverOpen = false
                                    archiveConfirmOpen = true
                                }
                            } else null,
                            onRename = {
                                windowPopoverOpen = false
                                renameDialogOpen = true
                            },
                            onReopen = {
                                windowPopoverOpen = false
                                viewModel.reopenSession()
                            },
                            onDelete = {
                                windowPopoverOpen = false
                                deleteDialogOpen = true
                            },
                        )
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            app.hapi.companion.ui.theme.ReadingColumn {
                state.managedIdentity?.let { identity ->
                    Text((if (identity.role == "worker") "工作成员 · " else "主 Agent · ") + identity.memberId.take(8) + " · 任务 " + identity.taskId.take(8) + "；审批仅对应下方当前请求",
                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.labelSmall)
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .imePadding(),
                ) {
                    if (configState.taskControlPhase != null && configState.taskControlPhase != "synced") {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("任务控制待确认，草稿已保留", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                            TextButton(enabled = !queueBusy, onClick = { viewModel.controlQueue("query") }) { Text("查询原操作") }
                            if (configState.taskControlPhase == "unknown") TextButton(enabled = !queueBusy,
                                onClick = { viewModel.controlQueue("stop-new") }) { Text("停止当前任务") }
                        }
                    }
                    if (configState.runtimeStatus in listOf("partial", "unknown") || configState.catalogRefreshPending) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(if (configState.catalogRefreshPending) "模型目录刷新中，草稿已保留" else "设置尚未确认，后续输入已暂停", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = { configSheetSection = ConfigSheetSection.ALL }) { Text("核对设置") }
                        }
                    }
                    agyBridgeOffline?.let { offline ->
                        AgyBridgeOfflineBar(
                            state = offline,
                            onRequestRelaunch = { agyRelaunchConfirmOpen = true },
                            onDismiss = viewModel::dismissAgyBridgeOffline,
                        )
                    }
                    bridgeMismatch?.let { mismatch ->
                        BridgeMismatchBar(
                            mismatch = mismatch,
                            onFallbackCli = viewModel::fallbackToHeadlessCli,
                            onDismiss = viewModel::dismissBridgeMismatch,
                        )
                    }
                    // Dormant desktop sessions are NOT broken — omit false-positive BridgeDisconnectedBar (B13).
                    val scheduledCooldownRows = remember(queuedRows) { queuedRows.filter { it.scheduledAt != null } }
                    val regularQueuedRows = remember(queuedRows) { queuedRows.filter { it.scheduledAt == null } }
                    if (scheduledCooldownRows.isNotEmpty()) {
                        app.hapi.companion.feature.chat.composer.CooldownCountdownBar(
                            rows = scheduledCooldownRows,
                            onCancel = viewModel::cancelQueuedMessage,
                        )
                    }
                    QueuedMessagesBar(
                        rows = regularQueuedRows,
                        onSteer = viewModel::steerQueuedMessage,
                        onRetry = viewModel::retryIndeterminateMessage,
                        onEdit = viewModel::editQueuedMessage,
                        onCancel = viewModel::cancelQueuedMessage,
                    )
                    if (hasQueueDraft) TextButton(onClick = viewModel::switchQueueDraft) {
                        Text(if (editingQueue) stringResource(R.string.harness_normal_draft) else stringResource(R.string.harness_edit_continue))
                    }
                    if (state.contextUsage?.warning == ContextUsageWarning.CRITICAL) {
                        ContextUsageChip(indicator = state.contextUsage)
                    }
                    // Non-blocking 1440px high-res image preview panel docked right above composer (B19, B20).
                    AnimatedVisibility(visible = inlineImagePreview != null) {
                        inlineImagePreview?.let { previewState ->
                            app.hapi.companion.feature.chat.attachments.InlineImagePreviewPanel(
                                state = previewState,
                                onClose = { inlineImagePreview = null },
                            )
                        }
                    }
                    app.hapi.companion.feature.chat.composer.QuoteDraftBar(viewModel)
                    CompositionLocalProvider(
                        app.hapi.companion.feature.chat.attachments.LocalInlineImagePreview provides onOpenInlinePreview,
                    ) {
                        ChatComposerHost(
                            viewModel = viewModel,
                            supportsSteer = configState.supportsSteer,
                            modelPillLabel = modelPillLabel,
                            onOpenModelPicker = if (modelPillLabel != null) {
                                { configSheetSection = ConfigSheetSection.MODEL }
                            } else {
                                null
                            },
                            permissionPillLabel = permissionPillLabel,
                            permissionPillTone = activePermissionMode?.tone,
                            onOpenPermissionPicker = if (permissionPillLabel != null) {
                                { configSheetSection = ConfigSheetSection.PERMISSION }
                            } else {
                                null
                            },
                            onPickPhotos = {
                                photoPickerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo),
                                )
                            },
                            onTakePhoto = onTakePhoto,
                            onPickFiles = { documentPickerLauncher.launch(arrayOf("*/*")) },
                            onInsertMention = if (effectiveHub != null) {
                                { projectFilePickerOpen = true }
                            } else {
                                {
                                    val current = viewModel.composer.value.text
                                    val prefix = if (current.isEmpty() || current.last().isWhitespace()) "" else " "
                                    val next = "$current$prefix@"
                                    viewModel.onComposerChange(next, next.length, next.length)
                                }
                            },
                            onOpenCooldownResume = { cooldownDialogOpen = true },
                            quickPrompts = quickPrompts,
                        )
                    }
                }
            }
        },
    ) { padding ->
        val questionDraftStorage = remember(activeHubGraph, viewModel.sessionId) {
            activeHubGraph?.let {
                app.hapi.companion.feature.chat.composer.QuestionDraftStorage(it.chatDrafts, viewModel.sessionId)
            }
        }
        CompositionLocalProvider(
            app.hapi.companion.feature.chat.composer.LocalQuestionDraftStorage provides questionDraftStorage,
            LocalMarkdownRenderCache provides viewModel.markdownCache,
            LocalChatMedia provides media,
            LocalMarkdownLinkHandler provides rememberChatLinkHandler(onOpenFile = onOpenFile),
            LocalChatInteractions provides interactions,
            app.hapi.companion.feature.chat.attachments.LocalInlineImagePreview provides onOpenInlinePreview,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f))
                if (chatSearchOpen && !showChangesTab) {
                    Surface(
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            OutlinedTextField(
                                value = chatSearchQuery,
                                onValueChange = {
                                    chatSearchQuery = it
                                    chatSearchCursor = 0
                                },
                                singleLine = true,
                                placeholder = { Text("搜索当前对话…", style = MaterialTheme.typography.bodySmall) },
                                textStyle = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(10.dp),
                            )
                            val countText = if (chatSearchMatches.isEmpty()) "0/0"
                            else "${(chatSearchCursor.coerceIn(0, chatSearchMatches.lastIndex)) + 1}/${chatSearchMatches.size}"
                            Text(
                                text = countText,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 4.dp),
                            )
                            IconButton(
                                enabled = chatSearchMatches.isNotEmpty(),
                                onClick = {
                                    val next = if (chatSearchCursor <= 0) chatSearchMatches.lastIndex else chatSearchCursor - 1
                                    chatSearchCursor = next
                                    readingState.followsTail = false
                                    scope.launch { runCatching { transcriptList.animateScrollToItem(chatSearchMatches[next]) } }
                                },
                            ) {
                                Icon(Icons.Default.KeyboardArrowUp, contentDescription = "上一条匹配")
                            }
                            IconButton(
                                enabled = chatSearchMatches.isNotEmpty(),
                                onClick = {
                                    val next = if (chatSearchCursor >= chatSearchMatches.lastIndex) 0 else chatSearchCursor + 1
                                    chatSearchCursor = next
                                    readingState.followsTail = false
                                    scope.launch { runCatching { transcriptList.animateScrollToItem(chatSearchMatches[next]) } }
                                },
                            ) {
                                Icon(Icons.Default.KeyboardArrowDown, contentDescription = "下一条匹配")
                            }
                            IconButton(
                                onClick = {
                                    chatSearchOpen = false
                                    chatSearchQuery = ""
                                },
                            ) {
                                Icon(Icons.Default.Close, contentDescription = "关闭搜索")
                            }
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f))
                }
                Box(modifier = Modifier.weight(1f)) {
                    if (showChangesTab && effectiveHub != null) {
                        SessionDiffPanel(
                            hub = effectiveHub,
                            sessionId = viewModel.sessionId,
                            status = gitChanges,
                            loading = gitChangesLoading,
                            error = gitChangesError,
                            onRefresh = { gitRefreshTick++ },
                            onOpenAllFiles = onOpenFiles,
                            onOpenFile = onOpenFile,
                            blocks = state.blocks,
                            basePath = state.basePath,
                            onFillComposer = { text ->
                                val current = viewModel.composer.value.text
                                val merged = if (current.isBlank()) text else "$current\n\n$text"
                                viewModel.setComposerText(merged)
                                showChangesTab = false
                            },
                            onSendReview = { text ->
                                viewModel.setComposerText(text)
                                viewModel.sendMessage()
                                showChangesTab = false
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        when {
                            state.isInitialLoading -> InitialLoading()
                            state.loadFailed -> LoadFailed(onRetry = viewModel::retry)
                            state.blocks.isEmpty() && !state.hasMore -> EmptyChat()
                            else -> ChatTranscript(
                                state = state, paging = historyPaging, jumpToken = jumpToken,
                                jumpingLatest = jumpingLatest,
                                onViewport = viewModel::readingViewportChanged,
                                onLayout = viewModel::historyLaidOut,
                                foreground = foreground, onTailDisplayed = viewModel::markDisplayed,
                                onRetryHistory = viewModel::loadOlder,
                                onJumpToLatest = viewModel::jumpToLatest,
                                listState = transcriptList, readingState = readingState,
                                messageAggregates = state.messageAggregates,
                                onShowMessageInfo = {},
                            )
                        }
                        if (!state.loadFailed) state.warning?.let { warning ->
                            Box(Modifier.align(Alignment.TopCenter).padding(8.dp)) {
                                DegradedBanner(warning, viewModel::retry)
                            }
                        }
                    }
                }
            }
        }
    }

    configSheetSection?.let { activeSection ->
        SessionConfigSheet(
            config = configState,
            section = activeSection,
            onDismiss = { configSheetSection = null },
            onSetPermissionMode = { mode ->
                viewModel.setPermissionMode(mode)
                if (activeSection == ConfigSheetSection.PERMISSION) configSheetSection = null
            },
            onSetModel = viewModel::setModel,
            onSetEffort = viewModel::setEffort,
            onSetExecutionMode = viewModel::setExecutionMode,
            onSetSandbox = viewModel::setSandbox,
            onStartCodexDeviceAuth = viewModel::startCodexDeviceAuth,
            onDismissDeviceAuth = viewModel::dismissDeviceAuth,
            onRefreshModels = viewModel::refreshModelOptions,
            onConfirmActual = if (state.flavor == "pi") viewModel::confirmActualConfiguration else null,
            onLoadModelOptions = viewModel::loadModelOptions,
        )
    }
    if (renameDialogOpen) {
        RenameSessionDialog(
            initialName = task?.title ?: state.header.name ?: state.header.title,
            onConfirm = { name ->
                renameDialogOpen = false
                viewModel.renameSession(name)
            },
            onDismiss = { renameDialogOpen = false },
        )
    }
    if (projectTasksOpen && task != null && hub != null) {
        ProjectTaskSwitcher(hub, task, { projectTasksOpen = false }) { item ->
            projectTasksOpen = false
            onOpenProjectTask(item)
        }
    }
    if (resultsOpen && task != null) {
        val inspection = LocalChatInspection.current
        val tools = state.blocks.flatMap { block -> when (block) {
            is ToolCallBlock -> listOf(block)
            is ToolGroupBlock -> block.tools
            else -> emptyList()
        } }
        val recorded = tools.filter { it.tool.result != null && opensToolProcess(it) }.takeLast(5).asReversed()
        app.hapi.companion.ui.components.HapiModalBottomSheet(onDismissRequest = { resultsOpen = false }) {
            LazyColumn(contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)) {
                item { Text("任务结果", style = MaterialTheme.typography.titleLarge) }
                item {
                    TextButton(onClick = { resultsOpen = false; onOpenFiles() }) { Text("查看当前工作区变更与差异") }
                    Text("文件差异以当前工作区为准。", style = MaterialTheme.typography.bodySmall)
                }
                item { Text("当前对话中的命令与检查输出", Modifier.padding(top = 12.dp)) }
                if (recorded.isEmpty()) item { Text("已加载的对话中暂无可查看的命令输出。", style = MaterialTheme.typography.bodySmall) }
                items(recorded, key = { it.id }) { block ->
                    TextButton(onClick = { resultsOpen = false; inspection?.openTool(block.id) }) {
                        Text(block.tool.description ?: block.tool.nativeTitle ?: block.tool.name, maxLines = 2)
                    }
                }
                item { Text("待处理请求", Modifier.padding(top = 12.dp)) }
                val requests = task.status?.requests
                if (requests.isNullOrEmpty()) item { Text(if (requests == null) "待同步" else "暂无", style = MaterialTheme.typography.bodySmall) }
                items(requests.orEmpty(), key = { it.sessionId + ":" + it.requestId }) { request ->
                    TextButton(onClick = {
                        resultsOpen = false
                        if (request.sessionId != viewModel.sessionId) onOpenRequestSession(request.sessionId)
                        else tools.find { it.tool.permission?.id == request.requestId || it.tool.id == request.requestId }
                            ?.let { inspection?.openTool(it.id) }
                    }) {
                        Text((if (request.role == "worker") "协作成员 ${request.memberId.take(8)}" else "主成员") +
                            (if (request.kind == "permission") " · 审批" else " · 问题"))
                    }
                }
                items(task.members.filter { it.outcome == "failed" }, key = { it.memberId }) { member ->
                    Text(member.result?.take(500) ?: "成员 ${member.memberId.take(8)} 的执行失败", Modifier.padding(top = 8.dp))
                }
            }
        }
    }
    if (archiveConfirmOpen && effectiveHub != null) {
        AlertDialog(
            onDismissRequest = { archiveConfirmOpen = false },
            title = { Text("归档当前会话？") },
            text = { Text("归档将停止当前会话并移入工作台「已归档」分区，可随时恢复或永久删除。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        archiveConfirmOpen = false
                        scope.launch {
                            runCatching {
                                effectiveHub.sessionStore.archiveSession(viewModel.sessionId)
                                runCatching { effectiveHub.sessionStore.refresh() }
                            }.onSuccess {
                                onBack()
                            }.onFailure { failure ->
                                snackbarHostState.showSnackbar(failure.message ?: "归档失败")
                            }
                        }
                    },
                ) {
                    Text("确认归档", color = MaterialTheme.colorScheme.tertiary)
                }
            },
            dismissButton = {
                TextButton(onClick = { archiveConfirmOpen = false }) { Text("取消") }
            },
        )
    }
    if (agyRelaunchConfirmOpen && agyBridgeOffline != null) {
        val offline = agyBridgeOffline!!
        AlertDialog(
            onDismissRequest = { agyRelaunchConfirmOpen = false },
            title = { Text("在电脑上重挂调试端口（${offline.port}）？") },
            text = {
                Text(
                    "将尝试先正常关闭电脑端 Antigravity（不强制杀进程），并仅在 127.0.0.1:${offline.port} 挂载调试端口重启，随后即可继续在原桌面会话中对话。其它应用不受影响。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        agyRelaunchConfirmOpen = false
                        viewModel.relaunchAgyBridge(forceHungTray = false)
                    },
                ) {
                    Text("确认重挂", color = MaterialTheme.colorScheme.primary)
                }
            },
            dismissButton = {
                TextButton(onClick = { agyRelaunchConfirmOpen = false }) { Text("取消") }
            },
        )
    }
    if (agyBridgeOffline?.requiresForceConfirm == true) {
        val offline = agyBridgeOffline!!
        AlertDialog(
            onDismissRequest = { viewModel.dismissAgyBridgeOffline() },
            title = { Text("优雅退出超时，是否强制清理托盘进程？") },
            text = {
                Text(
                    offline.statusHint
                        ?: "Antigravity 仍在系统托盘驻留且超过 6 秒未退出。仅在确认没有未保存操作时点击「强制清理并重启」。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = { viewModel.relaunchAgyBridge(forceHungTray = true) },
                ) {
                    Text("强制清理并重启", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismissAgyBridgeOffline() }) { Text("取消") }
            },
        )
    }
    if (deleteDialogOpen) {
        val isActiveSession = state.header.active
        DeleteSessionDialog(
            sessionTitle = state.header.title,
            onConfirm = {
                deleteDialogOpen = false
                viewModel.deleteSession(force = isActiveSession)
            },
            onDismiss = { deleteDialogOpen = false },
        )
    }
    if (cooldownDialogOpen) {
        app.hapi.companion.feature.chat.composer.CooldownResumeDialog(
            onDismiss = { cooldownDialogOpen = false },
            onConfirm = { delayMs, prompt ->
                cooldownDialogOpen = false
                viewModel.scheduleCooldownResume(delayMs, prompt)
            },
        )
    }
    if (projectFilePickerOpen && effectiveHub != null) {
        ProjectFileReferenceDialog(
            hub = effectiveHub,
            sessionId = viewModel.sessionId,
            onDismiss = { projectFilePickerOpen = false },
            onSelectFile = { relativePath ->
                projectFilePickerOpen = false
                val current = viewModel.composer.value.text
                val prefix = if (current.isEmpty() || current.last().isWhitespace()) "" else " "
                val next = "$current$prefix@$relativePath "
                viewModel.onComposerChange(next, next.length, next.length)
            },
        )
    }
}

/**
 * Isolated composer host so per-keystroke [ChatViewModel.composer] updates only recompose
 * the input bar and never invalidate [ChatScreen] or [ChatTranscript] (Stage 2A).
 */
@Composable
private fun ChatComposerHost(
    viewModel: ChatViewModel,
    supportsSteer: Boolean,
    modelPillLabel: String?,
    onOpenModelPicker: (() -> Unit)?,
    permissionPillLabel: String?,
    permissionPillTone: app.hapi.protocol.catalog.PermissionModeTone?,
    onOpenPermissionPicker: (() -> Unit)?,
    onPickPhotos: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
    onInsertMention: () -> Unit,
    onOpenCooldownResume: () -> Unit,
    quickPrompts: List<String>,
) {
    val composerState by viewModel.composer.collectAsState()
    val pendingSchedule by viewModel.pendingSchedule.collectAsState()
    val quotes by viewModel.quotes.collectAsState()
    val slashSuggestions by viewModel.slashSuggestions.collectAsState()
    val mentionSuggestions by viewModel.mentionSuggestions.collectAsState()
    val attachmentItems by viewModel.attachments.items.collectAsState()

    ChatComposer(
        supportsSteer = supportsSteer,
        referencesPresent = quotes.isNotEmpty(),
        state = composerState,
        onTextChange = viewModel::onComposerChange,
        onSend = { viewModel.sendMessage() },
        onSendSteer = { viewModel.sendMessage(steer = true) },
        onAbort = viewModel::abortSession,
        attachments = attachmentItems,
        onAttachmentRetry = viewModel.attachments::retry,
        onAttachmentRemove = viewModel.attachments::remove,
        slashSuggestions = slashSuggestions,
        onSlashCommandSelected = viewModel::selectSlashCommand,
        mentionSuggestions = mentionSuggestions,
        onMentionSelected = viewModel::selectMentionSuggestion,
        pendingSchedule = pendingSchedule,
        onScheduleSelected = viewModel::setPendingSchedule,
        onClearSchedule = { viewModel.setPendingSchedule(null) },
        modelPillLabel = modelPillLabel,
        onOpenModelPicker = onOpenModelPicker,
        permissionPillLabel = permissionPillLabel,
        permissionPillTone = permissionPillTone,
        onOpenPermissionPicker = onOpenPermissionPicker,
        onPickPhotos = onPickPhotos,
        onTakePhoto = onTakePhoto,
        onPickFiles = onPickFiles,
        onInsertMention = onInsertMention,
        onOpenCooldownResume = onOpenCooldownResume,
        quickPrompts = quickPrompts,
        onSendQuickPrompt = { phrase ->
            viewModel.setComposerText(phrase)
            viewModel.sendMessage()
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ProjectTaskSwitcher(hub: HubGraph, current: HarnessTask, onDismiss: () -> Unit, onOpen: (HarnessTask) -> Unit) {
    val tasks = remember { emptyList<HarnessTask>() }
    var search by rememberSaveable { mutableStateOf("") }
    app.hapi.companion.ui.components.HapiModalBottomSheet(onDismissRequest = onDismiss) {
        LazyColumn(contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)) {
            item { OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text("搜索同项目任务") }) }
            val matches = tasks.filter { it.title.contains(search, ignoreCase = true) }
            if (matches.isEmpty()) item { Text("没有匹配的任务", Modifier.padding(8.dp)) }
            items(matches, key = { it.taskId }) { task ->
                androidx.compose.material3.ListItem(
                    headlineContent = { Text(task.title, maxLines = 2) },
                    supportingContent = { Text(if (task.taskId == current.taskId) "当前任务" else taskStatusLabel(task.status)) },
                    modifier = Modifier.clickable(enabled = task.taskId != current.taskId) { onOpen(task) })
            }
        }
    }
}

/**
 * Tier 2 compact window status popover (mirrors desktop top-right popover):
 * workspace + git branch/diff stats, copyable full path, hidden metadata
 * (`ctx`, origin, native session ID), background Dynamic Island toggle, and
 * window lifecycle actions.
 */
@Composable
private fun WindowStatusPopover(
    expanded: Boolean,
    onDismiss: () -> Unit,
    header: ChatHeaderUi,
    flavor: String?,
    gitChanges: GitStatusFiles?,
    contextUsage: ContextUsageIndicator?,
    usageSummary: app.hapi.protocol.wire.UsageSummaryResponse?,
    islandEnabled: Boolean,
    isWatchedOnIsland: Boolean,
    onToggleWatchOnIsland: (Boolean) -> Unit,
    onCopyPath: (String) -> Unit,
    onCopySessionId: (String) -> Unit,
    onOpenFiles: () -> Unit,
    onOpenChatSearch: () -> Unit,
    onJumpToTop: () -> Unit,
    onJumpToPendingApproval: (() -> Unit)?,
    onExportMarkdown: () -> Unit,
    onArchive: (() -> Unit)?,
    onRename: () -> Unit,
    onReopen: () -> Unit,
    onDelete: () -> Unit,
) {
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(18.dp),
        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.widthIn(min = 268.dp, max = 296.dp),
    ) {
        // Workspace & branch summary
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val branch = gitChanges?.branch?.takeIf { it.isNotBlank() } ?: header.branch
            val project = header.projectName ?: "工作区"
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = GitBranchGlyph,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(15.dp),
                )
                Text(
                    text = if (branch != null) "$project · $branch" else project,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            val totalAdded = (gitChanges?.stagedFiles.orEmpty() + gitChanges?.unstagedFiles.orEmpty()).sumOf { it.linesAdded }
            val totalRemoved = (gitChanges?.stagedFiles.orEmpty() + gitChanges?.unstagedFiles.orEmpty()).sumOf { it.linesRemoved }
            if (totalAdded > 0 || totalRemoved > 0) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "+$totalAdded",
                        color = AnyHarnessColors.Emerald,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "-$totalRemoved",
                        color = AnyHarnessColors.CoralRed,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            val bridgeLabel = when {
                header.bridgeChannel == "desktop-bridge" && header.active -> "已同步至桌面"
                header.bridgeChannel == "desktop-bridge" && !header.active -> "桌面同步 · 待唤醒"
                header.active -> "后台运行"
                else -> null
            }
            if (bridgeLabel != null) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (header.bridgeChannel == "desktop-bridge" && header.active) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceContainerHighest
                    },
                ) {
                    Text(
                        text = if (header.bridgeTarget != null && header.bridgeChannel == "desktop-bridge") {
                            "$bridgeLabel · ${header.bridgeTarget}"
                        } else {
                            bridgeLabel
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = if (header.bridgeChannel == "desktop-bridge" && header.active) {
                            MaterialTheme.colorScheme.onPrimaryContainer
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
            header.fullPath?.takeIf { it.isNotBlank() }?.let { fullPath ->
                Text(
                    text = fullPath,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            onDismiss()
                            onCopyPath(fullPath)
                        }
                        .padding(vertical = 2.dp),
                )
            }
        }

        // Hidden session metadata + compact Context % & Codex 5h/7d or DSH Quota card (B12)
        val originLabel = when (header.sessionOrigin) {
            "local-gui" -> "来源：电脑本地桌面"
            "local-cli" -> "来源：电脑本地 CLI"
            else -> "来源：AnyHarness 远端操控"
        }
        val codexQuotas = usageSummary?.quotaWindows
            ?.filter { it.agent.equals("codex", ignoreCase = true) }
            .orEmpty()
        val dshBilling = usageSummary?.dshBilling
        val showQuotaSection = contextUsage != null ||
            (flavor == "codex" && codexQuotas.isNotEmpty()) ||
            (flavor == "dsh" && dshBilling != null && (dshBilling.lastBalance != null || dshBilling.todayUsage != null))

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = originLabel,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (showQuotaSection) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (contextUsage != null) {
                            val usedPct = contextUsage.usedPercent?.coerceIn(0, 100)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "上下文",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Text(
                                    text = buildString {
                                        if (usedPct != null) append("已用 $usedPct% · ")
                                        append(contextUsage.used)
                                        if (contextUsage.budget != null) append(" / ${contextUsage.budget}")
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = contextUsageColor(contextUsage.warning, MaterialTheme.hapi, MaterialTheme.colorScheme),
                                )
                            }
                            if (usedPct != null) {
                                androidx.compose.material3.LinearProgressIndicator(
                                    progress = { usedPct / 100f },
                                    modifier = Modifier.fillMaxWidth().height(5.dp),
                                    color = contextUsageColor(contextUsage.warning, MaterialTheme.hapi, MaterialTheme.colorScheme),
                                    trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                                )
                            }
                        }
                        if (flavor == "codex" && codexQuotas.isNotEmpty()) {
                            codexQuotas.forEach { win ->
                                val pct = win.usedPercent.coerceIn(0.0, 100.0)
                                val resetHint = app.hapi.companion.feature.settings.formatQuotaResetCountdown(win.resetsAt)
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = win.label,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Text(
                                        text = buildString {
                                            append("${String.format(java.util.Locale.US, "%.0f", pct)}%")
                                            if (resetHint != null) append(" · $resetHint")
                                        },
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (pct >= 85.0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                                androidx.compose.material3.LinearProgressIndicator(
                                    progress = { (pct / 100.0).toFloat() },
                                    modifier = Modifier.fillMaxWidth().height(5.dp),
                                    color = if (pct >= 85.0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                                    trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                                )
                            }
                        } else if (flavor == "dsh" && dshBilling != null) {
                            val symbol = if (dshBilling.currency.equals("USD", ignoreCase = true)) "$" else "¥"
                            val bal = dshBilling.lastBalance?.let { "$symbol${String.format(java.util.Locale.US, "%.2f", it)}" }
                            val today = dshBilling.todayUsage?.let { "$symbol${String.format(java.util.Locale.US, "%.2f", it)}" }
                            if (bal != null || today != null) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = "DSH 余额 ${bal ?: "—"}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                    if (today != null) {
                                        Text(
                                            text = "今日花费 $today",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            header.nativeSessionId?.takeIf { it.isNotBlank() }?.let { nativeId ->
                Text(
                    text = "原生会话 #${nativeId.take(12)}（点按复制）",
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.hapi.hint,
                    modifier = Modifier
                        .clickable {
                            onDismiss()
                            onCopySessionId(nativeId)
                        }
                        .padding(vertical = 2.dp),
                )
            }
        }

        if (islandEnabled) {
            HorizontalDivider(
                modifier = Modifier.padding(vertical = 4.dp),
                color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
            )

            // Background Dynamic Island watch switch
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onToggleWatchOnIsland(!isWatchedOnIsland) }
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                    Text("退后台关注至灵动岛", style = MaterialTheme.typography.bodyMedium)
                    Text(
                        "切出主软件后自动浮现追踪",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(
                    checked = isWatchedOnIsland,
                    onCheckedChange = onToggleWatchOnIsland,
                )
            }
        }

        HorizontalDivider(
            modifier = Modifier.padding(vertical = 4.dp),
            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
        )

        DropdownMenuItem(
            text = { Text(stringResource(R.string.chat_open_files)) },
            leadingIcon = { Icon(FolderGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onOpenFiles,
        )
        DropdownMenuItem(
            text = { Text("对话内搜索") },
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onOpenChatSearch,
        )
        DropdownMenuItem(
            text = { Text("跳回顶部") },
            leadingIcon = { Icon(Icons.Default.KeyboardArrowUp, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onJumpToTop,
        )
        if (onJumpToPendingApproval != null) {
            DropdownMenuItem(
                text = { Text("直达待审批", color = MaterialTheme.colorScheme.tertiary) },
                leadingIcon = { Icon(Icons.Default.Notifications, contentDescription = null, tint = MaterialTheme.colorScheme.tertiary, modifier = Modifier.size(18.dp)) },
                onClick = onJumpToPendingApproval,
            )
        }
        DropdownMenuItem(
            text = { Text("导出对话 (.md)") },
            leadingIcon = { Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onExportMarkdown,
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.sessions_action_rename)) },
            leadingIcon = { Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onRename,
        )
        if (onArchive != null) {
            DropdownMenuItem(
                text = { Text("归档窗口") },
                leadingIcon = { Icon(Icons.Default.Done, contentDescription = null, modifier = Modifier.size(18.dp)) },
                onClick = onArchive,
            )
        }
        if (!header.active) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.sessions_action_reopen)) },
                leadingIcon = { Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp)) },
                onClick = onReopen,
            )
        }
        DropdownMenuItem(
            text = {
                Text(
                    if (header.active) "停止并删除" else stringResource(R.string.sessions_action_delete),
                    color = MaterialTheme.colorScheme.error,
                )
            },
            leadingIcon = { Icon(Icons.Default.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp)) },
            onClick = onDelete,
        )
    }
}

private fun buildModelPillLabel(config: SessionConfigUi): String? {
    val hasCatalog = config.modelOptions != null || config.modelOptionsLoading || config.effortOptions != null
    if (!hasCatalog && config.model.isNullOrBlank()) return null
    val rawModel = if (config.flavor == "claude") ModelCatalog.normalizeClaudeModel(config.model) else config.model
    val (splitBase, splitEffort) = if (config.flavor == "agy") {
        ModelLabelFormatter.splitAgyCompositeModel(rawModel)
    } else {
        rawModel to null
    }
    val catalogMatch = config.modelOptions?.firstOrNull {
        it.value == rawModel || (splitBase != null && it.value.equals(splitBase, ignoreCase = true))
    }
    val baseLabel = catalogMatch?.label?.let { ModelLabelFormatter.formatModelLabel(it, config.flavor) ?: it }
        ?: ModelLabelFormatter.formatModelLabel(splitBase ?: rawModel, config.flavor)
        ?: rawModel?.substringAfterLast('/')
        ?: "默认模型"
    val normalizedEffort = when {
        config.flavor == "claude" -> ModelCatalog.normalizeClaudeEffort(config.effort)
        !config.effort.isNullOrBlank() -> config.effort
        else -> splitEffort
    }
    val effortSuffix = config.effortOptions?.firstOrNull { it.value == normalizedEffort }?.label
        ?.takeIf { normalizedEffort != null && it.isNotBlank() && !it.equals("default", ignoreCase = true) }
        ?: when (normalizedEffort?.lowercase()) {
            "low" -> "低"
            "medium" -> "中"
            "high" -> "高"
            "xhigh" -> "极高"
            "max" -> "最高"
            else -> null
        }
    // Avoid duplicating effort suffix if baseLabel already carries it (e.g. `Gemini 4 Neon · 高`).
    val base = baseLabel.take(24)
    return if (effortSuffix != null && !base.contains("·")) "$base · ${effortSuffix.take(6)}" else base
}

private fun resolveActivePermissionMode(config: SessionConfigUi): PermissionMode? {
    val defaultWire = if (config.flavor == "agy") "request-review" else "default"
    val effectiveWire = if (config.flavor == "agy" && (config.permissionMode.isNullOrBlank() || config.permissionMode == "default")) {
        "request-review"
    } else {
        config.permissionMode ?: defaultWire
    }
    return config.permissionModes.firstOrNull { it.wireId == effectiveWire }
        ?: PermissionMode.fromWireId(effectiveWire)
}

private fun compactPermissionLabel(mode: PermissionMode): String = when (mode.wireId) {
    "default" -> "按需审批"
    "request-review" -> "询问审查"
    "agent-decides" -> "智能体自主决定"
    "always-proceed" -> "无限制"
    "acceptEdits" -> "自动编辑"
    "plan" -> "仅规划"
    "bypassPermissions", "yolo" -> "全放行"
    "read-only" -> "只读"
    "auto", "autoReview", "safe-yolo" -> "自动审批"
    "full-access" -> "全权限"
    else -> mode.label
}

/**
 * Inactive-session affordance above the composer: sending auto-resumes
 * (B-M3ab), Reopen is the explicit restart without a message.
 */
@Composable
private fun AgyBridgeOfflineBar(
    state: AgyBridgeOfflineState,
    onRequestRelaunch: () -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.88f),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.35f)),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = if (state.processRunning) {
                    "Antigravity 桌面调试端口（${state.port}）未开启"
                } else {
                    "Antigravity 桌面直连通道（${state.port}）离线"
                },
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = state.statusHint ?: state.message,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (state.relaunching) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(14.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.onTertiaryContainer,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "重挂中…",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onTertiaryContainer,
                    )
                } else {
                    TextButton(onClick = onDismiss) {
                        Text("稍后再说", fontSize = 12.sp, color = MaterialTheme.colorScheme.onTertiaryContainer)
                    }
                    TextButton(onClick = onRequestRelaunch) {
                        Text(
                            "在电脑上重挂调试端口（${state.port}）",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.tertiary,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BridgeMismatchBar(
    mismatch: BridgeMismatchState,
    onFallbackCli: () -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.88f),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = if (mismatch.isConversationMismatch) "已阻止发送 · 桌面激活窗口不匹配" else "已阻止操作 · 桌面界面不匹配 (${mismatch.code})",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onErrorContainer,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = mismatch.message,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onDismiss) {
                    Text("知道了", fontSize = 12.sp, color = MaterialTheme.colorScheme.onErrorContainer)
                }
                TextButton(onClick = onFallbackCli) {
                    Text(
                        "转后台 CLI 继续聊",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
        }
    }
}

@Composable
private fun BridgeDisconnectedBar(target: String?, onFallbackCli: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.72f),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = if (!target.isNullOrBlank()) "桌面端（$target）已断开，消息不会静默丢失" else "桌面直连已断开，消息不会静默丢失",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onFallbackCli) {
                Text("转后台 CLI 继续聊", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun InactiveSessionBar(onReopen: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = stringResource(R.string.chat_inactive_bar),
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 16.dp, top = 4.dp, bottom = 4.dp),
            )
            TextButton(onClick = onReopen) { Text(stringResource(R.string.sessions_action_reopen)) }
        }
    }
}

@Composable
private fun ChatModePill(label: String, selected: Boolean, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(50),
        color = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(
            width = 0.75.dp,
            color = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.55f) else MaterialTheme.colorScheme.outlineVariant,
        ),
    ) {
        Text(
            text = label,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
        )
    }
}

@Composable
private fun ChatTitle(header: ChatHeaderUi, flavor: String?, reconnecting: Boolean, retry: () -> Unit) {
    // Slim P-1 header: brand icon + spacious single-line title + minimal project/status subtitle (#22).
    Row(
        modifier = Modifier
            .heightIn(min = 44.dp)
            .then(if (reconnecting) Modifier.clickable(onClick = retry) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (!flavor.isNullOrBlank()) {
            app.hapi.companion.ui.components.AgentFlavorIcon(
                flavor = flavor,
                modifier = Modifier.size(18.dp),
            )
        }
        Column(verticalArrangement = Arrangement.Center) {
            Text(
                text = header.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val metaText = when {
                reconnecting -> stringResource(R.string.chat_reconnecting_retry)
                !header.projectName.isNullOrBlank() -> header.projectName
                else -> header.subtitle.orEmpty()
            }
            if (metaText.isNotEmpty()) {
                Text(
                    text = metaText,
                    style = app.hapi.companion.ui.theme.HapiTypography.caption,
                    color = if (reconnecting) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun DegradedBanner(warning: String, onRetry: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = warning,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 16.dp, top = 6.dp, bottom = 6.dp),
            )
            TextButton(onClick = onRetry) { Text(stringResource(R.string.chat_retry)) }
        }
    }
}

// ----------------------------------------------------------------- states --

@Composable
private fun InitialLoading() {
    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CircularProgressIndicator()
        Spacer(modifier = Modifier.size(12.dp))
        Text(
            text = stringResource(R.string.chat_loading_messages),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun LoadFailed(onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = stringResource(R.string.chat_load_failed_title), style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.size(8.dp))
        Text(
            text = stringResource(R.string.chat_load_failed_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.size(12.dp))
        TextButton(onClick = onRetry) { Text(stringResource(R.string.chat_retry)) }
    }
}

@Composable
private fun EmptyChat() {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = stringResource(R.string.chat_empty_title), style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.size(8.dp))
        Text(
            text = stringResource(R.string.chat_empty_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ------------------------------------------------------------- notices --

/**
 * Localize a [ChatNotice] (B-M5a). Server/exception detail text, when
 * present, is shown verbatim — matching the pre-i18n `message ?: fallback`
 * behavior — so hub-side wording is never mistranslated.
 */
internal fun chatNoticeText(context: Context, notice: ChatNotice): String = when (notice) {
    ChatNotice.AttachmentsUploading -> context.getString(R.string.chat_notice_attachments_uploading)
    is ChatNotice.ResumeFailed -> notice.detail?.takeIf { it.isNotBlank() } ?: context.getString(R.string.chat_notice_resume_failed)
    is ChatNotice.SendFailed -> notice.detail?.takeIf { it.isNotBlank() } ?: "发送消息失败，请点击消息下方重试"
    ChatNotice.QueuedEditKeptDraft -> context.getString(R.string.chat_notice_edit_kept_draft)
    ChatNotice.QueuedEditScheduleDropped -> context.getString(R.string.chat_notice_edit_schedule_dropped)
    ChatNotice.ScheduleAttachmentConflict -> context.getString(R.string.chat_notice_schedule_attachment_conflict)
    ChatNotice.QueuedAlreadyDelivered -> context.getString(R.string.chat_notice_already_delivered)
    ChatNotice.PermissionAlreadyHandled -> context.getString(R.string.chat_notice_request_already_handled)
    ChatNotice.DeleteConflictActive -> context.getString(R.string.sessions_error_delete_active)
    is ChatNotice.AbortFailed -> notice.detail ?: context.getString(R.string.chat_notice_abort_failed)
    is ChatNotice.RenameFailed -> notice.detail ?: context.getString(R.string.chat_notice_rename_failed)
    is ChatNotice.DeleteFailed -> notice.detail ?: context.getString(R.string.chat_notice_delete_failed)
    is ChatNotice.ReopenFailed -> notice.detail ?: context.getString(R.string.sessions_reopen_failed_fallback)
    is ChatNotice.CancelQueuedFailed -> notice.detail ?: context.getString(R.string.chat_notice_cancel_failed)
    is ChatNotice.SteerFailed -> notice.detail ?: context.getString(R.string.chat_notice_steer_failed)
    is ChatNotice.PermissionRequestFailed -> notice.detail ?: context.getString(R.string.chat_notice_request_failed)
    is ChatNotice.ModelsLoadFailed -> notice.detail ?: context.getString(R.string.chat_notice_models_failed)
    is ChatNotice.ReadStateFailed -> notice.detail ?: context.getString(R.string.chat_notice_read_state_failed)
    is ChatNotice.ConfigUpdateFailed -> notice.detail ?: context.getString(R.string.chat_notice_config_failed)
    is ChatNotice.BridgeUiMismatch -> notice.detail ?: "桌面窗口界面不匹配，已阻止发送以防误触，可一键转后台 CLI 继续聊"
    is ChatNotice.AgyBridgeRelaunched -> notice.detail
    is ChatNotice.AgyBridgeRelaunchFailed -> notice.detail ?: "远程重挂 Antigravity 调试端口失败，请在电脑端手动重启"
}

/**
 * Project file picker opened from `+ → 引用项目文件 (@)` (#42).
 * Queries actual workspace files via `GET /api/sessions/:id/files` instead of popping chat sessions.
 */
@Composable
private fun ProjectFileReferenceDialog(
    hub: app.hapi.companion.di.HubGraph,
    sessionId: String,
    onDismiss: () -> Unit,
    onSelectFile: (String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var items by remember { mutableStateOf<List<app.hapi.protocol.wire.FileSearchItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    androidx.compose.runtime.LaunchedEffect(sessionId, query) {
        loading = true
        error = null
        try {
            if (query.isNotEmpty()) kotlinx.coroutines.delay(150)
            val res = hub.session.api.searchSessionFiles(sessionId, query.trim(), limit = 40)
            if (res.success) {
                items = res.files.orEmpty()
            } else {
                items = emptyList()
                error = res.error ?: "暂无法读取该项目文件列表"
            }
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (err: Exception) {
            items = emptyList()
            error = err.message ?: "读取项目文件失败"
        } finally {
            loading = false
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("引用项目文件", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("搜索文件名或路径…") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (loading) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                        Text("正在加载项目文件…", style = MaterialTheme.typography.bodySmall)
                    }
                } else if (error != null) {
                    Text(error!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                } else if (items.isEmpty()) {
                    Text("没有匹配的项目文件", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    LazyColumn(
                        modifier = Modifier.fillMaxWidth().heightIn(max = 260.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        items(items, key = { it.fullPath }) { file ->
                            Surface(
                                onClick = { onSelectFile(file.fullPath) },
                                shape = RoundedCornerShape(8.dp),
                                color = MaterialTheme.colorScheme.surfaceContainerLow,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp)) {
                                    Text(
                                        text = file.fileName,
                                        style = MaterialTheme.typography.bodyMedium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = file.fullPath,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

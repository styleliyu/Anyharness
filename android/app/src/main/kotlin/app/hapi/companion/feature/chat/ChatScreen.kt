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
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import app.hapi.companion.R
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.settings.PromptLibrarySheet
import app.hapi.companion.feature.settings.promptScope
import app.hapi.companion.feature.diff.fetchSessionGitChanges
import app.hapi.companion.feature.home.taskStatusLabel
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchDialog
import app.hapi.companion.feature.taskwatch.TaskWatchRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchService
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.companion.feature.chat.attachments.AttachmentPreparer
import app.hapi.companion.feature.chat.attachments.CameraCapture
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.composer.WindowStatusGlyph
import app.hapi.companion.feature.sessions.DeleteSessionDialog
import app.hapi.companion.feature.sessions.RenameSessionDialog
import app.hapi.companion.ui.markdown.LocalMarkdownRenderCache
import app.hapi.companion.ui.markdown.LocalMarkdownLinkHandler
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.wire.HarnessTask
import java.io.File
import kotlinx.coroutines.launch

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
    onSwitchSession: ((String) -> Unit)? = null,
) {
    val state by viewModel.uiState.collectAsState()
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycleState.isAtLeast(Lifecycle.State.RESUMED)
    val reconnecting by viewModel.reconnecting.collectAsState()
    val codexPlanActions by viewModel.codexPlanActions.collectAsState()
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
    var switchingWindow by remember(viewModel.sessionId) { mutableStateOf(false) }
    var newInDirectory by remember(viewModel.sessionId) { mutableStateOf<app.hapi.companion.feature.home.DirectoryCandidate?>(null) }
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
    val agyBridgeOffline by viewModel.agyBridgeOffline.collectAsState()
    var agyRelaunchConfirmOpen by remember { mutableStateOf(false) }
    val appGraph = LocalAppGraph.current
    val activeHubGraph by appGraph.activeHubGraph.collectAsState()
    val chatSearchMatches = remember(state.blocks, chatSearchQuery, chatSearchOpen) {
        if (!chatSearchOpen || chatSearchQuery.isBlank()) emptyList()
        else TranscriptExporter.findMatchingBlockIndices(state.blocks, chatSearchQuery)
    }
    val pendingApprovalIndex = remember(state.blocks, state.permissionOverrides) {
        TranscriptExporter.findFirstPendingApprovalIndex(state.blocks, state.permissionOverrides)
    }
    val effectiveHub = hub ?: activeHubGraph
    var promptsOpen by remember(effectiveHub, viewModel) { mutableStateOf(false) }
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

    val review = rememberChatPermissionReview(effectiveHub, state.approvalSession)
    val interactions = remember(state.flavor, state.permissionOverrides, codexPlanActions, viewModel, review) {
        ChatInteractions(
            flavor = state.flavor,
            permissionOverrides = state.permissionOverrides,
            resolvePermission = { id, action -> if (review != null) viewModel.resolvePermission(id, action, review) },
            permissionsEnabled = review != null,
            retryFailedMessage = viewModel::retryFailedMessage,
            codexPlanActions = codexPlanActions,
            implementCodexPlan = viewModel::implementCodexPlan,
            continueCodexPlan = viewModel::continueCodexPlan,
            quoteText = viewModel::addQuote,
        )
    }

    val changeCount = (gitChanges?.totalStaged ?: 0) + (gitChanges?.totalUnstaged ?: 0)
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
                    ChatTitle(header, state.flavor, reconnecting, pendingApprovalIndex != null, viewModel::retry,
                        onSwitch = if (onSwitchSession != null && effectiveHub != null) { { switchingWindow = true } } else null)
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
                                    scope.launch { runCatching { transcriptList.animateScrollToItem(transcriptItemIndex(idx)) } }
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
            ChatComposerBar(
                viewModel = viewModel,
                state = state,
                configState = configState,
                agyBridgeOffline = agyBridgeOffline,
                inlineImagePreview = inlineImagePreview,
                onOpenInlinePreview = onOpenInlinePreview,
                onCloseInlinePreview = { inlineImagePreview = null },
                onOpenConfig = { configSheetSection = it },
                onRequestAgyRelaunch = { agyRelaunchConfirmOpen = true },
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
                onOpenPrompts = { promptsOpen = true },
            )
        },
    ) { padding ->
        CompositionLocalProvider(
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
                                    val next = if (chatSearchCursor <= 0) chatSearchMatches.lastIndex
                                        else (chatSearchCursor - 1).coerceAtMost(chatSearchMatches.lastIndex)
                                    chatSearchCursor = next
                                    readingState.followsTail = false
                                    scope.launch { runCatching { transcriptList.animateScrollToItem(transcriptItemIndex(chatSearchMatches[next])) } }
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
                                    scope.launch { runCatching { transcriptList.animateScrollToItem(transcriptItemIndex(chatSearchMatches[next])) } }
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
                ChatTranscriptPane(
                    viewModel = viewModel,
                    state = state,
                    foreground = foreground,
                    transcriptList = transcriptList,
                    readingState = readingState,
                    diffHub = effectiveHub.takeIf { showChangesTab },
                    gitChanges = gitChanges,
                    gitChangesLoading = gitChangesLoading,
                    gitChangesError = gitChangesError,
                    onRefreshChanges = { gitRefreshTick++ },
                    onCloseChanges = { showChangesTab = false },
                    onOpenFiles = onOpenFiles,
                    onOpenFile = onOpenFile,
                    modifier = Modifier.weight(1f),
                )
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
    if (switchingWindow && effectiveHub != null && onSwitchSession != null) {
        app.hapi.companion.feature.home.WindowSwitcher(
            hub = effectiveHub, currentId = viewModel.sessionId,
            onDismiss = { switchingWindow = false },
            onSelect = { id ->
                switchingWindow = false
                if (id != viewModel.sessionId) onSwitchSession(id)
            },
            onFiles = { switchingWindow = false; onOpenFiles() },
            onChanges = { switchingWindow = false; showChangesTab = true; gitRefreshTick++ },
            onResults = { switchingWindow = false; resultsOpen = true },
            onNew = { row ->
                val meta = row.metadata
                val machineId = meta?.machineId
                if (meta != null && machineId != null) {
                    switchingWindow = false
                    newInDirectory = app.hapi.companion.feature.home.DirectoryCandidate(
                        machineId, meta.path, app.hapi.companion.feature.home.displayNameForPath(meta.path),
                        machineId, preferredAgent = meta.flavor,
                    )
                }
            },
        )
    }
    if (effectiveHub != null && onSwitchSession != null) {
        newInDirectory?.let { target ->
            app.hapi.companion.feature.home.QuickNewWindowSheet(
                hub = effectiveHub, initial = target, initialAgent = target.preferredAgent,
                onDismiss = { newInDirectory = null }, onCreated = onSwitchSession,
            )
        }
    }
    if (projectTasksOpen && task != null && hub != null) {
        ProjectTaskSwitcher(hub, task, { projectTasksOpen = false }) { item ->
            projectTasksOpen = false
            onOpenProjectTask(item)
        }
    }
    if (resultsOpen) {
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
                val requests = task?.status?.requests
                if (!requests.isNullOrEmpty()) item { Text("待处理请求", Modifier.padding(top = 12.dp)) }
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
                items(task?.members.orEmpty().filter { it.outcome == "failed" }, key = { it.memberId }) { member ->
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
    if (promptsOpen) {
        val sessionId = viewModel.sessionId
        val namespace = effectiveHub?.namespace?.collectAsState()?.value
        val detail = effectiveHub?.let { graph ->
            remember(graph, sessionId) { graph.sessionStore.sessionDetail(sessionId) }
                .collectAsState(initial = graph.sessionStore.currentDetail(sessionId)).value
        }
        val summary = effectiveHub?.sessionStore?.sessions?.collectAsState()?.value?.firstOrNull { it.id == sessionId }
        val directory = if (effectiveHub != null && detail != null && detail.id == sessionId) {
            detail.promptScope(effectiveHub.hubUrl, namespace, summary)
        } else null
        PromptLibrarySheet(
            directory = directory,
            draft = viewModel.composer.value.text,
            onInsert = { body ->
                val latest = effectiveHub?.let { graph ->
                    val row = graph.sessionStore.sessions.value.firstOrNull { it.id == sessionId }
                    graph.sessionStore.currentDetail(sessionId)?.promptScope(graph.hubUrl, graph.namespace.value, row)
                }
                if (latest == directory) viewModel.insertSavedPrompt(body)
                else scope.launch { snackbarHostState.showSnackbar("目录已变化，请重新选择指令。") }
            },
            onDismiss = { promptsOpen = false },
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
private fun ChatTitle(
    header: ChatHeaderUi, flavor: String?, reconnecting: Boolean, waiting: Boolean, retry: () -> Unit,
    onSwitch: (() -> Unit)?,
) {
    Row(
        modifier = Modifier
            .heightIn(min = 44.dp)
            .then(when {
                reconnecting -> Modifier.clickable(onClick = retry)
                onSwitch != null -> Modifier.clickable(onClickLabel = "切换窗口", onClick = onSwitch)
                else -> Modifier
            }),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (!flavor.isNullOrBlank()) {
            app.hapi.companion.ui.components.AgentFlavorIcon(
                flavor = flavor,
                modifier = Modifier.size(18.dp),
            )
        }
        Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.Center) {
            Text(
                text = header.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val status = when {
                reconnecting -> stringResource(R.string.chat_reconnecting_retry)
                !header.active -> "已停止"
                waiting -> "待处理"
                header.thinking -> "运行中"
                else -> null
            }
            val context = header.projectName?.takeIf { it.isNotBlank() } ?: header.subtitle
            val metaText = listOfNotNull(status, context?.takeIf { it.isNotBlank() }).joinToString(" · ")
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
        if (!reconnecting && onSwitch != null) {
            Icon(Icons.Default.KeyboardArrowDown, contentDescription = "切换窗口", modifier = Modifier.size(18.dp))
        }
    }
}

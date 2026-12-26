package app.hapi.companion.feature.diff

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.files.ApiFilesGateway
import app.hapi.companion.feature.files.FileWorkspace
import app.hapi.companion.feature.files.FilesGateway
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.companion.ui.components.LocalDiffSoftWrapEnabled
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.GitStatusFiles
import java.util.UUID
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore

@Composable
internal fun SessionDiffPanel(
    hub: HubGraph,
    workspace: FileWorkspace?,
    sessionId: String,
    status: GitStatusFiles?,
    loading: Boolean,
    error: String?,
    onRefresh: () -> Unit,
    onOpenAllFiles: () -> Unit,
    onOpenFile: (path: String, line: Int?) -> Unit,
    modifier: Modifier = Modifier,
    blocks: List<VisibleChatBlock> = emptyList(),
    basePath: String? = null,
    onFillComposer: (String) -> Boolean,
) {
    val window = workspace?.takeIf { it.sessionId == sessionId && it.hubUrl == hub.hubUrl && it.path == basePath }
    key(hub, sessionId, window, basePath) {
        SessionDiffContent(
            filesGateway = remember(hub) { ApiFilesGateway(hub.session.api) },
            drafts = hub.diffReviews,
            workspace = window,
            sessionId = sessionId,
            status = status,
            loading = loading,
            error = error,
            onRefresh = onRefresh,
            onOpenAllFiles = onOpenAllFiles,
            onOpenFile = onOpenFile,
            onFillComposer = onFillComposer,
            blocks = blocks,
            basePath = basePath,
            modifier = modifier,
        )
    }
}

@Composable
internal fun SessionDiffContent(
    filesGateway: FilesGateway,
    drafts: DiffReviewDrafts,
    workspace: FileWorkspace?,
    sessionId: String,
    status: GitStatusFiles?,
    loading: Boolean,
    error: String?,
    onRefresh: () -> Unit,
    onOpenAllFiles: () -> Unit,
    onOpenFile: (String, Int?) -> Unit,
    onFillComposer: (String) -> Boolean,
    blocks: List<VisibleChatBlock> = emptyList(),
    basePath: String? = null,
    modifier: Modifier = Modifier,
) {
    val listState = rememberLazyListState()

    val globalSoftWrap = LocalDiffSoftWrapEnabled.current
    var localSoftWrap by remember(globalSoftWrap) { mutableStateOf(globalSoftWrap) }
    var diffScope by remember(sessionId) { mutableStateOf(DiffScope.UNCOMMITTED) }
    var pendingAnnotation by remember(workspace, sessionId, basePath) { mutableStateOf<DiffReviewComment?>(null) }
    val expandedFiles = remember(workspace, sessionId, basePath) { mutableStateMapOf<String, Boolean>() }
    var snapshotId by remember(workspace, sessionId, basePath, status, loading, error) {
        mutableStateOf(UUID.randomUUID().toString())
    }
    var fileTreeOpen by remember(snapshotId) { mutableStateOf(false) }
    var treeFilter by remember(snapshotId, diffScope) { mutableStateOf(DiffTreeFilter()) }
    var selectedFile by remember(snapshotId, diffScope) { mutableStateOf<String?>(null) }
    val preview = remember(snapshotId) { DiffPreview(filesGateway, sessionId, workspace?.cacheScope) }
    val reviewSnapshot = snapshotId
    val scope = key(snapshotId, diffScope) { rememberCoroutineScope() }
    val reviewed by remember(preview) { derivedStateOf { preview.progress.reviewed } }
    val unstagedPaths = remember(status) { status?.unstagedFiles?.mapTo(mutableSetOf()) { it.fullPath }.orEmpty() }

    val allUncommittedFiles = remember(status) {
        status?.let { it.unstagedFiles + it.stagedFiles }.orEmpty()
    }
    val lastTurnPaths = remember(diffScope, blocks, basePath, status) {
        if (diffScope == DiffScope.LAST_TURN) DiffScopeCollector.collectLastTurnPaths(blocks, basePath, status)
        else emptySet()
    }
    val visibleFiles = remember(allUncommittedFiles, diffScope, lastTurnPaths, basePath) {
        DiffScopeCollector.filterFilesForScope(allUncommittedFiles, diffScope, lastTurnPaths, basePath)
    }

    val totalAdded = remember(visibleFiles) { visibleFiles.sumOf { it.linesAdded } }
    val totalRemoved = remember(visibleFiles) { visibleFiles.sumOf { it.linesRemoved } }
    val allExpanded by remember(visibleFiles, expandedFiles) {
        derivedStateOf {
            visibleFiles.isNotEmpty() && expandedFiles.size >= visibleFiles.size &&
                visibleFiles.all { expandedFiles[it.diffKey()] == true }
        }
    }

    val reviewedCount = remember(visibleFiles, reviewed) {
        if (visibleFiles === allUncommittedFiles) reviewed.size else visibleFiles.count { it in reviewed }
    }
    val pendingCount = visibleFiles.size - reviewedCount
    val showProgress = workspace != null && workspace.sessionId == sessionId &&
        !loading && error == null && visibleFiles.isNotEmpty()

    fun refresh() {
        snapshotId = UUID.randomUUID().toString()
        onRefresh()
    }

    fun reveal(index: Int) {
        val key = visibleFiles.getOrNull(index)?.diffKey() ?: return
        selectedFile = key
        expandedFiles[key] = true
        scope.launch { listState.scrollToItem(index) }
    }

    Column(modifier = modifier.fillMaxSize()) {
        DiffTopToolbar(
            scope = diffScope,
            onScopeChange = { diffScope = it },
            totalAdded = totalAdded,
            totalRemoved = totalRemoved,
            allExpanded = allExpanded,
            onToggleExpandAll = {
                val expand = !allExpanded
                visibleFiles.forEach { f ->
                    if (expand) expandedFiles[f.diffKey()] = true else expandedFiles.remove(f.diffKey())
                }
            },
            softWrap = localSoftWrap,
            onToggleSoftWrap = { localSoftWrap = !localSoftWrap },
            onOpenFileTree = { fileTreeOpen = true },
            fileTreeEnabled = !loading && error == null,
            onRefresh = ::refresh,
        )

        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            val branchText = status?.branch?.let { "⎇ $it" } ?: "工作区改动"
            val progressAction = if (!showProgress) Modifier else Modifier
                .testTag("diff-review-progress")
                .clickable(onClickLabel = "筛选待查看的改动") {
                    treeFilter = treeFilter.copy(pendingOnly = true)
                    fileTreeOpen = true
                }
                .heightIn(min = 48.dp)
            Column(Modifier.weight(1f).then(progressAction), verticalArrangement = Arrangement.Center) {
                Text(
                    text = "$branchText · ${visibleFiles.size} 项改动",
                    style = MaterialTheme.typography.labelMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (showProgress) {
                    Text(
                        "已看过 $reviewedCount/${visibleFiles.size} · 待查看 $pendingCount",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
            OutlinedButton(
                onClick = onOpenAllFiles,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
            ) {
                Text("浏览全部文件", fontSize = 11.sp)
            }
        }

        if (workspace == null && !loading && error == null) {
            Text(
                "待电脑和目录确认后可添加批注、标记看过。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        if (loading) {
            Row(
                Modifier.weight(1f).fillMaxWidth().padding(16.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Spacer(Modifier.size(10.dp))
                Text("正在读取 Git 改动…", style = MaterialTheme.typography.bodyMedium)
            }
        } else if (error != null) {
            Column(
                Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
                    maxLines = 3, overflow = TextOverflow.Ellipsis)
                TextButton(onClick = ::refresh) { Text("重试") }
            }
        } else if (visibleFiles.isEmpty()) {
            Column(
                modifier = Modifier.weight(1f).fillMaxWidth().padding(32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("当前工作区暂无未提交改动", style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.size(8.dp))
                TextButton(onClick = onOpenAllFiles) {
                    Text("浏览全部工作区文件（支持 ≤10 MiB 预览与另存）")
                }
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                itemsIndexed(visibleFiles, key = { _, file -> file.diffKey() }) { index, file ->
                    val key = file.diffKey()
                    val expanded = expandedFiles[key] == true
                    val seen = file in reviewed
                    DiffFileCard(
                        file = file,
                        expanded = expanded,
                        selected = selectedFile == key,
                        reviewed = seen,
                        onToggle = {
                            selectedFile = null
                            if (expanded) expandedFiles.remove(key) else expandedFiles[key] = true
                        },
                        onOpen = { onOpenFile(file.fullPath, null) },
                    ) {
                        DiffFileContent(
                            preview = preview,
                            file = file,
                            mixed = file.isStaged && file.fullPath in unstagedPaths,
                            softWrap = localSoftWrap,
                            reviewed = seen.takeIf { showProgress },
                            hasNext = pendingCount > (if (seen) 0 else 1),
                            onNext = { nextPendingIndex(visibleFiles, reviewed, index)?.let(::reveal) },
                            onSourceCheck = { fingerprint ->
                                if (workspace != null && reviewSnapshot == snapshotId) {
                                    drafts.checkSource(workspace, file, reviewSnapshot, fingerprint)
                                    pendingAnnotation = pendingAnnotation?.checkSource(file, reviewSnapshot, fingerprint)
                                }
                            },
                            onAnnotate = if (!showProgress) null else { anchor, fingerprint ->
                                pendingAnnotation = anchor.reviewDraft(file.isStaged, reviewSnapshot, fingerprint)
                            },
                        )
                    }
                }
            }
        }

        if (workspace != null) {
            DiffReviewControls(
                drafts = drafts,
                window = workspace,
                snapshotId = snapshotId,
                annotation = pendingAnnotation,
                onCloseAnnotation = { pendingAnnotation = null },
                onOpenFile = onOpenFile,
                onFillComposer = onFillComposer,
            )
        }
    }

    if (fileTreeOpen) {
        DiffFileTreeSheet(
            files = visibleFiles,
            comments = workspace?.let(drafts::comments).orEmpty(),
            filter = treeFilter,
            reviewed = reviewed.takeIf { showProgress },
            onFilterChange = { treeFilter = it },
            onSelectFile = { selected ->
                reveal(visibleFiles.indexOf(selected))
            },
            onDismiss = { fileTreeOpen = false },
        )
    }
}

@Composable
private fun ReviewActions(
    reviewed: Boolean,
    onMark: ((Boolean) -> Unit)?,
    hasNext: Boolean,
    onNext: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (onMark != null) {
            Row(
                Modifier.weight(1f).heightIn(min = 48.dp)
                    .testTag("diff-review-toggle")
                    .toggleable(value = reviewed, role = Role.Checkbox, onValueChange = onMark),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Checkbox(checked = reviewed, onCheckedChange = null)
                Text(if (reviewed) "已看过" else "标记看过", style = MaterialTheme.typography.labelMedium)
            }
        } else {
            Text(
                "无法核对完整改动，保留为待查看。", Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (hasNext) {
            TextButton(
                onClick = onNext,
                contentPadding = PaddingValues(horizontal = 6.dp),
                modifier = Modifier.testTag("diff-review-next"),
            ) { Text("下一个待查看", style = MaterialTheme.typography.labelMedium) }
        }
    }
}

@Composable
private fun DiffFileCard(
    file: GitFileStatus,
    expanded: Boolean,
    selected: Boolean,
    reviewed: Boolean,
    onToggle: () -> Unit,
    onOpen: () -> Unit,
    content: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = colors.surfaceContainerLow,
        border = if (selected) BorderStroke(1.5.dp, colors.primary)
            else BorderStroke(0.75.dp, colors.outlineVariant.copy(alpha = 0.45f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(if (expanded) "▾" else "▸", color = colors.onSurfaceVariant)
                Surface(shape = RoundedCornerShape(4.dp), color = colors.surfaceContainerHighest) {
                    Text(
                        file.status.name.take(1),
                        fontFamily = FontFamily.Monospace,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        color = colors.primary,
                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                    )
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        file.fileName,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        buildString {
                            if (reviewed) append("已看过 · ")
                            append(if (file.isStaged) "已暂存" else "未暂存")
                            if (file.renameSource != null) append(" · 重命名")
                            if (file.filePath.isNotEmpty()) append(" · ").append(file.filePath)
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (file.linesAdded > 0 || file.linesRemoved > 0) {
                    Column(horizontalAlignment = Alignment.End) {
                        if (file.linesAdded > 0) {
                            Text("+${file.linesAdded}", color = AnyHarnessColors.Emerald, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                        }
                        if (file.linesRemoved > 0) {
                            Text("-${file.linesRemoved}", color = AnyHarnessColors.CoralRed, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                        }
                    }
                }
                TextButton(onClick = onOpen, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)) {
                    Text("查看", fontSize = 12.sp)
                }
            }
            if (expanded) {
                HorizontalDivider(color = colors.outlineVariant.copy(alpha = 0.3f))
                Column(Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    content()
                }
            }
        }
    }
}

/** A refresh replaces this object so an old request cannot overwrite a newer preview. */
private class DiffPreview(val gateway: FilesGateway, val sessionId: String, val cacheScope: String?) {
    val progress = DiffReviewProgress()
    val recent = RecentDiffPreviews()
    val permits = Semaphore(4)
}

@Composable
private fun DiffFileContent(
    preview: DiffPreview,
    file: GitFileStatus,
    mixed: Boolean,
    softWrap: Boolean,
    reviewed: Boolean?,
    hasNext: Boolean,
    onNext: () -> Unit,
    onSourceCheck: (String?) -> Unit,
    onAnnotate: ((DiffAnnotationAnchor, String) -> Unit)?,
) {
    val context = LocalContext.current
    var retry by remember(preview, file) { mutableIntStateOf(0) }
    val read = remember(preview, file, retry) { preview.progress.Read(file) }
    var current by remember(read) { mutableStateOf<SessionFileDiff?>(null) }
    DisposableEffect(read) {
        read.attach()
        onDispose { read.detach() }
    }
    LaunchedEffect(read) {
        // Reopening a checked file revalidates its live patch before keeping the mark.
        val cached = if (reviewed == true) null else preview.recent[file]
        val loaded = cached ?: run {
            // While a fresh read is pending an older line anchor cannot be trusted.
            onSourceCheck(null)
            preview.permits.acquire()
            try {
                fetchSessionFileDiff(
                    gateway = preview.gateway,
                    hubUrl = preview.cacheScope,
                    sessionId = preview.sessionId,
                    path = file.fullPath,
                    staged = file.isStaged,
                    originalPath = file.renameSource,
                    cacheContext = context,
                    forceRefresh = true,
                )
            } finally {
                preview.permits.release()
            }
        }
        ensureActive()
        if (read.accept(loaded.fingerprint)) {
            onSourceCheck(loaded.fingerprint)
            if (cached == null && file !in preview.progress.reviewed) preview.recent.put(file, loaded)
            current = loaded
        }
    }
    val result = current
    if (result == null) {
        Row(
            Modifier.padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
            Text("正在读取改动…", style = MaterialTheme.typography.bodySmall)
        }
        return
    }
    var gapLoaded by remember(preview, file) { mutableStateOf(false) }
    DiffFileDetails(
        file = file,
        diffs = result.diffs.orEmpty(),
        error = result.error,
        mixed = mixed,
        softWrap = softWrap,
        onRetry = { retry++ },
        onReadLines = {
            val lines = fetchFileLinesForGap(
                gateway = preview.gateway,
                hubUrl = preview.cacheScope,
                sessionId = preview.sessionId,
                path = file.fullPath,
                cacheContext = context,
                forceRefresh = !gapLoaded,
            )
            if (lines != null) gapLoaded = true
            lines
        },
        onAnnotate = if (onAnnotate == null || result.fingerprint == null) null else { anchor ->
            onAnnotate(anchor, result.fingerprint)
        },
    )
    if (reviewed != null) {
        ReviewActions(
            reviewed = reviewed,
            onMark = if (result.fingerprint == null) null else { value ->
                if (read.setReviewed(value)) {
                    if (value) preview.recent.remove(file) else preview.recent.put(file, result)
                }
            },
            hasNext = hasNext,
            onNext = onNext,
        )
    }
}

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.files.ApiFilesGateway
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.companion.ui.components.DiffView
import app.hapi.companion.ui.components.LocalDiffSoftWrapEnabled
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.DiffGapExpander
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.GitStatusFiles
import java.util.UUID
import kotlinx.coroutines.launch

/**
 * Codex-portable session Diff workbench (`feature/diff/`, `v0.8.0` Stage 1):
 * - Top toolbar: `上一轮` / `未提交` scope switch, total `+X -Y`, expand/collapse all, soft-wrap toggle, file tree sheet, refresh;
 * - Accordion file stream reusing `FilesGateway` + `FilePreviewCache`, with intra-line word diff, `N unmodified lines` expansion, and line-level `+` annotations;
 * - Floating `DiffReviewDraftBar` to fill composer or batch-send review comments directly to the Agent.
 */
@Composable
internal fun SessionDiffPanel(
    hub: HubGraph,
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
    onFillComposer: ((String) -> Unit)? = null,
    onSendReview: ((String) -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val listState = rememberLazyListState()
    val filesGateway = remember(hub.hubUrl) { ApiFilesGateway(hub.session.api) }

    val globalSoftWrap = LocalDiffSoftWrapEnabled.current
    var localSoftWrap by remember(globalSoftWrap) { mutableStateOf(globalSoftWrap) }
    var diffScope by remember(sessionId) { mutableStateOf(DiffScope.UNCOMMITTED) }
    var fileTreeOpen by remember { mutableStateOf(false) }
    var pendingAnnotation by remember { mutableStateOf<DiffAnnotationAnchor?>(null) }
    val draftComments = remember(sessionId) { mutableStateListOf<DiffReviewComment>() }

    val expandedFiles = remember(sessionId) { mutableStateMapOf<String, Boolean>() }
    val loadedDiffs = remember(sessionId) { mutableStateMapOf<String, List<DiffFile>>() }
    val loadingDiffs = remember(sessionId) { mutableStateMapOf<String, Boolean>() }
    val diffErrors = remember(sessionId) { mutableStateMapOf<String, String>() }
    val forceNextDiff = remember(sessionId) { mutableStateMapOf<String, Boolean>() }
    val diffLoadSemaphore = remember(sessionId) { kotlinx.coroutines.sync.Semaphore(4) }

    val allUncommittedFiles = remember(status) {
        status?.let { it.unstagedFiles + it.stagedFiles }.orEmpty()
    }
    val lastTurnPaths = remember(blocks, basePath, status) {
        DiffScopeCollector.collectLastTurnPaths(blocks, basePath, status)
    }
    val visibleFiles = remember(allUncommittedFiles, diffScope, lastTurnPaths, basePath) {
        DiffScopeCollector.filterFilesForScope(allUncommittedFiles, diffScope, lastTurnPaths, basePath)
    }

    fun fileKey(file: GitFileStatus): String = "${if (file.isStaged) "S" else "U"}:${file.fullPath}"

    fun loadDiffIfNeeded(file: GitFileStatus) {
        val key = fileKey(file)
        if (key in loadedDiffs || loadingDiffs[key] == true) return
        loadingDiffs[key] = true
        diffErrors.remove(key)
        val force = forceNextDiff.remove(key) == true
        scope.launch {
            try {
                diffLoadSemaphore.acquire()
                try {
                    val (parsed, err) = fetchSessionFileDiff(
                        gateway = filesGateway,
                        hubUrl = hub.hubUrl,
                        sessionId = sessionId,
                        path = file.fullPath,
                        staged = file.isStaged,
                        cacheContext = context,
                        forceRefresh = force,
                    )
                    if (err != null) {
                        diffErrors[key] = err
                    } else {
                        loadedDiffs[key] = parsed.orEmpty()
                    }
                } finally {
                    diffLoadSemaphore.release()
                }
            } finally {
                loadingDiffs.remove(key)
            }
        }
    }

    fun toggleFile(file: GitFileStatus) {
        val key = fileKey(file)
        val next = expandedFiles[key] != true
        expandedFiles[key] = next
        if (next) loadDiffIfNeeded(file)
    }

    val totalAdded = remember(visibleFiles) { visibleFiles.sumOf { it.linesAdded } }
    val totalRemoved = remember(visibleFiles) { visibleFiles.sumOf { it.linesRemoved } }
    val allExpanded = visibleFiles.isNotEmpty() && visibleFiles.all { expandedFiles[fileKey(it)] == true }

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
                    expandedFiles[fileKey(f)] = expand
                    if (expand) loadDiffIfNeeded(f)
                }
            },
            softWrap = localSoftWrap,
            onToggleSoftWrap = { localSoftWrap = !localSoftWrap },
            onOpenFileTree = { fileTreeOpen = true },
            onRefresh = {
                expandedFiles.keys.forEach { forceNextDiff[it] = true }
                loadedDiffs.clear()
                diffErrors.clear()
                onRefresh()
            },
        )

        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            val branchText = status?.branch?.let { "⎇ $it" } ?: "工作区改动"
            Text(
                text = "$branchText · ${visibleFiles.size} 个文件",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            OutlinedButton(
                onClick = onOpenAllFiles,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
            ) {
                Text("浏览全部文件", fontSize = 11.sp)
            }
        }

        if (loading && status == null) {
            Row(
                Modifier.fillMaxWidth().padding(24.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Spacer(Modifier.size(10.dp))
                Text("正在读取 Git 改动…", style = MaterialTheme.typography.bodyMedium)
            }
            return
        }

        error?.let { msg ->
            Text(
                msg,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            )
        }

        if (visibleFiles.isEmpty() && !loading) {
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
            items(visibleFiles, key = { fileKey(it) }) { file ->
                val key = fileKey(file)
                val expanded = expandedFiles[key] == true
                val diffs = loadedDiffs[key]
                val isLoadingDiff = loadingDiffs[key] == true
                val diffErr = diffErrors[key]

                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { toggleFile(file) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = if (expanded) "▾" else "▸",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 13.sp,
                            )
                            Surface(
                                shape = RoundedCornerShape(4.dp),
                                color = MaterialTheme.colorScheme.surfaceContainerHighest,
                            ) {
                                Text(
                                    text = file.status.name.take(1),
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.primary,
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
                                if (file.filePath.isNotEmpty() || file.isStaged) {
                                    Text(
                                        buildString {
                                            if (file.isStaged) append("已暂存 · ")
                                            append(file.filePath.ifEmpty { file.fullPath })
                                        },
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.78f),
                                        maxLines = 1,
                                        overflow = TextOverflow.MiddleEllipsis,
                                    )
                                }
                            }
                            if (file.linesAdded > 0) {
                                Text(
                                    "+${file.linesAdded}",
                                    color = AnyHarnessColors.Emerald,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            if (file.linesRemoved > 0) {
                                Text(
                                    "-${file.linesRemoved}",
                                    color = AnyHarnessColors.CoralRed,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            TextButton(
                                onClick = { onOpenFile(file.fullPath, null) },
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Text("查看", fontSize = 12.sp)
                            }
                        }

                        if (expanded) {
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))
                            Column(Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                when {
                                    isLoadingDiff -> Row(
                                        Modifier.padding(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                                        Text("加载 Diff 中…", style = MaterialTheme.typography.bodySmall)
                                    }
                                    diffErr != null -> Text(diffErr, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                                    diffs.isNullOrEmpty() -> Text(
                                        "无文本 Diff（可能为新建未跟踪文件或二进制文件），点击右侧「查看」可预览全文。",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    else -> diffs.forEach { diffFile ->
                                        DiffView(
                                            file = diffFile,
                                            compact = false,
                                            showHeader = false,
                                            softWrap = localSoftWrap,
                                            modifier = Modifier.fillMaxWidth(),
                                            onExpandGap = { gap ->
                                                val fileLines = fetchFileLinesForGap(
                                                    gateway = filesGateway,
                                                    hubUrl = hub.hubUrl,
                                                    sessionId = sessionId,
                                                    path = file.fullPath,
                                                    cacheContext = context,
                                                ) ?: return@DiffView null
                                                DiffGapExpander.expandGap(fileLines, gap)
                                            },
                                            onAnnotateSelection = if (onFillComposer != null || onSendReview != null) {
                                                { anchor -> pendingAnnotation = anchor }
                                            } else null,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        }

        DiffReviewDraftBar(
            comments = draftComments,
            onFillComposer = { formatted ->
                onFillComposer?.invoke(formatted)
                draftComments.clear()
            },
            onSendAll = { formatted ->
                if (onSendReview != null) {
                    onSendReview(formatted)
                } else {
                    onFillComposer?.invoke(formatted)
                }
                draftComments.clear()
            },
            onClearAll = { draftComments.clear() },
        )
    }

    if (fileTreeOpen) {
        DiffFileTreeSheet(
            files = visibleFiles,
            onSelectFile = { selected ->
                val key = fileKey(selected)
                expandedFiles[key] = true
                loadDiffIfNeeded(selected)
                val targetIndex = visibleFiles.indexOfFirst { fileKey(it) == key }
                if (targetIndex >= 0) {
                    scope.launch { listState.animateScrollToItem(targetIndex) }
                }
            },
            onDismiss = { fileTreeOpen = false },
        )
    }

    pendingAnnotation?.let { anchor ->
        DiffAnnotationDialog(
            anchor = anchor,
            onAddToPool = { note ->
                draftComments += DiffReviewComment(
                    id = UUID.randomUUID().toString(),
                    path = anchor.path,
                    startLine = anchor.startLine,
                    endLine = anchor.endLine,
                    snippet = anchor.snippet,
                    comment = note,
                )
            },
            onFillDirectly = { formatted ->
                onFillComposer?.invoke(formatted)
            },
            onDismiss = { pendingAnnotation = null },
        )
    }
}

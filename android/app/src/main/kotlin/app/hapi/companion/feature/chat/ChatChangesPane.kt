package app.hapi.companion.feature.chat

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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.components.DiffView
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.protocol.git.GitStatusParser
import app.hapi.protocol.git.UnifiedDiffParser
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * Inline `[改动]` view right inside [ChatScreen] (DESIGN.md §4.4, FR-3.3, AC-S2.4):
 * lists modified/staged files with +added/-removed counters, expands inline
 * horizontally-scrollable [DiffView] per file on tap, and provides a 1-tap entry
 * into the full workspace browser (≤10 MiB preview & save).
 */
@Composable
internal fun ChatChangesPane(
    hub: HubGraph,
    sessionId: String,
    status: GitStatusFiles?,
    loading: Boolean,
    error: String?,
    onRefresh: () -> Unit,
    onOpenAllFiles: () -> Unit,
    onOpenFile: (path: String, line: Int?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val expandedFiles = remember(sessionId) { mutableStateMapOf<String, Boolean>() }
    val loadedDiffs = remember(sessionId) { mutableStateMapOf<String, List<DiffFile>>() }
    val loadingDiffs = remember(sessionId) { mutableStateMapOf<String, Boolean>() }
    val diffErrors = remember(sessionId) { mutableStateMapOf<String, String>() }

    fun toggleFile(file: GitFileStatus) {
        val key = "${if (file.isStaged) "S" else "U"}:${file.fullPath}"
        val next = expandedFiles[key] != true
        expandedFiles[key] = next
        if (next && key !in loadedDiffs && loadingDiffs[key] != true) {
            loadingDiffs[key] = true
            diffErrors.remove(key)
            scope.launch {
                try {
                    val response = hub.session.api.getGitDiffFile(sessionId, file.fullPath, file.isStaged)
                    if (!response.success) {
                        diffErrors[key] = response.error ?: response.stderr ?: "无法读取文件改动"
                    } else {
                        loadedDiffs[key] = UnifiedDiffParser.parse(response.stdout.orEmpty())
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    diffErrors[key] = failure.message ?: "无法读取文件改动"
                } finally {
                    loadingDiffs.remove(key)
                }
            }
        }
    }

    Column(modifier = modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            val branchText = status?.branch?.let { "⎇ $it" } ?: "工作区改动"
            val total = (status?.totalStaged ?: 0) + (status?.totalUnstaged ?: 0)
            Text(
                "$branchText · $total 项改动",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            OutlinedButton(
                onClick = onOpenAllFiles,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text("浏览全部文件", fontSize = 12.sp)
            }
            IconButton(onClick = {
                loadedDiffs.clear()
                diffErrors.clear()
                onRefresh()
            }) {
                Icon(Icons.Default.Refresh, contentDescription = "刷新改动")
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

        val allFiles = remember(status) {
            status?.let { it.unstagedFiles + it.stagedFiles }.orEmpty()
        }
        if (allFiles.isEmpty() && !loading) {
            Column(
                modifier = Modifier.fillMaxSize().padding(32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("当前工作区暂无未提交改动", style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.size(8.dp))
                TextButton(onClick = onOpenAllFiles) {
                    Text("浏览全部工作区文件（支持 ≤10 MiB 预览与另存）")
                }
            }
            return
        }

        LazyColumn(
            modifier = Modifier.weight(1f),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(allFiles, key = { "${if (it.isStaged) "S" else "U"}:${it.fullPath}" }) { file ->
                val key = "${if (file.isStaged) "S" else "U"}:${file.fullPath}"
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
                            Column(Modifier.weight(1f)) {
                                Text(
                                    file.fileName,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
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
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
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
                                        DiffView(file = diffFile, compact = false, modifier = Modifier.fillMaxWidth())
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

/** Loads git status + numstat counts once on demand for the `[改动 (N)]` badge & pane. */
internal suspend fun fetchSessionGitChanges(hub: HubGraph, sessionId: String): Pair<GitStatusFiles?, String?> {
    val statusResult = try {
        hub.session.api.getGitStatus(sessionId)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        return null to (failure.message ?: "无法读取 Git 状态")
    }
    if (!statusResult.success) {
        return null to (statusResult.error ?: statusResult.stderr ?: "当前目录不是 Git 仓库")
    }
    val (unstaged, staged) = coroutineScope {
        val u = async { runCatching { hub.session.api.getGitDiffNumstat(sessionId, staged = false) }.getOrNull() }
        val s = async { runCatching { hub.session.api.getGitDiffNumstat(sessionId, staged = true) }.getOrNull() }
        u.await() to s.await()
    }
    val parsed = GitStatusParser.buildGitStatusFiles(
        statusOutput = statusResult.stdout.orEmpty(),
        unstagedDiffOutput = if (unstaged?.success == true) unstaged.stdout.orEmpty() else "",
        stagedDiffOutput = if (staged?.success == true) staged.stdout.orEmpty() else "",
    )
    return parsed to null
}

package app.hapi.companion.feature.diff

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.protocol.git.GitFileStatus

@Composable
internal fun DiffTopToolbar(
    scope: DiffScope,
    onScopeChange: (DiffScope) -> Unit,
    totalAdded: Int,
    totalRemoved: Int,
    allExpanded: Boolean,
    onToggleExpandAll: () -> Unit,
    softWrap: Boolean,
    onToggleSoftWrap: () -> Unit,
    onOpenFileTree: () -> Unit,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Scope toggle: 上一轮 / 未提交
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
        ) {
            Row(modifier = Modifier.padding(2.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                ScopePill(
                    label = "上一轮",
                    selected = scope == DiffScope.LAST_TURN,
                    onClick = { onScopeChange(DiffScope.LAST_TURN) },
                )
                ScopePill(
                    label = "未提交",
                    selected = scope == DiffScope.UNCOMMITTED,
                    onClick = { onScopeChange(DiffScope.UNCOMMITTED) },
                )
            }
        }

        // Total +X -Y
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.weight(1f),
        ) {
            if (totalAdded > 0 || totalRemoved > 0) {
                Text(
                    "+$totalAdded",
                    color = AnyHarnessColors.Emerald,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "-$totalRemoved",
                    color = AnyHarnessColors.CoralRed,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        IconButton(onClick = onToggleExpandAll, modifier = Modifier.size(34.dp)) {
            Icon(
                imageVector = if (allExpanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                contentDescription = if (allExpanded) "全部折叠" else "全部展开",
                modifier = Modifier.size(18.dp),
            )
        }
        Surface(
            shape = RoundedCornerShape(8.dp),
            color = if (softWrap) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier.clickable(onClick = onToggleSoftWrap),
        ) {
            Text(
                text = if (softWrap) "折行" else "横滑",
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                color = if (softWrap) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp),
            )
        }
        IconButton(onClick = onOpenFileTree, modifier = Modifier.size(34.dp)) {
            Icon(
                imageVector = Icons.Default.List,
                contentDescription = "文件树筛选",
                modifier = Modifier.size(18.dp),
            )
        }
        IconButton(onClick = onRefresh, modifier = Modifier.size(34.dp)) {
            Icon(
                imageVector = Icons.Default.Refresh,
                contentDescription = "刷新改动",
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@Composable
private fun ScopePill(label: String, selected: Boolean, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (selected) MaterialTheme.colorScheme.primary else androidx.compose.ui.graphics.Color.Transparent,
        modifier = Modifier.clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DiffFileTreeSheet(
    files: List<GitFileStatus>,
    onSelectFile: (GitFileStatus) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val collapsedFolders = remember { mutableStateMapOf<String, Boolean>() }
    val filtered = remember(files, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) files
        else files.filter { it.fullPath.lowercase().contains(q) || it.fileName.lowercase().contains(q) }
    }
    val grouped = remember(filtered) {
        filtered.groupBy { file ->
            val dir = file.fullPath.replace('\\', '/').substringBeforeLast('/', missingDelimiterValue = "")
            dir.ifEmpty { "." }
        }.toSortedMap()
    }

    app.hapi.companion.ui.components.HapiModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "改动文件树 (${filtered.size}/${files.size})",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("搜索文件名或路径…") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                grouped.forEach { (folder, folderFiles) ->
                    val isCollapsed = collapsedFolders[folder] == true
                    item(key = "dir:$folder") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { collapsedFolders[folder] = !isCollapsed }
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(if (isCollapsed) "▸" else "▾", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(
                                text = folder,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.MiddleEllipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Text("${folderFiles.size}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    if (!isCollapsed) {
                        items(folderFiles, key = { "${if (it.isStaged) "S" else "U"}:${it.fullPath}" }) { file ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        onSelectFile(file)
                                        onDismiss()
                                    }
                                    .padding(start = 18.dp, top = 6.dp, bottom = 6.dp, end = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = file.fileName,
                                    style = MaterialTheme.typography.bodyMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (file.linesAdded > 0) {
                                    Text("+${file.linesAdded}", color = AnyHarnessColors.Emerald, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
                                }
                                if (file.linesRemoved > 0) {
                                    Text("-${file.linesRemoved}", color = AnyHarnessColors.CoralRed, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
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
internal fun DiffReviewDraftBar(
    comments: List<DiffReviewComment>,
    onFillComposer: (String) -> Unit,
    onSendAll: (String) -> Unit,
    onClearAll: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (comments.isEmpty()) return
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    text = "待发批注 (${comments.size})",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = comments.last().let { "${it.path.substringAfterLast('/')}:${it.startLine} · ${it.comment}" },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            TextButton(onClick = onClearAll, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp)) {
                Text("清空", fontSize = 12.sp)
            }
            OutlinedButton(
                onClick = { onFillComposer(DiffReviewFormatter.formatBatch(comments)) },
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text("回填", fontSize = 12.sp)
            }
            Button(
                onClick = { onSendAll(DiffReviewFormatter.formatBatch(comments)) },
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
            ) {
                Text("打包发送", fontSize = 12.sp)
            }
        }
    }
}

@Composable
internal fun DiffAnnotationDialog(
    anchor: DiffAnnotationAnchor,
    onAddToPool: (String) -> Unit,
    onFillDirectly: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var note by remember(anchor) { mutableStateOf("") }
    val lineLabel = if (anchor.startLine == anchor.endLine) "L${anchor.startLine}" else "L${anchor.startLine}-L${anchor.endLine}"
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("行级批注 · ${anchor.path.substringAfterLast('/')}:$lineLabel", style = MaterialTheme.typography.titleSmall) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = { Text("输入修改建议或审查意见") },
                    minLines = 2,
                    maxLines = 5,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                TextButton(
                    enabled = note.isNotBlank(),
                    onClick = {
                        val item = DiffReviewComment(
                            id = "${anchor.path}:${anchor.startLine}:${System.currentTimeMillis()}",
                            path = anchor.path,
                            startLine = anchor.startLine,
                            endLine = anchor.endLine,
                            snippet = anchor.snippet,
                            comment = note.trim(),
                        )
                        onFillDirectly(DiffReviewFormatter.formatSingle(item))
                        onDismiss()
                    },
                ) {
                    Text("直接回填")
                }
                Button(
                    enabled = note.isNotBlank(),
                    onClick = {
                        onAddToPool(note.trim())
                        onDismiss()
                    },
                ) {
                    Text("加入批注池")
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

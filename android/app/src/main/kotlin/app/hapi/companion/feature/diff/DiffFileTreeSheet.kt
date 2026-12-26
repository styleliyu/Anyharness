package app.hapi.companion.feature.diff

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DiffFileTreeSheet(
    files: List<GitFileStatus>,
    comments: List<DiffReviewComment>,
    filter: DiffTreeFilter,
    onFilterChange: (DiffTreeFilter) -> Unit,
    onSelectFile: (GitFileStatus) -> Unit,
    onDismiss: () -> Unit,
    reviewed: Set<GitFileStatus>? = null,
) {
    var result by remember(files, comments, filter, reviewed) { mutableStateOf<DiffTreeResults?>(null) }
    LaunchedEffect(files, comments, filter, reviewed) {
        result = withContext(Dispatchers.Default) { filterDiffFiles(files, comments, filter, reviewed.orEmpty()) }
    }
    val shown = result
    HapiModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            Modifier.fillMaxWidth().fillMaxHeight(0.9f).imePadding().navigationBarsPadding().padding(horizontal = 16.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "改动文件 · ${shown?.count ?: "…"}/${files.size} 项",
                    Modifier.weight(1f), style = MaterialTheme.typography.titleSmall,
                )
                TextButton(enabled = filter != DiffTreeFilter(), onClick = { onFilterChange(DiffTreeFilter()) }) {
                    Text("重置")
                }
                IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, "关闭文件树") }
            }
            OutlinedTextField(
                value = filter.query,
                onValueChange = { onFilterChange(filter.copy(query = it)) },
                placeholder = { Text("搜索文件名或路径") },
                trailingIcon = if (filter.query.isEmpty()) null else {
                    {
                        IconButton(onClick = { onFilterChange(filter.copy(query = "")) }) {
                            Icon(Icons.Default.Close, "清除路径")
                        }
                    }
                },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("diff-tree-search"),
            )
            TreeFilters(filter, onFilterChange, showProgress = reviewed != null)
            if (reviewed != null) {
                Text(
                    "标记仅在本机有效，刷新或离开改动面板后重置。",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 6.dp),
                )
            }
            when {
                shown == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
                shown.count == 0 -> Text(
                    when {
                        files.isEmpty() -> "当前范围暂无改动"
                        filter.pendingOnly && shown.pendingCount == 0 -> "这个范围的改动都已看过。"
                        else -> "没有匹配的改动，试试重置筛选。"
                    },
                    modifier = Modifier.padding(vertical = 16.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                else -> TreeMatches(shown, filter, Modifier.weight(1f)) {
                    onSelectFile(it)
                    onDismiss()
                }
            }
        }
    }
}

@Composable
private fun TreeFilters(filter: DiffTreeFilter, onChange: (DiffTreeFilter) -> Unit, showProgress: Boolean) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        TreeChoice("diff-tree-kind", filter.change?.diffLabel() ?: "类型", filter.change != null) { close ->
            DropdownMenuItem(text = { Text("全部类型") }, onClick = {
                close()
                onChange(filter.copy(change = null))
            })
            for (change in GitFileChange.entries) {
                if (change == GitFileChange.UNTRACKED) continue
                DropdownMenuItem(
                    text = { Text(if (change == GitFileChange.ADDED) "新增（含未跟踪）" else change.diffLabel()) },
                    onClick = {
                        close()
                        onChange(filter.copy(change = change))
                    },
                )
            }
        }
        TreeChoice("diff-tree-side", filter.staged?.let { if (it) "已暂存" else "未暂存" } ?: "状态", filter.staged != null) { close ->
            for ((choice, label) in listOf(null to "全部状态", false to "未暂存", true to "已暂存")) {
                DropdownMenuItem(text = { Text(label) }, onClick = {
                    close()
                    onChange(filter.copy(staged = choice))
                })
            }
        }
        FilterChip(
            selected = filter.annotatedOnly,
            onClick = { onChange(filter.copy(annotatedOnly = !filter.annotatedOnly)) },
            label = { Text("有批注") },
            colors = hapiFilterChipColors(),
        )
        if (showProgress) {
            FilterChip(
                selected = filter.pendingOnly,
                onClick = { onChange(filter.copy(pendingOnly = !filter.pendingOnly)) },
                label = { Text("待查看") },
                colors = hapiFilterChipColors(),
                modifier = Modifier.testTag("diff-tree-pending"),
            )
        }
    }
}

@Composable
private fun TreeChoice(tag: String, label: String, active: Boolean, options: @Composable (() -> Unit) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        FilterChip(
            selected = active, onClick = { expanded = true }, colors = hapiFilterChipColors(),
            modifier = Modifier.testTag(tag),
            label = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(label)
                    Icon(Icons.Default.KeyboardArrowDown, null, Modifier.size(16.dp))
                }
            },
        )
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options { expanded = false }
        }
    }
}

@Composable
private fun TreeMatches(
    result: DiffTreeResults,
    filter: DiffTreeFilter,
    modifier: Modifier,
    onSelect: (GitFileStatus) -> Unit,
) {
    val collapsed = remember(filter) { mutableStateMapOf<String, Boolean>() }
    val list = key(filter) { rememberLazyListState() }
    val query = filter.pathQuery
    LazyColumn(state = list, modifier = modifier.fillMaxWidth(), contentPadding = PaddingValues(bottom = 16.dp)) {
        result.groups.forEach { (folder, rows) ->
            val hidden = collapsed[folder] == true
            item(key = "dir:$folder") {
                Row(
                    Modifier.fillMaxWidth().clickable { collapsed[folder] = !hidden }.heightIn(min = 48.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(if (hidden) "▸" else "▾", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(
                        highlightedPath(if (folder == ".") "根目录" else folder, query.substringBeforeLast('/')),
                        modifier = Modifier.weight(1f), style = MaterialTheme.typography.labelLarge,
                        maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
                    )
                    Text("${rows.size} 项", style = MaterialTheme.typography.labelSmall)
                }
            }
            if (!hidden) {
                items(rows, key = { it.file.diffKey() }) { row ->
                    TreeFile(row, query, onClick = { onSelect(row.file) })
                }
            }
        }
    }
}

@Composable
private fun TreeFile(row: DiffTreeRow, query: String, onClick: () -> Unit) {
    val file = row.file
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).testTag("diff-tree-file")
            .heightIn(min = 56.dp).padding(start = 20.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                highlightedPath(file.fileName, query.substringAfterLast('/')),
                style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
            )
            if (row.matchedOldPath) {
                Text(
                    highlightedPath(file.oldPath.orEmpty().replace('\\', '/'), query),
                    style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                buildString {
                    append(file.status.diffLabel())
                    append(if (file.isStaged) " · 已暂存" else " · 未暂存")
                    if (row.annotations != 0) append(" · ${row.annotations} 条批注")
                    if (row.reviewed) append(" · 已看过")
                },
                color = if (row.annotations > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelSmall,
            )
        }
        Column(horizontalAlignment = Alignment.End) {
            if (file.linesAdded > 0) Text("+${file.linesAdded}", color = AnyHarnessColors.Emerald,
                fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelSmall)
            if (file.linesRemoved > 0) Text("-${file.linesRemoved}", color = AnyHarnessColors.CoralRed,
                fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable
private fun highlightedPath(text: String, query: String): AnnotatedString {
    val colors = MaterialTheme.colorScheme
    return buildAnnotatedString {
        val start = if (query.isEmpty()) -1 else text.indexOf(query, ignoreCase = true)
        if (start < 0) {
            append(text)
        } else {
            append(text.substring(0, start))
            withStyle(SpanStyle(fontWeight = FontWeight.Bold, background = colors.primaryContainer, color = colors.onPrimaryContainer)) {
                append(text.substring(start, start + query.length))
            }
            append(text.substring(start + query.length))
        }
    }
}

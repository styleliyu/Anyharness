package app.hapi.companion.feature.diff

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.files.FileWorkspace
import app.hapi.companion.ui.components.FullTextAction
import app.hapi.companion.ui.components.HapiModalBottomSheet

@Composable
internal fun DiffReviewControls(
    drafts: DiffReviewDrafts,
    window: FileWorkspace,
    snapshotId: String,
    annotation: DiffReviewComment?,
    onCloseAnnotation: () -> Unit,
    onOpenFile: (String, Int?) -> Unit,
    onFillComposer: (String) -> Boolean,
) {
    var open by remember(window) { mutableStateOf(false) }
    val comments = drafts.comments(window)
    if (comments.isNotEmpty()) {
        Surface(
            modifier = Modifier.fillMaxWidth().clickable { open = true }.testTag("review-open"),
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
        ) {
            Row(
                Modifier.heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("批注清单 · ${comments.size}", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                    val last = comments.last()
                    Text(
                        "${last.path.substringAfterLast('/')}: ${last.comment}",
                        maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text("查看清单", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            }
        }
        if (open) {
            ReviewSheet(
                items = comments,
                snapshotId = snapshotId,
                onInsert = { drafts.insert(window, it, onFillComposer) },
                onRemove = { drafts.remove(window, it) },
                onEdit = { item, text -> drafts.edit(window, item, text) },
                onOpenFile = onOpenFile,
                onDismiss = { open = false },
            )
        }
    }
    if (annotation != null) {
        ReviewEditor(
            item = annotation,
            editing = false,
            onSave = { text, insert ->
                if (insert && annotation.needsRecheck(snapshotId)) {
                    "改动需要重新核对，请先加入清单，确认原片段后再插入。"
                } else {
                    drafts.add(window, annotation.copy(comment = text), onFillComposer.takeIf { insert })
                }
            },
            onDismiss = onCloseAnnotation,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReviewSheet(
    items: List<DiffReviewComment>,
    snapshotId: String,
    onInsert: (List<DiffReviewComment>) -> String?,
    onRemove: (List<DiffReviewComment>) -> String?,
    onEdit: (DiffReviewComment, String) -> String?,
    onOpenFile: (String, Int?) -> Unit,
    onDismiss: () -> Unit,
) {
    var editing by remember { mutableStateOf<DiffReviewComment?>(null) }
    var removing by remember { mutableStateOf<List<DiffReviewComment>?>(null) }
    var inserting by remember { mutableStateOf<List<DiffReviewComment>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    fun insert(selection: List<DiffReviewComment>, confirmed: Boolean = false) {
        if (!confirmed && reviewInsertWarning(selection, snapshotId) != null) {
            inserting = selection
            return
        }
        inserting = null
        error = onInsert(selection)
        if (error == null) onDismiss()
    }

    HapiModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.85f).navigationBarsPadding().padding(horizontal = 16.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("批注清单 · ${items.size}", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
            Text(
                "清单仅在当前连接中暂存。插入后请在聊天中核对并手动发送。",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(items, key = { it.id }) { item ->
                    ReviewCard(
                        item = item,
                        snapshotId = snapshotId,
                        onOpenFile = { line ->
                            onDismiss()
                            onOpenFile(item.path, line)
                        },
                        onEdit = { editing = item },
                        onRemove = { removing = listOf(item) },
                        onInsert = { insert(listOf(item)) },
                    )
                }
            }
            if (items.size > 1) {
                HorizontalDivider()
                Row(
                    Modifier.fillMaxWidth().padding(vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = { removing = items }) { Text("清空") }
                    FullTextAction(remember(items) { DiffReviewFormatter.formatBatch(items) }, compact = true)
                    Button(onClick = { insert(items) }) { Text("全部插入") }
                }
            }
        }
    }

    editing?.let { item ->
        ReviewEditor(
            item, editing = true,
            onSave = { note, _ -> onEdit(item, note) },
            onDismiss = { editing = null },
        )
    }
    removing?.let { selection ->
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text(if (selection.size == 1) "删除这条批注？" else "清空 ${selection.size} 条批注？") },
            text = { Text("已插入聊天草稿的内容会保留。") },
            confirmButton = {
                TextButton(onClick = {
                    error = onRemove(selection)
                    removing = null
                    if (error == null && selection.size == items.size) onDismiss()
                }) { Text("确认删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("取消") } },
        )
    }
    inserting?.let { selection ->
        AlertDialog(
            onDismissRequest = { inserting = null },
            title = { Text("插入 ${selection.size} 条批注？") },
            text = { Text(reviewInsertWarning(selection, snapshotId).orEmpty()) },
            confirmButton = {
                TextButton(onClick = {
                    if (inserting == selection) insert(selection, confirmed = true)
                }) { Text("仍然插入") }
            },
            dismissButton = { TextButton(onClick = { inserting = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun ReviewCard(
    item: DiffReviewComment,
    snapshotId: String,
    onOpenFile: (Int?) -> Unit,
    onEdit: () -> Unit,
    onRemove: () -> Unit,
    onInsert: () -> Unit,
) {
    var expanded by remember(item.id) { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    Surface(shape = RoundedCornerShape(14.dp), color = colors.surfaceContainerHigh) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
            Column(
                Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(top = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    item.path, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                    maxLines = if (expanded) Int.MAX_VALUE else 1, overflow = TextOverflow.MiddleEllipsis,
                )
                Text(
                    buildList {
                        add(item.lines)
                        add(item.side)
                        if (item.needsRecheck(snapshotId)) add("上次查看")
                        if (item.inserted) add("已插入过")
                    }.joinToString(" · "),
                    style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant,
                )
                if (expanded) {
                    ReviewSnippet(item)
                }
                Text(
                    item.comment, style = MaterialTheme.typography.bodyMedium,
                    maxLines = if (expanded) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis,
                )
            }
            if (expanded) {
                val line = item.currentFileLine(snapshotId)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (line == null) "原行号可能不适用，仅打开文件。" else "定位到第 $line 行，内容可能已变化。",
                        Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                    )
                    TextButton(onClick = { onOpenFile(line) }) { Text("查看当前文件") }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                TextButton(
                    onClick = { expanded = !expanded },
                    contentPadding = PaddingValues(horizontal = 2.dp),
                ) { Text(if (expanded) "收起" else "展开") }
                FullTextAction(remember(item) { DiffReviewFormatter.formatSingle(item) }, compact = true)
                IconButton(onClick = onEdit) { Icon(Icons.Default.Edit, "编辑批注") }
                IconButton(onClick = onRemove) { Icon(Icons.Default.Delete, "删除批注") }
                TextButton(
                    onClick = onInsert,
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(horizontal = 2.dp),
                ) { Text("插入") }
            }
        }
    }
}

@Composable
private fun ReviewSnippet(item: DiffReviewComment, maxLines: Int = Int.MAX_VALUE) {
    Text(
        item.snippet.ifEmpty { "代码片段过长，仅附文件和行号。" },
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
private fun ReviewEditor(
    item: DiffReviewComment,
    editing: Boolean,
    onSave: (String, Boolean) -> String?,
    onDismiss: () -> Unit,
) {
    var note by remember(item.id) { mutableStateOf(item.comment) }
    var error by remember(item.id) { mutableStateOf<String?>(null) }
    var discard by remember(item.id) { mutableStateOf(false) }
    val valid = note.isNotBlank() && note.trim().length <= DiffReviewDrafts.NOTE_LIMIT
    fun cancel() {
        if (note != item.comment) discard = true else onDismiss()
    }
    fun save(insert: Boolean) {
        error = onSave(note.trim(), insert)
        if (error == null) onDismiss()
    }

    AlertDialog(
        onDismissRequest = ::cancel,
        modifier = Modifier.imePadding(),
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (editing) "编辑批注" else "添加批注", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                IconButton(onClick = ::cancel) { Icon(Icons.Default.Close, "关闭批注") }
            }
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "${item.path} · ${item.lines} · ${item.side}",
                    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary,
                )
                ReviewSnippet(item, maxLines = 4)
                if (item.inserted) {
                    Text("已插入草稿的文字不会随批注更新。", style = MaterialTheme.typography.bodySmall)
                }
                OutlinedTextField(
                    value = note,
                    onValueChange = {
                        note = it
                        error = null
                    },
                    label = { Text("审阅意见") },
                    minLines = 2,
                    maxLines = 6,
                    modifier = Modifier.fillMaxWidth().testTag("review-note"),
                )
                if (note.trim().length > DiffReviewDrafts.NOTE_LIMIT) {
                    Text("批注最多 ${DiffReviewDrafts.NOTE_LIMIT} 个字符。", color = MaterialTheme.colorScheme.error)
                }
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            Button(enabled = valid, onClick = { save(false) }) { Text(if (editing) "保存" else "加入清单") }
        },
        dismissButton = {
            if (editing) {
                TextButton(onClick = ::cancel) { Text("取消") }
            } else {
                TextButton(enabled = valid, onClick = { save(true) }) { Text("插入草稿") }
            }
        },
    )
    if (discard) {
        AlertDialog(
            onDismissRequest = { discard = false },
            title = { Text("放弃这次编辑？") },
            confirmButton = { TextButton(onClick = onDismiss) { Text("放弃") } },
            dismissButton = { TextButton(onClick = { discard = false }) { Text("继续编辑") } },
        )
    }
}

package app.hapi.companion.feature.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.protocol.wire.SessionSummary
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal class FollowUpAction(val marked: Boolean, val open: () -> Unit) {
    val label get() = if (marked) "查看跟进" else "稍后跟进"
}

internal class WindowFollowUps(
    val snapshot: FollowUpState?,
    val notice: String?,
    val retry: (() -> Unit)?,
    private val show: (String, SessionSummary?) -> Unit,
) {
    val ids = snapshot?.entries?.keys.orEmpty()
    val writable = snapshot?.connectedEpoch != null

    fun action(row: SessionSummary): FollowUpAction? {
        val marked = row.id in ids
        if (!marked && (!writable || !isSubstantiveSession(row))) return null
        return FollowUpAction(marked) { show(row.id, row) }
    }

    fun viewMarked(id: String, row: SessionSummary?) {
        if (id in ids && (row == null || row.id == id)) show(id, row)
    }
}

private class FollowUpTarget(val id: String, val session: SessionSummary?, val expected: FollowUpState)

@Composable
internal fun rememberWindowFollowUps(store: FollowUpStore, notify: (String) -> Unit): WindowFollowUps = key(store) {
    val state by store.state.collectAsState()
    val snapshot = state.takeIf(store::isCurrent)
    var target by remember(state.namespace) { mutableStateOf<FollowUpTarget?>(null) }
    val opened = target
    if (opened != null) key(opened) {
        val existing = opened.expected.entries[opened.id]
        val row = opened.session
        val available = row != null && isSubstantiveSession(row)
        FollowUpEditor(
            title = row?.let(::sessionShortTitle) ?: "原窗口暂不可用",
            initialNote = existing?.note,
            current = opened.expected === snapshot,
            online = snapshot?.connectedEpoch != null,
            available = available,
            onDismiss = { target = null },
            onCommit = { note ->
                val result = when {
                    note == null -> store.complete(opened.id, opened.expected)
                    row != null && available -> store.save(row, note, opened.expected)
                    else -> "原窗口暂不可用"
                }
                if (result == null && target === opened) {
                    target = null
                    notify(when {
                        note == null -> "已完成跟进"
                        existing == null -> "已加入「任务 → 待跟进」"
                        else -> "已保存跟进备注"
                    })
                }
                result
            },
        )
    }
    val notice = when {
        state.namespace.isNullOrBlank() -> "连接电脑并核对账号后，可查看本机跟进。"
        state.loadFailed -> "未能读取本机跟进，清理历史已暂停。"
        !state.loaded -> "正在读取本机跟进…"
        snapshot == null -> "账号或连接已变化，请重新核对。"
        snapshot.connectedEpoch == null -> "离线时只能查看，连接电脑后可修改跟进。"
        else -> null
    }
    WindowFollowUps(snapshot, notice, if (state.loadFailed) store::retry else null) { id, row ->
        if (snapshot != null && store.isCurrent(snapshot) && target == null) {
            target = FollowUpTarget(id, row, snapshot)
        }
    }
}

private fun FollowUpState.canOpenWindow(row: SessionSummary) =
    loaded && !loadFailed && !namespace.isNullOrBlank() && connectedEpoch != null &&
        row.id.isNotBlank() && entries[row.id]?.sessionId == row.id && isSubstantiveSession(row)

internal fun FollowUpState.matchesWindow(selected: SessionSummary, sessions: List<SessionSummary>): Boolean {
    if (!canOpenWindow(selected)) return false
    val current = sessions.singleOrNull { it.id == selected.id } ?: return false
    return isSubstantiveSession(current) && current.createdAt == selected.createdAt &&
        current.metadataVersion == selected.metadataVersion && current.metadata == selected.metadata
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
internal fun FollowUpFinder(
    sessions: List<SessionSummary>,
    followUps: WindowFollowUps,
    onOpenWindow: (FollowUpState, SessionSummary) -> Boolean,
    onDismiss: () -> Unit,
) {
    val snapshot = followUps.snapshot ?: return
    key(snapshot.namespace, snapshot.connectedEpoch) {
        // Private input lives only in this sheet. Never bind it to the saved home search field.
        var query by remember { mutableStateOf("") }
        var subset by remember { mutableStateOf(FollowUpSubset.ALL) }
        var stale by remember(query, subset, snapshot) { mutableStateOf(false) }
        val byId = remember(sessions, snapshot.entries.keys) {
            sessions.asSequence().filter { it.id in snapshot.entries }.associateBy { it.id }
        }
        val matches = remember(snapshot, byId, query, subset) {
            findLocalFollowUps(snapshot.entries.values, byId, query, subset)
        }
        HapiModalBottomSheet(
            onDismissRequest = onDismiss,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            val focusManager = LocalFocusManager.current
            val list = rememberLazyListState()
            LaunchedEffect(query, subset) { list.scrollToItem(0) }
            Column(
                Modifier.fillMaxWidth().fillMaxHeight(0.9f).navigationBarsPadding().imePadding().padding(horizontal = 16.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "查找跟进 · ${matches.size}", Modifier.weight(1f),
                        style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                    )
                    TextButton(onClick = onDismiss) { Text("关闭") }
                }
                OutlinedTextField(
                    value = query, onValueChange = { query = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag("follow-up-local-query"),
                    label = { Text("本机查找标题或备注") },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                    trailingIcon = {
                        if (query.isNotEmpty()) IconButton(onClick = { query = "" }) {
                            Icon(Icons.Default.Close, contentDescription = "清空本机查找")
                        }
                    },
                )
                FollowUpSubsetBar(subset) {
                    focusManager.clearFocus()
                    subset = it
                }
                if (stale) {
                    Text(
                        "窗口、账号或连接已变化，请重新核对。",
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error,
                    )
                }
                LazyColumn(state = list) {
                    item(key = "scope") {
                        Text(
                            "仅查当前电脑和账号在本机的全部跟进，忽略工作台筛选。" +
                                if (snapshot.connectedEpoch == null) "离线时只能查看跟进。" else "",
                            Modifier.padding(vertical = 6.dp), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (matches.isEmpty()) item(key = "empty") {
                        Text(
                            when {
                                snapshot.entries.isEmpty() -> "暂无待跟进的窗口"
                                query.isNotBlank() -> "没有匹配的跟进"
                                subset == FollowUpSubset.NOTES -> "没有填写备注的跟进"
                                else -> "没有已归档或暂不可用的跟进"
                            },
                            modifier = Modifier.padding(vertical = 16.dp), style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    items(matches, key = { "match-${it.sessionId}" }) { match ->
                        val row = byId[match.sessionId]
                        HorizontalDivider()
                        FollowUpResult(
                            match,
                            onView = {
                                focusManager.clearFocus()
                                followUps.viewMarked(match.sessionId, row)
                            },
                            onOpen = if (row == null || !snapshot.canOpenWindow(row)) null else {
                                {
                                    focusManager.clearFocus()
                                    stale = !onOpenWindow(snapshot, row)
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun FollowUpResult(match: FollowUpMatch, onView: () -> Unit, onOpen: (() -> Unit)?) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.fillMaxWidth().clickable(onClickLabel = "查看跟进", onClick = onView)
            .heightIn(min = 56.dp).padding(top = 10.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(match.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
                match.status?.let {
                    Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = secondary)
                }
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
        }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(
                followUpUpdatedLabel(match.updatedAt),
                Modifier.padding(vertical = if (onOpen == null) 6.dp else 12.dp),
                style = MaterialTheme.typography.bodySmall, color = secondary,
            )
            if (onOpen != null) {
                TextButton(onClick = onOpen, modifier = Modifier.semantics { stateDescription = match.title }) {
                    Text("打开窗口")
                }
            }
        }
    }
}

@Composable
internal fun FollowUpEditor(
    title: String,
    initialNote: String?,
    current: Boolean,
    online: Boolean,
    available: Boolean,
    onDismiss: () -> Unit,
    onCommit: suspend (String?) -> String?,
) {
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf(initialNote.orEmpty()) }
    var busy by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val marked = initialNote != null
    val writable = current && online
    val editing = writable && available && !confirming
    val length = FollowUpStore.noteLength(note)
    val tooLong = length > FollowUpStore.NOTE_LIMIT

    fun commit(value: String?) {
        if (busy || !writable || (value != null && (!editing || tooLong))) return
        busy = true
        error = null
        scope.launch {
            try {
                error = onCommit(value)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = "未能保存跟进，请重试。"
            } finally {
                busy = false
            }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(if (marked) "待跟进" else "稍后跟进") },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (!current) {
                    Text("账号、连接或跟进记录已变化，请关闭后重新打开。")
                    return@Column
                }
                Text(title, fontWeight = FontWeight.SemiBold, maxLines = 3, overflow = TextOverflow.Ellipsis)
                if (editing) {
                    OutlinedTextField(
                        value = note,
                        onValueChange = { note = it; error = null },
                        enabled = !busy,
                        label = { Text("跟进备注（可选）") },
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                        supportingText = { Text("$length / ${FollowUpStore.NOTE_LIMIT} 字") },
                        isError = tooLong,
                        minLines = 2,
                        maxLines = 5,
                        modifier = Modifier.fillMaxWidth(),
                    )
                } else {
                    Text(initialNote?.takeIf { it.isNotBlank() } ?: "未添加备注")
                }
                Text(
                    when {
                        !online -> "仅供离线查看。重新连接后可修改跟进。"
                        confirming -> "完成后会移除本机标记和备注，原窗口保留。"
                        !available -> "窗口已归档或暂不可用，仍可完成本机跟进。"
                        else -> "仅保存在这台手机，不发送给 Agent，也不会推送提醒。"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            when {
                !writable -> TextButton(onClick = onDismiss, enabled = !busy) { Text("关闭") }
                confirming -> TextButton(onClick = { commit(null) }, enabled = !busy) { Text("确认完成") }
                !available -> TextButton(onClick = { confirming = true }, enabled = !busy) { Text("完成跟进") }
                else -> TextButton(onClick = { commit(note) }, enabled = !busy && !tooLong && note != initialNote) {
                    Text(if (marked) "保存备注" else "保存跟进")
                }
            }
        },
        dismissButton = {
            if (writable) Row {
                if (marked && available && !confirming) TextButton(onClick = { confirming = true }, enabled = !busy) {
                    Text("完成跟进")
                }
                TextButton(onClick = { if (confirming) confirming = false else onDismiss() }, enabled = !busy) {
                    Text(if (confirming) "返回" else "取消")
                }
            }
        },
    )
}

private fun bookmark(filled: Boolean) = ImageVector.Builder(
    name = "FollowUp", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f,
).apply {
    addPath(
        pathData = addPathNodes("M5 5Q5 3 7 3H17Q19 3 19 5V21L12 16L5 21Z"),
        stroke = SolidColor(Color.Black), fill = if (filled) SolidColor(Color.Black) else null,
        strokeLineWidth = 1.8f, strokeLineJoin = StrokeJoin.Round,
    )
}.build()

private val filledBookmark by lazy { bookmark(true) }
private val outlineBookmark by lazy { bookmark(false) }

@Composable
internal fun FollowUpButton(action: FollowUpAction) {
    IconButton(onClick = action.open) {
        Icon(
            if (action.marked) filledBookmark else outlineBookmark,
            contentDescription = action.label,
            tint = if (action.marked) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
    }
}

internal fun followUpUpdatedLabel(at: Long): String =
    if (at > 0L) "跟进更新 ${formatActivityTime(at)}" else "跟进更新时间未知"

internal fun deletionMessage(title: String, marked: Boolean): String {
    val warning = if (marked) "这个窗口仍待跟进。删除后，本机标记会保留，可在「任务 → 待跟进」中完成。\n\n" else ""
    return warning + "将永久删除「$title」的对话历史，删除后不可恢复。"
}

@Composable
internal fun WindowDeleteDialog(
    hub: HubGraph,
    row: SessionSummary,
    snapshot: FollowUpState?,
    scope: CoroutineScope,
    dismiss: () -> Unit,
    notify: (String) -> Unit,
) {
    val expected = remember(hub, row) { snapshot }
    val valid = expected?.connectedEpoch != null && expected === snapshot && !row.active
    val changed = "窗口、连接或跟进记录已变化，请重新核对。"
    val title = confirmationTitle(row)
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("永久删除该会话记录？") },
        text = {
            Text(
                if (valid) {
                    val path = row.metadata?.path?.takeIf(String::isNotBlank)
                    deletionMessage(title, expected.entries.containsKey(row.id)) + path?.let { "\n\n目录 $it" }.orEmpty()
                } else changed,
                modifier = Modifier.verticalScroll(rememberScrollState()),
            )
        },
        confirmButton = {
            TextButton(enabled = valid, onClick = {
                if (!valid) return@TextButton
                dismiss()
                scope.launch {
                    val message = try {
                        hub.followUps.withCleanupLock {
                            if (!hub.followUps.isCurrent(expected) ||
                                hub.sessionStore.sessions.value.singleOrNull { it.id == row.id } != row
                            ) return@withCleanupLock changed
                            hub.sessionStore.deleteSession(row.id)
                            "已永久删除「${sessionShortTitle(row)}」"
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        "未确认删除结果，请刷新后核对。"
                    }
                    notify(message)
                }
            }) {
                Text("永久删除", color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = dismiss) { Text("取消") } },
    )
}

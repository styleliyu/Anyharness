package app.hapi.companion.feature.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.protocol.wire.SessionSummary
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal data class ActivityRow(val record: ActivityRecord, val session: SessionSummary, val occurrence: Int = 0) {
    val key = "${record.sessionId}/${record.kind}/${record.observedAt}/$occurrence"
}

internal fun activityRows(
    records: List<ActivityRecord>,
    sessions: List<SessionSummary>,
    verifiedIds: Set<String>,
    query: String,
    requestsOnly: Boolean,
): List<ActivityRow> {
    val visible = sessions.filter { it.id in verifiedIds && isSubstantiveSession(it) }.associateBy { it.id }
    val term = query.trim()
    // Count identical observations from the oldest end so adding at the front preserves the reader's position.
    val occurrences = mutableMapOf<ActivityRecord, Int>()
    return records.asReversed().mapNotNull { record ->
        if (requestsOnly && !record.kind.request) return@mapNotNull null
        val session = visible[record.sessionId] ?: return@mapNotNull null
        val matches = term.isEmpty() || record.kind.title.contains(term, true) ||
            sessionShortTitle(session).contains(term, true) || session.metadata?.path?.contains(term, true) == true ||
            agentDisplayName(session.metadata?.flavor).contains(term, true)
        if (!matches) return@mapNotNull null
        val occurrence = occurrences[record] ?: 0
        occurrences[record] = occurrence + 1
        ActivityRow(record, session, occurrence)
    }.asReversed()
}

@Composable
internal fun ActivityHistoryPane(hub: HubGraph, query: String, onSelect: (String) -> Unit) = key(hub) {
    val history by hub.activityRecorder.history.collectAsState()
    val namespace by hub.namespace.collectAsState()
    val current = history?.takeIf { it.namespace == namespace }
    if (current == null) {
        HistoryMessage("连接电脑并核对当前账号后，可查看这台手机的记录。")
    } else key(current.store) {
        ActivityList(hub, current, query, onSelect)
    }
}

@Composable
private fun ActivityList(hub: HubGraph, history: ActivityHistory, query: String, onSelect: (String) -> Unit) {
    val records by history.store.records.collectAsState(initial = emptyList())
    val sessions by hub.sessionStore.sessions.collectAsState()
    var requestsOnly by rememberSaveable(hub.hubUrl, history.namespace) { mutableStateOf(false) }
    var result by remember { mutableStateOf<String?>(null) }
    val rows = remember(records, sessions, history.sessionIds, query, requestsOnly) {
        activityRows(records.orEmpty(), sessions, history.sessionIds, query, requestsOnly)
    }
    val list = key(query, requestsOnly) { rememberLazyListState() }
    val first = rows.firstOrNull()?.key
    val followLatest = remember(first) { !list.canScrollBackward }
    LaunchedEffect(first) { if (followLatest) list.scrollToItem(0) }
    LaunchedEffect(result) {
        if (result != null) {
            delay(3_000)
            result = null
        }
    }

    HistoryControls(
        history, records?.size, rows.size, requestsOnly, { requestsOnly = !requestsOnly },
        clear = { hub.scope.isActive && hub.activityRecorder.clear(history.store) },
        report = { result = it },
    )
    val notice = when {
        result != null -> result
        records == null -> "无法读取本机记录。清除后可重新记录。"
        history.saveFailed -> "部分记录未能保存，请检查手机存储空间。"
        rows.isNotEmpty() -> null
        query.isNotBlank() -> "没有匹配的记录"
        requestsOnly -> "暂无请求记录"
        else -> "仅记录手机连接期间看到的运行和请求变化，最多保留 200 条。"
    }
    notice?.let { HistoryMessage(it) }
    LazyColumn(state = list, contentPadding = PaddingValues(bottom = 16.dp)) {
        items(rows, key = { it.key }) { row ->
            ActivityItem(row) {
                val id = row.record.sessionId
                val current = hub.activityRecorder.history.value
                if (hub.scope.isActive && current?.store === history.store && current.namespace == hub.namespace.value &&
                    id in current.sessionIds && hub.sessionStore.sessions.value.any { it.id == id && isSubstantiveSession(it) }
                ) {
                    onSelect(id)
                } else result = "窗口已变化，请刷新后再试"
            }
        }
    }
}

@Composable
private fun ActivityItem(row: ActivityRow, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Row(
        Modifier.fillMaxWidth().clickable(onClickLabel = "打开窗口", onClick = onClick)
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AgentFlavorIcon(row.session.metadata?.flavor, Modifier.padding(top = 1.dp).size(20.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    row.record.kind.title, modifier = Modifier.weight(1f), style = type.bodyMedium, fontWeight = FontWeight.SemiBold,
                    color = if (row.record.kind.request) colors.tertiary else colors.onSurface,
                )
                Text(formatActivityTime(row.record.observedAt), style = type.labelSmall, color = colors.onSurfaceVariant)
            }
            Text(
                listOfNotNull(sessionShortTitle(row.session), sessionDirectoryName(row.session)).distinct().joinToString(" · "),
                style = type.bodySmall, color = colors.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun HistoryMessage(message: String) {
    Text(
        message, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun HistoryControls(
    history: ActivityHistory,
    count: Int?,
    shown: Int,
    requestsOnly: Boolean,
    onToggle: () -> Unit,
    clear: suspend () -> Boolean,
    report: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var confirming by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val compact = LocalConfiguration.current.screenWidthDp / LocalDensity.current.fontScale < 260
    if (!confirming) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            FilterChip(
                selected = requestsOnly, onClick = onToggle,
                label = { Text("只看请求") }, colors = hapiFilterChipColors(),
            )
            Text(
                "$shown 条", modifier = Modifier.weight(1f).padding(start = 8.dp),
                style = MaterialTheme.typography.bodySmall, maxLines = 1, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (count != 0 || history.saveFailed) {
                TextButton(onClick = { confirming = true }, enabled = !busy) {
                    Text(
                        if (compact) "清除" else "清除记录",
                        modifier = Modifier.clearAndSetSemantics { contentDescription = "清除记录" },
                    )
                }
            }
        }
    } else {
        val amount = count?.takeIf { it > 0 }?.let { " $it 条" }.orEmpty()
        HistoryMessage("清除这台电脑当前账号的全部${amount}本机记录？会话和未读状态会保留。")
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = {
                if (busy) return@TextButton
                busy = true
                confirming = false
                scope.launch {
                    try {
                        report(if (clear()) "已清除本机记录" else "账号已变化，未清除")
                    } catch (_: IOException) {
                        report("清除失败，请重试")
                    } finally {
                        busy = false
                    }
                }
            }) { Text("全部清除", color = MaterialTheme.colorScheme.error) }
            TextButton(onClick = { confirming = false }) { Text("取消") }
        }
    }
}

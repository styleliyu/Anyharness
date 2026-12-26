package app.hapi.companion.feature.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors

private enum class RunFilter(val title: String) {
    ALL("全部"), ACTIVE("活跃"), COMPLETED("已完成"), ISSUES("异常"), UNKNOWN("未知")
}

private val AgentRunStatus.group: RunFilter
    get() = when (this) {
        AgentRunStatus.RUNNING, AgentRunStatus.PENDING -> RunFilter.ACTIVE
        AgentRunStatus.COMPLETED -> RunFilter.COMPLETED
        AgentRunStatus.FAILED, AgentRunStatus.CANCELLED -> RunFilter.ISSUES
        AgentRunStatus.UNKNOWN -> RunFilter.UNKNOWN
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentRunSheet(
    rows: List<AgentRunRow>,
    onOpenTool: (String) -> Unit,
    onDismiss: () -> Unit,
    notice: String? = null,
) {
    var filter by rememberSaveable { mutableStateOf(RunFilter.ALL) }
    val counts = remember(rows) { rows.groupingBy { it.status }.eachCount() }
    val visible = remember(rows, filter) {
        val newestFirst = rows.asReversed()
        if (filter == RunFilter.ALL) newestFirst else newestFirst.filter { it.status.group == filter }
    }
    val list = rememberLazyListState()
    val chipScroll = rememberScrollState()
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    HapiModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            Modifier.fillMaxWidth().then(if (rows.size <= 1) Modifier else Modifier.fillMaxHeight(0.88f))
                .navigationBarsPadding().testTag("agent-run-sheet"),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("子代理记录", style = type.titleMedium)
                    Text("已加载 ${rows.size} 条", style = type.bodySmall, color = colors.onSurfaceVariant)
                }
                IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, "关闭子代理记录") }
            }
            if (!notice.isNullOrBlank()) {
                Text(
                    notice, style = type.bodySmall, color = colors.primary,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
                        .testTag("agent-run-notice").semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            if (rows.isNotEmpty() || filter != RunFilter.ALL) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    RunChip(RunFilter.ALL, rows.size, filter) { filter = RunFilter.ALL }
                    Row(
                        Modifier.weight(1f).horizontalScroll(chipScroll).padding(end = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        for (item in RunFilter.entries) {
                            if (item == RunFilter.ALL) continue
                            val total = counts.entries.sumOf { if (it.key.group == item) it.value else 0 }
                            RunChip(item, total, filter) { filter = if (item == filter) RunFilter.ALL else item }
                        }
                    }
                }
            }
            HorizontalDivider(color = colors.outlineVariant)
            LaunchedEffect(filter) {
                if (filter == RunFilter.ALL) chipScroll.scrollTo(0)
                list.scrollToItem(0)
            }
            LazyColumn(
                state = list,
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false).testTag("agent-run-list"),
                contentPadding = PaddingValues(bottom = 12.dp),
            ) {
                item {
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                        Text(
                            if (rows.isEmpty()) "已加载的对话中暂无子代理记录。"
                            else "状态取自最近一次上报，可能已变化。启动参数仅代表请求。",
                            style = type.bodySmall, color = colors.onSurfaceVariant,
                        )
                        if (rows.isNotEmpty() && visible.isEmpty()) {
                            Text("暂无「${filter.title}」记录，点「全部」查看其他状态。", style = type.bodyMedium)
                        } else if (visible.isNotEmpty()) {
                            val breakdown = when (filter) {
                                RunFilter.ACTIVE -> "运行中 ${counts[AgentRunStatus.RUNNING] ?: 0} · 等待中 ${counts[AgentRunStatus.PENDING] ?: 0}"
                                RunFilter.ISSUES -> "失败 ${counts[AgentRunStatus.FAILED] ?: 0} · 已取消 ${counts[AgentRunStatus.CANCELLED] ?: 0}"
                                else -> null
                            }
                            if (breakdown != null) Text(breakdown, style = type.labelMedium, color = colors.primary)
                        }
                    }
                }
                items(visible, key = { it.id }) { row ->
                    AgentRunEntry(row, onOpenTool)
                    HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = colors.outlineVariant)
                }
            }
        }
    }
}

@Composable
private fun RunChip(item: RunFilter, count: Int, filter: RunFilter, onClick: () -> Unit) {
    FilterChip(
        selected = item == filter,
        onClick = onClick,
        label = { Text("${item.title} $count", maxLines = 1) },
        colors = hapiFilterChipColors(),
        modifier = Modifier.testTag("agent-run-filter-" + item.name),
    )
}

@Composable
private fun AgentRunEntry(row: AgentRunRow, onOpenTool: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val requestId = row.requestToolId?.takeIf { it.isNotBlank() }
    val runId = row.runToolId?.takeIf { it.isNotBlank() }
    val primaryId = runId ?: requestId
    val primaryLabel = when {
        primaryId == null -> "暂无工具详情"
        requestId == runId -> "工具详情"
        runId != null -> "执行详情"
        else -> "启动请求"
    }
    val action = if (primaryId == null) Modifier else Modifier.clickable(
        role = Role.Button, onClickLabel = "查看$primaryLabel",
    ) { onOpenTool(primaryId) }
    Column(
        Modifier.fillMaxWidth().then(action).padding(horizontal = 16.dp).padding(top = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        FlowRow(
            Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(row.label.ifBlank { "子代理" }, style = type.titleSmall)
            RunStatus(row.status)
        }
        val request = row.request
        if (request == null) {
            Text("未记录启动参数", style = type.bodySmall, color = colors.onSurfaceVariant)
        } else {
            Text("请求模型 ${request.model.orUnspecified()}", style = type.bodyMedium)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text("推理强度 ${request.effort.orUnspecified()}", style = type.bodySmall, color = colors.onSurfaceVariant)
                Text("服务档位 ${request.serviceTier.orUnspecified()}", style = type.bodySmall, color = colors.onSurfaceVariant)
                Text("上下文 ${request.context.orUnspecified()}", style = type.bodySmall, color = colors.onSurfaceVariant)
            }
        }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) {
            if (requestId != null && requestId != primaryId) {
                TextButton(onClick = { onOpenTool(requestId) }) { Text("启动请求") }
            }
            Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    primaryLabel, style = type.labelLarge,
                    color = if (primaryId == null) colors.onSurfaceVariant else colors.primary,
                )
            }
        }
    }
}

private fun String?.orUnspecified() = this?.takeIf { it.isNotBlank() } ?: "未指定"

@Composable
private fun RunStatus(status: AgentRunStatus) {
    val colors = MaterialTheme.colorScheme
    val (text, container, content) = when (status) {
        AgentRunStatus.RUNNING -> Triple("运行中", colors.primaryContainer, colors.onPrimaryContainer)
        AgentRunStatus.PENDING -> Triple("等待中", colors.secondaryContainer, colors.onSecondaryContainer)
        AgentRunStatus.COMPLETED -> Triple("已完成", colors.tertiaryContainer, colors.onTertiaryContainer)
        AgentRunStatus.FAILED -> Triple("失败", colors.errorContainer, colors.onErrorContainer)
        AgentRunStatus.CANCELLED -> Triple("已取消", colors.surfaceContainerHigh, colors.onSurfaceVariant)
        AgentRunStatus.UNKNOWN -> Triple("未知", colors.surfaceContainerHigh, colors.onSurfaceVariant)
    }
    Surface(
        color = container, contentColor = content, shape = RoundedCornerShape(6.dp),
        modifier = Modifier.semantics { stateDescription = "最近上报为$text" },
    ) {
        Text(text, Modifier.padding(horizontal = 8.dp, vertical = 3.dp), style = MaterialTheme.typography.labelMedium)
    }
}

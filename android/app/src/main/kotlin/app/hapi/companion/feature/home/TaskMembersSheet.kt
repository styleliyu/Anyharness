package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.hapi.protocol.wire.HarnessMember

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TaskMembersSheet(members: List<HarnessMember>, offline: Boolean, loading: Boolean,
    onDismiss: () -> Unit, onRefresh: () -> Unit, onOpenSession: (String) -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        LazyColumn(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
            item {
                Text("协作成员", Modifier.padding(20.dp), style = MaterialTheme.typography.titleLarge)
                if (offline) Text("电脑离线，显示上次同步的成员状态。", Modifier.padding(horizontal = 20.dp))
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                Text("主 Agent 结束后，仍在工作的成员会继续显示处理中。可进入成员对话处理审批、查看原始输出。", Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = onRefresh, enabled = !loading) { Text("刷新成员状态") }
            }
            items(members, key = { it.memberId }) { member ->
                var expanded by remember(member.memberId, member.revision) { mutableStateOf(false) }
                ListItem(headlineContent = { Text(if (member.role == "main") "主 Agent" else "工作成员 · ${member.memberId.take(8)}") },
                    supportingContent = { Text(when {
                        member.outcome == "cancelled" -> "本轮已停止"
                        member.outcome == "failed" -> "本轮失败，请查看原始结果"
                        member.executionState == "settled" -> "本轮已结束"
                        member.executionState == "running" -> "处理中"
                        member.executionState == "starting" -> "准备中"
                        member.executionState == "unknown" -> "执行结果待确认"
                        else -> "尚未开始"
                    }) }, trailingContent = { member.sessionId?.let { id -> TextButton(onClick = { onOpenSession(id) }) { Text("打开对话") } } })
                member.result?.takeIf { it.isNotBlank() }?.let { result ->
                    Text(result, Modifier.padding(horizontal = 20.dp), maxLines = if (expanded) Int.MAX_VALUE else 5,
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = { expanded = !expanded }) { Text(if (expanded) "收起结果" else "展开结果") }
                }
                HorizontalDivider(Modifier.padding(horizontal = 20.dp))
            }
            item { Text("在主对话中停止整个任务。单个成员的停止只影响该成员。", Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall) }
        }
    }
}

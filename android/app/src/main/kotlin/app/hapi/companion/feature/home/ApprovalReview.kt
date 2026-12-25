package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SessionSummary
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun approvalScrollHint(maxValue: Int, canScrollForward: Boolean): String? = when {
    maxValue == 0 || maxValue == Int.MAX_VALUE -> null
    canScrollForward -> "上滑查看后续参数"
    else -> "已到参数末尾"
}

@Composable
internal fun PendingApprovalCard(
    hub: HubGraph,
    expanded: MutableState<ApprovalKey?>,
    session: SessionSummary,
    machine: Machine?,
    connectedEpoch: Long?,
    onOpen: () -> Unit,
    notify: (String) -> Unit,
) {
    val approvals = hub.workbenchApprovals
    val statuses by key(approvals) { approvals.statuses.collectAsState() }
    val target = session.approvalTarget()
    val request = session.pendingRequests.firstOrNull()
    val key = request?.let { ApprovalKey(session.id, it.id) }
    val status = key?.let { statuses[it] }
    val input = request?.kind == "input" || (request == null && "input" in session.pendingRequestKinds)
    val connection = if (connectedEpoch != null && machine != null) ApprovalConnection(connectedEpoch, machine.namespace) else null
    val canReview = target != null && connection != null && request?.kind == "permission"
    val reviewing = key != null && key == expanded.value && canReview
    DisposableEffect(approvals, key, request, target, session.agentStateVersion, connection) {
        onDispose { if (expanded.value == key) expanded.value = null }
    }
    var details by remember(hub, key, request, target, session.agentStateVersion, connection) { mutableStateOf<ApprovalDetails?>(null) }
    val colors = MaterialTheme.colorScheme
    LaunchedEffect(hub, key, request, target, session.agentStateVersion, connection, reviewing) {
        details = null
        if (reviewing) {
            try {
                details = approvals.read(session, connection)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                details = null
            }
            if (details == null) {
                expanded.value = null
                notify("暂时无法核对，请重试或进入原窗口查看。")
            }
        }
    }
    val reviewed = details.takeIf { reviewing && status == null }
    val preview = when {
        target == null -> "电脑或目录未知，请在原窗口核对"
        connection == null -> "连接中断，恢复后再核对"
        input -> "等待回答问题或确认计划"
        canReview -> "${request.tool} · ${displayNameForPath(target.path)}"
        else -> "请在原窗口核对"
    }
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = colors.surfaceContainerLow,
        border = BorderStroke(1.dp, colors.tertiary.copy(alpha = 0.38f)),
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Column(
                    Modifier.weight(1f).clickable(onClick = onOpen).padding(vertical = 5.dp),
                ) {
                    Text(sessionShortTitle(session), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (reviewed == null) {
                        val count = if (session.pendingRequestsCount > 1) " · ${session.pendingRequestsCount} 项" else ""
                        Text(preview + count, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (canReview && status == null) {
                    TextButton(onClick = { expanded.value = if (reviewing) null else key }, contentPadding = PaddingValues(horizontal = 6.dp)) {
                        Text(if (reviewing) "收起" else "核对请求")
                    }
                } else {
                    TextButton(enabled = status != ApprovalStatus.SUBMITTING, onClick = onOpen) {
                        Text(status?.label ?: if (input && connection != null) "进入回答" else "查看会话")
                    }
                }
            }
            if (reviewing && reviewed == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (target != null && connection != null && reviewed != null) {
                val detail = reviewed.permission
                val machineName = reviewed.machine.metadata?.displayName?.takeIf(String::isNotBlank)
                    ?: reviewed.machine.metadata?.host?.takeIf(String::isNotBlank) ?: target.machineId
                var showNote by remember { mutableStateOf(false) }
                var note by remember { mutableStateOf("") }
                Text(
                    listOfNotNull(machineName, target.worktree?.let { "分支 ${it.branch}" }, detail.tool).joinToString(" · "),
                    style = MaterialTheme.typography.labelMedium, color = colors.tertiary,
                )
                Text(target.path, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                target.worktree?.worktreePath?.takeIf { it != target.path }?.let {
                    Text("工作树 · $it", style = MaterialTheme.typography.bodySmall)
                }
                val args = detail.arguments as? JsonObject
                val command = (args?.get("command") as? JsonPrimitive)?.takeIf { it.isString }
                val content = if (command == null) detail.arguments.toString() else buildString {
                    append(command.content)
                    if (args.size > 1) append("\n").append(JsonObject(args - "command"))
                }
                val scroll = rememberScrollState()
                androidx.compose.foundation.text.selection.SelectionContainer {
                    Text(
                        content, Modifier.fillMaxWidth().padding(vertical = 6.dp).heightIn(max = 192.dp)
                            .verticalScroll(scroll),
                        fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                    )
                }
                approvalScrollHint(scroll.maxValue, scroll.canScrollForward)?.let { hint ->
                    Text(
                        hint, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        style = MaterialTheme.typography.labelSmall, color = colors.tertiary,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                if (showNote) {
                    OutlinedTextField(value = note, onValueChange = { note = it }, placeholder = { Text("打回说明") },
                        maxLines = 3, modifier = Modifier.fillMaxWidth())
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { showNote = !showNote }, contentPadding = PaddingValues(horizontal = 4.dp)) {
                        Text(if (showNote) "取消附言" else "附言")
                    }
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = {
                        expanded.value = null
                        approvals.submit(session, connection, detail, if (showNote) note else "")
                    }) {
                        Text(if (showNote && note.isNotBlank()) "附言打回" else "打回", color = colors.error)
                    }
                    if (!showNote) {
                        Button(
                            onClick = { expanded.value = null; approvals.submit(session, connection, detail, null) },
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 5.dp),
                            shape = RoundedCornerShape(10.dp),
                        ) { Text("允许一次") }
                    }
                }
            }
        }
    }
}

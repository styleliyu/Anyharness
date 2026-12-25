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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.taskwatch.formatCommandPreview
import app.hapi.data.sse.ConnectionState
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun verifiedPermission(row: SessionSummary, detail: Session): AgentStateRequest? {
    if (!WindowPhase.PENDING.matches(row) || row.id != detail.id || !detail.active ||
        detail.metadata?.lifecycleState == "archived" || detail.agentStateVersion != row.agentStateVersion) return null
    val request = row.pendingRequests.firstOrNull()?.takeIf { it.kind == "permission" } ?: return null
    return detail.agentState?.requests?.get(request.id)?.takeIf { it.tool == request.tool }
}

internal data class ApprovalKey(val sessionId: String, val requestId: String)

internal class ApprovalSubmissions {
    val states = mutableStateMapOf<ApprovalKey, String>()

    fun begin(key: ApprovalKey): Boolean {
        if (key in states) return false
        states[key] = "提交中…"
        return true
    }

    fun prune(rows: List<SessionSummary>) {
        if (states.isEmpty()) return
        val byId = rows.associateBy { it.id }
        states.keys.toList().forEach { key ->
            val row = byId[key.sessionId]
            if (row == null || row.pendingRequestsCount == 0 ||
                (row.pendingRequestsCount == row.pendingRequests.size && row.pendingRequests.none { it.id == key.requestId })) {
                states.remove(key)
            }
        }
    }
}

internal class WorkbenchApprovals(private val hub: HubGraph, private val scope: CoroutineScope) {
    private val submissions = ApprovalSubmissions()
    private val states = submissions.states

    fun status(key: ApprovalKey) = states[key]
    fun prune(rows: List<SessionSummary>) = submissions.prune(rows)

    fun submit(row: SessionSummary, permission: AgentStateRequest, denyNote: String?, notify: (String) -> Unit) {
        val pending = row.pendingRequests.firstOrNull() ?: return
        val key = ApprovalKey(row.id, pending.id)
        if (!submissions.begin(key)) return
        scope.launch {
            var denied = false
            try {
                val current = hub.session.api.getSession(row.id).session
                val latest = hub.sessionStore.sessions.value.firstOrNull { it.id == row.id }
                val connected = hub.sseEngine.connectionState(SseSubscriptionKey.Global).value.phase == ConnectionState.Phase.Connected
                val machineId = row.metadata?.machineId
                val online = hub.machineStore.machines.value.any { it.active && (machineId == null || machineId == it.id) }
                if (!connected || !online || latest == null || latest.pendingRequests.firstOrNull()?.id != pending.id ||
                    latest.agentStateVersion != row.agentStateVersion || verifiedPermission(latest, current) != permission) {
                    states.remove(key)
                    notify("连接或请求已变化，请重新核对。")
                    return@launch
                }
                if (denyNote == null) {
                    hub.session.api.approvePermission(row.id, pending.id, ApprovePermissionRequest())
                } else {
                    hub.session.api.denyPermission(row.id, pending.id)
                    denied = true
                    if (denyNote.isNotBlank()) {
                        hub.session.api.sendMessage(row.id, SendMessageRequest(text = denyNote.trim(), localId = UUID.randomUUID().toString()))
                    }
                }
                if (key in states) states[key] = "已提交，等待同步"
                notify(if (denied) "已打回请求" else "已提交审批")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (key in states) states[key] = "结果待核对"
                notify(if (denied) "已打回，附言发送结果待核对。" else "无法确认审批结果，请到原窗口核对。")
            } finally {
                if (key in states) {
                    try {
                        hub.sessionStore.refresh()
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        states[key] = "状态待同步"
                    }
                }
            }
        }
    }
}

@Composable
internal fun PendingApprovalCard(
    hub: HubGraph,
    approvals: WorkbenchApprovals,
    session: SessionSummary,
    connected: Boolean,
    onOpen: () -> Unit,
    notify: (String) -> Unit,
) {
    val request = session.pendingRequests.firstOrNull()
    val key = request?.let { ApprovalKey(session.id, it.id) }
    val status = key?.let(approvals::status)
    val input = request?.kind == "input" || (request == null && "input" in session.pendingRequestKinds)
    var permission by remember(hub, key, session.agentStateVersion, connected) { mutableStateOf<AgentStateRequest?>(null) }
    var reviewing by remember(key, session.agentStateVersion, connected) { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    LaunchedEffect(hub, key, session.agentStateVersion, connected) {
        if (connected && request?.kind == "permission") {
            try {
                permission = verifiedPermission(session, hub.session.api.getSession(session.id).session)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                permission = null
            }
        }
    }
    val detail = permission
    val preview = when {
        !connected -> "连接中断，恢复后再核对请求"
        input -> "等待你回答问题或确认计划"
        detail == null -> "请在会话中核对${request?.tool ?: "请求"}详情"
        else -> "${detail.tool} · ${formatCommandPreview(detail.tool, detail.arguments)}"
    }
    Surface(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen),
        shape = RoundedCornerShape(16.dp),
        color = colors.surfaceContainerLow,
        border = BorderStroke(1.dp, colors.tertiary.copy(alpha = 0.46f)),
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(sessionShortTitle(session), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                AgentFlavorBadge(session.metadata?.flavor)
            }
            Surface(shape = RoundedCornerShape(10.dp), color = colors.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
                Text(preview, modifier = Modifier.padding(11.dp), maxLines = 3, overflow = TextOverflow.Ellipsis,
                    fontFamily = if (detail == null) FontFamily.Default else FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(listOfNotNull(sessionDirectoryName(session), "${session.pendingRequestsCount} 项请求").joinToString(" · "),
                    modifier = Modifier.weight(1f), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (detail != null && status == null) {
                    Button(onClick = { reviewing = true }, shape = RoundedCornerShape(12.dp)) { Text("核对请求") }
                } else {
                    TextButton(onClick = onOpen) { Text(status ?: if (input && connected) "进入回答" else "查看会话") }
                }
            }
        }
    }

    if (reviewing && detail != null && status == null) {
        var note by remember(key) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { reviewing = false },
            title = { Text("允许执行 ${detail.tool}？") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(sessionShortTitle(session), fontWeight = FontWeight.SemiBold)
                    sessionDirectoryPath(session)?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    val args = detail.arguments as? JsonObject
                    val command = (args?.get("command") as? JsonPrimitive)?.takeIf { args.size == 1 && it.isString }
                    Surface(shape = RoundedCornerShape(10.dp), color = colors.surfaceContainerHighest) {
                        androidx.compose.foundation.text.selection.SelectionContainer {
                            Text(command?.content ?: detail.arguments.toString(), Modifier.fillMaxWidth().padding(12.dp),
                                fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    OutlinedTextField(value = note, onValueChange = { note = it }, label = { Text("打回说明（可选）") }, maxLines = 4)
                }
            },
            confirmButton = {
                Button(onClick = { reviewing = false; approvals.submit(session, detail, null, notify) }) { Text("允许一次") }
            },
            dismissButton = {
                Row {
                    TextButton(onClick = { reviewing = false }) { Text("取消") }
                    TextButton(onClick = { reviewing = false; approvals.submit(session, detail, note, notify) }) {
                        Text(if (note.isBlank()) "打回" else "附言打回", color = colors.error)
                    }
                }
            },
        )
    }
}

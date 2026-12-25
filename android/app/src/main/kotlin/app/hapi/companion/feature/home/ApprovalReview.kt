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
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.WorktreeMetadata
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class ApprovalTarget(
    val machineId: String,
    val path: String,
    val worktree: WorktreeMetadata?,
    val flavor: String?,
    val metadataVersion: Long,
)

internal fun SessionSummary.approvalTarget(): ApprovalTarget? {
    val meta = metadata ?: return null
    val machine = meta.machineId?.takeIf(String::isNotBlank) ?: return null
    if (meta.path.isBlank() || meta.lifecycleState == "archived") return null
    return ApprovalTarget(machine, meta.path, meta.worktree, meta.flavor, metadataVersion)
}

internal fun verifiedPermission(row: SessionSummary, detail: Session): AgentStateRequest? {
    val target = row.approvalTarget() ?: return null
    val meta = detail.metadata ?: return null
    if (!WindowPhase.PENDING.matches(row) || row.id != detail.id || !detail.active ||
        meta.lifecycleState == "archived" || detail.agentStateVersion != row.agentStateVersion ||
        detail.metadataVersion != target.metadataVersion || meta.machineId != target.machineId ||
        meta.path != target.path || meta.worktree != target.worktree || meta.flavor != target.flavor) return null
    val request = row.pendingRequests.firstOrNull()?.takeIf { it.kind == "permission" } ?: return null
    return detail.agentState?.requests?.get(request.id)?.takeIf {
        it.tool == request.tool && (it.createdAt == null || it.createdAt == request.since)
    }
}

internal fun canSubmitApproval(
    reviewed: SessionSummary,
    latest: SessionSummary?,
    detail: Session,
    permission: AgentStateRequest,
    onlineMachines: Set<String>,
    connected: Boolean,
): Boolean {
    val target = reviewed.approvalTarget() ?: return false
    return connected && target.machineId in onlineMachines && latest != null && latest.id == reviewed.id &&
        latest.approvalTarget() == target && latest.agentStateVersion == reviewed.agentStateVersion &&
        latest.pendingRequests.firstOrNull() == reviewed.pendingRequests.firstOrNull() &&
        verifiedPermission(reviewed, detail) == permission &&
        verifiedPermission(latest, detail) == permission
}

internal data class ApprovalConnection(val epoch: Long, val namespace: String) {
    fun matches(currentEpoch: Long?, detail: Session, machine: Machine?): Boolean =
        currentEpoch == epoch && namespace == detail.namespace && machine?.namespace == namespace &&
            machine.active && machine.id == detail.metadata?.machineId
}

internal data class ApprovalDetails(val permission: AgentStateRequest, val machine: Machine)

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

    suspend fun read(row: SessionSummary, connection: ApprovalConnection): ApprovalDetails? {
        val target = row.approvalTarget() ?: return null
        val machine = hub.session.api.getMachines().machines.firstOrNull { it.id == target.machineId } ?: return null
        val current = hub.session.api.getSession(row.id).session
        val permission = verifiedPermission(row, current) ?: return null
        val latest = hub.sessionStore.sessions.value.firstOrNull { it.id == row.id }
        val epoch = hub.sseEngine.connectionState(SseSubscriptionKey.Global).value.connectedEpoch
        val online = hub.machineStore.machines.value.filter { it.active && it.namespace == connection.namespace }
            .mapTo(mutableSetOf()) { it.id }
        val connected = hub.scope.isActive && connection.matches(epoch, current, machine)
        if (!canSubmitApproval(row, latest, current, permission, online, connected)) return null
        return ApprovalDetails(permission, machine)
    }

    fun submit(row: SessionSummary, connection: ApprovalConnection, permission: AgentStateRequest, denyNote: String?, notify: (String) -> Unit) {
        val pending = row.pendingRequests.firstOrNull() ?: return
        val key = ApprovalKey(row.id, pending.id)
        if (!submissions.begin(key)) return
        scope.launch {
            var denied = false
            var writing = false
            try {
                if (read(row, connection)?.permission != permission) {
                    states.remove(key)
                    notify("连接、执行目录或请求已变化，请重新核对。")
                    return@launch
                }
                writing = true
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
                if (!writing) {
                    states.remove(key)
                    notify("未能重新核对请求，尚未提交。请重试。")
                    return@launch
                }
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
    machine: Machine?,
    connectedEpoch: Long?,
    onOpen: () -> Unit,
    notify: (String) -> Unit,
) {
    val target = session.approvalTarget()
    val request = session.pendingRequests.firstOrNull()
    val key = request?.let { ApprovalKey(session.id, it.id) }
    val status = key?.let(approvals::status)
    val input = request?.kind == "input" || (request == null && "input" in session.pendingRequestKinds)
    val connection = if (connectedEpoch != null && machine != null) ApprovalConnection(connectedEpoch, machine.namespace) else null
    val canReview = target != null && connection != null && request?.kind == "permission"
    var reviewing by remember(hub, key, request, target, session.agentStateVersion, connection) { mutableStateOf(false) }
    var details by remember(hub, key, request, target, session.agentStateVersion, connection) { mutableStateOf<ApprovalDetails?>(null) }
    val colors = MaterialTheme.colorScheme
    LaunchedEffect(hub, key, request, target, session.agentStateVersion, connection, reviewing) {
        details = null
        if (reviewing && connection != null && canReview) {
            try {
                details = approvals.read(session, connection)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                details = null
            }
            if (details == null) {
                reviewing = false
                notify("暂时无法核对，请重试或进入原窗口查看。")
            }
        }
    }
    val reviewed = details
    val preview = when {
        target == null -> "执行电脑或目录未知，请在原窗口核对"
        connection == null -> "连接中断，恢复后再核对请求"
        input -> "等待你回答问题或确认计划"
        canReview -> "${request.tool} · ${target.path}"
        else -> "请在会话中核对请求详情"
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
                    style = MaterialTheme.typography.bodyMedium)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(listOfNotNull(sessionDirectoryName(session), "${session.pendingRequestsCount} 项请求").joinToString(" · "),
                    modifier = Modifier.weight(1f), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (canReview && status == null) {
                    Button(onClick = { reviewing = true }, enabled = !reviewing, shape = RoundedCornerShape(12.dp)) {
                        Text(if (reviewing) "核对中…" else "核对请求")
                    }
                } else {
                    TextButton(onClick = onOpen) { Text(status ?: if (input && connection != null) "进入回答" else "查看会话") }
                }
            }
        }
    }

    if (reviewing && target != null && connection != null && reviewed != null && status == null) {
        val detail = reviewed.permission
        val machineName = reviewed.machine.metadata?.displayName?.takeIf(String::isNotBlank)
            ?: reviewed.machine.metadata?.host?.takeIf(String::isNotBlank)
        var note by remember(key) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { reviewing = false },
            title = { Text("允许执行 ${detail.tool}？") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(sessionShortTitle(session), fontWeight = FontWeight.SemiBold)
                    Text("执行电脑 · ${machineName ?: target.machineId}", style = MaterialTheme.typography.bodySmall)
                    Text("会话目录 · ${target.path}", style = MaterialTheme.typography.bodySmall)
                    target.worktree?.let { tree ->
                        Text("工作树 · ${tree.branch}", style = MaterialTheme.typography.bodySmall)
                        tree.worktreePath?.takeIf { it != target.path }?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    }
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
                Button(onClick = { reviewing = false; approvals.submit(session, connection, detail, null, notify) }) { Text("允许一次") }
            },
            dismissButton = {
                Row {
                    TextButton(onClick = { reviewing = false }) { Text("取消") }
                    TextButton(onClick = { reviewing = false; approvals.submit(session, connection, detail, note, notify) }) {
                        Text(if (note.isBlank()) "打回" else "附言打回", color = colors.error)
                    }
                }
            },
        )
    }
}

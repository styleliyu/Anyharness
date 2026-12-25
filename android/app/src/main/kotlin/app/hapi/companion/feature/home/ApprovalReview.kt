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
) {
    fun matches(detail: Session): Boolean {
        val meta = detail.metadata ?: return false
        return detail.active && meta.lifecycleState != "archived" && detail.metadataVersion == metadataVersion &&
            meta.machineId == machineId && meta.path == path && meta.worktree == worktree && meta.flavor == flavor
    }
}

internal fun SessionSummary.approvalTarget(): ApprovalTarget? {
    val meta = metadata ?: return null
    val machine = meta.machineId?.takeIf(String::isNotBlank) ?: return null
    if (meta.path.isBlank() || meta.lifecycleState == "archived") return null
    return ApprovalTarget(machine, meta.path, meta.worktree, meta.flavor, metadataVersion)
}

internal fun verifiedPermission(row: SessionSummary, detail: Session): AgentStateRequest? {
    val target = row.approvalTarget() ?: return null
    if (!WindowPhase.PENDING.matches(row) || row.id != detail.id || !target.matches(detail) ||
        detail.agentStateVersion != row.agentStateVersion) return null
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
        WindowPhase.PENDING.matches(reviewed) &&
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
    var expanded by mutableStateOf<ApprovalKey?>(null)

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
        val connected = hub.scope.isActive && connection.namespace == hub.namespace.value && connection.matches(epoch, current, machine)
        if (!canSubmitApproval(row, latest, current, permission, online, connected)) return null
        return ApprovalDetails(permission, machine)
    }

    private suspend fun canSendNote(row: SessionSummary, connection: ApprovalConnection): Boolean {
        val target = row.approvalTarget() ?: return false
        val machine = hub.session.api.getMachines().machines.firstOrNull { it.id == target.machineId }
        val detail = hub.session.api.getSession(row.id).session
        val latest = hub.sessionStore.sessions.value.firstOrNull { it.id == row.id }
        val epoch = hub.sseEngine.connectionState(SseSubscriptionKey.Global).value.connectedEpoch
        return hub.scope.isActive && hub.namespace.value == connection.namespace &&
            connection.matches(epoch, detail, machine) && row.id == detail.id && target.matches(detail) &&
            latest?.active == true && latest.approvalTarget() == target &&
            hub.machineStore.machines.value.any { it.id == target.machineId && it.active && it.namespace == connection.namespace }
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
                        if (!canSendNote(row, connection)) {
                            if (key in states) states[key] = "已打回，附言未发"
                            notify("已打回，执行目标或连接已变化，附言未发送。")
                            return@launch
                        }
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
    val reviewing = key != null && key == approvals.expanded && canReview
    DisposableEffect(approvals, key, request, target, session.agentStateVersion, connection) {
        onDispose { if (approvals.expanded == key) approvals.expanded = null }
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
                approvals.expanded = null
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
                    TextButton(onClick = { approvals.expanded = if (reviewing) null else key }, contentPadding = PaddingValues(horizontal = 6.dp)) {
                        Text(if (reviewing) "收起" else "核对请求")
                    }
                } else {
                    TextButton(onClick = onOpen) { Text(status ?: if (input && connection != null) "进入回答" else "查看会话") }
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
                if (scroll.canScrollForward) {
                    Text("下滑查看剩余参数", style = MaterialTheme.typography.labelSmall, color = colors.tertiary)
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
                        approvals.expanded = null
                        approvals.submit(session, connection, detail, if (showNote) note else "", notify)
                    }) {
                        Text(if (showNote && note.isNotBlank()) "附言打回" else "打回", color = colors.error)
                    }
                    if (!showNote) {
                        Button(
                            onClick = { approvals.expanded = null; approvals.submit(session, connection, detail, null, notify) },
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 5.dp),
                            shape = RoundedCornerShape(10.dp),
                        ) { Text("允许一次") }
                    }
                }
            }
        }
    }
}

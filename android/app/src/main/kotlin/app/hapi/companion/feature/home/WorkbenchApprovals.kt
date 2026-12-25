package app.hapi.companion.feature.home

import app.hapi.companion.di.HubGraph
import app.hapi.data.api.acceptsPermissionActions
import app.hapi.data.api.permissionDenialDecision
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal data class ApprovalTarget(
    val machineId: String,
    val path: String,
    val worktree: WorktreeMetadata?,
    val flavor: String?,
    val metadataVersion: Long,
) {
    fun matches(detail: Session): Boolean {
        val meta = detail.metadata ?: return false
        return detail.acceptsPermissionActions() && detail.metadataVersion == metadataVersion &&
            meta.machineId == machineId && meta.path == path && meta.worktree == worktree && meta.flavor == flavor
    }
}

internal fun SessionSummary.approvalTarget(): ApprovalTarget? {
    val meta = metadata ?: return null
    val machine = meta.machineId?.takeIf(String::isNotBlank) ?: return null
    if (meta.path.isBlank() || meta.lifecycleState == "archived" || meta.lifecycleState == "stopped") return null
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

internal enum class ApprovalStatus(val label: String) {
    SUBMITTING("提交中…"),
    SUBMITTED("已提交，等待同步"),
    NOTE_SKIPPED("已打回，附言未发"),
    VERIFY_RESULT("结果待核对"),
    VERIFY_STATE("状态待同步"),
}

internal class ApprovalSubmissions {
    private val current = MutableStateFlow<Map<ApprovalKey, ApprovalStatus>>(emptyMap())
    val states = current.asStateFlow()

    fun begin(key: ApprovalKey): Boolean {
        if (key in current.value) return false
        current.value += key to ApprovalStatus.SUBMITTING
        return true
    }

    fun finish(key: ApprovalKey, status: ApprovalStatus?) {
        current.value = if (status == null) current.value - key else current.value + (key to status)
    }

    fun prune(rows: List<SessionSummary>) {
        if (current.value.isEmpty()) return
        val byId = rows.associateBy { it.id }
        current.value = current.value.filter { (key, status) ->
            // The request may disappear via SSE while its denial note is still being verified.
            if (status == ApprovalStatus.SUBMITTING) return@filter true
            val row = byId[key.sessionId] ?: return@filter false
            row.pendingRequestsCount > 0 &&
                (row.pendingRequestsCount != row.pendingRequests.size || row.pendingRequests.any { it.id == key.requestId })
        }
    }
}

internal interface ApprovalActions {
    val sessions: StateFlow<List<SessionSummary>>
    suspend fun read(row: SessionSummary, connection: ApprovalConnection): ApprovalDetails?
    suspend fun approve(key: ApprovalKey)
    suspend fun deny(key: ApprovalKey, decision: String?)
    suspend fun sendNoteIfCurrent(row: SessionSummary, connection: ApprovalConnection, text: String): Boolean
    suspend fun refresh()
}

private class HubApprovalActions(private val hub: HubGraph) : ApprovalActions {
    override val sessions = hub.sessionStore.sessions

    override suspend fun read(row: SessionSummary, connection: ApprovalConnection): ApprovalDetails? {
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

    override suspend fun approve(key: ApprovalKey) {
        hub.session.api.approvePermission(key.sessionId, key.requestId, ApprovePermissionRequest())
    }

    override suspend fun deny(key: ApprovalKey, decision: String?) {
        hub.session.api.denyPermission(key.sessionId, key.requestId, decision)
    }

    override suspend fun sendNoteIfCurrent(row: SessionSummary, connection: ApprovalConnection, text: String): Boolean {
        val target = row.approvalTarget() ?: return false
        val machine = hub.session.api.getMachines().machines.firstOrNull { it.id == target.machineId }
        val detail = hub.session.api.getSession(row.id).session
        val latest = hub.sessionStore.sessions.value.firstOrNull { it.id == row.id }
        val epoch = hub.sseEngine.connectionState(SseSubscriptionKey.Global).value.connectedEpoch
        val current = hub.scope.isActive && hub.namespace.value == connection.namespace &&
            connection.matches(epoch, detail, machine) && row.id == detail.id && target.matches(detail) &&
            latest?.active == true && latest.approvalTarget() == target &&
            hub.machineStore.machines.value.any { it.id == target.machineId && it.active && it.namespace == connection.namespace }
        if (!current) return false
        val sent = hub.session.api.sendMessage(row.id, SendMessageRequest(text = text, localId = UUID.randomUUID().toString()))
        check(sent.ok && (sent.sessionId == null || sent.sessionId == row.id)) { "Note delivery not confirmed" }
        return true
    }

    override suspend fun refresh() = hub.sessionStore.refresh()
}

internal class WorkbenchApprovals(
    private val scope: CoroutineScope,
    private val actions: ApprovalActions,
) {
    constructor(hub: HubGraph) : this(
        CoroutineScope(hub.scope.coroutineContext + Dispatchers.Main.immediate),
        HubApprovalActions(hub),
    )

    private val submissions = ApprovalSubmissions()
    val statuses = submissions.states
    private val results = Channel<String>(Channel.UNLIMITED)
    val notices: ReceiveChannel<String> = results

    init {
        scope.launch { actions.sessions.collect { submissions.prune(it) } }
    }

    fun status(key: ApprovalKey) = statuses.value[key]

    suspend fun read(row: SessionSummary, connection: ApprovalConnection) = actions.read(row, connection)

    fun submit(row: SessionSummary, connection: ApprovalConnection, permission: AgentStateRequest, denyNote: String?) {
        val pending = row.pendingRequests.firstOrNull() ?: return
        val key = ApprovalKey(row.id, pending.id)
        if (!scope.isActive || !submissions.begin(key)) return
        scope.launch {
            var denied = false
            var writing = false
            try {
                if (read(row, connection)?.permission != permission) {
                    submissions.finish(key, null)
                    results.trySend("连接、执行目录或请求已变化，请重新核对。")
                    return@launch
                }
                writing = true
                if (denyNote == null) {
                    actions.approve(key)
                } else {
                    actions.deny(key, permissionDenialDecision(row.metadata?.flavor))
                    denied = true
                    if (denyNote.isNotBlank() && !actions.sendNoteIfCurrent(row, connection, denyNote.trim())) {
                        submissions.finish(key, ApprovalStatus.NOTE_SKIPPED)
                        results.trySend("已打回，执行目标或连接已变化，附言未发送。")
                        return@launch
                    }
                }
                submissions.finish(key, ApprovalStatus.SUBMITTED)
                results.trySend(if (denied) "已打回请求" else "已提交审批")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (!writing) {
                    submissions.finish(key, null)
                    results.trySend("未能重新核对请求，尚未提交。请重试。")
                    return@launch
                }
                submissions.finish(key, ApprovalStatus.VERIFY_RESULT)
                results.trySend(if (denied) "已打回，附言发送结果待核对。" else "无法确认审批结果，请到原窗口核对。")
            } finally {
                if (writing && isActive) {
                    try {
                        actions.refresh()
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        if (status(key) == ApprovalStatus.SUBMITTED) submissions.finish(key, ApprovalStatus.VERIFY_STATE)
                    } finally {
                        submissions.prune(actions.sessions.value)
                    }
                }
            }
        }
    }
}

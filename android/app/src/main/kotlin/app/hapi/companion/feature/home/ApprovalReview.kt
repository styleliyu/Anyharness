package app.hapi.companion.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.ui.components.ApprovalButton
import app.hapi.companion.ui.components.approvalArgumentText
import app.hapi.companion.ui.components.approvalScrollHint
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SessionSummary
import kotlin.coroutines.cancellation.CancellationException

@Composable
internal fun PendingApprovalCard(
    hub: HubGraph,
    expanded: MutableState<ApprovalKey?>,
    session: SessionSummary,
    machine: Machine?,
    connectedEpoch: Long?,
    onOpen: () -> Unit,
    followUp: FollowUpAction? = null,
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
    val title = sessionShortTitle(session)
    val summary = if (session.pendingRequestsCount > 1) "${session.pendingRequestsCount} 项 · $preview" else preview
    val type = MaterialTheme.typography
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
        val inline = canReview && reviewed == null && status == null &&
            maxWidth >= 310.dp && LocalDensity.current.fontScale < 1.25f
        val contentWidth = if (followUp == null) maxWidth else maxWidth - 54.dp
        val actionWidth = contentWidth * 0.44f
        val titleWidth = contentWidth * 0.43f
        Column(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                val openSession = Modifier.weight(1f).clickable(onClickLabel = "打开会话", onClick = onOpen).heightIn(min = 48.dp)
                if (inline) {
                    Row(openSession, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(6.dp).background(colors.tertiary, CircleShape))
                        Text(title, Modifier.widthIn(max = titleWidth), style = type.titleSmall, fontWeight = FontWeight.SemiBold,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(summary, Modifier.weight(1f), style = type.bodySmall, color = colors.onSurfaceVariant,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                } else {
                    Column(openSession, verticalArrangement = Arrangement.Center) {
                        Text(title, style = type.titleSmall, fontWeight = FontWeight.SemiBold,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (reviewed != null && target != null) {
                            ApprovalContext(reviewed, target)
                        } else {
                            Text(summary, style = type.bodySmall, color = colors.onSurfaceVariant,
                                maxLines = if (canReview) 1 else 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                if (followUp != null) FollowUpButton(followUp)
                val action = Modifier.widthIn(max = actionWidth).heightIn(min = 48.dp)
                val padding = PaddingValues(horizontal = 4.dp)
                if (canReview && status == null) {
                    TextButton(
                        onClick = { expanded.value = if (reviewing) null else key },
                        modifier = action, contentPadding = padding,
                    ) {
                        Text(
                            if (reviewing) "收起" else "核对",
                            modifier = Modifier.clearAndSetSemantics {
                                contentDescription = if (reviewing) "收起核对详情" else "核对请求"
                            },
                        )
                    }
                } else {
                    TextButton(
                        enabled = status != ApprovalStatus.SUBMITTING, onClick = onOpen,
                        modifier = action, contentPadding = padding,
                    ) {
                        Text(status?.label ?: if (input && connection != null) "进入回答" else "查看会话")
                    }
                }
            }
            if (reviewing && reviewed == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (target != null && connection != null && reviewed != null) {
                val detail = reviewed.permission
                var showNote by remember { mutableStateOf(false) }
                var note by remember { mutableStateOf("") }
                val content = remember(detail.arguments) { approvalArgumentText(detail.arguments) }
                val scroll = rememberScrollState()
                androidx.compose.foundation.text.selection.SelectionContainer {
                    Text(
                        content, Modifier.fillMaxWidth().padding(top = 2.dp).heightIn(max = 128.dp)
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
                    val touchTarget = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    val buttonLabel = MaterialTheme.typography.labelLarge
                    TextButton(
                        onClick = { showNote = !showNote },
                        modifier = touchTarget, contentPadding = PaddingValues(horizontal = 4.dp),
                    ) {
                        Text(if (showNote) "取消附言" else "附言", style = buttonLabel)
                    }
                    Spacer(Modifier.weight(1f))
                    TextButton(
                        onClick = {
                            expanded.value = null
                            approvals.submit(session, connection, detail, if (showNote) note else "")
                        },
                        modifier = touchTarget, contentPadding = PaddingValues(horizontal = 4.dp),
                    ) {
                        Text(if (showNote && note.isNotBlank()) "附言打回" else "打回", color = colors.error, style = buttonLabel)
                    }
                    if (!showNote) {
                        ApprovalButton(
                            label = "允许一次",
                            onClick = { expanded.value = null; approvals.submit(session, connection, detail, null) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ApprovalContext(reviewed: ApprovalDetails, target: ApprovalTarget) {
    val machine = reviewed.machine.metadata
    val name = machine?.displayName?.takeIf(String::isNotBlank)
        ?: machine?.host?.takeIf(String::isNotBlank) ?: target.machineId
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Text(
        listOfNotNull(name, target.worktree?.let { "分支 ${it.branch}" }, reviewed.permission.tool).joinToString(" · "),
        style = type.labelMedium, color = colors.tertiary,
    )
    Text(target.path, style = type.bodySmall, color = colors.onSurfaceVariant)
    target.worktree?.worktreePath?.takeIf { it != target.path }?.let {
        Text("工作树 · $it", style = type.bodySmall, color = colors.onSurfaceVariant)
    }
}

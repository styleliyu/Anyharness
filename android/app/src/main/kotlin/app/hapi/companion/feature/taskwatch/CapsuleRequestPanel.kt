package app.hapi.companion.feature.taskwatch

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.feature.chat.PermissionAction
import app.hapi.companion.feature.chat.PermissionRowOverride
import app.hapi.companion.feature.chat.blocks.QuestionAnswerFormView
import app.hapi.companion.feature.chat.blocks.isQuestionDetailsTool
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.components.ApprovalButton
import app.hapi.companion.ui.components.approvalArgumentText
import app.hapi.companion.ui.components.approvalScrollHint
import app.hapi.data.api.acceptsPermissionActions
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

internal fun capsuleApprovalArguments(arguments: JsonElement): String {
    if (arguments == JsonNull) return "未提供参数"
    if (arguments is JsonPrimitive && arguments.isString && arguments.content.isNotBlank()) return arguments.content
    return approvalArgumentText(arguments).ifBlank { arguments.toString() }
}

internal fun capsuleApprovalProblem(
    session: Session?,
    sessionId: String,
    namespace: String?,
    connectedEpoch: Long?,
    ready: Boolean,
): String? = when {
    session == null || session.id != sessionId || namespace.isNullOrBlank() || session.namespace != namespace ->
        "无法确认当前账号和窗口，请返回对话核对"
    !session.acceptsPermissionActions() ->
        "窗口已停止，请返回对话核对"
    !ready || connectedEpoch == null || session.queueControl?.settled == false ->
        "等待连接和同步后再处理"
    session.metadata?.machineId.isNullOrBlank() || session.metadata?.path.isNullOrBlank() ->
        "无法确认电脑或工作目录，请返回对话核对"
    else -> null
}

@Composable
internal fun CapsuleRequestPanel(
    pending: List<Map.Entry<String, AgentStateRequest>>,
    selected: Map.Entry<String, AgentStateRequest>,
    codex: Boolean,
    problem: String?,
    override: PermissionRowOverride?,
    maxHeight: Dp,
    onSelect: (String) -> Unit,
    onBack: () -> Unit,
    onAction: (PermissionAction) -> Unit,
) {
    val request = selected.value
    val panelScroll = rememberScrollState()
    var choosing by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    LaunchedEffect(more, panelScroll.maxValue) {
        if (more && panelScroll.maxValue != Int.MAX_VALUE) panelScroll.scrollTo(panelScroll.maxValue)
    }
    Column(Modifier.fillMaxWidth().verticalScroll(panelScroll)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(request.tool, Modifier.weight(1f), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            if (pending.size > 1) {
                TextButton(onClick = { more = false; choosing = !choosing }, contentPadding = PaddingValues(horizontal = 6.dp)) {
                    Text(if (choosing) "取消切换" else "切换 ${pending.indexOf(selected) + 1}/${pending.size}", color = AnyHarnessColors.Amber)
                }
            }
            TextButton(onClick = onBack, contentPadding = PaddingValues(horizontal = 6.dp)) {
                Text("返回对话", color = Color(0xFFCBD5E1))
            }
        }
        if (problem != null && override == null && !choosing) {
            Text(problem, Modifier.padding(bottom = 4.dp), color = AnyHarnessColors.Amber, fontSize = 12.sp)
        }
        if (choosing && pending.size > 1) {
            pending.forEachIndexed { index, entry ->
                TextButton(
                    onClick = { choosing = false; onSelect(entry.key) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    val current = entry.key == selected.key
                    Text(
                        "${index + 1} · ${entry.value.tool}" + if (current) "（当前）" else "",
                        Modifier.weight(1f), color = if (current) AnyHarnessColors.Amber else Color(0xFFCBD5E1),
                    )
                }
            }
        } else if (override == PermissionRowOverride.AlreadyHandled) {
            Text("请求已处理", color = Color(0xFFCBD5E1))
        } else if (isQuestionDetailsTool(request.tool)) {
            QuestionAnswerFormView(
                tool = ChatToolCall(selected.key, request.tool, "running", request.arguments, request.createdAt ?: 0, description = null),
                requestId = selected.key,
                enabled = problem == null,
                submitting = override == PermissionRowOverride.Resolving,
                openDetails = null,
                onSubmit = onAction,
            )
        } else {
            val scroll = rememberScrollState()
            val arguments = remember(request.arguments) { capsuleApprovalArguments(request.arguments) }
            val controls = if (codex && more) 160.dp else 112.dp
            SelectionContainer {
                Text(
                    arguments,
                    Modifier.fillMaxWidth().heightIn(max = (maxHeight - controls).coerceAtLeast(72.dp))
                        .background(AnyHarnessColors.GlassCodeBg, RoundedCornerShape(8.dp))
                        .verticalScroll(scroll).padding(horizontal = 8.dp, vertical = 5.dp),
                    color = Color(0xFFE2E8F0), fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 18.sp,
                )
            }
            approvalScrollHint(scroll.maxValue, scroll.canScrollForward)?.let { hint ->
                Text(
                    hint, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = AnyHarnessColors.Amber, fontSize = 11.sp, lineHeight = 15.sp,
                )
            }
            if (override != null) {
                Text("提交中…", Modifier.padding(vertical = 8.dp), color = AnyHarnessColors.Amber)
            } else if (problem == null) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (codex) {
                        TextButton(onClick = { more = !more }, contentPadding = PaddingValues(horizontal = 4.dp)) {
                            Text(if (more) "收起" else "更多", color = Color(0xFFCBD5E1))
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = { onAction(PermissionAction.Deny) }) {
                        Text("拒绝", color = Color(0xFFFCA5A5))
                    }
                    ApprovalButton(label = "允许一次", onClick = { onAction(PermissionAction.Allow) })
                }
                if (codex && more) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { onAction(PermissionAction.Abort) }) {
                            Text("中止本轮", color = Color(0xFFFCA5A5))
                        }
                        TextButton(onClick = { onAction(PermissionAction.AllowForSession) }) {
                            Text("本会话允许", color = Color(0xFFCBD5E1))
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun CapsuleApprovalLocation(metadata: SessionMetadata?) {
    val scroll = rememberScrollState()
    SelectionContainer {
        Text(
            capsuleApprovalLocation(metadata),
            Modifier.fillMaxWidth().padding(top = 4.dp).heightIn(max = 48.dp).verticalScroll(scroll),
            fontSize = 12.sp, lineHeight = 16.sp, color = Color(0xFFBFB9AF),
        )
    }
    if (scroll.maxValue in 1 until Int.MAX_VALUE) {
        Text(
            if (scroll.canScrollForward) "上滑查看完整目录" else "已到目录末尾",
            color = AnyHarnessColors.Amber, fontSize = 11.sp, lineHeight = 15.sp,
        )
    }
}

internal fun capsuleApprovalLocation(metadata: SessionMetadata?): String {
    val path = metadata?.path?.takeIf(String::isNotBlank) ?: "目录未知"
    val worktree = metadata?.worktree
    return listOfNotNull(
        metadata?.host?.takeIf(String::isNotBlank) ?: metadata?.machineId?.takeIf(String::isNotBlank),
        path,
        worktree?.branch?.takeIf(String::isNotBlank)?.let { "分支 $it" },
        worktree?.worktreePath?.takeIf { it.isNotBlank() && it != path }?.let { "工作树 $it" },
    ).joinToString(" · ")
}

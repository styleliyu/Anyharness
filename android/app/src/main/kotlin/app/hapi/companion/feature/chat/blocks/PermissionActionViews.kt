package app.hapi.companion.feature.chat.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.PermissionAction
import app.hapi.companion.feature.chat.PermissionRowOverride
import app.hapi.companion.ui.components.ApprovalButton
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.catalog.Flavors

/**
 * Pending-permission footers (B-M3b): the approval buttons for ordinary tool
 * permissions; AskUserQuestion / request_user_input reuse the inline
 * [QuestionAnswerFormView]. Flavor logic mirrors `PermissionFooter.tsx`:
 *
 * - codex family (incl. cursor and codex-dialect tool names): Allow
 *   (`decision: approved`) / Abort (`decision: abort`) + overflow
 *   Allow-for-session (`decision: approved_for_session`);
 * - everyone else: Allow / Deny, with session approval hidden for edits and plan exits.
 */
@Composable
fun PendingPermissionFooter(
    tool: ChatToolCall,
    requestId: String,
    flavor: String?,
    override: PermissionRowOverride?,
    onAction: (String, PermissionAction) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (isQuestionDetailsTool(tool.name)) {
        if (override == PermissionRowOverride.AlreadyHandled) {
            AlreadyHandledLine(modifier)
        } else {
            QuestionAnswerFormView(
                tool = tool,
                requestId = requestId,
                enabled = true,
                submitting = override == PermissionRowOverride.Resolving,
                openDetails = null,
                onSubmit = { action -> onAction(requestId, action) },
                modifier = modifier,
            )
        }
    } else {
        PermissionActionsRow(
            tool = tool,
            requestId = requestId,
            flavor = flavor,
            override = override,
            onAction = onAction,
            modifier = modifier,
        )
    }
}

/** `PermissionFooter.isCodexSession` twin (UI button-set selection). */
private fun isCodexUx(flavor: String?, toolName: String): Boolean =
    Flavors.isCodexFamily(flavor) || toolName.startsWith("Codex")

private val EDIT_TOOLS = setOf("Edit", "MultiEdit", "Write", "NotebookEdit")

private val HIDE_ALLOW_FOR_SESSION = EDIT_TOOLS +
    setOf("exit_plan_mode", "ExitPlanMode")

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PermissionActionsRow(
    tool: ChatToolCall,
    requestId: String,
    flavor: String?,
    override: PermissionRowOverride?,
    onAction: (String, PermissionAction) -> Unit,
    modifier: Modifier = Modifier,
    summary: (@Composable () -> Unit)? = null,
) {
    if (override == PermissionRowOverride.AlreadyHandled) {
        AlreadyHandledLine(modifier)
        return
    }
    val resolving = override == PermissionRowOverride.Resolving
    val codex = isCodexUx(flavor, tool.name)
    var overflowOpen by remember(requestId) { mutableStateOf(false) }
    var showDenyNote by remember(requestId) { mutableStateOf(false) }
    var denyNote by remember(requestId) { mutableStateOf("") }
    val colors = MaterialTheme.colorScheme
    val target = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
    val rejectColors = ButtonDefaults.textButtonColors(contentColor = colors.error)

    if (showDenyNote) {
        Column(modifier.fillMaxWidth()) {
            summary?.invoke()
            OutlinedTextField(
                value = denyNote,
                onValueChange = { denyNote = it },
                placeholder = { Text(if (codex) "中止附言（可选）" else "打回附言（可选）", style = MaterialTheme.typography.bodySmall) },
                maxLines = 3,
                enabled = !resolving,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { showDenyNote = false }, enabled = !resolving, modifier = target) {
                    Text("取消")
                }
                TextButton(
                    onClick = { onAction(requestId, denialAction(codex, denyNote)) },
                    enabled = !resolving, modifier = target, colors = rejectColors,
                ) { Text(if (codex) "确认中止" else "确认打回") }
                if (resolving) PermissionProgress()
            }
        }
        return
    }

    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = if (summary == null) Arrangement.End else Arrangement.SpaceBetween,
    ) {
        summary?.invoke()
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            ApprovalButton(
                label = stringResource(R.string.chat_perm_allow),
                onClick = { onAction(requestId, PermissionAction.Allow) },
                enabled = !resolving,
            )
            TextButton(
                onClick = { onAction(requestId, denialAction(codex)) },
                enabled = !resolving, modifier = target, colors = rejectColors,
                contentPadding = PaddingValues(horizontal = 4.dp),
            ) {
                Text(stringResource(if (codex) R.string.chat_perm_abort else R.string.chat_perm_deny))
            }
            if (resolving) {
                PermissionProgress()
            } else {
                Box {
                    IconButton(onClick = { overflowOpen = true }, modifier = target) {
                        Text("⋯", Modifier.clearAndSetSemantics { contentDescription = "更多审批选项" })
                    }
                    DropdownMenu(expanded = overflowOpen, onDismissRequest = { overflowOpen = false }) {
                        DropdownMenuItem(
                            text = { Text(if (codex) "附言中止…" else "附言打回…") },
                            onClick = {
                                overflowOpen = false
                                showDenyNote = true
                            },
                        )
                        if (codex || tool.name !in HIDE_ALLOW_FOR_SESSION) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.chat_perm_allow_for_session)) },
                                onClick = {
                                    overflowOpen = false
                                    onAction(requestId, PermissionAction.AllowForSession)
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PermissionProgress() {
    Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
    }
}

internal fun denialAction(codex: Boolean, note: String = ""): PermissionAction = when {
    note.isNotBlank() -> PermissionAction.DenyWithNote(note.trim(), abort = codex)
    codex -> PermissionAction.Abort
    else -> PermissionAction.Deny
}

@Composable
private fun AlreadyHandledLine(modifier: Modifier = Modifier) {
    Text(
        text = stringResource(R.string.chat_perm_already_handled),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.hapi.hint,
        modifier = modifier.padding(horizontal = 10.dp, vertical = 6.dp),
    )
}

// -------------------------------------------------------------- previews --

@Preview(showBackground = true)
@Composable
private fun PermissionActionsPreview() {
    HapiTheme {
        Surface {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                PermissionActionsRow(
                    tool = previewToolCall("p1", "Bash", input = mapOf("command" to "rm -rf build")).tool,
                    requestId = "p1",
                    flavor = "claude",
                    override = null,
                    onAction = { _, _ -> },
                )
                PermissionActionsRow(
                    tool = previewToolCall("p2", "Edit", input = mapOf("file_path" to "/a/b.kt")).tool,
                    requestId = "p2",
                    flavor = "claude",
                    override = PermissionRowOverride.Resolving,
                    onAction = { _, _ -> },
                )
                PermissionActionsRow(
                    tool = previewToolCall("p3", "CodexBash", input = mapOf("command" to "ls")).tool,
                    requestId = "p3",
                    flavor = "codex",
                    override = null,
                    onAction = { _, _ -> },
                )
                PermissionActionsRow(
                    tool = previewToolCall("p4", "Bash").tool,
                    requestId = "p4",
                    flavor = "claude",
                    override = PermissionRowOverride.AlreadyHandled,
                    onAction = { _, _ -> },
                )
            }
        }
    }
}

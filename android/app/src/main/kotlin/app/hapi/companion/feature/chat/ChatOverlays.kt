package app.hapi.companion.feature.chat

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.home.taskStatusLabel
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.companion.feature.chat.composer.GitBranchGlyph
import app.hapi.companion.feature.files.FolderGlyph
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.HarnessTask
import kotlinx.coroutines.CancellationException

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProjectTaskSwitcher(hub: HubGraph, current: HarnessTask, onDismiss: () -> Unit, onOpen: (HarnessTask) -> Unit) {
    val tasks = remember { emptyList<HarnessTask>() }
    var search by rememberSaveable { mutableStateOf("") }
    app.hapi.companion.ui.components.HapiModalBottomSheet(onDismissRequest = onDismiss) {
        LazyColumn(contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)) {
            item { OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text("搜索同项目任务") }) }
            val matches = tasks.filter { it.title.contains(search, ignoreCase = true) }
            if (matches.isEmpty()) item { Text("没有匹配的任务", Modifier.padding(8.dp)) }
            items(matches, key = { it.taskId }) { task ->
                androidx.compose.material3.ListItem(
                    headlineContent = { Text(task.title, maxLines = 2) },
                    supportingContent = { Text(if (task.taskId == current.taskId) "当前任务" else taskStatusLabel(task.status)) },
                    modifier = Modifier.clickable(enabled = task.taskId != current.taskId) { onOpen(task) })
            }
        }
    }
}

@Composable
internal fun WindowStatusPopover(
    expanded: Boolean,
    onDismiss: () -> Unit,
    header: ChatHeaderUi,
    flavor: String?,
    gitChanges: GitStatusFiles?,
    contextUsage: ContextUsageIndicator?,
    usageSummary: app.hapi.protocol.wire.UsageSummaryResponse?,
    islandEnabled: Boolean,
    isWatchedOnIsland: Boolean,
    onToggleWatchOnIsland: (Boolean) -> Unit,
    onCopyPath: (String) -> Unit,
    onCopySessionId: (String) -> Unit,
    onOpenFiles: () -> Unit,
    onOpenChatSearch: () -> Unit,
    onOpenAgentRuns: (() -> Unit)?,
    onJumpToTop: () -> Unit,
    onJumpToPendingApproval: (() -> Unit)?,
    onExportMarkdown: () -> Unit,
    onArchive: (() -> Unit)?,
    onRename: () -> Unit,
    onReopen: () -> Unit,
    onDelete: () -> Unit,
) {
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(18.dp),
        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.widthIn(min = 268.dp, max = 296.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val branch = gitChanges?.branch?.takeIf { it.isNotBlank() } ?: header.branch
            val project = header.projectName ?: "工作区"
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = GitBranchGlyph,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(15.dp),
                )
                Text(
                    text = if (branch != null) "$project · $branch" else project,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            val totalAdded = (gitChanges?.stagedFiles.orEmpty() + gitChanges?.unstagedFiles.orEmpty()).sumOf { it.linesAdded }
            val totalRemoved = (gitChanges?.stagedFiles.orEmpty() + gitChanges?.unstagedFiles.orEmpty()).sumOf { it.linesRemoved }
            if (totalAdded > 0 || totalRemoved > 0) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "+$totalAdded",
                        color = AnyHarnessColors.Emerald,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "-$totalRemoved",
                        color = AnyHarnessColors.CoralRed,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            val bridgeLabel = when {
                header.bridgeChannel == "desktop-bridge" && header.active -> "已同步至桌面"
                header.bridgeChannel == "desktop-bridge" && !header.active -> "桌面同步 · 待唤醒"
                header.active -> "后台运行"
                else -> null
            }
            if (bridgeLabel != null) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (header.bridgeChannel == "desktop-bridge" && header.active) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceContainerHighest
                    },
                ) {
                    Text(
                        text = bridgeLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (header.bridgeChannel == "desktop-bridge" && header.active) {
                            MaterialTheme.colorScheme.onPrimaryContainer
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
        }

        val originLabel = when (header.sessionOrigin) {
            "local-gui" -> "在电脑桌面打开"
            "local-cli" -> "在电脑终端打开"
            "remote" -> "通过 AnyHarness 打开"
            else -> null
        }
        val codexQuotas = usageSummary?.quotaWindows
            ?.filter { it.agent.equals("codex", ignoreCase = true) }
            .orEmpty()
        val dshBilling = usageSummary?.dshBilling
        val showQuotaSection = contextUsage != null ||
            (flavor == "codex" && codexQuotas.isNotEmpty()) ||
            (flavor == "dsh" && dshBilling != null && (dshBilling.lastBalance != null || dshBilling.todayUsage != null))

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (originLabel != null) Text(
                text = originLabel,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (showQuotaSection) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (contextUsage != null) {
                            val usedPct = contextUsage.usedPercent?.coerceIn(0, 100)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "上下文",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Text(
                                    text = buildString {
                                        if (usedPct != null) append("已用 $usedPct% · ")
                                        append(contextUsage.used)
                                        if (contextUsage.budget != null) append(" / ${contextUsage.budget}")
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = contextUsageColor(contextUsage.warning, MaterialTheme.hapi, MaterialTheme.colorScheme),
                                )
                            }
                            if (usedPct != null) {
                                androidx.compose.material3.LinearProgressIndicator(
                                    progress = { usedPct / 100f },
                                    modifier = Modifier.fillMaxWidth().height(5.dp),
                                    color = contextUsageColor(contextUsage.warning, MaterialTheme.hapi, MaterialTheme.colorScheme),
                                    trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                                )
                            }
                        }
                        if (flavor == "codex" && codexQuotas.isNotEmpty()) {
                            codexQuotas.forEach { win ->
                                val pct = win.usedPercent.coerceIn(0.0, 100.0)
                                val resetHint = app.hapi.companion.feature.settings.formatQuotaResetCountdown(win.resetsAt)
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = win.label,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Text(
                                        text = buildString {
                                            append("${String.format(java.util.Locale.US, "%.0f", pct)}%")
                                            if (resetHint != null) append(" · $resetHint")
                                        },
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (pct >= 85.0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                                androidx.compose.material3.LinearProgressIndicator(
                                    progress = { (pct / 100.0).toFloat() },
                                    modifier = Modifier.fillMaxWidth().height(5.dp),
                                    color = if (pct >= 85.0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                                    trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                                )
                            }
                        } else if (flavor == "dsh" && dshBilling != null) {
                            val symbol = if (dshBilling.currency.equals("USD", ignoreCase = true)) "$" else "¥"
                            val bal = dshBilling.lastBalance?.let { "$symbol${String.format(java.util.Locale.US, "%.2f", it)}" }
                            val today = dshBilling.todayUsage?.let { "$symbol${String.format(java.util.Locale.US, "%.2f", it)}" }
                            if (bal != null || today != null) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = "DeepSeek 余额 ${bal ?: "—"}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                    if (today != null) {
                                        Text(
                                            text = "今日花费 $today",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (islandEnabled) {
            HorizontalDivider(
                modifier = Modifier.padding(vertical = 4.dp),
                color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
            )

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onToggleWatchOnIsland(!isWatchedOnIsland) }
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                    Text("退后台关注至灵动岛", style = MaterialTheme.typography.bodyMedium)
                    Text(
                        "切出主软件后自动浮现追踪",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(
                    checked = isWatchedOnIsland,
                    onCheckedChange = onToggleWatchOnIsland,
                )
            }
        }

        HorizontalDivider(
            modifier = Modifier.padding(vertical = 4.dp),
            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
        )

        DropdownMenuItem(
            text = { Text(stringResource(R.string.chat_open_files)) },
            leadingIcon = { Icon(FolderGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onOpenFiles,
        )
        DropdownMenuItem(
            text = { Text("对话内搜索") },
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onOpenChatSearch,
        )
        if (onOpenAgentRuns != null) {
            DropdownMenuItem(
                text = { Text("子代理记录") },
                leadingIcon = { Icon(Icons.Outlined.Person, contentDescription = null, modifier = Modifier.size(18.dp)) },
                onClick = onOpenAgentRuns,
            )
        }
        ChatWindowDetails(
            header = header,
            onCopyPath = { onDismiss(); onCopyPath(it) },
            onCopySessionId = { onDismiss(); onCopySessionId(it) },
        )
        DropdownMenuItem(
            text = { Text("跳回顶部") },
            leadingIcon = { Icon(Icons.Default.KeyboardArrowUp, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onJumpToTop,
        )
        if (onJumpToPendingApproval != null) {
            DropdownMenuItem(
                text = { Text("直达待审批", color = MaterialTheme.colorScheme.tertiary) },
                leadingIcon = { Icon(Icons.Default.Notifications, contentDescription = null, tint = MaterialTheme.colorScheme.tertiary, modifier = Modifier.size(18.dp)) },
                onClick = onJumpToPendingApproval,
            )
        }
        DropdownMenuItem(
            text = { Text("导出对话 (.md)") },
            leadingIcon = { Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onExportMarkdown,
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.sessions_action_rename)) },
            leadingIcon = { Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(18.dp)) },
            onClick = onRename,
        )
        if (onArchive != null) {
            DropdownMenuItem(
                text = { Text("归档窗口") },
                leadingIcon = { Icon(Icons.Default.Done, contentDescription = null, modifier = Modifier.size(18.dp)) },
                onClick = onArchive,
            )
        }
        if (!header.active) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.sessions_action_reopen)) },
                leadingIcon = { Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp)) },
                onClick = onReopen,
            )
        }
        DropdownMenuItem(
            text = {
                Text(
                    if (header.active) "停止并删除" else stringResource(R.string.sessions_action_delete),
                    color = MaterialTheme.colorScheme.error,
                )
            },
            leadingIcon = { Icon(Icons.Default.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp)) },
            onClick = onDelete,
        )
    }
}

@Composable
internal fun ChatWindowDetails(
    header: ChatHeaderUi,
    onCopyPath: (String) -> Unit,
    onCopySessionId: (String) -> Unit,
) {
    val path = header.fullPath?.takeIf { it.isNotBlank() }
    val session = header.nativeSessionId?.takeIf { it.isNotBlank() }
    if (path == null && session == null) return
    var showDetails by remember(path, session) { mutableStateOf(false) }
    DropdownMenuItem(
        text = { Text(if (showDetails) "收起技术信息" else "技术信息") },
        onClick = { showDetails = !showDetails },
    )
    if (showDetails) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (path != null) {
                Text("工作目录", style = MaterialTheme.typography.labelMedium)
                Text(path, style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = { onCopyPath(path) }) { Text("复制完整路径") }
            }
            if (session != null) {
                Text("原生会话 ID", style = MaterialTheme.typography.labelMedium)
                Text(session, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
                TextButton(onClick = { onCopySessionId(session) }) { Text("复制会话 ID") }
            }
        }
    }
}

internal fun chatNoticeText(context: Context, notice: ChatNotice): String = when (notice) {
    ChatNotice.AttachmentsUploading -> context.getString(R.string.chat_notice_attachments_uploading)
    is ChatNotice.ResumeFailed -> notice.detail?.takeIf { it.isNotBlank() } ?: context.getString(R.string.chat_notice_resume_failed)
    is ChatNotice.SendFailed -> notice.detail?.takeIf { it.isNotBlank() } ?: "暂时无法确认发送结果，请先查看会话。"
    ChatNotice.QueuedEditKeptDraft -> context.getString(R.string.chat_notice_edit_kept_draft)
    ChatNotice.QueuedEditScheduleDropped -> context.getString(R.string.chat_notice_edit_schedule_dropped)
    ChatNotice.ScheduleAttachmentConflict -> context.getString(R.string.chat_notice_schedule_attachment_conflict)
    ChatNotice.QueuedAlreadyDelivered -> context.getString(R.string.chat_notice_already_delivered)
    ChatNotice.PermissionAlreadyHandled -> context.getString(R.string.chat_notice_request_already_handled)
    ChatNotice.PermissionOnceOnly -> "当前助手只支持逐次授权，尚未提交。请核对后选择「允许一次」或「拒绝」。"
    ChatNotice.DeleteConflictActive -> context.getString(R.string.sessions_error_delete_active)
    is ChatNotice.AbortFailed -> "尚未确认任务是否已停止，请核对当前进度。"
    is ChatNotice.RenameFailed -> context.getString(R.string.chat_notice_rename_failed)
    is ChatNotice.DeleteFailed -> "尚未确认删除结果，请刷新工作台后核对。"
    is ChatNotice.ReopenFailed -> notice.detail ?: context.getString(R.string.sessions_reopen_failed_fallback)
    ChatNotice.NewWindowUnconfirmed -> "暂时无法确认是否已切换到新窗口。指令已保留，请先核对工作台。"
    is ChatNotice.CancelQueuedFailed -> "未能确认取消结果，请先核对队列和最近消息。"
    is ChatNotice.SteerFailed -> "未能确认插入结果，请先检查当前任务。"
    is ChatNotice.PermissionRequestFailed -> if (notice.notSubmitted) {
        "未能核对当前连接、目录和请求，尚未提交。请重新核对。"
    } else "无法确认审批结果，请先核对最新请求。"
    is ChatNotice.ModelsLoadFailed -> context.getString(R.string.chat_notice_models_failed)
    is ChatNotice.ReadStateFailed -> context.getString(R.string.chat_notice_read_state_failed)
    is ChatNotice.ConfigUpdateFailed -> context.getString(R.string.chat_notice_config_failed)
    is ChatNotice.BridgeUiMismatch -> "无法确认电脑当前打开的对话，已阻止操作。"
    is ChatNotice.AgyBridgeRelaunched -> "Antigravity 直连已恢复，草稿已保留。"
    is ChatNotice.AgyBridgeRelaunchFailed -> "直连未恢复，请在电脑上检查 Antigravity。"
}

@Composable
internal fun ProjectFileReferenceDialog(
    hub: app.hapi.companion.di.HubGraph,
    sessionId: String,
    onDismiss: () -> Unit,
    onSelectFile: (String) -> Unit,
) {
    var query by remember(hub, sessionId) { mutableStateOf("") }
    var items by remember(hub, sessionId, query) { mutableStateOf<List<app.hapi.protocol.wire.FileSearchItem>>(emptyList()) }
    var loading by remember(hub, sessionId, query) { mutableStateOf(true) }
    var error by remember(hub, sessionId, query) { mutableStateOf<String?>(null) }

    androidx.compose.runtime.LaunchedEffect(hub, sessionId, query) {
        try {
            if (query.isNotEmpty()) kotlinx.coroutines.delay(150)
            val res = hub.session.api.searchSessionFiles(sessionId, query.trim(), limit = 40)
            if (res.success) {
                items = res.files.orEmpty()
            } else {
                items = emptyList()
                error = "暂时无法获取项目文件，请核对电脑上的工作目录。"
            }
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "读取项目文件失败，请检查电脑连接后重试。"
        } finally {
            loading = false
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("引用项目文件", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("搜索文件名或路径…") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (loading) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                        Text("正在加载项目文件…", style = MaterialTheme.typography.bodySmall)
                    }
                } else if (error != null) {
                    Text(error!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                } else if (items.isEmpty()) {
                    Text("没有匹配的项目文件", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    LazyColumn(
                        modifier = Modifier.fillMaxWidth().heightIn(max = 260.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        items(items, key = { it.fullPath }) { file ->
                            Surface(
                                onClick = { onSelectFile(file.fullPath) },
                                shape = RoundedCornerShape(8.dp),
                                color = MaterialTheme.colorScheme.surfaceContainerLow,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp)) {
                                    Text(
                                        text = file.fileName,
                                        style = MaterialTheme.typography.bodyMedium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = file.fullPath,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

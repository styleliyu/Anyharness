package app.hapi.companion.feature.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.ui.approvalLabel
import app.hapi.companion.feature.chat.composer.ChatComposer
import app.hapi.companion.feature.chat.composer.QueuedMessagesBar
import app.hapi.companion.ui.theme.hapi
import app.hapi.companion.feature.chat.attachments.InlineImagePreviewState

@Composable
internal fun ChatComposerBar(
    viewModel: ChatViewModel,
    state: ChatUiState,
    configState: SessionConfigUi,
    agyBridgeOffline: AgyBridgeOfflineState?,
    inlineImagePreview: InlineImagePreviewState?,
    onOpenInlinePreview: (InlineImagePreviewState) -> Unit,
    onCloseInlinePreview: () -> Unit,
    onOpenConfig: (ConfigSheetSection) -> Unit,
    onRequestAgyRelaunch: () -> Unit,
    onPickPhotos: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
    onInsertMention: () -> Unit,
    onOpenCooldownResume: () -> Unit,
    onOpenPrompts: () -> Unit,
) {
    val queuedRows by viewModel.queuedRows.collectAsState()
    val draftRestore by viewModel.draftRestore.collectAsState()
    val draftSaveFailed by viewModel.draftSaveFailed.collectAsState()
    val queueBusy by viewModel.queueBusy.collectAsState()
    val bridgeMismatch by viewModel.bridgeMismatch.collectAsState()
    val editingQueue by viewModel.editingQueue.collectAsState()
    val hasQueueDraft by viewModel.hasQueueDraft.collectAsState()
    val modelPillLabel = remember(configState) { buildModelPillLabel(configState) }
    val activePermissionMode = PermissionModeChipRule.currentMode(configState.permissionMode, configState.flavor)
    val permissionSwitchWithheld = configState.flavor == "copilot" && configState.controlledByUser
    val permissionPillLabel = remember(configState, activePermissionMode, permissionSwitchWithheld) {
        if (configState.permissionModes.isEmpty() || permissionSwitchWithheld) null
        else activePermissionMode?.approvalLabel ?: configState.permissionMode
    }

    app.hapi.companion.ui.theme.ReadingColumn {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding(),
        ) {
            state.managedIdentity?.let { identity ->
                Text(
                    (if (identity.role == "worker") "工作成员 · " else "主 Agent · ") +
                        identity.memberId.take(8) + " · 任务 " + identity.taskId.take(8) + " · 审批仅针对当前请求",
                    Modifier.padding(vertical = 4.dp),
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            if (configState.taskControlPhase != null && configState.taskControlPhase != "synced") {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("任务控制待确认，草稿已保留", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    TextButton(enabled = !queueBusy, onClick = { viewModel.controlQueue("query") }) { Text("查询原操作") }
                    if (configState.taskControlPhase == "unknown") TextButton(enabled = !queueBusy,
                        onClick = { viewModel.controlQueue("stop-new") }) { Text("停止当前任务") }
                }
            }
            if (configState.runtimeStatus in listOf("partial", "unknown") || configState.catalogRefreshPending) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(if (configState.catalogRefreshPending) "模型目录刷新中，草稿已保留" else "设置尚未确认，后续输入已暂停", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = { onOpenConfig(ConfigSheetSection.ALL) }) { Text("核对设置") }
                }
            }
            agyBridgeOffline?.let { offline ->
                AgyBridgeOfflineBar(
                    state = offline,
                    onRequestRelaunch = onRequestAgyRelaunch,
                    onDismiss = viewModel::dismissAgyBridgeOffline,
                )
            }
            bridgeMismatch?.let { mismatch ->
                BridgeMismatchBar(
                    mismatch = mismatch,
                    onFallbackCli = viewModel::fallbackToHeadlessCli,
                    onDismiss = viewModel::dismissBridgeMismatch,
                )
            }
            val scheduledCooldownRows = remember(queuedRows) { queuedRows.filter { it.scheduledAt != null } }
            val regularQueuedRows = remember(queuedRows) { queuedRows.filter { it.scheduledAt == null } }
            if (scheduledCooldownRows.isNotEmpty()) {
                app.hapi.companion.feature.chat.composer.CooldownCountdownBar(
                    rows = scheduledCooldownRows,
                    onCancel = viewModel::cancelQueuedMessage,
                )
            }
            QueuedMessagesBar(
                rows = regularQueuedRows,
                onSteer = viewModel::steerQueuedMessage,
                onRetry = viewModel::retryIndeterminateMessage,
                onEdit = viewModel::editQueuedMessage,
                onCancel = viewModel::cancelQueuedMessage,
            )
            if (hasQueueDraft) TextButton(onClick = viewModel::switchQueueDraft) {
                Text(if (editingQueue) stringResource(R.string.harness_normal_draft) else stringResource(R.string.harness_edit_continue))
            }
            if (state.contextUsage?.warning == ContextUsageWarning.CRITICAL) {
                ContextUsageChip(indicator = state.contextUsage)
            }
            AnimatedVisibility(visible = inlineImagePreview != null) {
                inlineImagePreview?.let { previewState ->
                    app.hapi.companion.feature.chat.attachments.InlineImagePreviewPanel(
                        state = previewState,
                        onClose = onCloseInlinePreview,
                    )
                }
            }
            if (draftRestore == DraftRestore.Failed || draftSaveFailed) {
                val readFailed = draftRestore == DraftRestore.Failed
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (readFailed) "未读到草稿，新输入仅临时保留" else "草稿保存失败，新输入仅临时保留",
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.bodySmall,
                    )
                    TextButton(onClick = if (readFailed) viewModel::restoreDraftIfNeeded else viewModel::retryDraftSave) {
                        Text(if (readFailed) "重试读取" else "重试保存")
                    }
                }
            }
            app.hapi.companion.feature.chat.composer.QuoteDraftBar(viewModel)
            CompositionLocalProvider(
                app.hapi.companion.feature.chat.attachments.LocalInlineImagePreview provides onOpenInlinePreview,
            ) {
                ChatComposerHost(
                    viewModel = viewModel,
                    supportsSteer = configState.supportsSteer,
                    modelPillLabel = modelPillLabel,
                    onOpenModelPicker = if (modelPillLabel != null) {
                        { onOpenConfig(ConfigSheetSection.MODEL) }
                    } else {
                        null
                    },
                    permissionPillLabel = permissionPillLabel,
                    permissionPillTone = activePermissionMode?.tone,
                    onOpenPermissionPicker = if (permissionPillLabel != null) {
                        { onOpenConfig(ConfigSheetSection.PERMISSION) }
                    } else {
                        null
                    },
                    onPickPhotos = onPickPhotos,
                    onTakePhoto = onTakePhoto,
                    onPickFiles = onPickFiles,
                    onInsertMention = onInsertMention,
                    onOpenCooldownResume = onOpenCooldownResume,
                    onOpenPrompts = onOpenPrompts,
                )
            }
        }
    }
}

/**
 * Isolated composer host so per-keystroke [ChatViewModel.composer] updates only recompose
 * the input bar and never invalidate [ChatScreen] or [ChatTranscript] (Stage 2A).
 */
@Composable
private fun ChatComposerHost(
    viewModel: ChatViewModel,
    supportsSteer: Boolean,
    modelPillLabel: String?,
    onOpenModelPicker: (() -> Unit)?,
    permissionPillLabel: String?,
    permissionPillTone: app.hapi.protocol.catalog.PermissionModeTone?,
    onOpenPermissionPicker: (() -> Unit)?,
    onPickPhotos: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
    onInsertMention: () -> Unit,
    onOpenCooldownResume: () -> Unit,
    onOpenPrompts: () -> Unit,
) {
    val composerState by viewModel.composer.collectAsState()
    val pendingSchedule by viewModel.pendingSchedule.collectAsState()
    val quotes by viewModel.quotes.collectAsState()
    val slashSuggestions by viewModel.slashSuggestions.collectAsState()
    val mentionSuggestions by viewModel.mentionSuggestions.collectAsState()
    val attachmentItems by viewModel.attachments.items.collectAsState()

    ChatComposer(
        supportsSteer = supportsSteer,
        referencesPresent = quotes.isNotEmpty(),
        state = composerState,
        onTextChange = viewModel::onComposerChange,
        onSend = { viewModel.sendMessage() },
        onSendSteer = { viewModel.sendMessage(steer = true) },
        onAbort = viewModel::abortSession,
        attachments = attachmentItems,
        onAttachmentRetry = viewModel.attachments::retry,
        onAttachmentRemove = viewModel.attachments::remove,
        slashSuggestions = slashSuggestions,
        onSlashCommandSelected = viewModel::selectSlashCommand,
        mentionSuggestions = mentionSuggestions,
        onMentionSelected = viewModel::selectMentionSuggestion,
        pendingSchedule = pendingSchedule,
        onScheduleSelected = viewModel::setPendingSchedule,
        onClearSchedule = { viewModel.setPendingSchedule(null) },
        modelPillLabel = modelPillLabel,
        onOpenModelPicker = onOpenModelPicker,
        permissionPillLabel = permissionPillLabel,
        permissionPillTone = permissionPillTone,
        onOpenPermissionPicker = onOpenPermissionPicker,
        onPickPhotos = onPickPhotos,
        onTakePhoto = onTakePhoto,
        onPickFiles = onPickFiles,
        onInsertMention = onInsertMention,
        onOpenCooldownResume = onOpenCooldownResume,
        onOpenPrompts = onOpenPrompts,
    )
}

private fun buildModelPillLabel(config: SessionConfigUi): String? {
    val hasCatalog = config.modelOptions != null || config.modelOptionsLoading || config.effortOptions != null
    if (!hasCatalog && config.model.isNullOrBlank()) return null
    val rawModel = config.model
    val (splitBase, splitEffort) = if (config.flavor == "agy") {
        ModelLabelFormatter.splitAgyCompositeModel(rawModel)
    } else {
        rawModel to null
    }
    val catalogMatch = config.modelOptions?.firstOrNull {
        it.value == rawModel || (splitBase != null && it.value.equals(splitBase, ignoreCase = true))
    }
    val baseLabel = catalogMatch?.label?.let { ModelLabelFormatter.formatModelLabel(it, config.flavor) ?: it }
        ?: ModelLabelFormatter.formatModelLabel(splitBase ?: rawModel, config.flavor)
        ?: rawModel?.substringAfterLast('/')
        ?: "默认模型"
    val normalizedEffort = when {
        !config.effort.isNullOrBlank() -> config.effort
        else -> splitEffort
    }
    val effortSuffix = config.effortOptions?.firstOrNull { it.value == normalizedEffort }?.label
        ?.takeIf { normalizedEffort != null && it.isNotBlank() && !it.equals("default", ignoreCase = true) }
        ?: when (normalizedEffort?.lowercase()) {
            "low" -> "低"
            "medium" -> "中"
            "high" -> "高"
            "xhigh" -> "极高"
            "max" -> "最高"
            else -> null
        }
    // Avoid duplicating effort suffix if baseLabel already carries it (e.g. `Gemini 4 Neon · 高`).
    val base = baseLabel.take(24)
    return if (effortSuffix != null && !base.contains("·")) "$base · ${effortSuffix.take(6)}" else base
}

@Composable
private fun AgyBridgeOfflineBar(
    state: AgyBridgeOfflineState,
    onRequestRelaunch: () -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.88f),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.35f)),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = if (state.processRunning) {
                    "Antigravity 桌面调试端口（${state.port}）未开启"
                } else {
                    "Antigravity 桌面直连通道（${state.port}）离线"
                },
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = state.statusHint ?: state.message,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (state.relaunching) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(14.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.onTertiaryContainer,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "重挂中…",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onTertiaryContainer,
                    )
                } else {
                    TextButton(onClick = onDismiss) {
                        Text("稍后再说", fontSize = 12.sp, color = MaterialTheme.colorScheme.onTertiaryContainer)
                    }
                    TextButton(onClick = onRequestRelaunch) {
                        Text(
                            "在电脑上重挂调试端口（${state.port}）",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.tertiary,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BridgeMismatchBar(
    mismatch: BridgeMismatchState,
    onFallbackCli: () -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.88f),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = if (mismatch.isConversationMismatch) "已阻止发送 · 桌面激活窗口不匹配" else "已阻止操作 · 桌面界面不匹配 (${mismatch.code})",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onErrorContainer,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = mismatch.message,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onDismiss) {
                    Text("知道了", fontSize = 12.sp, color = MaterialTheme.colorScheme.onErrorContainer)
                }
                TextButton(onClick = onFallbackCli) {
                    Text(
                        "转后台 CLI 继续聊",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
        }
    }
}

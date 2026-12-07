package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.ModelCatalog
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.catalog.PermissionModeTone
import app.hapi.protocol.catalog.PermissionModes

enum class ConfigSheetSection { ALL, MODEL, PERMISSION }

/**
 * Session config sheet (Tier 1 inline pill target): focused Model/Effort picker
 * or Permission Mode picker, or full view when [section] == [ConfigSheetSection.ALL].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionConfigSheet(
    config: SessionConfigUi,
    onDismiss: () -> Unit,
    onSetPermissionMode: (PermissionMode) -> Unit,
    onSetModel: (String?) -> Unit,
    onSetEffort: (String?) -> Unit,
    onLoadModelOptions: () -> Unit,
    onSetExecutionMode: ((String) -> Unit)? = null,
    onSetSandbox: ((Boolean) -> Unit)? = null,
    onStartCodexDeviceAuth: (() -> Unit)? = null,
    onDismissDeviceAuth: (() -> Unit)? = null,
    onRefreshModels: (() -> Unit)? = null,
    onConfirmActual: (() -> Unit)? = null,
    section: ConfigSheetSection = ConfigSheetSection.ALL,
) {
    LaunchedEffect(section) {
        if (section != ConfigSheetSection.PERMISSION) onLoadModelOptions()
    }

    val sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)
    app.hapi.companion.ui.components.HapiModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        SessionConfigSheetContent(
            config = config,
            onSetPermissionMode = onSetPermissionMode,
            onSetModel = onSetModel,
            onSetEffort = onSetEffort,
            onSetExecutionMode = onSetExecutionMode,
            onSetSandbox = onSetSandbox,
            onStartCodexDeviceAuth = onStartCodexDeviceAuth,
            onDismissDeviceAuth = onDismissDeviceAuth,
            onConfirmActual = onConfirmActual,
            onRefreshModels = onRefreshModels,
            section = section,
        )
    }
}

@Composable
internal fun SessionConfigSheetContent(
    config: SessionConfigUi,
    onSetPermissionMode: (PermissionMode) -> Unit,
    onSetModel: (String?) -> Unit,
    onSetEffort: (String?) -> Unit,
    onSetExecutionMode: ((String) -> Unit)? = null,
    onSetSandbox: ((Boolean) -> Unit)? = null,
    onStartCodexDeviceAuth: (() -> Unit)? = null,
    onDismissDeviceAuth: (() -> Unit)? = null,
    onConfirmActual: (() -> Unit)? = null,
    onRefreshModels: (() -> Unit)? = null,
    section: ConfigSheetSection = ConfigSheetSection.ALL,
) {
    var modelQuery by rememberSaveable(config.flavor) { mutableStateOf("") }
    var pendingDangerousMode by remember { mutableStateOf<PermissionMode?>(null) }
    val preferences = LocalContext.current.getSharedPreferences("model-picker", Context.MODE_PRIVATE)
    var favorites by remember(config.flavor) { mutableStateOf(preferences.getStringSet("favorites:${config.flavor}", emptySet()).orEmpty().toSet()) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp)
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (!config.active) {
            Notice("当前会话已休眠：模型与思考强度已支持预选，下次发消息时自动生效。")
        } else if (config.controlledByUser) {
            Notice(stringResource(R.string.chat_config_terminal_note))
        }
        if (config.runtimeStatus == "partial") Notice("设置未全部生效。下方显示实际值，请重新选择确认后继续发送。")
        if (config.runtimeStatus == "unknown") Notice("设置结果待确认，后续输入已暂停。")
        if (config.runtimeStatus in listOf("partial", "unknown") && onConfirmActual != null) {
            androidx.compose.material3.TextButton(enabled = config.active && !config.changeDisabled, onClick = onConfirmActual) {
                Text(if (config.runtimeStatus == "unknown") "重新核对实际设置" else "接受显示的实际设置")
            }
        }
        if (config.catalogRefreshPending) Notice("正在刷新此任务的模型目录，草稿会保留。")
        if (config.flavor == "pi" && config.changeDisabled) Notice("本轮结束后可更改模型与思考设置。")

        // Web parity: the permission section disappears only when the switch
        // callback is withheld — copilot sessions under local terminal
        // control (SessionChat.tsx:2159-2163 hides it via
        // HappyComposer.tsx:1595). Inactive sessions keep switching: web
        // passes `allowSendWhenInactive` unconditionally (SessionChat.tsx:
        // 2140) and the send path auto-resumes, so the offline notice above
        // stays informational only.
        val permissionSwitchWithheld = config.flavor == "copilot" && config.controlledByUser
        if (section != ConfigSheetSection.MODEL && config.permissionModes.isNotEmpty() && !permissionSwitchWithheld) {
            SectionTitle(stringResource(R.string.chat_config_permission_mode))
            val effectivePermission = when {
                config.flavor == "agy" && (config.permissionMode.isNullOrBlank() || config.permissionMode == "default") -> "request-review"
                else -> config.permissionMode ?: "default"
            }
            config.permissionModes.forEach { mode ->
                val localizedLabel = when (mode.wireId) {
                    "default" -> "逐条确认"
                    "request-review" -> if (config.flavor == "agy") "询问审查" else "请求审查"
                    "agent-decides" -> "智能体自主决定"
                    "always-proceed" -> if (config.flavor == "agy") "无限制" else "自动执行（跳过审批）"
                    "yolo" -> "自动执行（跳过审批）"
                    "auto" -> "自动执行"
                    "autoReview", "auto-review" -> "自动审核"
                    "read-only" -> "仅阅读"
                    "acceptEdits", "accept-edits" -> "自动接受编辑"
                    "plan" -> "仅规划"
                    else -> mode.label
                }
                OptionRow(
                    label = localizedLabel,
                    selected = mode.wireId == effectivePermission,
                    tone = mode.tone,
                    onClick = {
                        if (mode.wireId == "always-proceed" || mode.wireId == "yolo") {
                            pendingDangerousMode = mode
                        } else {
                            onSetPermissionMode(mode)
                        }
                    },
                )
            }
        }
        pendingDangerousMode?.let { dangerousMode ->
            androidx.compose.material3.AlertDialog(
                onDismissRequest = { pendingDangerousMode = null },
                title = { Text(if (config.flavor == "agy") "确认切换为「无限制」？" else "确认开启自动执行？") },
                text = {
                    app.hapi.companion.ui.components.SyncDialogSystemBars()
                    Text("开启后，Agent 将不再逐条请求审批，直接执行终端命令和文件修改。建议仅在可信工作目录中开启。")
                },
                confirmButton = {
                    TextButton(onClick = {
                        onSetPermissionMode(dangerousMode)
                        pendingDangerousMode = null
                    }) { Text("确认开启") }
                },
                dismissButton = {
                    TextButton(onClick = { pendingDangerousMode = null }) { Text("取消") }
                },
            )
        }

        val modelOptions = config.modelOptions
        if (section != ConfigSheetSection.PERMISSION && (modelOptions != null || config.modelOptionsLoading)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                SectionTitle(stringResource(R.string.chat_config_model))
                if (onRefreshModels != null && !config.modelOptionsLoading) {
                    IconButton(
                        onClick = onRefreshModels,
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.Refresh,
                            contentDescription = "刷新模型列表",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
            if (config.modelOptionsLoading) {
                Row(
                    modifier = Modifier.padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    Text(
                        text = stringResource(R.string.chat_config_loading_models),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                        modifier = Modifier.padding(start = 8.dp),
                    )
                }
            } else if (modelOptions.isNullOrEmpty()) {
                Text(
                    text = stringResource(R.string.chat_config_models_unavailable),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.hapi.hint,
                )
            } else {
                val currentModel = normalizedCurrentModel(config)
                // Only show search field when there are >5 models so Codex's 2 models never push Effort off-screen (#16).
                if (modelOptions.size > 5) {
                    OutlinedTextField(modelQuery, { modelQuery = it }, label = { Text("搜索模型") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
                val visible = if (modelOptions.size > 5 && modelQuery.isNotBlank()) {
                    modelOptions.filter { it.label.contains(modelQuery, true) || it.value?.contains(modelQuery, true) == true }
                } else {
                    modelOptions
                }
                if (modelQuery.isBlank() && modelOptions.none { it.value == null }) {
                    OptionRow(
                        label = "默认模型",
                        selected = currentModel == null,
                        onClick = { onSetModel(null) },
                        enabled = !config.changeDisabled,
                    )
                }
                val groups = visible.sortedByDescending { it.value in favorites }.groupBy { option ->
                    if (option.value in favorites) "常用模型" else if (config.flavor == "pi") option.value?.substringBefore('/') ?: "" else ""
                }
                for ((name, options) in groups) {
                    if (name.isNotBlank()) SectionTitle(name)
                    for (option in options) Row(verticalAlignment = Alignment.CenterVertically) {
                        val displayLabel = ModelLabelFormatter.formatModelLabel(option.label, config.flavor) ?: option.label
                        Box(Modifier.weight(1f)) { OptionRow(label = displayLabel, selected = option.value == currentModel,
                            onClick = { onSetModel(option.value) }, enabled = !config.changeDisabled) }
                        option.value?.let { value -> TextButton(onClick = {
                            favorites = if (value in favorites) favorites - value else favorites + value
                            preferences.edit().putStringSet("favorites:${config.flavor}", favorites).apply()
                        }) { Text(if (value in favorites) "★" else "☆") } }
                    }
                }
                if (visible.isEmpty()) Text("没有匹配的模型")
            }
        }

        if (section != ConfigSheetSection.PERMISSION) config.effortOptions?.let { effortOptions ->
            SectionTitle(stringResource(R.string.chat_config_effort))
            val currentEffort = normalizedCurrentEffort(config)
            effortOptions.forEach { option ->
                OptionRow(
                    label = option.label,
                    selected = option.value == currentEffort,
                    onClick = { onSetEffort(option.value) },
                    enabled = !config.changeDisabled,
                )
            }
        }

        if (section != ConfigSheetSection.MODEL && config.executionModes.isNotEmpty() && onSetExecutionMode != null) {
            SectionTitle("执行模式")
            config.executionModes.forEach { option ->
                val modeId = option.value ?: return@forEach
                val localizedMode = when (modeId.lowercase()) {
                    "accept-edits" -> "自动接受编辑"
                    "auto" -> "全自动"
                    "plan" -> "仅规划"
                    else -> option.label
                }
                OptionRow(
                    label = localizedMode,
                    selected = modeId == config.executionMode,
                    onClick = { onSetExecutionMode(modeId) },
                    enabled = !config.changeDisabled,
                )
            }
        }

        if (section != ConfigSheetSection.MODEL && config.sandboxSupported && onSetSandbox != null) {
            SectionTitle("安全沙箱")
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (config.sandboxEnabled) "已开启终端沙箱隔离" else "未开启终端沙箱",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.weight(1f),
                )
                androidx.compose.material3.Switch(
                    checked = config.sandboxEnabled,
                    onCheckedChange = onSetSandbox,
                    enabled = !config.changeDisabled,
                )
            }
        }

        config.extensions?.let { ext ->
            if (section == ConfigSheetSection.ALL && (ext.authStatus != null || ext.mcpServers.isNotEmpty() || ext.plugins.isNotEmpty())) {
                SectionTitle("运行状态与扩展（只读）")
                ext.authStatus?.let { auth ->
                    Notice(
                        text = buildString {
                            append(if (auth.ok) "✓ " else "⚠ ")
                            append(auth.provider)
                            auth.hint?.takeIf { it.isNotBlank() }?.let { append(" · ").append(it) }
                        },
                    )
                    if (!auth.ok && auth.supportsDeviceAuth && onStartCodexDeviceAuth != null) {
                        TextButton(enabled = !config.changeDisabled, onClick = onStartCodexDeviceAuth) {
                            Text("启动 Codex 设备码登录")
                        }
                    }
                }
                config.deviceAuthPrompt?.let { prompt ->
                    val summary = listOfNotNull(
                        prompt.userCode?.let { "设备码: $it" },
                        prompt.verificationUrl?.let { "链接: $it" },
                        prompt.message,
                        prompt.error,
                    ).joinToString("\n")
                    if (summary.isNotBlank()) {
                        Notice(summary)
                        onDismissDeviceAuth?.let { dismiss ->
                            TextButton(onClick = dismiss) { Text("关闭提示") }
                        }
                    }
                }
                if (ext.mcpServers.isNotEmpty()) {
                    Text(
                        text = "MCP: " + ext.mcpServers.joinToString(" · ") { "${it.name} (${it.status})" },
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                    )
                }
                if (ext.plugins.isNotEmpty()) {
                    Text(
                        text = "插件: " + ext.plugins.joinToString(" · ") { "${it.name} (${it.status})" },
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                    )
                }
            }
        }
    }
}

/** Normalize active model so AGY composite slugs (`gemini-4-neon-high`) match base catalog items (`gemini-4-neon`) (B10). */
private fun normalizedCurrentModel(config: SessionConfigUi): String? {
    if (config.flavor == "claude") return ModelCatalog.normalizeClaudeModel(config.model)
    val raw = config.model?.trim() ?: return null
    if (raw.isEmpty() || raw.equals("default", ignoreCase = true)) return null
    val options = config.modelOptions.orEmpty()
    if (options.any { it.value == raw }) return raw
    if (config.flavor == "agy") {
        val (base, _) = ModelLabelFormatter.splitAgyCompositeModel(raw)
        if (base != null && options.any { it.value.equals(base, ignoreCase = true) }) {
            return options.first { it.value.equals(base, ignoreCase = true) }.value
        }
    }
    return raw
}

private fun normalizedCurrentEffort(config: SessionConfigUi): String? {
    if (config.flavor == "claude") return ModelCatalog.normalizeClaudeEffort(config.effort)
    if (!config.effort.isNullOrBlank()) return config.effort
    if (config.flavor == "agy") {
        val (_, embeddedEffort) = ModelLabelFormatter.splitAgyCompositeModel(config.model)
        if (embeddedEffort != null) return embeddedEffort
    }
    return config.effort
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(top = 10.dp, bottom = 2.dp),
    )
}

@Composable
private fun OptionRow(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    tone: PermissionModeTone? = null,
    enabled: Boolean = true,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectable(selected = selected, enabled = enabled, onClick = onClick)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = when (tone) {
                PermissionModeTone.Danger -> MaterialTheme.colorScheme.error
                PermissionModeTone.Warning -> MaterialTheme.colorScheme.tertiary
                else -> MaterialTheme.colorScheme.onSurface
            },
            modifier = Modifier.padding(start = 8.dp),
        )
    }
}

@Composable
private fun Notice(text: String) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.hapi.hint,
            modifier = Modifier.padding(8.dp),
        )
    }
}

// -------------------------------------------------------------- previews --

@Preview(showBackground = true)
@Composable
private fun SessionConfigSheetPreview() {
    HapiTheme {
        Surface {
            SessionConfigSheetContent(
                config = SessionConfigUi(
                    flavor = "claude",
                    active = true,
                    controlledByUser = false,
                    permissionMode = "acceptEdits",
                    permissionModes = PermissionModes.forFlavor("claude"),
                    model = "opus",
                    modelOptions = ModelCatalog.claudeModelOptions("opus"),
                    modelOptionsLoading = false,
                    effort = "high",
                    effortOptions = ModelCatalog.claudeEffortOptions("high"),
                ),
                onSetPermissionMode = {},
                onSetModel = {},
                onSetEffort = {},
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun SessionConfigSheetCodexLoadingPreview() {
    HapiTheme {
        Surface {
            SessionConfigSheetContent(
                config = SessionConfigUi(
                    flavor = "codex",
                    active = true,
                    controlledByUser = false,
                    permissionMode = "read-only",
                    permissionModes = PermissionModes.forFlavor("codex"),
                    model = null,
                    modelOptions = emptyList<CatalogOption>(),
                    modelOptionsLoading = true,
                    effort = null,
                    effortOptions = null,
                ),
                onSetPermissionMode = {},
                onSetModel = {},
                onSetEffort = {},
            )
        }
    }
}

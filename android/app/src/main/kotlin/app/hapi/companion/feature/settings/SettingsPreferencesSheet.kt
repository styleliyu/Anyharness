package app.hapi.companion.feature.settings

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.fcm.NotificationChannels
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.KeepAlivePhase
import app.hapi.companion.feature.taskwatch.TaskWatchService
import kotlinx.coroutines.launch

internal enum class SettingsDetailSheet {
    KEEP_ALIVE,
    NOTIFICATIONS,
    APPEARANCE,
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsPreferencesSheet(
    activeDetailSheet: SettingsDetailSheet?,
    onDismiss: () -> Unit,
    theme: ThemeSettings,
    notifSettings: NotificationSettings,
    islandEnabled: Boolean,
    codeWrap: Boolean,
    overlayGranted: Boolean,
    notificationsGranted: Boolean,
    batteryIgnored: Boolean,
) {
    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val scope = rememberCoroutineScope()
    val prefs = remember(context) { HarnessPrefs(context) }
    val keepAliveDecision by graph.keepAliveDecision.collectAsState()
    var islandAutoHide by remember { mutableStateOf(prefs.islandAutoHideInApp()) }
    val diffSoftWrap by HarnessPrefsRuntime.diffSoftWrapEnabled.collectAsState()
    var editingAlertCategory by remember { mutableStateOf<AlertCategory?>(null) }

    activeDetailSheet?.let { sheet ->
        app.hapi.companion.ui.components.HapiModalBottomSheet(
            onDismissRequest = onDismiss,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .navigationBarsPadding()
                    .padding(bottom = 20.dp),
            ) {
                when (sheet) {
                    SettingsDetailSheet.KEEP_ALIVE -> {
                        Text(
                            text = "灵动岛与后台保活",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                        Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            val statusHint = when (keepAliveDecision.phase) {
                                KeepAlivePhase.ACTIVE -> if (notifSettings.keepAliveMode == KeepAliveMode.ALWAYS_ON) "全天候保活运行中" else "活跃任务保活运行中"
                                KeepAlivePhase.IDLE_GRACE -> "任务已闲置，15 分钟内无新动态将自动省电释放"
                                KeepAlivePhase.STOPPED -> "当前无运行中任务，已自动休眠省电"
                            }
                            Text("后台保活策略", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                            Text(statusHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.tertiary)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                KeepAliveMode.entries.forEach { mode ->
                                    val selected = notifSettings.keepAliveMode == mode
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceContainerHigh,
                                        border = BorderStroke(
                                            1.dp,
                                            if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                        ),
                                        modifier = Modifier.weight(1f).clickable {
                                            scope.launch { graph.notificationPreferences.setKeepAliveMode(mode) }
                                            AppDiagnosticsLog.record("INFO", "Settings", "keepAliveMode=${mode.storageKey}")
                                        },
                                    ) {
                                        Box(Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                                            Text(
                                                text = mode.labelZh,
                                                color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                                                style = MaterialTheme.typography.labelLarge,
                                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                            )
                                        }
                                    }
                                }
                            }
                            Text(
                                text = notifSettings.keepAliveMode.descZh,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        SettingsCardDivider()
                        EditorialActionRow(
                            title = "忽略电池优化（后台防杀）",
                            subtitle = if (batteryIgnored) "已加入系统省电白名单，锁屏与切网保活更稳定" else "建议设为无限制，避免国产 ROM 锁屏回收连接",
                            trailingText = if (batteryIgnored) "已就绪" else "去开启",
                            onClick = {
                                val direct = Intent(
                                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                    Uri.parse("package:${context.packageName}"),
                                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                runCatching { context.startActivity(direct) }
                                    .onFailure { runCatching { context.startActivity(fallback) } }
                            },
                        )
                        SettingsCardDivider()
                        EditorialActionRow(
                            title = "系统通知权限",
                            subtitle = if (notificationsGranted) "已允许发送审批、完工与保活状态通知" else "未授权将无法收到锁屏审批与完工提醒",
                            trailingText = if (notificationsGranted) "已就绪" else "去开启",
                            onClick = {
                                val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                runCatching { context.startActivity(intent) }
                            },
                        )
                        SettingsCardDivider()
                        EditorialSwitchRow(
                            title = "启用灵动岛悬浮窗",
                            subtitle = "关闭后撤下悬浮窗入口（不影响后台保活与系统通知提醒）",
                            checked = islandEnabled,
                            onCheckedChange = { enabled ->
                                prefs.setIslandEnabled(enabled)
                                if (!enabled) {
                                    TaskWatchService.releaseOverlay(context)
                                }
                                AppDiagnosticsLog.record("INFO", "Settings", "islandEnabled=$enabled")
                            },
                        )
                        SettingsCardDivider()
                        EditorialSwitchRow(
                            title = "进入 AnyHarness 时自动隐藏灵动岛",
                            subtitle = "主界面前台自动退让避免遮挡顶栏，切回后台自动恢复悬浮",
                            checked = islandAutoHide,
                            onCheckedChange = {
                                islandAutoHide = it
                                prefs.setIslandAutoHideInApp(it)
                            },
                        )
                        SettingsCardDivider()
                        EditorialActionRow(
                            title = "悬浮窗系统权限",
                            subtitle = if (overlayGranted) "已授予在其他应用上层显示权限" else "尚未授权，点击前往系统设置开启",
                            trailingText = if (overlayGranted) "已就绪" else "去开启",
                            onClick = {
                                val intent = Intent(
                                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                    Uri.parse("package:${context.packageName}"),
                                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                runCatching { context.startActivity(intent) }
                            },
                        )
                    }

                    SettingsDetailSheet.NOTIFICATIONS -> {
                        Text(
                            text = "提醒与通知",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                        AlertCategory.entries.forEachIndexed { index, category ->
                            if (index > 0) SettingsCardDivider()
                            val currentStyle = notifSettings.styleFor(category)
                            EditorialActionRow(
                                title = category.labelZh,
                                subtitle = category.descZh,
                                trailingText = currentStyle.labelZh,
                                onClick = { editingAlertCategory = category },
                            )
                        }
                        SettingsCardDivider()
                        EditorialSwitchRow(
                            title = "通知栏快捷审批（允许 / 拒绝）",
                            subtitle = "收到工具审批通知时直接在通知栏展示快捷按钮，经活跃通道立即回传",
                            checked = notifSettings.quickApprovalActionsEnabled,
                            onCheckedChange = { enabled ->
                                scope.launch { graph.notificationPreferences.setQuickApprovalActionsEnabled(enabled) }
                                AppDiagnosticsLog.record("INFO", "Settings", "quickApprovalActions=$enabled")
                            },
                        )
                    }

                    SettingsDetailSheet.APPEARANCE -> {
                        Text(
                            text = "外观与排版",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                        Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Claude Editorial 主题", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                            val themeRows = listOf(
                                listOf(ThemeMode.LIGHT to "宣纸暖白", ThemeMode.DARK to "炭墨暖黑"),
                                listOf(ThemeMode.OLED to "纯黑 OLED", ThemeMode.SYSTEM to "跟随系统"),
                            )
                            themeRows.forEach { rowChoices ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                    rowChoices.forEach { (mode, label) ->
                                        val selected = theme.mode == mode
                                        Surface(
                                            shape = RoundedCornerShape(10.dp),
                                            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceContainerHigh,
                                            border = BorderStroke(
                                                1.dp,
                                                if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                            ),
                                            modifier = Modifier.weight(1f).clickable {
                                                scope.launch {
                                                    graph.themePrefs.setMode(mode)
                                                    graph.themePrefs.setDynamicColor(false)
                                                }
                                            },
                                        ) {
                                            Box(Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                                                Text(
                                                    text = label,
                                                    color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                                                    style = MaterialTheme.typography.labelLarge,
                                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        SettingsCardDivider()
                        EditorialSwitchRow(
                            title = "代码块自动折行",
                            subtitle = "小屏阅读代码与命令输出时即时生效，减少横向拖拽",
                            checked = codeWrap,
                            onCheckedChange = { enabled ->
                                prefs.setCodeWrapEnabled(enabled)
                                AppDiagnosticsLog.record("INFO", "Settings", "codeWrapEnabled=$enabled")
                            },
                        )
                        SettingsCardDivider()
                        EditorialSwitchRow(
                            title = "Diff 自动换行",
                            subtitle = "改动审查与编辑卡片默认竖屏折行通读（可在工具栏临时切换横滑）",
                            checked = diffSoftWrap,
                            onCheckedChange = { enabled ->
                                prefs.setDiffSoftWrapEnabled(enabled)
                                AppDiagnosticsLog.record("INFO", "Settings", "diffSoftWrapEnabled=$enabled")
                            },
                        )
                    }
                }
            }
        }
    }

    editingAlertCategory?.let { category ->
        val selectedStyle = notifSettings.styleFor(category)
        AlertStylePickerDialog(
            category = category,
            selected = selectedStyle,
            onSelect = { style ->
                scope.launch { graph.notificationPreferences.setStyle(category, style) }
                AppDiagnosticsLog.record("INFO", "Settings", "alertStyle:${category.name}=${style.storageKey}")
                editingAlertCategory = null
            },
            onOpenSystemChannel = {
                runCatching { context.startActivity(NotificationChannels.channelSettingsIntent(context, selectedStyle)) }
            },
            onDismiss = { editingAlertCategory = null },
        )
    }
}

@Composable
private fun AlertStylePickerDialog(
    category: AlertCategory,
    selected: AlertStyle,
    onSelect: (AlertStyle) -> Unit,
    onOpenSystemChannel: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                text = "${category.labelZh} · 提醒样式",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = "纯本地事件流驱动，默认不震动；切换后立即生效。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                AlertStyle.entries.forEach { style ->
                    val isCurrent = style == selected
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (isCurrent) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                        border = BorderStroke(
                            1.dp,
                            if (isCurrent) MaterialTheme.colorScheme.tertiary.copy(alpha = 0.5f)
                            else MaterialTheme.colorScheme.outlineVariant,
                        ),
                        modifier = Modifier.fillMaxWidth().clickable { onSelect(style) },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = style.labelZh,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (isCurrent) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurface,
                            )
                            if (isCurrent) {
                                Text(
                                    text = "当前",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.tertiary,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onOpenSystemChannel) { Text("系统通道微调") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("关闭") }
        },
    )
}

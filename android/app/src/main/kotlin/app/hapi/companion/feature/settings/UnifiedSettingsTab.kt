package app.hapi.companion.feature.settings

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.os.LocaleListCompat
import app.hapi.companion.BuildConfig
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.feature.files.FilePreviewCache
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.update.AppUpdatePanel
import app.hapi.protocol.wire.SUPPORTED_PROTOCOL_VERSION
import kotlinx.coroutines.launch

/**
 * Unified 5-section Global Settings center (PRD #fr-3 §4.3 & DESIGN #arch-mobile-home §5.3):
 * 1. Host PC & Pairing Management
 * 2. Dynamic Island Preferences
 * 3. Appearance & Reading Typography
 * 4. Token Usage, Local File Cache & Hub Storage
 * 5. Updates & About (v0.5.0)
 */
@Composable
internal fun UnifiedSettingsTab(
    activeHubUrl: String,
    pairedHubs: List<String>,
    hostLabel: String,
    hostOnline: Boolean,
    deviceId: String?,
    onSwitchHub: (String) -> Unit,
    onPairAnotherHub: () -> Unit,
    onSignOut: () -> Unit,
    onOpenUsage: () -> Unit,
    onOpenStorage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val scope = rememberCoroutineScope()
    val prefs = remember(context) { HarnessPrefs(context) }

    val theme by graph.themePrefs.settings.collectAsState(initial = ThemeSettings())
    val language by graph.languagePrefs.language.collectAsState(initial = AppLanguage.SYSTEM)

    var islandEnabled by remember { mutableStateOf(prefs.islandEnabled()) }
    var islandAutoHide by remember { mutableStateOf(prefs.islandAutoHideInApp()) }
    var codeWrap by remember { mutableStateOf(prefs.codeWrapEnabled()) }
    var overlayGranted by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var cacheStats by remember { mutableStateOf(FilePreviewCache.stats(context)) }
    var cacheClearedHint by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        overlayGranted = Settings.canDrawOverlays(context)
        cacheStats = FilePreviewCache.stats(context)
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // 1. Host PC & Pairing Management
        EditorialSettingsGroup(eyebrow = "01 · 工作电脑与配对管理") {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(9.dp)
                        .clip(CircleShape)
                        .background(if (hostOnline) AnyHarnessColors.Sage else AnyHarnessColors.OfflineGray),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "$hostLabel · ${if (hostOnline) "在线" else "离线"}",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = activeHubUrl,
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!deviceId.isNullOrBlank()) {
                        Text(
                            text = "设备标识：${deviceId.take(16)}…",
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                }
            }

            if (pairedHubs.size > 1) {
                SettingsCardDivider()
                Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("切换已配对电脑", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    pairedHubs.forEach { hub ->
                        val active = hub == activeHubUrl
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = if (active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                            border = BorderStroke(
                                1.dp,
                                if (active) MaterialTheme.colorScheme.tertiary.copy(alpha = 0.45f)
                                else MaterialTheme.colorScheme.outlineVariant,
                            ),
                            modifier = Modifier.fillMaxWidth().clickable { if (!active) onSwitchHub(hub) },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = Uri.parse(hub).authority ?: hub,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontFamily = FontFamily.Monospace,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (active) {
                                    Text(
                                        "当前",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.tertiary,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            SettingsCardDivider()
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = onPairAnotherHub,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(vertical = 8.dp),
                ) {
                    Text("扫码 / 新增电脑")
                }
                TextButton(
                    onClick = onSignOut,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("移除当前连接", color = MaterialTheme.colorScheme.error)
                }
            }
        }

        // 2. Dynamic Island Preferences
        EditorialSettingsGroup(eyebrow = "02 · 灵动岛偏好") {
            EditorialSwitchRow(
                title = "启用灵动岛悬浮窗",
                subtitle = "允许通过灵动岛在桌面及其他应用上方随时查看进度与审批",
                checked = islandEnabled,
                onCheckedChange = {
                    islandEnabled = it
                    prefs.setIslandEnabled(it)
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

        // 3. Appearance & Typography
        EditorialSettingsGroup(eyebrow = "03 · 外观与排版") {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Claude Editorial 主题", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    val choices = listOf(
                        ThemeMode.LIGHT to "宣纸暖白",
                        ThemeMode.DARK to "炭墨暖黑",
                        ThemeMode.SYSTEM to "跟随系统",
                    )
                    choices.forEach { (mode, label) ->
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
            SettingsCardDivider()
            EditorialSwitchRow(
                title = "代码块自动折行",
                subtitle = "小屏阅读代码与命令输出时减少横向拖拽",
                checked = codeWrap,
                onCheckedChange = {
                    codeWrap = it
                    prefs.setCodeWrapEnabled(it)
                },
            )
            SettingsCardDivider()
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("界面语言", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    val langs = listOf(
                        AppLanguage.SIMPLIFIED_CHINESE to "简体中文",
                        AppLanguage.ENGLISH to "English",
                        AppLanguage.SYSTEM to "跟随系统",
                    )
                    langs.forEach { (choice, label) ->
                        val selected = language == choice
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                            border = BorderStroke(
                                1.dp,
                                if (selected) MaterialTheme.colorScheme.tertiary.copy(alpha = 0.45f)
                                else MaterialTheme.colorScheme.outlineVariant,
                            ),
                            modifier = Modifier.weight(1f).clickable {
                                scope.launch { graph.languagePrefs.setLanguage(choice) }
                                AppCompatDelegate.setApplicationLocales(
                                    LocaleListCompat.forLanguageTags(choice.localeTags),
                                )
                            },
                        ) {
                            Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                Text(
                                    text = label,
                                    color = if (selected) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurface,
                                    style = MaterialTheme.typography.labelLarge,
                                )
                            }
                        }
                    }
                }
            }
        }

        // 4. Token Usage, Local File Cache & Hub Storage
        EditorialSettingsGroup(eyebrow = "04 · 用量、缓存与存储") {
            EditorialActionRow(
                title = "Token 用量",
                subtitle = "按各代理（AGY / Codex / DSH）与模型统计 Token 消耗",
                onClick = onOpenUsage,
            )
            SettingsCardDivider()
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("本地文件预览缓存", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                    Text(
                        text = if (cacheClearedHint) "已清空本地缓存"
                        else "已缓存 ${cacheStats.fileCount} 个文件 · ${formatCacheBytes(cacheStats.totalBytes)}（秒开最近查看内容）",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
                Spacer(Modifier.width(8.dp))
                TextButton(
                    enabled = cacheStats.fileCount > 0,
                    onClick = {
                        FilePreviewCache.clear(context)
                        cacheStats = FilePreviewCache.stats(context)
                        cacheClearedHint = true
                    },
                ) {
                    Text("清理缓存")
                }
            }
            SettingsCardDivider()
            EditorialActionRow(
                title = "Hub 存储空间",
                subtitle = "查看电脑端 Hub 数据库与附件磁盘占用",
                onClick = onOpenStorage,
            )
        }

        // 5. About & Companion App Update
        EditorialSettingsGroup(eyebrow = "05 · 关于与版本更新") {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text("AnyHarness 手机端", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                    Text(
                        text = "协议版本 v$SUPPORTED_PROTOCOL_VERSION · Claude Editorial",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Text(
                        text = "v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.tertiary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                    )
                }
            }
            if (activeHubUrl.isNotBlank()) {
                SettingsCardDivider()
                Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    AppUpdatePanel(activeHubUrl)
                }
            }
        }

        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun EditorialSettingsGroup(
    eyebrow: String,
    content: @Composable () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = eyebrow,
            style = MaterialTheme.typography.labelSmall,
            letterSpacing = 1.1.sp,
            color = MaterialTheme.colorScheme.tertiary,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(start = 4.dp),
        )
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column { content() }
        }
    }
}

@Composable
private fun SettingsCardDivider() {
    HorizontalDivider(
        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
        modifier = Modifier.padding(horizontal = 16.dp),
    )
}

@Composable
private fun EditorialSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(
                subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
        Spacer(Modifier.width(12.dp))
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                checkedTrackColor = MaterialTheme.colorScheme.secondary,
            ),
        )
    }
}

@Composable
private fun EditorialActionRow(
    title: String,
    subtitle: String,
    trailingText: String? = null,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(
                subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
        if (trailingText != null) {
            Text(
                trailingText,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.tertiary,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.padding(end = 4.dp),
            )
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

private fun formatCacheBytes(bytes: Long): String = when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> "${bytes / 1024L} KB"
    else -> String.format("%.1f MB", bytes / (1024.0 * 1024.0))
}

package app.hapi.companion.feature.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.DisposableEffect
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.hapi.companion.BuildConfig
import app.hapi.companion.di.HubGraph
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.feature.files.FilePreviewCache
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchService
import app.hapi.companion.feature.update.AppUpdatePanel
import app.hapi.data.net.EndpointChannel
import app.hapi.data.net.EndpointProbeResult
import app.hapi.data.net.EndpointRouter
import app.hapi.protocol.wire.MachineHealth
import app.hapi.protocol.wire.SUPPORTED_PROTOCOL_VERSION
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/**
 * Unified 5-section Global Settings center (PRD #sec-1-settings-taxonomy & FR-2.4):
 * 1. Host PC, Dual-Channel Network & Diagnostics
 * 2. Dynamic Island & Keep-Alive Preferences
 * 3. Appearance (incl. Pure OLED) & Reading Typography
 * 4. Token Usage, Local File Cache & Hub Storage
 * 5. Redacted Diagnostic Export, Updates & About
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
    hubGraph: HubGraph? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val prefs = remember(context) { HarnessPrefs(context) }

    val theme by graph.themePrefs.settings.collectAsState(initial = ThemeSettings())
    val language by graph.languagePrefs.language.collectAsState(initial = AppLanguage.SYSTEM)
    val endpointRouter = hubGraph?.session?.endpointRouter
    val routeState = endpointRouter?.state?.collectAsState()?.value
    val machines = hubGraph?.machineStore?.machines?.collectAsState()?.value.orEmpty()
    val primaryMachine = remember(machines) { machines.firstOrNull { it.active } ?: machines.firstOrNull() }

    val islandEnabled by HarnessPrefsRuntime.islandEnabled.collectAsState()
    var islandAutoHide by remember { mutableStateOf(prefs.islandAutoHideInApp()) }
    val codeWrap by HarnessPrefsRuntime.codeWrapEnabled.collectAsState()
    val diffSoftWrap by HarnessPrefsRuntime.diffSoftWrapEnabled.collectAsState()
    var overlayGranted by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var cacheSummary by remember { mutableStateOf(AppCacheInventory.Summary(emptyList())) }
    var cacheClearedHint by remember { mutableStateOf(false) }
    var diagCopiedHint by remember { mutableStateOf(false) }
    var showNetworkDiagnostics by remember { mutableStateOf(false) }

    // Refresh overlay permission immediately when user returns from system settings (FR-2.4).
    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                overlayGranted = Settings.canDrawOverlays(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(Unit) {
        HarnessPrefsRuntime.syncFrom(context)
        overlayGranted = Settings.canDrawOverlays(context)
        cacheSummary = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            AppCacheInventory.scan(context)
        }
    }

    val channelLabel = when (routeState?.channel) {
        EndpointChannel.LAN -> "局域网直连"
        EndpointChannel.PUBLIC -> "公网中继"
        null -> if (activeHubUrl.startsWith("http://")) "局域网直连" else "公网中继"
    }
    val rttBadge = routeState?.rttMs?.let { rtt ->
        "${rtt}ms · ${rttQualityLabel(rtt)}"
    }
    val healthSummary = remember(primaryMachine?.health) {
        formatMachineHealth(primaryMachine?.health)
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // 1. Host PC, Dual-Channel Network & Diagnostics
        EditorialSettingsGroup(eyebrow = "01 · 工作电脑与网络诊断") {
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
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "$hostLabel · ${if (hostOnline) "在线" else "离线"}",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = MaterialTheme.colorScheme.primaryContainer,
                        ) {
                            Text(
                                text = channelLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.tertiary,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                    Text(
                        text = routeState?.activeUrl ?: activeHubUrl,
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val telemetryParts = buildList {
                        rttBadge?.let { add("延迟 $it") }
                        healthSummary?.let { add(it) }
                    }
                    if (telemetryParts.isNotEmpty()) {
                        Text(
                            text = telemetryParts.joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (!deviceId.isNullOrBlank()) {
                        Text(
                            text = "设备标识：${deviceId.take(16)}…",
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            if (endpointRouter != null) {
                SettingsCardDivider()
                EditorialActionRow(
                    title = "双通道测速与切换",
                    subtitle = if (endpointRouter.lanUrl != null) {
                        "实时检测局域网与公网隧道 RTT，可一键重新竞速"
                    } else {
                        "检测当前连接通道延迟与可达性"
                    },
                    trailingText = rttBadge ?: "测速",
                    onClick = { showNetworkDiagnostics = true },
                )
            }

            if (pairedHubs.size > 1) {
                SettingsCardDivider()
                Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("切换已配对电脑", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    pairedHubs.forEach { hub ->
                        val active = hub == activeHubUrl
                        val displayTitle = if (active) hostLabel else formatHubAuthority(hub)
                        val authority = formatHubAuthority(hub)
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
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(7.dp)
                                        .clip(CircleShape)
                                        .background(
                                            when {
                                                active && hostOnline -> AnyHarnessColors.Sage
                                                active -> AnyHarnessColors.OfflineGray
                                                else -> MaterialTheme.colorScheme.outline
                                            },
                                        ),
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = displayTitle,
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (displayTitle != authority) {
                                        Text(
                                            text = authority,
                                            style = MaterialTheme.typography.labelSmall,
                                            fontFamily = FontFamily.Monospace,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                if (active) {
                                    Text(
                                        if (hostOnline) "当前 · 在线" else "当前",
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
                subtitle = "关闭后将立即撤下悬浮窗并隐藏顶栏与会话内快捷入口",
                checked = islandEnabled,
                onCheckedChange = { enabled ->
                    prefs.setIslandEnabled(enabled)
                    if (!enabled) {
                        TaskWatchService.stop(context)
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

        // 3. Appearance & Typography
        EditorialSettingsGroup(eyebrow = "03 · 外观与排版") {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
                    Text("本地缓存治理（6 类目录）", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                    val breakdown = cacheSummary.categories
                        .filter { it.totalBytes > 0L }
                        .joinToString(" · ") { "${it.label} ${formatCacheBytes(it.totalBytes)}" }
                    Text(
                        text = if (cacheClearedHint) "已清空全部 6 类本地缓存"
                        else if (cacheSummary.totalFiles == 0) "当前暂无本地缓存（0 B）"
                        else "共 ${cacheSummary.totalFiles} 个文件 · ${formatCacheBytes(cacheSummary.totalBytes)}" +
                            if (breakdown.isNotEmpty()) "\n$breakdown" else "",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
                Spacer(Modifier.width(8.dp))
                TextButton(
                    enabled = cacheSummary.totalFiles > 0,
                    onClick = {
                        scope.launch {
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                AppCacheInventory.clearAll(context)
                            }
                            cacheSummary = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                AppCacheInventory.scan(context)
                            }
                            cacheClearedHint = true
                        }
                    },
                ) {
                    Text("一键清理")
                }
            }
            SettingsCardDivider()
            EditorialActionRow(
                title = "Hub 存储空间",
                subtitle = "查看电脑端 Hub 数据库与附件磁盘占用",
                onClick = onOpenStorage,
            )
        }

        // 5. Diagnostics, About & Companion App Update
        EditorialSettingsGroup(eyebrow = "05 · 诊断与关于") {
            EditorialActionRow(
                title = "复制脱敏诊断包",
                subtitle = "导出网络通道、最近运行日志与崩溃堆栈（自动脱敏所有 Token 与密钥）",
                trailingText = if (diagCopiedHint) "已复制" else "一键导出",
                onClick = {
                    val bundle = AppDiagnosticsLog.exportRedactedBundle(
                        context = context,
                        extraSummary = mapOf(
                            "protocolVersion" to "v$SUPPORTED_PROTOCOL_VERSION",
                            "hostLabel" to hostLabel,
                            "hostOnline" to hostOnline.toString(),
                            "channel" to channelLabel,
                            "rttMs" to (routeState?.rttMs?.toString() ?: "n/a"),
                            "activeUrl" to (routeState?.activeUrl ?: activeHubUrl),
                            "health" to (healthSummary ?: "n/a"),
                        ),
                    )
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    clipboard?.setPrimaryClip(ClipData.newPlainText("AnyHarness Diagnostics", bundle))
                    diagCopiedHint = true
                },
            )
            SettingsCardDivider()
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

    if (showNetworkDiagnostics && endpointRouter != null) {
        NetworkDiagnosticsDialog(
            router = endpointRouter,
            onDismiss = { showNetworkDiagnostics = false },
        )
    }
}

@Composable
private fun NetworkDiagnosticsDialog(
    router: EndpointRouter,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val currentRoute by router.state.collectAsState()
    var probing by remember { mutableStateOf(true) }
    var lanResult by remember { mutableStateOf<EndpointProbeResult?>(null) }
    var publicResult by remember { mutableStateOf<EndpointProbeResult?>(null) }
    var switchNote by remember { mutableStateOf<String?>(null) }

    fun runProbe() {
        probing = true
        switchNote = null
        scope.launch {
            val (lan, pub) = router.probeBoth()
            lanResult = lan
            publicResult = pub
            probing = false
            AppDiagnosticsLog.record(
                "INFO",
                "NetDiag",
                "probe lan=${lan?.ok}/${lan?.rttMs}ms pub=${pub.ok}/${pub.rttMs}ms active=${currentRoute.channel}",
            )
        }
    }

    LaunchedEffect(router) { runProbe() }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("双通道网络诊断", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "当前通道：${if (currentRoute.channel == EndpointChannel.LAN) "局域网直连" else "公网中继"}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.tertiary,
                    fontWeight = FontWeight.SemiBold,
                )
                if (probing) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.padding(vertical = 8.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text("正在并行探测局域网与公网延迟…", style = MaterialTheme.typography.bodySmall)
                    }
                } else {
                    if (router.lanUrl != null) {
                        ProbeResultRow(
                            label = "局域网直连",
                            endpoint = router.lanUrl.orEmpty(),
                            result = lanResult,
                        )
                    } else {
                        Text(
                            text = "局域网直连：未配置局域网地址",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    ProbeResultRow(
                        label = "主连接 / 公网中继",
                        endpoint = router.primaryUrl,
                        result = publicResult,
                    )
                }
                switchNote?.let { note ->
                    Text(
                        text = note,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !probing,
                onClick = {
                    scope.launch {
                        probing = true
                        val next = router.selectBestEndpoint(isWifi = router.lanUrl != null)
                        val (lan, pub) = router.probeBoth()
                        lanResult = lan
                        publicResult = pub
                        probing = false
                        switchNote = "已切换至 ${if (next.channel == EndpointChannel.LAN) "局域网直连" else "公网中继"}"
                    }
                },
            ) {
                Text("重新竞速切换")
            }
        },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(enabled = !probing, onClick = { runProbe() }) { Text("重新测速") }
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
        },
    )
}

@Composable
private fun ProbeResultRow(
    label: String,
    endpoint: String,
    result: EndpointProbeResult?,
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                Text(label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                Text(
                    text = endpoint,
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val rtt = result?.rttMs
            val statusText = when {
                result == null -> "—"
                result.ok && rtt != null -> "${rtt}ms · ${rttQualityLabel(rtt)}"
                result.ok -> "可达"
                else -> "不可达"
            }
            Text(
                text = statusText,
                style = MaterialTheme.typography.labelSmall,
                color = if (result?.ok == true) AnyHarnessColors.Sage else MaterialTheme.colorScheme.error,
                fontWeight = FontWeight.SemiBold,
            )
        }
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

private fun rttQualityLabel(rttMs: Long): String = when {
    rttMs <= 80L -> "极佳"
    rttMs <= 200L -> "良好"
    rttMs <= 450L -> "一般"
    else -> "偏慢"
}

private fun formatHubAuthority(hubUrl: String): String =
    runCatching { Uri.parse(hubUrl).authority }.getOrNull()?.takeIf { it.isNotBlank() } ?: hubUrl

private fun formatMachineHealth(health: MachineHealth?): String? {
    if (health == null) return null
    val parts = buildList {
        health.cpuPercent?.let { add("CPU ${it.roundToInt()}%") }
        health.memoryPercent?.let { add("内存 ${it.roundToInt()}%") }
        health.uptimeSeconds?.let { sec ->
            val hours = (sec / 3600.0).toInt()
            if (hours >= 24) add("已运行 ${hours / 24}天${hours % 24}时")
            else if (hours >= 1) add("已运行 ${hours}小时")
            else add("已运行 ${(sec / 60.0).toInt().coerceAtLeast(1)}分")
        }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

private fun formatCacheBytes(bytes: Long): String = when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> "${bytes / 1024L} KB"
    else -> String.format("%.1f MB", bytes / (1024.0 * 1024.0))
}

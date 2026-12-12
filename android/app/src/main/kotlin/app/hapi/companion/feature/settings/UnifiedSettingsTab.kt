package app.hapi.companion.feature.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.hapi.companion.BuildConfig
import app.hapi.companion.di.HubGraph
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.update.AppUpdatePanel
import app.hapi.data.net.EndpointChannel
import app.hapi.protocol.wire.MachineHealth
import app.hapi.protocol.wire.SUPPORTED_PROTOCOL_VERSION
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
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

    val theme by graph.themePrefs.settings.collectAsState(initial = ThemeSettings())
    val notifSettings by graph.notificationSettings.collectAsState()
    val endpointRouter = hubGraph?.session?.endpointRouter
    val routeState = endpointRouter?.state?.collectAsState()?.value
    val machines = hubGraph?.machineStore?.machines?.collectAsState()?.value.orEmpty()
    val primaryMachine = remember(machines) { machines.firstOrNull { it.active } ?: machines.firstOrNull() }
    val globalSseState = hubGraph?.sseEngine?.connectionState(app.hapi.data.sse.SseSubscriptionKey.Global)?.collectAsState()?.value
    val ssePhase = globalSseState?.phase
    val isReconnecting = ssePhase == app.hapi.data.sse.ConnectionState.Phase.Connecting ||
        ssePhase == app.hapi.data.sse.ConnectionState.Phase.Backoff
    val isTrulyOnline = hostOnline && ssePhase == app.hapi.data.sse.ConnectionState.Phase.Connected
    val statusDotColor = when {
        isTrulyOnline -> AnyHarnessColors.Sage
        isReconnecting -> AnyHarnessColors.Amber
        else -> AnyHarnessColors.OfflineGray
    }
    val statusLabel = when {
        isTrulyOnline -> "在线"
        isReconnecting -> "重连中"
        else -> "离线"
    }

    val islandEnabled by HarnessPrefsRuntime.islandEnabled.collectAsState()
    val codeWrap by HarnessPrefsRuntime.codeWrapEnabled.collectAsState()
    var overlayGranted by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var notificationsGranted by remember { mutableStateOf(NotificationManagerCompat.from(context).areNotificationsEnabled()) }
    var batteryIgnored by remember {
        mutableStateOf(
            runCatching {
                context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
            }.getOrDefault(false),
        )
    }
    var activeDetailSheet by remember { mutableStateOf<SettingsDetailSheet?>(null) }
    var cacheSummary by remember { mutableStateOf(AppCacheInventory.Summary(emptyList())) }
    var cacheClearedHint by remember { mutableStateOf(false) }
    var diagCopiedHint by remember { mutableStateOf(false) }
    var showNetworkDiagnostics by remember { mutableStateOf(false) }
    var hubDiagnosticsSummary by remember(activeHubUrl) { mutableStateOf<String?>(null) }

    fun refreshSystemPermissions() {
        overlayGranted = Settings.canDrawOverlays(context)
        notificationsGranted = NotificationManagerCompat.from(context).areNotificationsEnabled()
        batteryIgnored = runCatching {
            context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
        }.getOrDefault(false)
    }

    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                refreshSystemPermissions()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(activeHubUrl, hubGraph) {
        HarnessPrefsRuntime.syncFrom(context)
        refreshSystemPermissions()
        cacheSummary = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            AppCacheInventory.scan(context)
        }
        hubDiagnosticsSummary = hubGraph?.let { graphRef ->
            runCatching {
                val diag = graphRef.session.api.getDiagnostics()
                val hostModeRaw = diag["hostMode"]?.toString()?.trim('"') ?: "standalone"
                val hostMode = when (hostModeRaw) {
                    "unified-host" -> "单进程宿主"
                    "standalone-hub" -> "独立服务"
                    else -> "单进程宿主"
                }
                val storageMode = when (diag["storageMode"]?.toString()?.trim('"')) {
                    "native-first", null, "" -> "原生直读"
                    else -> "本地存储"
                }
                val liveBuf = diag["liveStreamBuffer"] as? kotlinx.serialization.json.JsonObject
                val activeStreams = liveBuf?.get("activeSessions")?.toString() ?: "0"
                "宿主模式：$hostMode · 存储：$storageMode · 活跃缓冲：$activeStreams"
            }.getOrNull()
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
        EditorialSettingsGroup(eyebrow = "电脑与网络") {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(9.dp)
                        .clip(CircleShape)
                        .background(statusDotColor),
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "$hostLabel · $statusLabel",
                            modifier = Modifier.weight(1f, fill = false),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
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
                                        when {
                                            isTrulyOnline -> "当前 · 在线"
                                            isReconnecting -> "当前 · 重连中"
                                            else -> "当前 · 离线"
                                        },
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
                    Text("扫码添加电脑")
                }
                TextButton(
                    onClick = onSignOut,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("移除当前连接", color = MaterialTheme.colorScheme.error)
                }
            }
        }

        EditorialSettingsGroup(eyebrow = "使用偏好") {
            val themeLabel = when (theme.mode) {
                ThemeMode.LIGHT -> "宣纸暖白"
                ThemeMode.DARK -> "炭墨暖黑"
                ThemeMode.OLED -> "纯黑 OLED"
                ThemeMode.SYSTEM -> "跟随系统"
            }
            val keepAliveMissingPerms = (!batteryIgnored || !notificationsGranted)
            val keepAliveSummary = buildString {
                append(notifSettings.keepAliveMode.labelZh)
                append(" · 悬浮窗")
                append(if (islandEnabled) "开" else "关")
                if (keepAliveMissingPerms) append(" · 建议补全后台权限")
            }
            EditorialActionRow(
                title = "灵动岛与后台保活",
                subtitle = keepAliveSummary,
                trailingText = if (keepAliveMissingPerms) "待完善" else "设置",
                onClick = { activeDetailSheet = SettingsDetailSheet.KEEP_ALIVE },
            )
            SettingsCardDivider()
            val approvalStyleLabel = notifSettings.styleFor(AlertCategory.APPROVAL).labelZh
            EditorialActionRow(
                title = "提醒与通知",
                subtitle = "审批：$approvalStyleLabel · 快捷审批${if (notifSettings.quickApprovalActionsEnabled) "开" else "关"}",
                trailingText = "设置",
                onClick = { activeDetailSheet = SettingsDetailSheet.NOTIFICATIONS },
            )
            SettingsCardDivider()
            EditorialActionRow(
                title = "外观与排版",
                subtitle = "$themeLabel · 代码${if (codeWrap) "折行" else "横滑"}",
                trailingText = "设置",
                onClick = { activeDetailSheet = SettingsDetailSheet.APPEARANCE },
            )
        }

        EditorialSettingsGroup(eyebrow = "用量与存储") {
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
                    Text("本地缓存", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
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
                                AppCacheInventory.clearAll(
                                    context = context,
                                    onEvictImageCache = { hubGraph?.session?.evictImageCache() },
                                )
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

        EditorialSettingsGroup(eyebrow = "诊断与关于") {
            hubDiagnosticsSummary?.let { summary ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text("电脑宿主实时运行状态", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        Text(
                            text = summary,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                }
                SettingsCardDivider()
            }
            EditorialActionRow(
                title = "复制脱敏诊断包",
                subtitle = "导出网络通道、宿主诊断、最近运行日志与崩溃堆栈（自动脱敏所有 Token 与密钥）",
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
                            "hubDiagnostics" to (hubDiagnosticsSummary ?: "n/a"),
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
                    AppUpdatePanel(
                        hubUrl = activeHubUrl,
                        activeEndpointUrl = routeState?.activeUrl,
                    )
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

    SettingsPreferencesSheet(
        activeDetailSheet = activeDetailSheet,
        onDismiss = { activeDetailSheet = null },
        theme = theme,
        notifSettings = notifSettings,
        islandEnabled = islandEnabled,
        codeWrap = codeWrap,
        overlayGranted = overlayGranted,
        notificationsGranted = notificationsGranted,
        batteryIgnored = batteryIgnored,
    )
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

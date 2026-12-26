package app.hapi.companion.feature.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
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
import app.hapi.data.auth.HubUrls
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
    val routeState = hubGraph?.session?.endpointRouter?.state?.collectAsState()?.value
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
                Text(
                    text = hostLabel,
                    modifier = Modifier.weight(1f),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = statusLabel,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (pairedHubs.size > 1) {
                SettingsCardDivider()
                ComputerSwitcher(activeHubUrl, pairedHubs, hostLabel, onSwitchHub)
            }
            SettingsCardDivider()
            ConnectionDiagnosticsEntry(hubGraph, activeHubUrl, hostLabel, hostOnline, deviceId)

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
                title = "模型用量",
                subtitle = "查看各个助手和模型的使用情况",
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
                        text = if (cacheClearedHint && cacheSummary.totalFiles == 0) "本地缓存已清空"
                        else if (cacheSummary.totalFiles == 0) "暂无本地缓存"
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
                title = "电脑存储空间",
                subtitle = "查看占用情况，清理旧版缓存",
                onClick = onOpenStorage,
            )
        }

        if (activeHubUrl.isNotBlank()) {
            EditorialSettingsGroup(eyebrow = "应用") {
                MobileUpdateEntry(hubUrl = activeHubUrl, activeEndpointUrl = routeState?.activeUrl)
            }
        }

        Spacer(Modifier.height(24.dp))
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

@Composable
internal fun ComputerSwitcher(
    activeHubUrl: String,
    pairedHubs: List<String>,
    hostLabel: String,
    onSwitchHub: (String) -> Unit,
) {
    SettingsDisclosure(
        title = "切换电脑",
        subtitle = "已配对 ${pairedHubs.size} 台电脑",
        resetKey = activeHubUrl,
    ) {
        pairedHubs.forEach { hub ->
            val current = hub == activeHubUrl
            val action = if (current) Modifier else Modifier.clickable(onClickLabel = "切换到这台电脑") { onSwitchHub(hub) }
            Row(
                modifier = Modifier.fillMaxWidth().then(action).padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(Modifier.weight(1f)) {
                    if (current) Text(hostLabel, style = MaterialTheme.typography.bodyMedium)
                    Text(
                        connectionAddress(hub),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text(
                    if (current) "当前" else "切换",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (current) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}

@Composable
internal fun ConnectionDiagnosticsEntry(
    hubGraph: HubGraph?,
    activeHubUrl: String,
    hostLabel: String,
    hostOnline: Boolean,
    deviceId: String?,
) {
    val router = hubGraph?.session?.endpointRouter
    SettingsDisclosure(
        title = "连接详情与诊断",
        subtitle = if (router != null) "查看地址、测试连接或复制诊断信息" else "查看连接信息或复制诊断信息",
        resetKey = hubGraph ?: activeHubUrl,
    ) {
        val context = LocalContext.current
        val route = router?.state?.collectAsState()?.value
        val address = connectionAddress(route?.activeUrl ?: activeHubUrl)
        val channel = when (route?.channel) {
            EndpointChannel.LAN -> "局域网直连"
            EndpointChannel.PUBLIC -> "公网中继"
            null -> null
        }
        val machines = hubGraph?.machineStore?.machines?.collectAsState()?.value.orEmpty()
        val primary = machines.firstOrNull { it.active } ?: machines.firstOrNull()
        val health = remember(primary?.health) { formatMachineHealth(primary?.health) }
        var showNetworkDiagnostics by remember { mutableStateOf(false) }
        var copied by remember { mutableStateOf(false) }
        var summary by remember { mutableStateOf<String?>(null) }
        LaunchedEffect(hubGraph) {
            summary = hubGraph?.let { graph ->
                runCatching {
                    val diag = graph.session.api.getDiagnostics()
                    val buffer = diag["liveStreamBuffer"] as? kotlinx.serialization.json.JsonObject
                    buildList {
                        when (diag["hostMode"]?.toString()?.trim('"')) {
                            "unified-host" -> add("单进程宿主")
                            "standalone-hub" -> add("独立服务")
                        }
                        if (diag["storageMode"]?.toString()?.trim('"') == "native-first") add("原生直读")
                        buffer?.get("activeSessions")?.toString()?.toLongOrNull()?.takeIf { it >= 0 }?.let {
                            add("活跃缓冲 $it")
                        }
                    }.joinToString(" · ").ifBlank { null }
                }.getOrNull()
            }
        }

        Column(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val lines = buildList {
                add(address)
                channel?.let { add(it) }
                route?.rttMs?.let { add("延迟 ${it} ms · ${rttQualityLabel(it)}") }
                health?.let { add(it) }
                summary?.let { add(it) }
                if (!deviceId.isNullOrBlank()) {
                    val shortened = if (deviceId.length > 16) deviceId.take(16) + "…" else deviceId
                    add("设备标识 $shortened")
                }
                add("手机端 v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) · 协议 v$SUPPORTED_PROTOCOL_VERSION")
            }
            lines.forEach { line ->
                Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (router != null) {
            EditorialActionRow(
                title = "网络测速与切换",
                subtitle = if (router.lanUrl == null) "检查当前连接是否可用" else "对比局域网和公网的连接延迟",
                onClick = { showNetworkDiagnostics = true },
            )
            if (showNetworkDiagnostics) {
                NetworkDiagnosticsDialog(router = router, onDismiss = { showNetworkDiagnostics = false })
            }
        }
        EditorialActionRow(
            title = "复制脱敏诊断包",
            subtitle = "包含电脑地址和近期日志，分享前请检查内容",
            trailingText = if (copied) "已复制" else null,
            onClick = {
                val bundle = AppDiagnosticsLog.exportRedactedBundle(
                    context = context,
                    extraSummary = mapOf(
                        "protocolVersion" to "v$SUPPORTED_PROTOCOL_VERSION",
                        "hostLabel" to hostLabel,
                        "hostOnline" to hostOnline.toString(),
                        "channel" to (channel ?: "n/a"),
                        "rttMs" to (route?.rttMs?.toString() ?: "n/a"),
                        "activeUrl" to address,
                        "health" to (health ?: "n/a"),
                        "hubDiagnostics" to (summary ?: "n/a"),
                    ),
                )
                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                clipboard?.let {
                    it.setPrimaryClip(ClipData.newPlainText("AnyHarness Diagnostics", bundle))
                    copied = true
                }
            },
        )
    }
}

internal fun connectionAddress(hubUrl: String): String =
    HubUrls.normalizeAllowedHubUrl(hubUrl) ?: "地址暂不可用"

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

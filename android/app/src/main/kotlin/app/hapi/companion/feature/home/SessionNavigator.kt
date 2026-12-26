package app.hapi.companion.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.data.sse.ConnectionState
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.store.LastSeenState
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.SessionSummary
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

internal enum class NavigatorMode(val title: String, val shortTitle: String = title) {
    WINDOWS("窗口"),
    ACTIVITY("最近动态", "最近"),
    UNREAD("未读"),
    HISTORY("本机记录", "本机"),
    COMPUTER("电脑记录", "电脑");

    companion object {
        val activityTabs = listOf(ACTIVITY, UNREAD, HISTORY, COMPUTER)
        val windowTabs = listOf(WINDOWS, ACTIVITY, UNREAD)
    }
}

private fun SessionSummary.directoryIdentity(): String? {
    val machine = metadata?.machineId?.takeIf(String::isNotBlank) ?: return null
    val path = metadata?.path?.takeIf(String::isNotBlank) ?: return null
    return directoryKey(machine, path)
}

private fun section(row: SessionSummary) = when {
    WindowPhase.PENDING.matches(row) -> "待处理"
    WindowPhase.RUNNING.matches(row) -> "运行中"
    else -> "历史窗口"
}

internal fun navigatorRows(
    sessions: List<SessionSummary>,
    seen: LastSeenState,
    mode: NavigatorMode,
    query: String = "",
    directory: SessionSummary? = null,
    configurationMatches: Set<String> = emptySet(),
): List<SessionSummary> {
    val target = directory?.directoryIdentity()
    if (directory != null && target == null) return emptyList()
    val search = query.trim()
    val rows = sessions.filter { row ->
        isSubstantiveSession(row) && (target == null || row.directoryIdentity() == target) &&
            (mode != NavigatorMode.UNREAD || LastSeenStore.isUnread(row, seen)) &&
            (search.isBlank() || row.id in configurationMatches || matchesSessionTitle(row, search) ||
                row.metadata?.path?.contains(search, true) == true || matchesAgentName(row.metadata?.flavor, search))
    }
    if (mode != NavigatorMode.WINDOWS) return rows.sortedByDescending { it.updatedAt }
    return rows.sortedWith(
        compareBy<SessionSummary> { when {
            WindowPhase.PENDING.matches(it) -> 0
            WindowPhase.RUNNING.matches(it) -> 1
            else -> 2
        } }.thenByDescending { it.pinned == true || it.globalPinned == true }.thenByDescending { it.updatedAt },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WindowSwitcher(
    hub: HubGraph,
    currentId: String,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
    onFiles: () -> Unit,
    onChanges: () -> Unit,
    onResults: () -> Unit,
    onNew: (SessionSummary) -> Unit,
) {
    val namespace by hub.namespace.collectAsState()
    var query by remember(hub, namespace, currentId) { mutableStateOf("") }
    var showConfigurations by remember(hub, namespace, currentId) { mutableStateOf(false) }
    val sessions by hub.sessionStore.sessions.collectAsState()
    val current = sessions.firstOrNull { it.id == currentId }
    HapiModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.88f).imePadding().navigationBarsPadding()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                val compact = LocalConfiguration.current.screenWidthDp / LocalDensity.current.fontScale < 350
                Text(
                    "切换窗口", Modifier.weight(1f), fontWeight = FontWeight.SemiBold,
                    style = if (compact) MaterialTheme.typography.titleSmall else MaterialTheme.typography.titleLarge,
                )
                FilterChip(
                    selected = showConfigurations, onClick = { showConfigurations = !showConfigurations },
                    label = { Text("会话设置") }, colors = hapiFilterChipColors(),
                )
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
                TextButton(onClick = onFiles) { Text("文件") }
                TextButton(onClick = onChanges) { Text("改动") }
                TextButton(onClick = onResults) { Text("任务结果") }
                if (current != null && current.directoryIdentity() != null) {
                    TextButton(onClick = { onNew(current) }) { Text("同目录新建") }
                }
            }
            OutlinedTextField(
                value = query, onValueChange = { query = it }, singleLine = true,
                placeholder = { Text("搜索标题、目录、Agent 或会话设置") },
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            )
            SessionNavigator(hub, query, currentId, onSelect, showConfigurations = showConfigurations)
        }
    }
}

@Composable
internal fun SessionNavigator(
    hub: HubGraph,
    query: String,
    currentId: String?,
    onSelect: (String) -> Unit,
    visible: Boolean = true,
    showConfigurations: Boolean = false,
) {
    val tabs = if (currentId == null) NavigatorMode.activityTabs else NavigatorMode.windowTabs
    var selection by rememberSaveable(hub.hubUrl, currentId) { mutableStateOf(tabs.first()) }
    val mode = selection.takeIf { it in tabs } ?: tabs.first()
    Column(Modifier.fillMaxSize()) {
        if (currentId == null) ActivityTabs(mode) { selection = it }
        when (mode) {
            NavigatorMode.HISTORY -> ActivityHistoryPane(hub, query, onSelect)
            NavigatorMode.COMPUTER -> ComputerActivityPane(hub, query, visible, onSelect)
            else -> NavigatorWindowList(hub, query, currentId, onSelect, mode, showConfigurations) { selection = it }
        }
    }
}

@Composable
internal fun ActivityTabs(mode: NavigatorMode, onSelect: (NavigatorMode) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val compact = LocalConfiguration.current.screenWidthDp < 360 || LocalDensity.current.fontScale >= 1.2f
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).selectableGroup()) {
        NavigatorMode.activityTabs.forEach { tab ->
            val active = mode == tab
            Box(
                Modifier.weight(1f).clip(RoundedCornerShape(10.dp))
                    .background(if (active) colors.surfaceContainerHighest else colors.background)
                    .selectable(active, role = Role.Tab) { onSelect(tab) }
                    .heightIn(min = 48.dp).padding(vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    if (compact) tab.shortTitle else tab.title,
                    modifier = if (compact) Modifier.clearAndSetSemantics { contentDescription = tab.title } else Modifier,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                    color = if (active) colors.onSurface else colors.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun NavigatorWindowList(
    hub: HubGraph,
    query: String,
    currentId: String?,
    onSelect: (String) -> Unit,
    mode: NavigatorMode,
    showConfigurations: Boolean,
    onModeChange: (NavigatorMode) -> Unit,
) {
    val sessions by hub.sessionStore.sessions.collectAsState()
    val seen by hub.lastSeenStore.state.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val connection by hub.sseEngine.connectionState(SseSubscriptionKey.Global).collectAsState()
    val current = sessions.firstOrNull { it.id == currentId }
    var sameDirectory by rememberSaveable(hub.hubUrl, currentId) { mutableStateOf(false) }
    val limit = sameDirectory && current?.directoryIdentity() != null
    val inspect = currentId != null && (showConfigurations || query.isNotBlank())
    val configurations = if (inspect) {
        val index = remember(hub, currentId) { SessionConfigurationIndex() }
        remember(index, sessions) { index.update(sessions.filter(::isSubstantiveSession)) }
    } else emptyMap()
    val configurationMatches = remember(configurations, query) {
        if (configurations.isEmpty() || query.isBlank()) emptySet() else {
            val search = SessionConfigurationSearch(query)
            configurations.filterValues(search::matches).keys
        }
    }
    val rows = remember(sessions, seen, query, mode, limit, current, configurationMatches) {
        navigatorRows(sessions, seen, mode, query, current.takeIf { limit }, configurationMatches)
    }
    val unread = remember(rows, seen) { rows.filter { LastSeenStore.isUnread(it, seen) } }
    val scope = rememberCoroutineScope()
    var marking by remember(hub) { mutableStateOf(false) }
    var failed by remember(hub) { mutableStateOf(false) }
    fun mark(targets: List<SessionSummary>, asUnread: Boolean = false) {
        if (marking) return
        marking = true
        failed = false
        scope.launch {
            try {
                if (asUnread) {
                    failed = !hub.lastSeenStore.markUnread(targets.single())
                } else {
                    hub.lastSeenStore.markSeen(targets, seen)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                failed = true
            } finally {
                marking = false
            }
        }
    }
    val list = rememberLazyListState()
    LaunchedEffect(mode, limit, query) { list.scrollToItem(0) }
    Column(Modifier.fillMaxSize()) {
        if (currentId != null) Row(
            Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            NavigatorMode.windowTabs.forEach { choice ->
                FilterChip(
                    selected = choice == mode, onClick = { onModeChange(choice) },
                    label = { Text(choice.title) }, colors = hapiFilterChipColors(),
                )
            }
            if (current?.directoryIdentity() != null) {
                FilterChip(
                    selected = limit, onClick = { sameDirectory = !limit },
                    label = { Text("同目录") }, colors = hapiFilterChipColors(),
                )
            }
        }
        if (mode != NavigatorMode.WINDOWS) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (failed) "标记失败，请重试" else if (mode == NavigatorMode.UNREAD) "未读窗口 · ${rows.size}" else "每个窗口仅显示最近更新",
                    modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                    color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (unread.isNotEmpty()) TextButton(enabled = !marking, onClick = { mark(unread) }) {
                    Text("这 ${unread.size} 项标已读")
                }
            }
        }
        LazyColumn(state = list, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp)) {
            if (rows.isEmpty()) item {
                Text(
                    when {
                        query.isNotBlank() -> "没有匹配的窗口"
                        mode == NavigatorMode.UNREAD -> "没有未读动态"
                        else -> "任务有新进展时，会显示在这里。"
                    },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 24.dp),
                )
            }
            val sections = if (mode == NavigatorMode.WINDOWS) rows.groupBy(::section) else mapOf("" to rows)
            sections.forEach { (title, group) ->
                if (title.isNotEmpty()) item(key = "heading-$title") {
                    Text("$title · ${group.size}", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.padding(top = 10.dp, bottom = 6.dp))
                }
                items(group, key = { it.id }) { row ->
                    val active = row.id == currentId
                    val isUnread = LastSeenStore.isUnread(row, seen)
                    val online = connection.phase == ConnectionState.Phase.Connected &&
                        machines.any { it.active && (row.metadata?.machineId == null || row.metadata?.machineId == it.id) }
                    val status = sessionDisplayStatus(row, offline = !online)
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (active) MaterialTheme.colorScheme.primaryContainer else androidx.compose.ui.graphics.Color.Transparent,
                        modifier = Modifier.fillMaxWidth().clickable { onSelect(row.id) },
                    ) {
                        Row(Modifier.padding(horizontal = 8.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            AgentFlavorIcon(row.metadata?.flavor, Modifier.padding(top = 2.dp).size(20.dp))
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    if (isUnread) Box(Modifier.size(7.dp).clip(CircleShape).background(MaterialTheme.colorScheme.tertiary))
                                    Text(sessionShortTitle(row), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    Text(if (active) "当前" else formatRelativeTime(row.updatedAt),
                                        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Text(
                                    listOfNotNull(status.label, agentDisplayName(row.metadata?.flavor), sessionDirectoryName(row)).joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                    color = when (status.priority) {
                                        0 -> MaterialTheme.colorScheme.tertiary
                                        1 -> MaterialTheme.colorScheme.secondary
                                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                                    },
                                )
                                SessionActivity(row)
                                if (showConfigurations || row.id in configurationMatches) {
                                    configurations[row.id]?.let { configuration ->
                                        Text(
                                            "会话设置 · ${configuration.description}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                            if (mode != NavigatorMode.WINDOWS && (isUnread || !active)) {
                                val ready = isUnread || (connection.phase == ConnectionState.Phase.Connected && row.id !in seen.pending)
                                TextButton(enabled = !marking && ready, onClick = { mark(listOf(row), asUnread = !isUnread) }) {
                                    Text(if (isUnread) "标已读" else "标未读")
                                }
                            }
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
            }
        }
    }
}

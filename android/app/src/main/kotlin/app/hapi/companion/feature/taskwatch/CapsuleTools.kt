package app.hapi.companion.feature.taskwatch

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.font.FontWeight
import app.hapi.companion.HapiApp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.ChatViewModel
import app.hapi.companion.feature.chat.SessionConfigSheetContent
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.feature.home.DIRECTORY_READ_ISSUE
import app.hapi.companion.feature.home.agentDisplayName
import app.hapi.companion.feature.home.homeActionIssue
import app.hapi.companion.feature.home.machineLabel
import app.hapi.companion.feature.home.matchesAgentName
import app.hapi.companion.feature.home.matchesSessionTitle
import app.hapi.companion.feature.home.sessionDirectoryName
import app.hapi.companion.feature.home.sessionDisplayStatus
import app.hapi.companion.feature.home.sessionShortTitle
import app.hapi.companion.feature.newsession.LaunchAccount
import app.hapi.companion.feature.newsession.NewSessionLogic
import app.hapi.companion.feature.newsession.NewSessionPrefs
import app.hapi.companion.feature.newsession.NewSessionPrefsData
import app.hapi.companion.feature.newsession.QuickLaunchApproval
import app.hapi.companion.feature.newsession.QuickLaunchPermissionChanged
import app.hapi.companion.feature.newsession.isCurrentLaunchAccount
import app.hapi.companion.feature.newsession.launchAccount
import app.hapi.companion.feature.newsession.onlineTarget
import app.hapi.protocol.wire.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import java.util.UUID

internal data class NewTaskChoice(
    val machine: String,
    val path: String,
    val agents: List<String>,
    val machineCreatedAt: Long? = null,
)

internal suspend fun createDirectoryTask(
    context: android.content.Context,
    hub: HubGraph,
    prefs: HarnessPrefs,
    choice: NewTaskChoice,
    approval: QuickLaunchApproval,
    expectedAccount: LaunchAccount? = launchAccount(hub),
    isSelectionCurrent: () -> Boolean = { true },
    beforeSpawn: () -> Unit = {},
): String {
    val agent = approval.agent
    val graph = (context.applicationContext as HapiApp).appGraph
    val account = checkNotNull(expectedAccount)
    fun currentTarget() = hub.machineStore.machines.value.onlineTarget(choice.machine, account.namespace)
    val target = checkNotNull(currentTarget())
    check(choice.machineCreatedAt == null || choice.machineCreatedAt == target.createdAt)
    fun stillCurrent() = isSelectionCurrent() && isCurrentLaunchAccount(graph, hub, account) &&
        currentTarget()?.createdAt == target.createdAt
    check(choice.path.isNotBlank() && agent in choice.agents && stillCurrent())
    val hubDefault = runCatching { hub.session.api.getAgentDefaults().defaults[agent] }.getOrNull()
    currentCoroutineContext().ensureActive()
    val storage = graph.newSessionPrefs(hub, account)
    val stored = storage.readPrefs()
    val launch = NewSessionLogic.resolvePreferredLaunchSettings(agent, stored.launchSettings[choice.machine]?.get(agent))
    val resolvedPerm = launch.permissionMode ?: "default"
    val resolvedModel = (prefs.model(agent) ?: launch.model).ifBlank { hubDefault?.model.orEmpty() }
    val resolvedEffort = launch.effort.ifBlank { hubDefault?.effort.orEmpty() }
    val resolvedReasoning = launch.modelReasoningEffort.ifBlank { if (agent == "codex") hubDefault?.effort.orEmpty() else "" }
    val form = app.hapi.companion.feature.newsession.NewSessionForm(machineId = choice.machine, directory = choice.path,
        agent = agent, model = resolvedModel, effort = resolvedEffort,
        modelReasoningEffort = resolvedReasoning, permissionMode = resolvedPerm)
    val request = NewSessionLogic.buildSpawnRequest(form, false)
    check(stillCurrent())
    if (!approval.matches(choice.machine, request)) throw QuickLaunchPermissionChanged()
    beforeSpawn()
    val result = hub.session.api.spawnSession(choice.machine, request)
    val id = result.sessionId
    check(result.type == "success" && !id.isNullOrBlank()) { "Cannot create task" }
    // A confirmed creation must reach the review step even if preferences fail.
    try {
        if (isCurrentLaunchAccount(graph, hub, account)) {
            storage.updatePrefs { latest ->
                latest.copy(lastMachineId = choice.machine, recentPaths = latest.recentPaths +
                    (choice.machine to NewSessionLogic.pushRecent(latest.recentPaths[choice.machine].orEmpty(), choice.path)))
            }
        }
    } catch (_: Exception) {
        currentCoroutineContext().ensureActive()
    }
    return id
}

@Composable
internal fun ConfirmQuickLaunchWithoutApproval(
    sendImmediately: Boolean = false,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (sendImmediately) "跳过审批并发送指令？" else "跳过审批并创建窗口？") },
        text = {
            app.hapi.companion.ui.components.OverlayDialogWindow()
            Text("Codex 可以直接执行操作，也能修改工作目录以外的文件。请只在信任这台电脑和项目内容时继续。")
        },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(if (sendImmediately) "跳过审批并发送" else "跳过审批并创建")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@Composable
internal fun NewTaskDialog(
    choice: NewTaskChoice,
    prefs: HarnessPrefs,
    storage: NewSessionPrefs,
    onDismiss: () -> Unit,
    onCreate: (QuickLaunchApproval) -> Unit,
) {
    val primaryOrder = listOf("agy", "codex", "dsh")
    val ordered = primaryOrder.filter { it in choice.agents } + choice.agents.filterNot { it in primaryOrder }
    var stored by remember(storage, choice) { mutableStateOf<NewSessionPrefsData?>(null) }
    var failed by remember(storage, choice) { mutableStateOf(false) }
    var confirming by remember(storage, choice) { mutableStateOf<QuickLaunchApproval?>(null) }
    LaunchedEffect(storage, choice) {
        try {
            stored = storage.readPrefs()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failed = true
        }
    }
    val pending = confirming
    if (pending != null) {
        ConfirmQuickLaunchWithoutApproval(onDismiss = { confirming = null }, onConfirm = { onCreate(pending) })
        return
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(stringResource(R.string.harness_new_here)) }, text = {
        app.hapi.companion.ui.components.OverlayDialogWindow()
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(choice.path, fontSize = 12.sp)
            val settings = stored
            when {
                ordered.isEmpty() -> Text(stringResource(R.string.harness_no_agents))
                failed -> Text("无法读取启动权限，请关闭后重试。")
                settings == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
                else -> ordered.forEach { agent ->
                    val approval = QuickLaunchApproval.resolve(settings, choice.machine, agent)
                    val model = prefs.model(agent) ?: settings.launchSettings[choice.machine]?.get(agent)?.model
                    TextButton(onClick = {
                        if (approval.skipsApproval) confirming = approval else onCreate(approval)
                    }) {
                        Column(Modifier.fillMaxWidth()) {
                            val label = model?.takeUnless { it == "auto" || it.isBlank() } ?: stringResource(R.string.harness_default_config)
                            Text("${agentDisplayName(agent)} · $label", maxLines = 2)
                            Text(
                                "权限 · ${approval.description}",
                                style = MaterialTheme.typography.bodySmall,
                                color = if (approval.skipsApproval) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }, confirmButton = {}, dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.harness_cancel)) } })
}

@Composable
internal fun TaskSelector(
    hub: HubGraph,
    sessions: List<SessionSummary>,
    machines: List<Machine>,
    prefs: HarnessPrefs,
    onSelect: (String) -> Unit,
    onBack: () -> Unit,
    onCollapse: (() -> Unit)? = null,
    onClose: (() -> Unit)? = null,
    selectedSessionId: String? = null,
    initialDirectory: Pair<String, String>? = null,
    onNew: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val appGraph = (context.applicationContext as HapiApp).appGraph
    val namespace by hub.namespace.collectAsState()
    val account = remember(hub, namespace) { namespace?.let { launchAccount(hub) } }
    var recent by remember(hub, account) { mutableStateOf<Map<String, List<String>>>(emptyMap()) }
    var browseByDirectory by remember(hub, account) { mutableStateOf(false) }
    var directory by remember(hub, account, selectedSessionId) { mutableStateOf(initialDirectory) }
    val readState by hub.lastSeenStore.state.collectAsState()
    var archive by remember { mutableStateOf<SessionSummary?>(null) }
    var search by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val selectedFlavors by HarnessPrefsRuntime.selectedAgentFlavors.collectAsState()
    LaunchedEffect(context) { HarnessPrefsRuntime.syncFrom(context) }
    fun archiveTask(row: SessionSummary) {
        scope.launch {
            try { hub.sessionStore.archiveSession(row.id) }
            catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (failure: Exception) { error = failure.homeActionIssue("归档") }
        }
    }
    archive?.let { row ->
        AlertDialog(
            onDismissRequest = { archive = null },
            title = { Text(stringResource(R.string.harness_archive)) },
            text = { app.hapi.companion.ui.components.OverlayDialogWindow(); Text(stringResource(R.string.harness_archive_running)) },
            confirmButton = { TextButton(onClick = { archive = null; archiveTask(row) }) { Text(stringResource(R.string.harness_archive)) } },
            dismissButton = { TextButton(onClick = { archive = null }) { Text(stringResource(R.string.harness_cancel)) } },
        )
    }
    LaunchedEffect(hub, account) {
        try {
            hub.sessionStore.refresh()
            hub.machineStore.refresh()
            if (account != null && isCurrentLaunchAccount(appGraph, hub, account)) {
                val paths = appGraph.newSessionPrefs(hub, account).readPrefs().recentPaths
                if (isCurrentLaunchAccount(appGraph, hub, account)) recent = paths
            }
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "窗口列表刷新失败，请检查电脑连接。"
        }
    }

    val allSortedSessions = remember(sessions, search, selectedFlavors) {
        val q = search.trim()
        sessions
            .filter { it.metadata?.lifecycleState != "archived" }
            .filter {
                selectedFlavors.isEmpty() || it.metadata?.flavor?.lowercase() in selectedFlavors
            }
            .filter {
                q.isEmpty() ||
                    matchesSessionTitle(it, q) ||
                    sessionDirectoryName(it)?.contains(q, true) == true ||
                    matchesAgentName(it.metadata?.flavor, q)
            }
            .sortedWith(
                compareBy<SessionSummary> { sessionDisplayStatus(it).priority }
                    .thenByDescending { it.pinned == true }
                    .thenByDescending { it.updatedAt },
            )
    }

    val directories = remember(sessions, machines, recent) {
        buildList {
            sessions.forEach { row ->
                val path = row.metadata?.path?.trim().orEmpty()
                if (path.isNotBlank()) add((row.metadata?.machineId ?: "") to path)
            }
            machines.forEach { machine ->
                (machine.metadata?.workspaceRoots.orEmpty() + recent[machine.id].orEmpty())
                    .map { it.trim() }
                    .filter { it.isNotBlank() }
                    .forEach { add(machine.id to it) }
            }
        }
            .distinctBy { "${it.first}:${it.second.trimEnd('/', '\\').lowercase()}" }
            .sortedBy { it.second.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').lowercase() }
    }

    Column(Modifier.fillMaxSize()) {
        // Directory-only header (v0.10.0 FR-2.1)
        Row(
            modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "←",
                color = Color(0xFFE2E8F0),
                fontSize = 18.sp,
                modifier = Modifier.clickable(onClick = { if (directory != null) directory = null else onBack() }).padding(end = 10.dp, top = 4.dp, bottom = 4.dp),
            )
            Text(
                text = directory?.second?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\')?.ifBlank { "工作目录" } ?: "工作目录",
                color = Color(0xFFF5F8FC),
                fontSize = 15.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            (directory ?: initialDirectory)?.let { (mId, path) ->
                if (mId.isNotBlank() && path.isNotBlank()) {
                    Text(
                        text = "＋",
                        color = Color(0xFFE2E8F0),
                        fontSize = 18.sp,
                        modifier = Modifier.clickable { onNew(mId, path) }.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
            onCollapse?.let { collapse ->
                Text(
                    text = "—",
                    color = Color(0xFFD6DEE8),
                    fontSize = 18.sp,
                    modifier = Modifier.clickable(onClick = collapse).padding(horizontal = 8.dp, vertical = 6.dp),
                )
            }
            onClose?.let { close ->
                Text(
                    text = "✕",
                    color = Color(0xFFE08C7E),
                    fontSize = 18.sp,
                    modifier = Modifier.clickable(onClick = close).padding(horizontal = 8.dp, vertical = 6.dp),
                )
            }
        }

        val subtitle = initialDirectory?.let { (mId, path) ->
            val dirName = path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
            val host = machines.firstOrNull { it.id == mId }?.let { machineLabel(it, machines) } ?: "工作电脑"
            "$dirName · $host"
        } ?: "跨目录活跃与最近窗口"
        Text(subtitle, color = Color(0xFF94A3B8), fontSize = 12.sp, modifier = Modifier.padding(bottom = 6.dp))

        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val chips = app.hapi.companion.feature.home.rememberDynamicFilterFlavors(hub = hub, sessions = sessions)
            chips.forEach { (key, label) ->
                val active = if (key == null) selectedFlavors.isEmpty() else key in selectedFlavors
                Surface(
                    onClick = {
                        val next = if (key == null) emptySet()
                        else if (key in selectedFlavors) selectedFlavors - key
                        else selectedFlavors + key
                        prefs.setSelectedAgentFlavors(next)
                    },
                    shape = RoundedCornerShape(50),
                    color = if (active) AnyHarnessColors.GlassSelectedCard else AnyHarnessColors.GlassCard,
                    border = BorderStroke(
                        1.dp,
                        if (active) AnyHarnessColors.IceBlue.copy(alpha = 0.55f) else Color(0x1EFFFFFF),
                    ),
                ) {
                    Text(
                        text = label,
                        color = if (active) Color(0xFFF8FAFC) else Color(0xFF94A3B8),
                        fontSize = 11.5.sp,
                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }
        }

        error?.let { Text(it, color = AnyHarnessColors.CoralRed, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp)) }

        LazyColumn(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (false) {
                if (allSortedSessions.isEmpty()) {
                    item { Text("暂无可切换的任务窗口", color = Color(0xFF94A3B8), fontSize = 13.sp, modifier = Modifier.padding(12.dp)) }
                }
                items(allSortedSessions, key = { it.id }) { row ->
                    val isSelected = row.id == selectedSessionId
                    val statusInfo = sessionDisplayStatus(row)
                    val unread = app.hapi.data.store.LastSeenStore.isUnread(row, readState)
                    val dir = sessionDirectoryName(row)
                    var menu by remember(row.id) { mutableStateOf(false) }

                    Surface(
                        onClick = { onSelect(row.id) },
                        shape = RoundedCornerShape(14.dp),
                        color = if (isSelected) AnyHarnessColors.GlassSelectedCard else Color.Transparent,
                        border = if (isSelected) BorderStroke(1.dp, AnyHarnessColors.IceBlue.copy(alpha = 0.35f)) else null,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (unread) Text("● ", color = AnyHarnessColors.IceBlue, fontSize = 9.sp)
                                    if (row.pinned == true) Text("★ ", color = AnyHarnessColors.Amber, fontSize = 11.sp)
                                    Text(
                                        text = sessionShortTitle(row),
                                        color = Color(0xFFF5F8FC),
                                        fontSize = 14.sp,
                                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = agentDisplayName(row.metadata?.flavor),
                                        color = Color(0xFFCBD5E1),
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    Text(" · ", color = Color(0x66FFFFFF), fontSize = 12.sp)
                                    Text(
                                        text = statusInfo.label,
                                        color = statusInfo.color,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                    )
                                    dir?.let {
                                        Text(
                                            " · $it",
                                            color = Color(0xFF8B95A5),
                                            fontSize = 11.5.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                    }
                                }
                            }
                            if (isSelected) {
                                Text("✓", color = AnyHarnessColors.IceBlue, fontSize = 16.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(end = 4.dp))
                            }
                            Box {
                                IconButton(onClick = { menu = true }, modifier = Modifier.size(32.dp)) {
                                    Icon(Icons.Default.MoreVert, stringResource(R.string.harness_settings), tint = Color(0xFF94A3B8))
                                }
                                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                    DropdownMenuItem(
                                        text = { Text(if (row.pinned == true) stringResource(R.string.harness_unpin) else stringResource(R.string.harness_pin)) },
                                        onClick = {
                                            menu = false
                                            scope.launch {
                                                runCatching { hub.sessionStore.setPinMode(row.id, if (row.pinned == true) "none" else "project") }
                                                    .onFailure { error = it.homeActionIssue("更改置顶") }
                                            }
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.harness_archive)) },
                                        onClick = { menu = false; if (row.active) archive = row else archiveTask(row) },
                                    )
                                }
                            }
                        }
                    }
                }
            } else {
                val selected = directory
                if (selected == null) {
                    val visibleDirectories = if (selectedFlavors.isEmpty()) directories else directories.filter { item ->
                        allSortedSessions.any { it.metadata?.machineId.orEmpty() == item.first && it.metadata?.path?.trim() == item.second }
                    }
                    items(visibleDirectories, key = { "${it.first}:${it.second}" }) { item ->
                        val dirName = item.second.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifBlank { item.second }
                        val dirSessions = allSortedSessions.filter {
                            it.metadata?.machineId.orEmpty() == item.first && it.metadata?.path?.trim() == item.second
                        }
                        val runningCount = dirSessions.count { it.active && it.thinking }
                        Surface(
                            onClick = { directory = item },
                            shape = RoundedCornerShape(12.dp),
                            color = AnyHarnessColors.GlassCard,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    dirName,
                                    color = Color(0xFFF3F6FA),
                                    fontSize = 14.sp,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (dirSessions.isNotEmpty()) {
                                    Text(
                                        if (runningCount > 0) "${runningCount} 运行 / ${dirSessions.size}" else "${dirSessions.size}",
                                        color = if (runningCount > 0) AnyHarnessColors.IceBlue else Color(0xFF94A3B8),
                                        fontSize = 11.5.sp,
                                    )
                                }
                                Text("›", color = Color(0x88FFFFFF), fontSize = 16.sp)
                            }
                        }
                    }
                } else {
                    val rows = allSortedSessions.filter {
                        it.metadata?.machineId.orEmpty() == selected.first && it.metadata?.path == selected.second
                    }
                    if (rows.isEmpty()) item { Text(stringResource(R.string.harness_empty_directory), color = Color(0xFF94A3B8), modifier = Modifier.padding(12.dp)) }
                    items(rows, key = { it.id }) { row ->
                        val isSelected = row.id == selectedSessionId
                        val statusInfo = sessionDisplayStatus(row)
                        Surface(
                            onClick = { onSelect(row.id) },
                            shape = RoundedCornerShape(12.dp),
                            color = if (isSelected) AnyHarnessColors.GlassSelectedCard else Color.Transparent,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(sessionShortTitle(row), color = Color(0xFFF3F6FA), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text("${agentDisplayName(row.metadata?.flavor)} · ${statusInfo.label}", color = statusInfo.color, fontSize = 12.sp)
                                }
                                if (isSelected) Text("✓", color = AnyHarnessColors.IceBlue, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ComputerFiles(hub: HubGraph, model: ChatViewModel, onSelected: () -> Unit) {
    var path by remember(model.sessionId) { mutableStateOf("") }
    var entries by remember { mutableStateOf<List<DirectoryEntry>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    LaunchedEffect(path) {
        loading = true
        try {
            val result = hub.session.api.listSessionDirectory(model.sessionId, path)
            if (!result.success) error(result.error ?: "Directory unavailable")
            entries = result.entries.orEmpty(); error = null
        } catch (_: Exception) { error = DIRECTORY_READ_ISSUE }
        finally { loading = false }
    }
    Column {
        Text(stringResource(R.string.harness_files_note), fontSize = 12.sp)
        if (path.isNotEmpty()) TextButton(onClick = { path = path.substringBeforeLast('/', "") }) { Text(stringResource(R.string.harness_parent)) }
        if (loading) CircularProgressIndicator()
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        LazyColumn {
            items(entries, key = { it.name }) { entry -> TextButton(onClick = {
                val next = listOf(path, entry.name).filter { it.isNotEmpty() }.joinToString("/")
                if (entry.type == "directory") path = next
                else if (entry.type == "file") {
                    val base = model.uiState.value.basePath.orEmpty().trimEnd('/', '\\')
                    val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(entry.name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
                    model.attachments.addReference(AttachmentMetadata(UUID.randomUUID().toString(), entry.name, mime, entry.size ?: 0, "$base/$next"))
                    onSelected()
                }
            }) { Text((if (entry.type == "directory") "▸ " else "＋ ") + entry.name, maxLines = 1) } }
        }
    }
}

@Composable
internal fun AgentMenu(hub: HubGraph, model: ChatViewModel, prefs: HarnessPrefs, onSettings: () -> Unit, onSelected: () -> Unit) {
    var commands by remember { mutableStateOf<List<SlashCommand>>(emptyList()) }
    var skills by remember { mutableStateOf<List<SkillSummary>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    val state by model.uiState.collectAsState()
    val flavor = state.flavor.orEmpty()
    LaunchedEffect(model.sessionId) {
        try { commands = hub.session.api.getSlashCommands(model.sessionId).commands.orEmpty(); skills = hub.session.api.getSkills(model.sessionId).skills.orEmpty() }
        catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (_: Exception) { error = "暂时无法读取命令或技能，请检查电脑连接。" }
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        val selected = prefs.list("commands:$flavor")
        if (selected.isEmpty()) TextButton(onClick = onSettings) { Text(stringResource(R.string.harness_pick_commands)) }
        selected.mapNotNull { name -> commands.firstOrNull { it.name == name } }.forEach { command ->
            TextButton(onClick = { model.selectSlashCommand(command); onSelected() }) { Text("/${command.name}") }
        }
        Text(stringResource(R.string.harness_skills), fontSize = 12.sp)
        skills.forEach { skill -> TextButton(onClick = { model.insertComposerText("\$${skill.name} "); onSelected() }) { Text(skill.name) } }
        Text(stringResource(R.string.harness_mcp_note), fontSize = 12.sp)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
internal fun CapsuleSettings(hub: HubGraph, model: ChatViewModel, prefs: HarnessPrefs, onChanged: () -> Unit) {
    val config by model.config.collectAsState()
    var commands by remember { mutableStateOf<List<String>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(model.sessionId) {
        model.loadModelOptions()
        try { commands = hub.session.api.getSlashCommands(model.sessionId).commands.orEmpty().map { it.name } }
        catch (_: Exception) { error = "暂时无法读取命令，请检查电脑连接。" }
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Text(stringResource(R.string.harness_default_model))
        config.modelOptions?.forEach { option -> TextButton(onClick = { prefs.saveModel(config.flavor.orEmpty(), option.value); model.setModel(option.value) }) { Text(option.label) } }
        Text("/ 命令 · ${agentDisplayName(config.flavor)}")
        OrderedOptions(commands, "commands:${config.flavor.orEmpty()}", emptyList(), prefs, onChanged)
        Text(stringResource(R.string.harness_capsule_actions))
        OrderedOptions(HarnessPrefs.CAPSULE_ACTIONS, "capsule", HarnessPrefs.CAPSULE_ACTIONS, prefs, onChanged)
        Text(stringResource(R.string.harness_notification_actions))
        OrderedOptions(HarnessPrefs.NOTIFICATION_ACTIONS, "notification", HarnessPrefs.NOTIFICATION_ACTIONS, prefs, onChanged)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
private fun OrderedOptions(catalog: List<String>, key: String, defaults: List<String>, prefs: HarnessPrefs, onChanged: () -> Unit) {
    var selected by remember(key) { mutableStateOf(prefs.list(key, defaults)) }
    var order by remember(key, catalog) { mutableStateOf((selected + catalog).distinct()) }
    fun save() { prefs.saveList(key, order.filter { it in selected }); onChanged() }
    order.forEachIndexed { index, item ->
        Row(Modifier.fillMaxWidth().pointerInput(order, item) {
            var distance = 0f
            detectDragGesturesAfterLongPress(onDragStart = { distance = 0f }, onDragEnd = {
                val target = (index + (distance / 50.dp.toPx()).toInt()).coerceIn(0, order.lastIndex)
                order = order.toMutableList().apply { removeAt(index); add(target, item) }; save()
            }, onDrag = { change, delta -> change.consume(); distance += delta.y })
        }) {
            Checkbox(item in selected, onCheckedChange = { checked -> selected = if (checked) selected + item else selected - item; save() })
            Text(if (key.startsWith("commands:")) "/$item" else actionLabel(item), Modifier.padding(vertical = 12.dp).weight(1f))
            Text("≡", Modifier.padding(12.dp))
        }
    }
}

package app.hapi.companion.feature.home

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.HarnessProject
import app.hapi.protocol.wire.HarnessProjectImportEntry
import app.hapi.protocol.wire.HarnessProjectImportRequest
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SessionSummary
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

private val PRIMARY_FLAVOR_ORDER = listOf("agy", "codex", "dsh")

private data class DirectoryConfigurationTarget(val id: String, val machineId: String?, val path: String?) {
    constructor(row: SessionSummary) : this(row.id, row.metadata?.machineId, sessionDirectoryPath(row))
}

/**
 * Working Directories tab:
 * - Deduplicated workspace cards aligned with Desktop auto-discovery
 * - Inside a directory: single clean header, active & local CLI/GUI windows
 *   grouped by Agent (AGY / Codex / DSH), and stopped historical sessions folded below.
 */
@Composable
internal fun DirectoriesTab(
    hub: HubGraph,
    searchQuery: String,
    selectedDirectoryKey: String?,
    onSelectDirectoryKey: (String?) -> Unit,
    onOpenSession: (String) -> Unit,
    onWatchSession: (String) -> Unit,
    onNewWindowInDirectory: (machineId: String, path: String, displayName: String) -> Unit,
    onShowSnackbar: (message: String, actionLabel: String?, onAction: (() -> Unit)?) -> Unit = { _, _, _ -> },
    modifier: Modifier = Modifier,
) {
    val state by hub.projectStore.state.collectAsState()
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val readState by hub.lastSeenStore.state.collectAsState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val prefs = remember(context) { HarnessPrefs(context) }
    val selectedFlavors by HarnessPrefsRuntime.selectedAgentFlavors.collectAsState()
    LaunchedEffect(context) { HarnessPrefsRuntime.syncFrom(context) }

    var importing by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var importMachineId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var importPath by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var subDirectories by remember { mutableStateOf<List<String>>(emptyList()) }
    var browsing by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var importingOperationId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var showStoppedHistory by rememberSaveable(hub.hubUrl, selectedDirectoryKey) { mutableStateOf(false) }
    var detailSearchExpanded by rememberSaveable(hub.hubUrl, selectedDirectoryKey) { mutableStateOf(false) }
    var detailSearchQuery by rememberSaveable(hub.hubUrl, selectedDirectoryKey) { mutableStateOf("") }
    var confirmArchiveRow by remember { mutableStateOf<SessionSummary?>(null) }
    var confirmDeleteRow by remember(hub, selectedDirectoryKey) { mutableStateOf<SessionSummary?>(null) }

    fun archiveWithUndo(row: SessionSummary) {
        scope.launch {
            runCatching { hub.sessionStore.archiveHomeSession(row.id) }
                .onSuccess {
                    onShowSnackbar("已归档「${sessionShortTitle(row)}」", "撤销") {
                        scope.launch { runCatching { hub.sessionStore.unarchiveSession(row.id) } }
                    }
                }
                .onFailure { actionError = it.homeActionIssue("归档") }
        }
    }

    val offline = machines.isNotEmpty() && machines.none { it.active }

    LaunchedEffect(hub) {
        val syncedAt = state.snapshot.syncedAt
        if (syncedAt == null || System.currentTimeMillis() - syncedAt > 30_000L) {
            hub.projectStore.refresh()
        }
    }

    LaunchedEffect(importMachineId, importPath, importing) {
        actionError = null
        subDirectories = emptyList()
        val machineId = importMachineId
        val path = importPath
        if (!importing || machineId == null || path == null) return@LaunchedEffect
        browsing = true
        try {
            val result = hub.session.api.listMachineDirectory(machineId, path)
            if (!result.success) {
                actionError = DIRECTORY_READ_ISSUE
                return@LaunchedEffect
            }
            val separator = if (path.contains('\\')) "\\" else "/"
            subDirectories = result.entries.orEmpty()
                .filter { it.type == "directory" }
                .map { path.trimEnd('/', '\\') + separator + it.name }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            actionError = DIRECTORY_READ_ISSUE
        } finally {
            browsing = false
        }
    }

    BackHandler(enabled = importing || selectedDirectoryKey != null) {
        if (importing) {
            importing = false
            importMachineId = null
            importPath = null
        } else {
            onSelectDirectoryKey(null)
        }
    }

    val grouping = remember(state.snapshot.projects, sessions, machines, offline) {
        buildDirectoryGrouping(
            projects = state.snapshot.projects,
            sessions = sessions,
            machines = machines,
            offline = offline,
        )
    }
    val directoryItems = grouping.directories
    val sessionsByDir = grouping.sessionsByDir

    val selectedDir = directoryItems.find { it.key == selectedDirectoryKey }
    val followUps = if (selectedDir == null) null else rememberWindowFollowUps(hub.followUps) {
        onShowSnackbar(it, null, null)
    }
    val selectedDirPreloadIds = remember(selectedDir?.key, sessionsByDir) {
        selectedDir?.let { dir -> sessionsByDir[dir.key].orEmpty().take(12).map { it.id } }.orEmpty()
    }
    LaunchedEffect(hub, selectedDir?.key, selectedDirPreloadIds) {
        if (selectedDirPreloadIds.isNotEmpty()) {
            hub.messageWindows.preloadFromDisk(selectedDirPreloadIds)
        }
    }

    Column(modifier = modifier.fillMaxSize()) {
        if ((state.loading && directoryItems.isEmpty()) || browsing) LinearProgressIndicator(Modifier.fillMaxWidth())
        (actionError ?: state.error?.let { "目录列表刷新失败，请检查电脑连接。" })?.let {
            Text(it, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }

        if (importing) {
            ImportDirectoryBrowser(
                machines = machines,
                importMachineId = importMachineId,
                importPath = importPath,
                subDirectories = subDirectories,
                browsing = browsing,
                actionError = actionError,
                onSelectMachine = { importMachineId = it },
                onSelectPath = { importPath = it; importingOperationId = null },
                onCancel = { importing = false; importMachineId = null; importPath = null },
                onConfirmImport = { machineId, path ->
                    scope.launch {
                        try {
                            val operationId = importingOperationId ?: UUID.randomUUID().toString().also { importingOperationId = it }
                            val response = hub.session.api.importProjects(
                                HarnessProjectImportRequest(operationId, machineId, listOf(HarnessProjectImportEntry("0", path))),
                            )
                            val item = response.items.singleOrNull()
                            if (response.operation.state in listOf("failed", "partial")) importingOperationId = null
                            val imported = item?.project ?: error(item?.error ?: "导入目录失败，请重试")
                            importingOperationId = null
                            hub.projectStore.refresh()
                            importing = false
                            importPath = null
                            importMachineId = null
                            onSelectDirectoryKey(directoryKey(imported.machineId, imported.path))
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            actionError = failure.homeActionIssue("添加目录")
                        }
                    }
                },
            )
        } else if (selectedDir == null) {
            val filteredDirs = remember(directoryItems, sessionsByDir, searchQuery, selectedFlavors) {
                val q = searchQuery.trim()
                directoryItems.filter { dir ->
                    val matchesQuery = q.isEmpty() || dir.displayName.contains(q, true) || dir.path.contains(q, true)
                    if (!matchesQuery) return@filter false
                    val dirSessions = sessionsByDir[dir.key].orEmpty()
                    // Hide 0-window empty directories from the main directory list (#17).
                    if (q.isEmpty() && dirSessions.isEmpty()) return@filter false
                    if (selectedFlavors.isEmpty()) return@filter true
                    dirSessions.any { row ->
                        row.metadata?.flavor?.lowercase() in selectedFlavors
                    }
                }
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val flavors = rememberDynamicFilterFlavors(hub = hub, sessions = sessions)
                flavors.forEach { (key, label) ->
                    val picked = if (key == null) selectedFlavors.isEmpty() else key in selectedFlavors
                    FilterChip(
                        selected = picked,
                        onClick = {
                            val next = if (key == null) emptySet()
                            else if (key in selectedFlavors) selectedFlavors - key
                            else selectedFlavors + key
                            prefs.setSelectedAgentFlavors(next)
                        },
                        label = { Text(label, fontSize = 12.sp) },
                        colors = app.hapi.companion.ui.components.hapiFilterChipColors(),
                    )
                }
            }
            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 112.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (filteredDirs.isEmpty() && !state.loading) {
                    item(key = "empty-dirs") {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(16.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    if (selectedFlavors.isNotEmpty()) "当前筛选条件下暂无匹配目录" else "暂未同步到开放目录",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    if (selectedFlavors.isNotEmpty()) "可点按上方「全部」或调整 Agent 筛选条件查看全部工作目录。"
                                    else "打开电脑端后会自动同步项目目录，也可手动添加电脑上的目录。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                if (selectedFlavors.isNotEmpty()) {
                                    TextButton(onClick = { prefs.setSelectedAgentFlavors(emptySet()) }) {
                                        Text("查看全部 Agent 目录")
                                    }
                                } else {
                                    TextButton(onClick = { importing = true; actionError = null; importingOperationId = null }) {
                                        Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(4.dp))
                                        Text("手动补充目录")
                                    }
                                }
                            }
                        }
                    }
                }
                items(filteredDirs, key = { it.key }) { dir ->
                    val rawDirSessions = sessionsByDir[dir.key].orEmpty()
                    val dirSessions = if (selectedFlavors.isEmpty()) rawDirSessions else rawDirSessions.filter {
                        it.metadata?.flavor?.lowercase() in selectedFlavors
                    }
                    val pendingCount = dirSessions.count(WindowPhase.PENDING::matches)
                    val runningCount = dirSessions.count(WindowPhase.RUNNING::matches)
                    val flavors = dirSessions.mapNotNull { it.metadata?.flavor?.lowercase() }.distinct()
                        .sortedBy { val idx = PRIMARY_FLAVOR_ORDER.indexOf(it); if (idx == -1) 99 else idx }
                        .take(4)
                    Surface(
                        modifier = Modifier.fillMaxWidth().clickable { onSelectDirectoryKey(dir.key) },
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        border = BorderStroke(
                            0.9.dp,
                            if (pendingCount > 0) MaterialTheme.colorScheme.tertiary.copy(alpha = 0.5f)
                            else MaterialTheme.colorScheme.outlineVariant,
                        ),
                    ) {
                        Column(Modifier.padding(15.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    dir.displayName,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (pendingCount > 0) {
                                    Text("$pendingCount 待处理", color = MaterialTheme.colorScheme.tertiary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                } else if (runningCount > 0) {
                                    Text("$runningCount 运行中", color = MaterialTheme.colorScheme.secondary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                } else {
                                    Text("${dirSessions.size} 窗口", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
                                }
                            }
                            Text(
                                if (dir.isScratch) {
                                    dir.path.ifBlank { "不绑定项目目录的自由对话与未归类会话" }
                                } else {
                                    dir.path
                                },
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = if (dir.isScratch && dir.path.isBlank()) FontFamily.Default else FontFamily.Monospace,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.MiddleEllipsis,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val showLabels = flavors.size < 3 && LocalDensity.current.fontScale < 1.2f &&
                                    LocalConfiguration.current.screenWidthDp >= 360
                                flavors.forEach { flavor -> AgentFlavorBadge(flavor, showLabel = showLabels) }
                                Spacer(Modifier.weight(1f))
                                Text("查看窗口", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                            }
                        }
                    }
                }
                if (filteredDirs.isNotEmpty()) {
                    item(key = "manual-add-dir-link") {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                            TextButton(onClick = { importing = true; actionError = null; importingOperationId = null }) {
                                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("手动补充其他目录")
                            }
                        }
                    }
                }
            }
        } else {
            val rawDirSessions = sessionsByDir[selectedDir.key].orEmpty()
            val allDirSessions = remember(rawDirSessions, selectedFlavors) {
                if (selectedFlavors.isEmpty()) rawDirSessions
                else rawDirSessions.filter { it.metadata?.flavor?.lowercase() in selectedFlavors }
            }
            val q = (if (detailSearchExpanded) detailSearchQuery else searchQuery).trim()
            val matchingSessions = remember(allDirSessions, q) {
                if (q.isEmpty()) allDirSessions
                else allDirSessions.filter {
                    matchesSessionTitle(it, q) ||
                        matchesAgentName(it.metadata?.flavor, q) ||
                        it.metadata?.summary?.text?.contains(q, ignoreCase = true) == true
                }
            }
            val namespace by hub.namespace.collectAsState()
            var inspecting by remember(hub, namespace, selectedDir.key, selectedDir.machineId, selectedDir.path) {
                mutableStateOf<DirectoryConfigurationTarget?>(null)
            }
            inspecting?.let { target ->
                val current = matchingSessions.firstOrNull { it.id == target.id }
                if (current != null && DirectoryConfigurationTarget(current) == target) {
                    SessionConfigurationDialog(current) { inspecting = null }
                } else {
                    LaunchedEffect(target) { inspecting = null }
                }
            }
            val currentSessions = remember(matchingSessions) {
                matchingSessions.filter {
                    it.active || it.metadata?.sessionOrigin == "local-gui" || it.metadata?.sessionOrigin == "local-cli"
                }
            }
            val stoppedHistory = remember(matchingSessions, currentSessions) {
                val currentIds = currentSessions.map { it.id }.toSet()
                matchingSessions.filter { it.id !in currentIds }
            }
            val groupedByAgent = remember(currentSessions) {
                currentSessions
                    .groupBy { it.metadata?.flavor?.lowercase() ?: "other" }
                    .entries
                    .sortedBy { (flavor, _) ->
                        val idx = PRIMARY_FLAVOR_ORDER.indexOf(flavor)
                        if (idx == -1) 99 else idx
                    }
            }

            Surface(
                color = MaterialTheme.colorScheme.background,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 6.dp, end = 12.dp, top = 12.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = { onSelectDirectoryKey(null) }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回工作目录")
                    }
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = buildAnnotatedString {
                                append(selectedDir.displayName)
                                withStyle(SpanStyle(color = MaterialTheme.colorScheme.tertiary)) { append(".") }
                            },
                            style = HapiTypography.editorialTitle.copy(fontSize = 20.sp, lineHeight = 24.sp),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            if (selectedDir.isScratch) {
                                selectedDir.path.ifBlank { "受控自由对话工作区（不绑定项目目录）" }
                            } else {
                                selectedDir.path
                            },
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = if (selectedDir.isScratch && selectedDir.path.isBlank()) FontFamily.Default else FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.MiddleEllipsis,
                        )
                    }
                    IconButton(
                        onClick = {
                            if (detailSearchExpanded) {
                                detailSearchExpanded = false
                                detailSearchQuery = ""
                            } else {
                                detailSearchExpanded = true
                            }
                        },
                    ) {
                        Icon(
                            if (detailSearchExpanded) Icons.Default.Close else Icons.Default.Search,
                            contentDescription = "搜索目录内会话",
                        )
                    }
                    if (selectedDir.machineId.isNotBlank() && selectedDir.path.isNotBlank()) {
                        Button(
                            onClick = { onNewWindowInDirectory(selectedDir.machineId, selectedDir.path, selectedDir.displayName) },
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("新窗口", fontSize = 13.sp)
                        }
                    }
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            if (detailSearchExpanded) {
                OutlinedTextField(
                    value = detailSearchQuery,
                    onValueChange = { detailSearchQuery = it },
                    singleLine = true,
                    placeholder = { Text("在「${selectedDir.displayName}」内搜索会话…", style = MaterialTheme.typography.bodySmall) },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                    shape = RoundedCornerShape(12.dp),
                )
            }

            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (groupedByAgent.isEmpty() && stoppedHistory.isEmpty()) {
                    item(key = "empty-dir-sessions") {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(16.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("该目录下还没有对话窗口", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                                Text(
                                    "点右上角「新窗口」发起任务，或在电脑上从此目录启动任务。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }

                groupedByAgent.forEach { (flavor, groupSessions) ->
                    item(key = "agent-header-$flavor") {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.padding(top = 4.dp, bottom = 2.dp),
                        ) {
                            AgentFlavorBadge(flavor)
                            Text(
                                text = "${groupSessions.size} 个窗口",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    items(groupSessions, key = { it.id }) { row ->
                        SessionWindowRow(
                            session = row,
                            unread = LastSeenStore.isUnread(row, readState),
                            offline = offline,
                            showDirectory = false,
                            showFlavorBadge = false,
                            onOpen = { onOpenSession(row.id) },
                            onWatch = { onWatchSession(row.id) },
                            onConfiguration = { inspecting = DirectoryConfigurationTarget(row) },
                            onTogglePin = {
                                scope.launch {
                                    runCatching { hub.sessionStore.toggleHomeSessionPin(row.id, TaskFocus.PINNED.matches(row)) }
                                        .onFailure { actionError = it.homeActionIssue("更改置顶") }
                                }
                            },
                            onArchive = if (row.active) {
                                { confirmArchiveRow = row }
                            } else null,
                            followUp = followUps?.action(row),
                            onDelete = if (!row.active && followUps?.writable == true) { { confirmDeleteRow = row } } else null,
                        )
                    }
                }

                if (stoppedHistory.isNotEmpty()) {
                    item(key = "stopped-history-toggle") {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp)
                                .clickable { showStoppedHistory = !showStoppedHistory },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "已停止历史窗口 (${stoppedHistory.size})",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Icon(
                                    if (showStoppedHistory) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                    if (showStoppedHistory) {
                        items(stoppedHistory, key = { "hist-${it.id}" }) { row ->
                            SessionWindowRow(
                                session = row,
                                unread = LastSeenStore.isUnread(row, readState),
                                offline = offline,
                                showDirectory = false,
                                showFlavorBadge = false,
                                onOpen = { onOpenSession(row.id) },
                                onWatch = { onWatchSession(row.id) },
                                onConfiguration = { inspecting = DirectoryConfigurationTarget(row) },
                                onTogglePin = {
                                    scope.launch {
                                        runCatching { hub.sessionStore.toggleHomeSessionPin(row.id, TaskFocus.PINNED.matches(row)) }
                                            .onFailure { actionError = it.homeActionIssue("更改置顶") }
                                    }
                                },
                                onArchive = null,
                                followUp = followUps?.action(row),
                                onDelete = if (followUps?.writable == true) { { confirmDeleteRow = row } } else null,
                            )
                        }
                    }
                }
            }
        }
    }

    confirmArchiveRow?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmArchiveRow = null },
            title = { Text("归档正在运行的会话？") },
            text = { Text("将停止「${confirmationTitle(target)}」并移入工作台底部的「已归档」分区。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmArchiveRow = null
                        archiveWithUndo(target)
                    },
                ) {
                    Text("确认归档", color = MaterialTheme.colorScheme.tertiary)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmArchiveRow = null }) { Text("取消") }
            },
        )
    }

    confirmDeleteRow?.let { target ->
        WindowDeleteDialog(hub, target, followUps?.snapshot, scope, dismiss = { confirmDeleteRow = null }) {
            onShowSnackbar(it, null, null)
        }
    }
}

@Composable
private fun ImportDirectoryBrowser(
    machines: List<Machine>,
    importMachineId: String?,
    importPath: String?,
    subDirectories: List<String>,
    browsing: Boolean,
    actionError: String?,
    onSelectMachine: (String) -> Unit,
    onSelectPath: (String?) -> Unit,
    onCancel: () -> Unit,
    onConfirmImport: (machineId: String, path: String) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("补充电脑工作目录", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        TextButton(onClick = onCancel) { Text("取消") }
    }
    val machine = machines.find { it.id == importMachineId }
    if (machine == null) {
        LazyColumn {
            items(machines, key = { it.id }) { value ->
                ListItem(
                    headlineContent = { Text(machineLabel(value, machines)) },
                    supportingContent = { Text(if (value.active) "点击浏览电脑开放目录" else "电脑离线") },
                    modifier = Modifier.clickable(enabled = value.active) { onSelectMachine(value.id) },
                )
            }
            if (machines.isEmpty()) {
                item { Text("没有已连接的电脑，请先打开电脑端并配对。", Modifier.padding(16.dp)) }
            }
        }
    } else {
        val roots = machine.metadata?.workspaceRoots.orEmpty()
        if (roots.isEmpty()) {
            Text("电脑尚未开放可浏览目录，请在电脑端的「工作目录与窗口」中确认。", Modifier.padding(16.dp))
        } else if (importPath == null) {
            LazyColumn {
                items(roots, key = { it }) { root ->
                    ListItem(headlineContent = { Text(root) }, modifier = Modifier.clickable { onSelectPath(root) })
                }
            }
        } else {
            Text(importPath, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.bodySmall)
            Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = {
                    val trimmed = importPath.trimEnd('/', '\\')
                    val parent = trimmed.substringBeforeLast(if (trimmed.contains('\\')) '\\' else '/', "")
                    val next = if (trimmed in roots.map { it.trimEnd('/', '\\') }) null
                    else roots.find { it.trimEnd('/', '\\') == parent } ?: parent.takeIf { it.isNotEmpty() }
                    onSelectPath(next)
                }) { Text("上一层") }
                Button(enabled = machine.active && !browsing && actionError == null, onClick = { onConfirmImport(machine.id, importPath) }) {
                    Text("添加此目录")
                }
            }
            Text("仅关联电脑已有目录，不复制任何文件。", Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            LazyColumn {
                items(subDirectories, key = { it }) { path ->
                    ListItem(
                        headlineContent = { Text(path.substringAfterLast(if (path.contains('\\')) '\\' else '/')) },
                        modifier = Modifier.clickable { onSelectPath(path) },
                    )
                }
            }
        }
    }
}

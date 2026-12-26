package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.data.auth.JwtPeek
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.SessionSearchHit
import app.hapi.protocol.wire.SessionSummary
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkbenchTab(
    hub: HubGraph,
    searchQuery: String,
    connectedEpoch: Long?,
    onOpenSession: (String) -> Unit,
    onNewInDirectory: (SessionSummary) -> Unit,
    onWatchSession: (String) -> Unit,
    onShowSnackbar: (message: String, actionLabel: String?, onAction: (() -> Unit)?) -> Unit = { _, _, _ -> },
    modifier: Modifier = Modifier,
) = key(hub) {
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val readState by hub.lastSeenStore.state.collectAsState()
    val scope = rememberCoroutineScope()
    val offline = connectedEpoch == null
    val expandedApproval = remember(hub) { mutableStateOf<ApprovalKey?>(null) }
    val showSnackbar by rememberUpdatedState(onShowSnackbar)
    LaunchedEffect(hub) {
        for (notice in hub.workbenchApprovals.notices) showSnackbar(notice, null, null)
    }

    val context = LocalContext.current
    val prefs = remember(context) { HarnessPrefs(context) }
    val persistedFlavors by HarnessPrefsRuntime.selectedAgentFlavors.collectAsState()
    LaunchedEffect(context) { HarnessPrefsRuntime.syncFrom(context) }

    var actionError by remember { mutableStateOf<String?>(null) }
    var isRefreshing by remember { mutableStateOf(false) }
    var showRecentStopped by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var showArchivedSection by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var phase by rememberSaveable { mutableStateOf(WindowPhase.ALL) }
    var focus by rememberSaveable { mutableStateOf(TaskFocus.ALL) }
    var onlyUnread by rememberSaveable { mutableStateOf(false) }
    var timeWindow by rememberSaveable { mutableStateOf(SearchTimeWindow.ALL) }
    val followUps = rememberWindowFollowUps(hub.followUps) { onShowSnackbar(it, null, null) }
    var findingFollowUp by remember(focus, followUps.snapshot?.namespace, followUps.snapshot?.connectedEpoch) {
        mutableStateOf(false)
    }
    val filter = WorkbenchFilterState(persistedFlavors, phase, onlyUnread, timeWindow, focus, followUps.ids)
    var confirmArchiveSession by remember { mutableStateOf<SessionSummary?>(null) }
    var confirmDeleteSession by remember { mutableStateOf<SessionSummary?>(null) }
    var renameSession by remember { mutableStateOf<SessionSummary?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var cleanupProgress by remember { mutableStateOf<String?>(null) }
    val cleaning = cleanupProgress != null
    var marking by remember { mutableStateOf(false) }

    val namespace by hub.namespace.collectAsState()
    var configurationId by remember(namespace) { mutableStateOf<String?>(null) }
    var browsingConfigurations by remember(namespace) { mutableStateOf(false) }
    val connection = remember(hub) { hub.sseEngine.connectionState(SseSubscriptionKey.Global) }
    val hubEpoch = connection.collectAsState().value.connectedEpoch
    val trimmedQuery = searchQuery.trim()
    val latestQuery by rememberUpdatedState(trimmedQuery)
    val latestFilter by rememberUpdatedState(filter)
    var cleanupReview by remember(namespace, hubEpoch, filter, trimmedQuery, followUps.snapshot) {
        mutableStateOf<CleanupReview?>(null)
    }
    var refreshId by remember { mutableStateOf(0) }
    val remote = rememberWorkbenchSearch(hub, namespace, hubEpoch, trimmedQuery, filter.selectedFlavors.singleOrNull(), refreshId)
    val rows = remember(sessions, filter, readState, trimmedQuery, remote.hits, refreshId) {
        workbenchRows(sessions, filter, readState, trimmedQuery, remote.hits)
    }
    val archivedSessions = rows.archived
    val recentLocalOrStopped = rows.history
    val pendingSessions = rows.pending
    val activeSessions = rows.running
    val mergedSearchRows = rows.search
    LaunchedEffect(rows.preloadIds) {
        if (rows.preloadIds.isNotEmpty()) hub.messageWindows.preloadFromDisk(rows.preloadIds)
    }

    fun isCurrentAccount(account: String) = hub.scope.isActive && hub.namespace.value == account &&
        hub.session.authenticator.currentJwt()?.let { JwtPeek.peek(it)?.ns } == account

    fun markRead() {
        val account = namespace ?: return
        if (marking || !isCurrentAccount(account)) return
        val displayed = readState
        if (rows.unread.isEmpty()) return
        marking = true
        scope.launch {
            try {
                if (!isCurrentAccount(account) || latestFilter != filter || latestQuery != trimmedQuery) return@launch
                val targets = reviewedUnread(rows.unread, hub.sessionStore.sessions.value, filter, hub.lastSeenStore.state.value)
                if (targets.isEmpty()) return@launch
                hub.lastSeenStore.markSeen(targets, displayed)
                onShowSnackbar("已将 ${targets.size} 个会话标为已读", null, null)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                actionError = "未能保存已读状态，请重试"
            } finally {
                marking = false
            }
        }
    }

    fun clean(review: CleanupReview) {
        if (cleanupProgress != null) return
        val expected = followUps.snapshot
        if (expected == null || !followUps.writable || !hub.followUps.isCurrent(expected)) {
            actionError = "连接或跟进已变化，未清理，请刷新后重新核对。"
            return
        }
        actionError = null
        cleanupProgress = "正在核对 ${review.targets.size} 条历史会话"
        scope.launch {
            try {
                val result = hub.followUps.withCleanupLock {
                    review.execute(
                        stillCurrent = {
                            isCurrentAccount(review.namespace) && connection.value.connectedEpoch == review.epoch &&
                                latestQuery == review.query && latestFilter == review.filter &&
                                hub.followUps.isCurrent(expected) && expected.entries.keys == review.filter.followUpIds
                        },
                        confirm = hub.sessionStore::confirmedSessions,
                        current = { hub.sessionStore.sessions.value },
                        readState = { hub.lastSeenStore.state.value },
                        onProgress = { cleanupProgress = "已确认清理 $it/${review.targets.size} 条" },
                        cleanup = hub.sessionStore::cleanupSession,
                    )
                }
                if (result.stop == null) onShowSnackbar(result.message, null, null)
                else actionError = result.message
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                actionError = "清理已停止，请刷新后重新核对。"
            } finally {
                cleanupProgress = null
            }
        }
    }

    fun executeArchive(row: SessionSummary) {
        scope.launch {
            try {
                hub.sessionStore.archiveHomeSession(row.id)
                onShowSnackbar("已归档「${sessionShortTitle(row)}」", "撤销") {
                    scope.launch {
                        runCatching { hub.sessionStore.unarchiveSession(row.id) }
                            .onFailure { actionError = it.homeActionIssue("撤销归档") }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                actionError = failure.homeActionIssue("归档")
            }
        }
    }

    fun requestArchive(row: SessionSummary) {
        if (row.active) {
            confirmArchiveSession = row
        } else {
            executeArchive(row)
        }
    }

    fun clearFilters() {
        phase = WindowPhase.ALL
        focus = TaskFocus.ALL
        onlyUnread = false
        timeWindow = SearchTimeWindow.ALL
        prefs.setSelectedAgentFlavors(emptySet())
    }

    @Composable
    fun WorkbenchWindow(row: SessionSummary, hit: MergedSearchRow? = null) {
        val followUp = if (cleaning) null else followUps.action(row)
        if (hit == null && WindowPhase.PENDING.matches(row)) {
            val machine = machines.firstOrNull { it.id == row.metadata?.machineId }
            Column {
                PendingApprovalCard(
                    hub = hub,
                    expanded = expandedApproval,
                    session = row,
                    machine = machine,
                    connectedEpoch = connectedEpoch?.takeIf { machine?.active == true },
                    onOpen = { onOpenSession(row.id) },
                    followUp = followUp,
                    notify = { onShowSnackbar(it, null, null) },
                )
                if (focus != TaskFocus.ALL) SessionActivity(row)
            }
            return
        }
        val archived = WorkbenchSearchMerger.isArchived(row)
        SessionWindowRow(
            session = row,
            onNewInDirectory = { onNewInDirectory(row) },
            unread = !archived && LastSeenStore.isUnread(row, readState),
            offline = offline,
            showDirectory = true,
            onOpen = { onOpenSession(row.id) },
            onWatch = { onWatchSession(row.id) },
            onConfiguration = { configurationId = row.id },
            followUp = followUp,
            onTogglePin = {
                scope.launch {
                    runCatching { hub.sessionStore.toggleHomeSessionPin(row.id, TaskFocus.PINNED.matches(row)) }
                        .onFailure { actionError = it.homeActionIssue("更改置顶") }
                }
            },
            onRename = if (archived || hit != null) null else {
                {
                    renameDraft = sessionShortTitle(row)
                    renameSession = row
                }
            },
            onArchive = if (archived) null else { { requestArchive(row) } },
            onUnarchive = if (!archived) null else {
                {
                    scope.launch {
                        runCatching { hub.sessionStore.unarchiveSession(row.id) }
                            .onSuccess { onShowSnackbar("已恢复「${sessionShortTitle(row)}」", null, null) }
                            .onFailure { actionError = it.homeActionIssue("恢复窗口") }
                    }
                }
            },
            onDelete = if (row.active || cleaning || !followUps.writable) null else { { confirmDeleteSession = row } },
            searchSnippet = hit?.snippet,
            matchStart = hit?.matchStart ?: -1,
            matchEnd = hit?.matchEnd ?: -1,
        )
    }

    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = {
            if (!isRefreshing) {
                isRefreshing = true
                scope.launch {
                    try {
                        hub.sessionStore.fullResync()
                        refreshId++
                        runCatching { hub.machineStore.refresh() }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        actionError = "窗口列表刷新失败，请检查电脑连接。"
                    } finally {
                        isRefreshing = false
                    }
                }
            }
        },
        modifier = modifier.fillMaxSize(),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 2.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            item(key = "window-status") {
                WindowPhaseTabs(
                    selected = filter.phase,
                    counts = rows.phaseCounts.takeIf { trimmedQuery.isEmpty() },
                    onSelect = { phase = it },
                )
            }
            item(key = "workbench-filter-bar") {
                WorkbenchFilters(
                    filter = filter,
                    flavors = rememberDynamicFilterFlavors(hub, sessions),
                    focusCounts = rows.focusCounts,
                    unreadCount = rows.unread.size,
                    markReadEnabled = !marking && namespace != null,
                    cleanupCount = rows.cleanup.size,
                    cleanupEnabled = !cleaning && followUps.writable && hubEpoch != null && namespace != null,
                    searching = trimmedQuery.isNotEmpty(),
                    onAgent = { prefs.setSelectedAgentFlavors(filter.toggleFlavor(it).selectedFlavors) },
                    onFocus = { focus = it },
                    onUnread = { onlyUnread = !onlyUnread },
                    onTime = { timeWindow = it },
                    onClear = ::clearFilters,
                    onConfigurations = { browsingConfigurations = true },
                    onMarkRead = ::markRead,
                    onCleanup = {
                        val account = namespace
                        if (followUps.writable && hubEpoch != null && account != null && isCurrentAccount(account)) {
                            cleanupReview = CleanupReview(rows.cleanup, filter, trimmedQuery, account, hubEpoch)
                        }
                    },
                )
            }

            if (remote.loading || cleaning) {
                item(key = "workbench-searching") {
                    cleanupProgress?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                }
            }

            actionError?.let { msg ->
                item(key = "workbench-error") {
                    Surface(
                        color = MaterialTheme.colorScheme.errorContainer,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth().clickable { actionError = null },
                    ) {
                        Text(
                            msg,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }

            if (focus != TaskFocus.ALL) {
                item(key = "focus-summary") {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                "${focus.label} · ${rows.focusCounts[focus] ?: 0} 个窗口",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.tertiary,
                            )
                            if (focus == TaskFocus.SCHEDULED) {
                                Text(
                                    "按下次发送时间排列 · 本机时间",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        if (focus == TaskFocus.FOLLOW_UP && followUps.snapshot != null) {
                            TextButton(onClick = { findingFollowUp = true }, enabled = !cleaning) { Text("本机查找") }
                            IconButton(onClick = { focus = TaskFocus.ALL }) {
                                Icon(Icons.Default.Close, contentDescription = "查看全部任务")
                            }
                        } else {
                            TextButton(onClick = { focus = TaskFocus.ALL }) { Text("查看全部任务") }
                        }
                    }
                }
            }

            if (focus == TaskFocus.FOLLOW_UP && followUps.notice != null) {
                item(key = "follow-up-status") {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(followUps.notice, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        followUps.retry?.let { retry -> TextButton(onClick = retry) { Text("重新读取") } }
                    }
                }
            }
            if (trimmedQuery.isNotEmpty()) {
                if (focus == TaskFocus.ALL) item(key = "search-header") {
                    Text(
                        text = "搜索结果 · ${mergedSearchRows.size}",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
                if (mergedSearchRows.isEmpty() && !remote.loading) {
                    item(key = "search-empty") {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(16.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                if (filter.hasActiveFilters) "当前筛选下没有匹配的窗口，试试清除筛选。"
                                else "未找到匹配的会话。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )
                        }
                    }
                } else {
                    items(mergedSearchRows, key = { "search-${it.session.id}" }) { hit ->
                        WorkbenchWindow(hit.session, hit)
                    }
                }
                remote.note?.takeIf { it.isNotBlank() }?.let { scopeNote ->
                    item(key = "search-scope-footer") {
                        Text(
                            text = scopeNote,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
                        )
                    }
                }
            } else {
                items(rows.scheduled, key = { "scheduled-${it.id}" }) { row -> WorkbenchWindow(row) }
                items(pendingSessions, key = { "pending-${it.id}" }) { row -> WorkbenchWindow(row) }
                if (activeSessions.isNotEmpty()) {
                    item(key = "header-active") {
                        Text(
                            text = "正在运行 · ${activeSessions.size}",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 3.dp),
                        )
                    }
                    items(activeSessions, key = { "active-${it.id}" }) { row -> WorkbenchWindow(row) }
                } else if (recentLocalOrStopped.isEmpty() && pendingSessions.isEmpty() && rows.scheduled.isEmpty() &&
                    rows.unavailableFollowUps.isEmpty() && (focus != TaskFocus.FOLLOW_UP || followUps.snapshot != null)
                ) {
                    item(key = "empty-active") {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(16.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                if (focus == TaskFocus.FOLLOW_UP && followUps.ids.isEmpty()) {
                                    "点窗口「更多操作 → 稍后跟进」，或点待处理窗口的书签。标记和备注仅保存在本机。"
                                } else if (filter.hasActiveFilters) "没有匹配的窗口。可在「更多」里清除筛选。"
                                else "在底部新建窗口，或从工作目录继续电脑上的会话。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )
                        }
                    }
                }

                if (recentLocalOrStopped.isNotEmpty()) {
                    val canFold = phase == WindowPhase.ALL && focus == TaskFocus.ALL && recentLocalOrStopped.size > 4
                    item(key = "header-recent") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp)
                                .clickable(enabled = canFold) { showRecentStopped = !showRecentStopped },
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "历史窗口 · ${recentLocalOrStopped.size}",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (canFold) Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    if (showRecentStopped) "收起" else "展开",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.tertiary,
                                )
                                Icon(
                                    if (showRecentStopped) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.tertiary,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                    val displayed = if (showRecentStopped || !canFold) recentLocalOrStopped else recentLocalOrStopped.take(4)
                    items(displayed, key = { "recent-${it.id}" }) { row -> WorkbenchWindow(row) }
                }

                if (rows.unavailableFollowUps.isNotEmpty()) {
                    item(key = "unavailable-follow-ups") {
                        Text(
                            "已归档或暂不可用 · ${rows.unavailableFollowUps.size}",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    val entries = rows.unavailableFollowUps.mapNotNull { followUps.snapshot?.entries?.get(it) }
                        .sortedByDescending { it.updatedAt }
                    items(entries, key = { "follow-up-${it.sessionId}" }) { entry ->
                        val original = sessions.firstOrNull { it.id == entry.sessionId }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(
                                    original?.let(::sessionShortTitle) ?: "本机跟进",
                                    style = MaterialTheme.typography.titleSmall, maxLines = 2,
                                )
                                Text(followUpUpdatedLabel(entry.updatedAt), style = MaterialTheme.typography.bodySmall)
                            }
                            TextButton(onClick = { followUps.viewMarked(entry.sessionId, original) }) { Text("查看跟进") }
                        }
                    }
                }

                if (archivedSessions.isNotEmpty()) {
                    item(key = "header-archived") {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp)
                                .clickable { showArchivedSection = !showArchivedSection },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "已归档 (${archivedSessions.size})",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Icon(
                                    if (showArchivedSection) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                    if (showArchivedSection) {
                        items(archivedSessions, key = { "archived-${it.id}" }) { row -> WorkbenchWindow(row) }
                    }
                }
            }
        }
    }

    if (findingFollowUp && focus == TaskFocus.FOLLOW_UP) {
        FollowUpFinder(
            sessions, followUps,
            onOpenWindow = { expected, selected ->
                // isCurrent checks the authenticated account and live connection epoch, including reconnects.
                val valid = findingFollowUp && focus == TaskFocus.FOLLOW_UP &&
                    hub.followUps.isCurrent(expected) && expected.matchesWindow(selected, hub.sessionStore.sessions.value)
                if (valid) {
                    findingFollowUp = false
                    onOpenSession(selected.id)
                }
                valid
            },
            onDismiss = { findingFollowUp = false },
        )
    }

    configurationId?.let { id ->
        SessionConfigurationDialog(sessions.firstOrNull { it.id == id }, onDismiss = { configurationId = null })
    }
    if (browsingConfigurations) {
        val settingsRows = remember(rows, trimmedQuery) { rows.configurationWindows(trimmedQuery.isNotBlank()) }
        SessionConfigurationSheet(
            sessions = settingsRows,
            onDismiss = { browsingConfigurations = false },
            onOpen = { selected ->
                browsingConfigurations = false
                val account = namespace
                val current = hub.sessionStore.sessions.value.firstOrNull { it.id == selected.id }
                if (account != null && isCurrentAccount(account) && current != null && isSubstantiveSession(current) &&
                    current.metadata?.machineId == selected.metadata?.machineId &&
                    current.sessionConfiguration() == selected.sessionConfiguration()
                ) onOpenSession(selected.id)
                else actionError = "窗口或设置已变化，请刷新后重新核对。"
            },
        )
    }

    renameSession?.let { target ->
        AlertDialog(
            onDismissRequest = { renameSession = null },
            title = { Text("重命名会话") },
            text = {
                androidx.compose.material3.OutlinedTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it },
                    singleLine = true,
                    placeholder = { Text("输入新的会话标题") },
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    enabled = renameDraft.trim().isNotEmpty(),
                    onClick = {
                        val nextTitle = renameDraft.trim()
                        renameSession = null
                        scope.launch {
                            runCatching { hub.sessionStore.renameSession(target.id, nextTitle) }
                                .onSuccess { onShowSnackbar("已重命名为「$nextTitle」", null, null) }
                                .onFailure { actionError = it.homeActionIssue("重命名") }
                        }
                    },
                ) {
                    Text("保存")
                }
            },
            dismissButton = {
                TextButton(onClick = { renameSession = null }) { Text("取消") }
            },
        )
    }

    // Active session archive confirmation dialog (FR-1.3)
    confirmArchiveSession?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmArchiveSession = null },
            title = { Text("归档正在运行的会话？") },
            text = {
                Text("「${confirmationTitle(target)}」正在运行。归档将停止此窗口并移入「已归档」，之后可恢复或永久删除。")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmArchiveSession = null
                        executeArchive(target)
                    },
                ) {
                    Text("确认归档", color = MaterialTheme.colorScheme.tertiary)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmArchiveSession = null }) { Text("取消") }
            },
        )
    }

    confirmDeleteSession?.let { target ->
        WindowDeleteDialog(hub, target, followUps.snapshot, scope, dismiss = { confirmDeleteSession = null }) {
            onShowSnackbar(it, null, null)
        }
    }

    val review = cleanupReview
    if (review != null) {
        val unchanged = review.targets == rows.cleanup
        AlertDialog(
            onDismissRequest = { cleanupReview = null },
            title = { Text("批量清理已停止历史会话？") },
            text = {
                if (!unchanged) {
                    Text("列表已变化，请返回重新核对。")
                } else if (!review.hasVersions) {
                    Text("部分窗口的记录不完整，无法安全清理。请更新电脑端并刷新后重新核对。")
                } else LazyColumn(
                    modifier = Modifier.heightIn(max = 260.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item {
                        val source = if (review.query.isBlank()) "当前筛选" else "当前本地匹配"
                        Text("将永久删除${source}中的 ${review.targets.size} 条已停止会话，含折叠项。保留已置顶、待跟进、仍有请求、后台任务或计划发送的窗口。")
                    }
                    items(review.targets, key = { it.id }) { row ->
                        Column {
                            Text(confirmationTitle(row), fontWeight = FontWeight.SemiBold)
                            row.metadata?.path?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = unchanged && review.hasVersions && review.targets.size >= 2 && !cleaning,
                    onClick = { cleanupReview = null; clean(review) },
                ) {
                    Text("确认清理", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { cleanupReview = null }) { Text("取消") }
            },
        )
    }
}

private data class WorkbenchSearch(
    val hits: List<SessionSearchHit> = emptyList(),
    val note: String? = null,
    val loading: Boolean = false,
)

@Composable
private fun rememberWorkbenchSearch(
    hub: HubGraph,
    account: String?,
    epoch: Long?,
    query: String,
    flavor: String?,
    refreshId: Int,
): WorkbenchSearch {
    if (query.length < 2) return WorkbenchSearch()
    if (epoch == null || account == null) return WorkbenchSearch(note = "尚未连接电脑，当前仅显示本地匹配。")
    var result by remember(hub, account, epoch, query, flavor, refreshId) { mutableStateOf(WorkbenchSearch(loading = true)) }
    LaunchedEffect(hub, account, epoch, query, flavor, refreshId) {
        delay(300L)
        result = try {
            val response = hub.session.api.searchSessions(query, limit = 100, flavor = flavor, status = "all")
            if (!hub.scope.isActive || hub.namespace.value != account ||
                hub.sseEngine.connectionState(SseSubscriptionKey.Global).value.connectedEpoch != epoch ||
                hub.session.authenticator.currentJwt()?.let { JwtPeek.peek(it)?.ns } != account
            ) {
                result = WorkbenchSearch(note = "连接已变化，当前仅显示本地匹配。")
                return@LaunchedEffect
            }
            val note = listOfNotNull(
                response.scannedScope,
                if (response.total > response.results.size) "电脑仅返回前 ${response.results.size} 项，筛选范围有限" else null,
            ).joinToString(" · ")
            WorkbenchSearch(response.results, note)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            WorkbenchSearch(note = "电脑端搜索暂不可用，当前仅显示本地匹配。")
        }
    }
    return result
}

@Composable
private fun WindowPhaseTabs(
    selected: WindowPhase,
    counts: Map<WindowPhase, Int>?,
    onSelect: (WindowPhase) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val stackCount = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp < 360 ||
        androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.2f
    Row(Modifier.fillMaxWidth().selectableGroup()) {
        WindowPhase.entries.forEach { phase ->
            val active = phase == selected
            val count = counts?.get(phase)
            val gap = if (stackCount) "\n" else " "
            val label = phase.label + count?.let { gap + (if (it > 99) "99+" else it.toString()) }.orEmpty()
            Box(
                Modifier.weight(1f)
                    .background(if (active) colors.surfaceContainerHighest else colors.background, RoundedCornerShape(10.dp))
                    .selectable(active, role = Role.Tab) { onSelect(phase) }
                    .heightIn(min = 48.dp).padding(vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label, style = MaterialTheme.typography.labelLarge,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                    color = when {
                        phase == WindowPhase.PENDING && (count ?: 0) > 0 -> colors.tertiary
                        phase == WindowPhase.RUNNING && (count ?: 0) > 0 -> colors.secondary
                        active -> colors.onSurface
                        else -> colors.onSurfaceVariant
                    },
                )
            }
        }
    }
}

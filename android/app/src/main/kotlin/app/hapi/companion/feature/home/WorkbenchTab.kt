package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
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
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.formatCommandPreview
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SessionSearchHit
import app.hapi.protocol.wire.SessionSummary
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Unified Workbench tab (v0.9.0 Stage 1):
 * - Pull-to-Refresh + single-row filter chips (Agent / Running / Pending / Unread / Time) + Mark-all-read
 * - Instant local metadata search merged with 300ms-debounced Hub full-text search excerpts
 * - Pending approvals pinned at top with real command/file preview & `1/N` count
 * - Full Archive / Unarchive / Delete lifecycle with active confirmation + Undo Snackbar + folded Archived section
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkbenchTab(
    hub: HubGraph,
    searchQuery: String,
    onOpenSession: (String) -> Unit,
    onWatchSession: (String) -> Unit,
    onShowSnackbar: (message: String, actionLabel: String?, onAction: (() -> Unit)?) -> Unit = { _, _, _ -> },
    modifier: Modifier = Modifier,
) {
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val readState by hub.lastSeenStore.state.collectAsState()
    val scope = rememberCoroutineScope()
    val offline = machines.isNotEmpty() && machines.none { it.active }
    val busyRequests = remember { mutableStateMapOf<String, Boolean>() }
    val approvalPreviews = remember { mutableStateMapOf<String, String>() }

    val context = LocalContext.current
    val prefs = remember(context) { HarnessPrefs(context) }
    val persistedFlavors by HarnessPrefsRuntime.selectedAgentFlavors.collectAsState()
    LaunchedEffect(context) { HarnessPrefsRuntime.syncFrom(context) }

    var actionError by remember { mutableStateOf<String?>(null) }
    var isRefreshing by remember { mutableStateOf(false) }
    var showRecentStopped by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var showArchivedSection by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var statusFilter by remember(hub.hubUrl) { mutableStateOf(WorkbenchFilterState()) }
    val filter = remember(statusFilter, persistedFlavors) {
        statusFilter.copy(selectedFlavors = persistedFlavors)
    }
    var confirmArchiveSession by remember { mutableStateOf<SessionSummary?>(null) }
    var confirmDeleteSession by remember { mutableStateOf<SessionSummary?>(null) }
    var renameSession by remember { mutableStateOf<SessionSummary?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var confirmBulkCleanup by remember { mutableStateOf(false) }

    // 300ms debounced Hub full-text search (FR-1.1 / NFR-3.3 / v0.11.0 two-layer search)
    var remoteSearchHits by remember(hub.hubUrl) { mutableStateOf<List<SessionSearchHit>>(emptyList()) }
    var remoteSearchScannedScope by remember(hub.hubUrl) { mutableStateOf<String?>(null) }
    var searchingRemote by remember { mutableStateOf(false) }
    val trimmedQuery = searchQuery.trim()
    val singleFlavorForApi = remember(filter.selectedFlavors) {
        if (filter.selectedFlavors.size == 1) filter.selectedFlavors.first() else null
    }
    LaunchedEffect(hub, trimmedQuery, singleFlavorForApi) {
        if (trimmedQuery.length < 2) {
            remoteSearchHits = emptyList()
            remoteSearchScannedScope = null
            searchingRemote = false
            return@LaunchedEffect
        }
        searchingRemote = true
        delay(300L)
        try {
            val response = hub.session.api.searchSessions(
                query = trimmedQuery,
                limit = 30,
                flavor = singleFlavorForApi,
                status = "all",
            )
            remoteSearchHits = response.results
            remoteSearchScannedScope = response.scannedScope
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            remoteSearchHits = emptyList()
            remoteSearchScannedScope = null
        } finally {
            searchingRemote = false
        }
    }

    val (nonArchivedSessions, archivedSessions) = remember(sessions) {
        WorkbenchSearchMerger.partitionArchived(sessions)
    }
    val substantiveSessions = remember(nonArchivedSessions) {
        nonArchivedSessions.filter(::isSubstantiveSession)
    }
    val filteredSessions = remember(substantiveSessions, filter, readState) {
        WorkbenchSearchMerger.applyFilters(substantiveSessions, filter, readState)
    }
    val localQueryMatches = remember(filteredSessions, trimmedQuery) {
        WorkbenchSearchMerger.localMetadataMatches(filteredSessions, trimmedQuery)
    }
    val mergedSearchRows = remember(localQueryMatches, remoteSearchHits, filter, readState, trimmedQuery) {
        if (trimmedQuery.isEmpty()) emptyList()
        else WorkbenchSearchMerger.mergeLocalAndRemote(localQueryMatches, remoteSearchHits, filter, readState)
    }

    val pendingSessions = remember(localQueryMatches) {
        localQueryMatches
            .filter { it.active && it.pendingRequestsCount > 0 }
            .sortedBy { it.pendingRequests.firstOrNull()?.since ?: it.updatedAt }
    }
    val activeSessions = remember(localQueryMatches) {
        localQueryMatches
            .filter { it.active && it.thinking && it.pendingRequestsCount == 0 }
            .sortedWith(
                compareByDescending<SessionSummary> { it.pinned == true || it.globalPinned == true }
                    .thenByDescending { it.updatedAt },
            )
    }
    val recentLocalOrStopped = remember(localQueryMatches) {
        localQueryMatches
            .filter { (!it.active || !it.thinking) && it.pendingRequestsCount == 0 && (it.active || it.hasConversationContent) }
            .sortedWith(
                compareByDescending<SessionSummary> { it.pinned == true || it.globalPinned == true }
                    .thenByDescending { it.updatedAt },
            )
    }
    val unreadSessions = remember(substantiveSessions, readState) {
        substantiveSessions.filter { LastSeenStore.isUnread(it, readState) }
    }

    // Fetch real command / file preview for pending approvals (FR-1.3)
    val pendingKeys = remember(pendingSessions) {
        pendingSessions.mapNotNull { row -> row.pendingRequests.firstOrNull()?.let { "${row.id}:${it.id}" } }
    }
    LaunchedEffect(hub, pendingKeys) {
        for (row in pendingSessions) {
            val req = row.pendingRequests.firstOrNull() ?: continue
            val key = "${row.id}:${req.id}"
            if (approvalPreviews.containsKey(key)) continue
            val existingDetail = hub.sessionStore.currentDetail(row.id)
            val detail = existingDetail
                ?: runCatching { hub.sessionStore.loadSessionDetail(row.id) }.getOrNull()
            try {
                val fullReq = detail?.agentState?.requests?.get(req.id)
                if (fullReq != null) {
                    approvalPreviews[key] = formatCommandPreview(fullReq.tool, fullReq.arguments)
                }
            } finally {
                if (existingDetail == null && detail != null) {
                    hub.sessionStore.releaseDetail(row.id)
                }
            }
        }
    }

    val preloadIds = remember(pendingSessions, activeSessions, recentLocalOrStopped) {
        (pendingSessions + activeSessions + recentLocalOrStopped.take(4))
            .map { it.id }
            .distinct()
            .take(8)
    }
    LaunchedEffect(hub, preloadIds) {
        if (preloadIds.isNotEmpty()) hub.messageWindows.preloadFromDisk(preloadIds)
    }

    fun executeArchive(row: SessionSummary) {
        scope.launch {
            try {
                hub.sessionStore.archiveSession(row.id)
                runCatching { hub.sessionStore.refresh() }
                onShowSnackbar("已归档「${sessionShortTitle(row)}」", "撤销") {
                    scope.launch {
                        runCatching { hub.sessionStore.unarchiveSession(row.id) }
                            .onFailure { actionError = it.message ?: "撤销归档失败" }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                actionError = failure.message ?: "归档失败"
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

    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = {
            if (!isRefreshing) {
                isRefreshing = true
                scope.launch {
                    try {
                        hub.sessionStore.fullResync()
                        runCatching { hub.machineStore.refresh() }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        actionError = failure.message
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
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Single-row quick filter chips + Mark all read + Bulk cleanup (FR-1.1 / FR-1.2, #25(2))
            item(key = "workbench-filter-bar") {
                val filterScrollState = rememberScrollState()
                val bgColor = MaterialTheme.colorScheme.background
                Box(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(filterScrollState),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val chipColors = app.hapi.companion.ui.components.hapiFilterChipColors()
                        val flavors = rememberDynamicFilterFlavors(hub = hub, sessions = sessions)
                        flavors.forEach { (key, label) ->
                            val chipSelected = if (key == null) filter.selectedFlavors.isEmpty() else key in filter.selectedFlavors
                            FilterChip(
                                selected = chipSelected,
                                onClick = {
                                    val next = filter.toggleFlavor(key).selectedFlavors
                                    prefs.setSelectedAgentFlavors(next)
                                },
                                label = { Text(label, fontSize = 12.sp) },
                                colors = chipColors,
                            )
                        }
                        FilterChip(
                            selected = filter.onlyRunning,
                            onClick = { statusFilter = statusFilter.copy(onlyRunning = !statusFilter.onlyRunning) },
                            label = { Text("运行中", fontSize = 12.sp) },
                            colors = chipColors,
                        )
                        FilterChip(
                            selected = filter.onlyPending,
                            onClick = { statusFilter = statusFilter.copy(onlyPending = !statusFilter.onlyPending) },
                            label = { Text("待审批", fontSize = 12.sp) },
                            colors = chipColors,
                        )
                        FilterChip(
                            selected = filter.onlyUnread,
                            onClick = { statusFilter = statusFilter.copy(onlyUnread = !statusFilter.onlyUnread) },
                            label = { Text("未读", fontSize = 12.sp) },
                            colors = chipColors,
                        )
                        FilterChip(
                            selected = filter.timeWindow != SearchTimeWindow.ALL,
                            onClick = {
                                val nextWindow = when (statusFilter.timeWindow) {
                                    SearchTimeWindow.ALL -> SearchTimeWindow.TODAY
                                    SearchTimeWindow.TODAY -> SearchTimeWindow.SEVEN_DAYS
                                    SearchTimeWindow.SEVEN_DAYS -> SearchTimeWindow.ALL
                                }
                                statusFilter = statusFilter.copy(timeWindow = nextWindow)
                            },
                            label = { Text(filter.timeWindow.labelZh, fontSize = 12.sp) },
                            colors = chipColors,
                        )
                        if (unreadSessions.isNotEmpty()) {
                            TextButton(
                                onClick = {
                                    scope.launch {
                                        unreadSessions.forEach { s ->
                                            hub.lastSeenStore.markSeen(s.id, s.contentRevision ?: s.updatedAt)
                                        }
                                        onShowSnackbar("已将 ${unreadSessions.size} 个会话全部标为已读", null, null)
                                    }
                                },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text("全部标已读", fontSize = 12.sp)
                            }
                        }
                        if (recentLocalOrStopped.size >= 2) {
                            TextButton(
                                onClick = { confirmBulkCleanup = true },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text("清理历史", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        Spacer(Modifier.width(12.dp))
                    }
                    if (filterScrollState.canScrollForward) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.CenterEnd)
                                .width(28.dp)
                                .height(40.dp)
                                .background(
                                    androidx.compose.ui.graphics.Brush.horizontalGradient(
                                        colors = listOf(bgColor.copy(alpha = 0f), bgColor),
                                    ),
                                ),
                        )
                    }
                }
            }

            if (searchingRemote) {
                item(key = "workbench-searching") {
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

            // Merged cross-directory full-text search mode when query is active
            if (trimmedQuery.isNotEmpty()) {
                item(key = "search-header") {
                    Text(
                        text = "全文与元数据命中 (${mergedSearchRows.size})",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
                if (mergedSearchRows.isEmpty() && !searchingRemote) {
                    item(key = "search-empty") {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(16.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                "未找到包含「$trimmedQuery」的会话或对话正文。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )
                        }
                    }
                } else {
                    items(mergedSearchRows, key = { "search-${it.session.id}" }) { hit ->
                        val row = hit.session
                        val isArch = WorkbenchSearchMerger.isArchived(row)
                        SessionWindowRow(
                            session = row,
                            unread = LastSeenStore.isUnread(row, readState),
                            offline = offline,
                            showDirectory = true,
                            onOpen = { onOpenSession(row.id) },
                            onWatch = { onWatchSession(row.id) },
                            onTogglePin = {
                                scope.launch {
                                    runCatching { hub.sessionStore.setPinMode(row.id, if (row.pinned == true) "none" else "project") }
                                        .onFailure { actionError = it.message }
                                }
                            },
                            onArchive = if (!isArch) { { requestArchive(row) } } else null,
                            onUnarchive = if (isArch) {
                                {
                                    scope.launch {
                                        runCatching { hub.sessionStore.unarchiveSession(row.id) }
                                            .onFailure { actionError = it.message }
                                    }
                                }
                            } else null,
                            onDelete = if (!row.active) { { confirmDeleteSession = row } } else null,
                            searchSnippet = hit.snippet,
                            matchStart = hit.matchStart,
                            matchEnd = hit.matchEnd,
                        )
                    }
                }
                remoteSearchScannedScope?.takeIf { it.isNotBlank() }?.let { scopeNote ->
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
                // Normal Workbench mode
                if (pendingSessions.isNotEmpty()) {
                    item(key = "header-pending") {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.padding(top = 2.dp),
                        ) {
                            Surface(
                                color = MaterialTheme.colorScheme.primaryContainer,
                                shape = RoundedCornerShape(999.dp),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.4f)),
                            ) {
                                Text(
                                    "待审批 ${pendingSessions.sumOf { it.pendingRequestsCount }}",
                                    color = MaterialTheme.colorScheme.tertiary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                                )
                            }
                            Text(
                                "可直接允许，或附简短说明打回",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    items(pendingSessions, key = { "pending-${it.id}" }) { row ->
                        val request = row.pendingRequests.firstOrNull()
                        val reqKey = request?.let { "${row.id}:${it.id}" }
                        val busy = reqKey != null && busyRequests[reqKey] == true
                        PendingApprovalCard(
                            session = row,
                            busy = busy,
                            commandPreview = reqKey?.let { approvalPreviews[it] },
                            onOpen = { onOpenSession(row.id) },
                            onAllow = if (request != null && request.kind == "permission") {
                                {
                                    if (reqKey != null && busyRequests[reqKey] != true) {
                                        busyRequests[reqKey] = true
                                        actionError = null
                                        scope.launch {
                                            try {
                                                hub.session.api.approvePermission(row.id, request.id, ApprovePermissionRequest())
                                            } catch (cancelled: CancellationException) {
                                                throw cancelled
                                            } catch (failure: Exception) {
                                                actionError = failure.message ?: "审批提交失败，请进入窗口核对"
                                            } finally {
                                                busyRequests.remove(reqKey)
                                            }
                                        }
                                    }
                                }
                            } else null,
                            onDenyWithNote = if (request != null && request.kind == "permission") {
                                { note ->
                                    if (reqKey != null && busyRequests[reqKey] != true) {
                                        busyRequests[reqKey] = true
                                        actionError = null
                                        scope.launch {
                                            try {
                                                hub.session.api.denyPermission(row.id, request.id)
                                                val trimmed = note.trim()
                                                if (trimmed.isNotEmpty()) {
                                                    runCatching {
                                                        hub.session.api.sendMessage(
                                                            row.id,
                                                            SendMessageRequest(text = trimmed, localId = UUID.randomUUID().toString()),
                                                        )
                                                    }
                                                }
                                            } catch (cancelled: CancellationException) {
                                                throw cancelled
                                            } catch (failure: Exception) {
                                                actionError = failure.message ?: "打回提交失败，请进入窗口核对"
                                            } finally {
                                                busyRequests.remove(reqKey)
                                            }
                                        }
                                    }
                                }
                            } else null,
                        )
                    }
                }

                if (activeSessions.isNotEmpty()) {
                    item(key = "header-active") {
                        Text(
                            text = "正在运行 (${activeSessions.size})",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = if (pendingSessions.isNotEmpty()) 8.dp else 2.dp),
                        )
                    }
                    items(activeSessions, key = { "active-${it.id}" }) { row ->
                        SessionWindowRow(
                            session = row,
                            unread = LastSeenStore.isUnread(row, readState),
                            offline = offline,
                            showDirectory = true,
                            onOpen = { onOpenSession(row.id) },
                            onWatch = { onWatchSession(row.id) },
                            onTogglePin = {
                                scope.launch {
                                    runCatching { hub.sessionStore.setPinMode(row.id, if (row.pinned == true) "none" else "project") }
                                        .onFailure { actionError = it.message }
                                }
                            },
                            onRename = {
                                renameDraft = sessionShortTitle(row)
                                renameSession = row
                            },
                            onArchive = { requestArchive(row) },
                        )
                    }
                } else if (recentLocalOrStopped.isEmpty() && pendingSessions.isEmpty()) {
                    item(key = "empty-active") {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(16.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                if (filter.hasActiveFilters) "当前筛选条件下暂无窗口，可调整上方筛选查看全部。"
                                else "当前暂无会话，点击右下角「＋ 新窗口」或在「工作目录」续接电脑本地会话。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )
                        }
                    }
                }

                if (recentLocalOrStopped.isNotEmpty()) {
                    item(key = "header-recent") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp)
                                .clickable { showRecentStopped = !showRecentStopped },
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "近期会话与本地记录 (${recentLocalOrStopped.size})",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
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
                    val displayed = if (showRecentStopped) recentLocalOrStopped else recentLocalOrStopped.take(4)
                    items(displayed, key = { "recent-${it.id}" }) { row ->
                        SessionWindowRow(
                            session = row,
                            unread = LastSeenStore.isUnread(row, readState),
                            offline = offline,
                            showDirectory = true,
                            onOpen = { onOpenSession(row.id) },
                            onWatch = { onWatchSession(row.id) },
                            onTogglePin = {
                                scope.launch {
                                    runCatching { hub.sessionStore.setPinMode(row.id, if (row.pinned == true) "none" else "project") }
                                        .onFailure { actionError = it.message }
                                }
                            },
                            onRename = {
                                renameDraft = sessionShortTitle(row)
                                renameSession = row
                            },
                            onArchive = { requestArchive(row) },
                            onDelete = { confirmDeleteSession = row },
                        )
                    }
                }

                // Folded Archived section (FR-1.3: view / restore / permanently delete)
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
                        items(archivedSessions, key = { "archived-${it.id}" }) { row ->
                            SessionWindowRow(
                                session = row,
                                unread = false,
                                offline = offline,
                                showDirectory = true,
                                onOpen = { onOpenSession(row.id) },
                                onWatch = { onWatchSession(row.id) },
                                onTogglePin = {},
                                onArchive = null,
                                onUnarchive = {
                                    scope.launch {
                                        runCatching { hub.sessionStore.unarchiveSession(row.id) }
                                            .onSuccess { onShowSnackbar("已恢复「${sessionShortTitle(row)}」", null, null) }
                                            .onFailure { actionError = it.message ?: "恢复归档失败" }
                                    }
                                },
                                onDelete = { confirmDeleteSession = row },
                            )
                        }
                    }
                }
            }
        }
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
                                .onFailure { actionError = it.message ?: "重命名失败" }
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
                Text("「${sessionShortTitle(target)}」当前仍处于运行状态。归档将停止该会话并移入底部「已归档」分区，可随时恢复或永久删除。")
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

    // Permanent delete confirmation (non-active / archived sessions, zero 409 dead-end)
    confirmDeleteSession?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmDeleteSession = null },
            title = { Text("永久删除该会话记录？") },
            text = { Text("将永久删除「${sessionShortTitle(target)}」的对话历史，删除后不可恢复。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDeleteSession = null
                        scope.launch {
                            runCatching { hub.sessionStore.deleteSession(target.id) }
                                .onSuccess { onShowSnackbar("已永久删除「${sessionShortTitle(target)}」", null, null) }
                                .onFailure { actionError = it.message ?: "删除失败" }
                        }
                    },
                ) {
                    Text("永久删除", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDeleteSession = null }) { Text("取消") }
            },
        )
    }

    // Lightweight bulk cleanup for stopped historical sessions (FR-1.1, B15: never delete active sessions)
    if (confirmBulkCleanup) {
        val cleanupTargets = recentLocalOrStopped.filter { !it.active && it.pinned != true && it.globalPinned != true }
        AlertDialog(
            onDismissRequest = { confirmBulkCleanup = false },
            title = { Text("批量清理已停止历史会话？") },
            text = {
                Text("将清理当前筛选下 ${cleanupTargets.size} 条未置顶的已停止历史会话（正在运行与已置顶窗口不受影响）。")
            },
            confirmButton = {
                TextButton(
                    enabled = cleanupTargets.isNotEmpty(),
                    onClick = {
                        confirmBulkCleanup = false
                        scope.launch {
                            var cleaned = 0
                            for (item in cleanupTargets) {
                                runCatching { hub.sessionStore.deleteSession(item.id) }
                                    .onSuccess { cleaned++ }
                            }
                            onShowSnackbar("已清理 $cleaned 条历史会话", null, null)
                        }
                    },
                ) {
                    Text("确认清理", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmBulkCleanup = false }) { Text("取消") }
            },
        )
    }
}

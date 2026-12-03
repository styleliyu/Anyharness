package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SessionSummary
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/**
 * Unified Workbench tab:
 * Pure SSE-driven (RL-3 zero polling) real-time control board:
 * - Pending approvals pinned at top with optional inline deny note
 * - Active & recent substantive windows (empty shells automatically hidden)
 */
@Composable
internal fun WorkbenchTab(
    hub: HubGraph,
    searchQuery: String,
    onOpenSession: (String) -> Unit,
    onWatchSession: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val readState by hub.lastSeenStore.state.collectAsState()
    val scope = rememberCoroutineScope()
    val offline = machines.isNotEmpty() && machines.none { it.active }
    val busyRequests = remember { mutableStateMapOf<String, Boolean>() }
    var actionError by remember { mutableStateOf<String?>(null) }
    var showRecentStopped by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }

    val visibleSessions = remember(sessions, searchQuery) {
        val query = searchQuery.trim()
        sessions.filter { row ->
            isSubstantiveSession(row) && (
                query.isEmpty() ||
                    sessionShortTitle(row).contains(query, ignoreCase = true) ||
                    sessionDirectoryName(row)?.contains(query, ignoreCase = true) == true ||
                    agentDisplayName(row.metadata?.flavor).contains(query, ignoreCase = true)
                )
        }
    }

    val pendingSessions = remember(visibleSessions) {
        visibleSessions
            .filter { it.active && it.pendingRequestsCount > 0 }
            .sortedBy { it.pendingRequests.firstOrNull()?.since ?: it.updatedAt }
    }
    val activeSessions = remember(visibleSessions) {
        visibleSessions
            .filter { it.active && it.pendingRequestsCount == 0 }
            .sortedWith(
                compareByDescending<SessionSummary> { it.pinned == true || it.globalPinned == true }
                    .thenBy { if (it.thinking) 0 else 1 }
                    .thenByDescending { it.updatedAt },
            )
    }
    val recentLocalOrStopped = remember(visibleSessions) {
        visibleSessions
            .filter { !it.active && it.hasConversationContent }
            .sortedWith(
                compareByDescending<SessionSummary> { it.pinned == true || it.globalPinned == true }
                    .thenByDescending { it.updatedAt },
            )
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

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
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

        item(key = "header-active") {
            Text(
                text = "正在运行与活跃窗口 (${activeSessions.size})",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = if (pendingSessions.isNotEmpty()) 8.dp else 2.dp),
            )
        }
        if (activeSessions.isEmpty()) {
            item(key = "empty-active") {
                Surface(
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        if (visibleSessions.isEmpty()) "当前暂无活跃窗口，点击右下角「＋ 新窗口」或在「工作目录」续接电脑本地会话。"
                        else "当前没有运行中的窗口；可在下方继续近期会话或新建窗口。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
        } else {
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
                    onArchive = {
                        scope.launch {
                            runCatching { hub.sessionStore.archiveSession(row.id) }
                                .onFailure { actionError = it.message }
                        }
                    },
                )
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
                    onArchive = {
                        scope.launch {
                            runCatching { hub.sessionStore.archiveSession(row.id) }
                                .onFailure { actionError = it.message }
                        }
                    },
                )
            }
        }
    }
}

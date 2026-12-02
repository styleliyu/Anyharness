package app.hapi.companion.feature.home

import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.HarnessProject
import app.hapi.protocol.wire.HarnessProjectImportEntry
import app.hapi.protocol.wire.HarnessProjectImportRequest
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SessionSummary
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/** Shared compact Agent identity micro-badge (AGY / Codex / DSH / ...). */
@Composable
internal fun AgentFlavorBadge(flavor: String?, modifier: Modifier = Modifier) {
    val tint = agentBadgeColor(flavor)
    Surface(
        modifier = modifier,
        color = tint.copy(alpha = 0.14f),
        shape = RoundedCornerShape(6.dp),
        border = BorderStroke(0.75.dp, tint.copy(alpha = 0.32f)),
    ) {
        Text(
            text = agentDisplayName(flavor),
            color = tint,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

@Composable
internal fun SessionOriginBadge(origin: String?, modifier: Modifier = Modifier) {
    val label = when (origin) {
        "local-gui" -> "本地桌面"
        "local-cli" -> "本地 CLI"
        else -> null
    } ?: return
    Surface(
        modifier = modifier,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = RoundedCornerShape(6.dp),
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Text(
            text = label,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            fontSize = 10.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.5.dp),
        )
    }
}

private fun formatRelativeTime(timestampMs: Long?): String {
    if (timestampMs == null || timestampMs <= 0L) return ""
    val now = System.currentTimeMillis()
    if (now - timestampMs < 60_000L) return "刚刚"
    return DateUtils.getRelativeTimeSpanString(
        timestampMs,
        now,
        DateUtils.MINUTE_IN_MILLIS,
        DateUtils.FORMAT_ABBREV_RELATIVE,
    ).toString()
}

private fun isSubstantiveSession(session: SessionSummary): Boolean =
    session.metadata?.lifecycleState != "archived" &&
        (session.hasConversationContent || session.active || session.pendingRequestsCount > 0)

/**
 * Unified Workbench tab (PRD #fr-3 §4.2 & DESIGN #arch-mobile-home §5.2):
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

@Composable
private fun PendingApprovalCard(
    session: SessionSummary,
    busy: Boolean,
    onOpen: () -> Unit,
    onAllow: (() -> Unit)?,
    onDenyWithNote: ((String) -> Unit)?,
) {
    val request = session.pendingRequests.firstOrNull()
    val dirName = sessionDirectoryName(session)
    val isInput = request?.kind == "input" || "input" in session.pendingRequestKinds
    var denyNote by remember(session.id, request?.id) { mutableStateOf("") }

    Surface(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.5f)),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    sessionShortTitle(session),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                AgentFlavorBadge(session.metadata?.flavor)
            }
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                ) {
                    Text(
                        if (isInput) "等待你的回答" else "请求执行：${request?.tool ?: "权限确认"}",
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = if (isInput) FontFamily.Default else FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    dirName?.let {
                        Text(
                            it,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                }
            }
            if (onDenyWithNote != null && onAllow != null) {
                OutlinedTextField(
                    value = denyNote,
                    onValueChange = { denyNote = it },
                    singleLine = true,
                    placeholder = {
                        Text(
                            "可选：补充打回或修改要求…",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    textStyle = MaterialTheme.typography.bodySmall,
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = MaterialTheme.colorScheme.tertiary,
                        unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
            ) {
                if (onDenyWithNote != null && onAllow != null) {
                    OutlinedButton(
                        enabled = !busy,
                        onClick = { onDenyWithNote(denyNote) },
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.5f)),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                    ) {
                        Text(if (denyNote.isNotBlank()) "附言打回" else "打回")
                    }
                    Button(
                        enabled = !busy,
                        onClick = onAllow,
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.secondary,
                            contentColor = MaterialTheme.colorScheme.onSecondary,
                        ),
                        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 6.dp),
                    ) {
                        Text(if (busy) "提交中…" else "允许执行")
                    }
                } else {
                    Button(
                        onClick = onOpen,
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary,
                        ),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                    ) {
                        Text("进入回答")
                    }
                }
            }
        }
    }
}

@Composable
internal fun SessionWindowRow(
    session: SessionSummary,
    unread: Boolean,
    offline: Boolean,
    showDirectory: Boolean,
    onOpen: () -> Unit,
    onWatch: () -> Unit,
    onTogglePin: () -> Unit,
    onArchive: () -> Unit,
) {
    val status = sessionDisplayStatus(session, offline)
    val dirName = sessionDirectoryName(session)
    val branch = session.metadata?.worktree?.branch?.takeIf { it.isNotBlank() }
    val relTime = formatRelativeTime(session.updatedAt.takeIf { it > 0 } ?: session.lastUserMessageAt ?: session.createdAt)
    var menuOpen by remember(session.id) { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen),
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(
            0.9.dp,
            if (status.priority == 0) MaterialTheme.colorScheme.tertiary.copy(alpha = 0.5f)
            else MaterialTheme.colorScheme.outlineVariant,
        ),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 11.dp, bottom = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (unread) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(MaterialTheme.colorScheme.tertiary))
                    }
                    if (session.pinned == true || session.globalPinned == true) {
                        Text("★", color = MaterialTheme.colorScheme.tertiary, fontSize = 12.sp)
                    }
                    Text(
                        text = sessionShortTitle(session),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    AgentFlavorBadge(session.metadata?.flavor)
                    SessionOriginBadge(session.metadata?.sessionOrigin)
                    Text(
                        text = status.label,
                        color = status.color,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                    if (showDirectory && dirName != null) {
                        Text("·", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
                        Text(
                            text = if (branch != null) "$dirName · $branch" else dirName,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    } else if (branch != null) {
                        Text("· $branch", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.5.sp, maxLines = 1)
                    }
                    if (relTime.isNotEmpty()) {
                        Text("· $relTime", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, maxLines = 1)
                    }
                }
            }
            Box {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(Icons.Default.MoreVert, contentDescription = "更多操作", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    DropdownMenuItem(text = { Text("在灵动岛中关注") }, onClick = { menuOpen = false; onWatch() })
                    DropdownMenuItem(
                        text = { Text(if (session.pinned == true) "取消置顶" else "置顶") },
                        onClick = { menuOpen = false; onTogglePin() },
                    )
                    DropdownMenuItem(text = { Text("归档窗口") }, onClick = { menuOpen = false; onArchive() })
                }
            }
        }
    }
}

private data class DirectoryItem(
    val key: String,
    val machineId: String,
    val path: String,
    val displayName: String,
    val project: HarnessProject?,
)

private val PRIMARY_FLAVOR_ORDER = listOf("agy", "codex", "dsh")

/**
 * Working Directories tab (PRD #fr-3 §4.2 & DESIGN #arch-mobile-home §5.2):
 * - Deduplicated workspace cards aligned with Desktop auto-discovery
 * - Inside a directory: single clean header (no double topbar/double FAB),
 *   active & local CLI/GUI windows grouped cleanly by Agent (AGY / Codex / DSH),
 *   and stopped historical sessions folded into an expandable bottom drawer.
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
    modifier: Modifier = Modifier,
) {
    val state by hub.projectStore.state.collectAsState()
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val readState by hub.lastSeenStore.state.collectAsState()
    val scope = rememberCoroutineScope()

    var importing by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var importMachineId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var importPath by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var subDirectories by remember { mutableStateOf<List<String>>(emptyList()) }
    var browsing by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var importingOperationId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var showStoppedHistory by rememberSaveable(hub.hubUrl, selectedDirectoryKey) { mutableStateOf(false) }

    val offline = machines.isNotEmpty() && machines.none { it.active }

    // One-shot refresh on mount (zero periodic polling, RL-3).
    LaunchedEffect(hub) { hub.projectStore.refresh() }

    LaunchedEffect(importMachineId, importPath, importing) {
        actionError = null
        subDirectories = emptyList()
        val machineId = importMachineId
        val path = importPath
        if (!importing || machineId == null || path == null) return@LaunchedEffect
        browsing = true
        try {
            val result = hub.session.api.listMachineDirectory(machineId, path)
            if (!result.success) error(result.error ?: "无法读取目录")
            val separator = if (path.contains('\\')) "\\" else "/"
            subDirectories = result.entries.orEmpty()
                .filter { it.type == "directory" }
                .map { path.trimEnd('/', '\\') + separator + it.name }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            actionError = failure.message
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

    // Deduplicated physical directories from Hub projects + live/local sessions.
    val directoryItems = remember(state.snapshot.projects, sessions) {
        val map = LinkedHashMap<String, DirectoryItem>()
        state.snapshot.projects.forEach { proj ->
            val key = "${proj.machineId}::${proj.path.replace('\\', '/').trimEnd('/').lowercase()}"
            map[key] = DirectoryItem(key, proj.machineId, proj.path, proj.displayName, proj)
        }
        sessions.filter(::isSubstantiveSession).forEach { row ->
            val mId = row.metadata?.machineId ?: return@forEach
            val path = sessionDirectoryPath(row) ?: return@forEach
            val key = "$mId::${path.replace('\\', '/').trimEnd('/').lowercase()}"
            if (key !in map && map.values.none { it.machineId == mId && isPathWithinDirectory(path, it.path) }) {
                val name = path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifEmpty { path }
                map[key] = DirectoryItem(key, mId, path, name, null)
            }
        }
        map.values.toList()
    }

    val sessionsByDir = remember(directoryItems, sessions) {
        val substantive = sessions.filter(::isSubstantiveSession)
        directoryItems.associate { dir ->
            val matched = substantive.filter { row ->
                row.metadata?.machineId == dir.machineId &&
                    sessionDirectoryPath(row)?.let { isPathWithinDirectory(it, dir.path) } == true
            }.sortedWith(
                compareByDescending<SessionSummary> { it.pinned == true }
                    .thenBy { sessionDisplayStatus(it, offline).priority }
                    .thenByDescending { it.updatedAt },
            )
            dir.key to matched
        }
    }

    val selectedDir = directoryItems.find { it.key == selectedDirectoryKey }

    Column(modifier = modifier.fillMaxSize()) {
        if (state.loading || browsing) LinearProgressIndicator(Modifier.fillMaxWidth())
        (actionError ?: state.error)?.let {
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
                            onSelectDirectoryKey("${imported.machineId}::${imported.path.replace('\\', '/').trimEnd('/').lowercase()}")
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            actionError = failure.message
                        }
                    }
                },
            )
        } else if (selectedDir == null) {
            val filteredDirs = remember(directoryItems, searchQuery) {
                val q = searchQuery.trim()
                if (q.isEmpty()) directoryItems
                else directoryItems.filter { it.displayName.contains(q, true) || it.path.contains(q, true) }
            }
            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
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
                                Text("暂未同步到开放目录", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                                Text(
                                    "Windows 底座启动后会自动同步本机 AGY / Codex / DSH 的项目目录；也可手动补充一个电脑目录。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                TextButton(onClick = { importing = true; actionError = null; importingOperationId = null }) {
                                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("手动补充目录")
                                }
                            }
                        }
                    }
                }
                items(filteredDirs, key = { it.key }) { dir ->
                    val dirSessions = sessionsByDir[dir.key].orEmpty()
                    val pendingCount = dirSessions.sumOf { if (it.active) it.pendingRequestsCount else 0 }
                    val runningCount = dirSessions.count { it.active && it.thinking }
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
                                    fontFamily = FontFamily.Serif,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (pendingCount > 0) {
                                    Text("$pendingCount 待批", color = MaterialTheme.colorScheme.tertiary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                } else if (runningCount > 0) {
                                    Text("$runningCount 执行中", color = AnyHarnessColors.Sage, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                } else {
                                    Text("${dirSessions.size} 窗口", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
                                }
                            }
                            Text(
                                dir.path,
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = FontFamily.Monospace,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.MiddleEllipsis,
                            )
                            if (flavors.isNotEmpty()) {
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    flavors.forEach { flavor -> AgentFlavorBadge(flavor) }
                                }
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
            // Directory Detail View: Single clean header (HomeTopBar & FAB hidden), grouped by Agent.
            val allDirSessions = sessionsByDir[selectedDir.key].orEmpty()
            val q = searchQuery.trim()
            val matchingSessions = remember(allDirSessions, q) {
                if (q.isEmpty()) allDirSessions
                else allDirSessions.filter { sessionShortTitle(it).contains(q, ignoreCase = true) }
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
                            selectedDir.path,
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.MiddleEllipsis,
                        )
                    }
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

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 36.dp),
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
                                    "点击右上角「＋ 新窗口」发起任务，或在电脑端用 AGY / Codex / DSH 打开此目录后自动归组至此。",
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
                                text = "${groupSessions.size} 个活跃 / 本地窗口",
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
        }
    }
}

@Composable
private fun ImportDirectoryBrowser(
    machines: List<app.hapi.protocol.wire.Machine>,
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
                    headlineContent = { Text(value.metadata?.displayName ?: value.metadata?.host ?: value.id) },
                    supportingContent = { Text(if (value.active) "点击浏览电脑开放目录" else "电脑离线") },
                    modifier = Modifier.clickable(enabled = value.active) { onSelectMachine(value.id) },
                )
            }
            if (machines.isEmpty()) {
                item { Text("没有已连接的电脑，请先在电脑启动底座并配对。", Modifier.padding(16.dp)) }
            }
        }
    } else {
        val roots = machine.metadata?.workspaceRoots.orEmpty()
        if (roots.isEmpty()) {
            Text("电脑尚未开放可浏览目录，请在 Windows 底座的「工作目录与窗口」中确认。", Modifier.padding(16.dp))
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

package app.hapi.companion.feature.home

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.companion.ui.theme.LocalHapiExtendedColors
import app.hapi.protocol.wire.SessionSummary

/** Shared compact Agent brand badge with vector icon (AGY / Codex / DSH / ...). */
@Composable
internal fun AgentFlavorBadge(
    flavor: String?,
    modifier: Modifier = Modifier,
    showLabel: Boolean = true,
) {
    if (!showLabel) {
        AgentFlavorIcon(flavor = flavor, modifier = modifier.size(16.dp).clearAndSetSemantics {
            contentDescription = agentDisplayName(flavor)
        })
        return
    }
    val tint = if (LocalHapiExtendedColors.current.isDark) {
        MaterialTheme.colorScheme.onSurfaceVariant
    } else {
        agentBadgeColor(flavor)
    }
    Surface(
        modifier = modifier,
        color = tint.copy(alpha = 0.12f),
        shape = RoundedCornerShape(6.dp),
        border = BorderStroke(0.6.dp, tint.copy(alpha = 0.28f)),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
        ) {
            AgentFlavorIcon(flavor = flavor, modifier = Modifier.size(13.dp))
            Text(
                text = agentDisplayName(flavor),
                color = MaterialTheme.colorScheme.onSurface,
                fontSize = 10.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
        }
    }
}

@Composable
internal fun SessionOriginBadge(origin: String?, modifier: Modifier = Modifier) {
    val label = when (origin) {
        "local-gui" -> "电脑桌面"
        "local-cli" -> "电脑终端"
        else -> null
    } ?: return
    Text(label, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelSmall, maxLines = 1)
}

private val activityTime = DateTimeFormatter.ofPattern("M月d日 HH:mm")

internal fun formatActivityTime(epoch: Long) = Instant.ofEpochMilli(epoch).atZone(ZoneId.systemDefault()).format(activityTime)

internal fun formatRelativeTime(timestampMs: Long?): String {
    if (timestampMs == null || timestampMs <= 0L) return ""
    val minutes = (System.currentTimeMillis() - timestampMs) / 60_000L
    return when {
        minutes < 1 -> "刚刚"
        minutes < 60 -> "${minutes}分钟前"
        minutes < 1440 -> "${minutes / 60}小时前"
        minutes < 10080 -> "${minutes / 1440}天前"
        else -> Instant.ofEpochMilli(timestampMs).atZone(ZoneId.systemDefault()).toLocalDate().toString()
    }
}

internal fun isSubstantiveSession(session: SessionSummary): Boolean =
    session.metadata?.lifecycleState != "archived" &&
        (session.hasConversationContent || session.active || session.pendingRequestsCount > 0 ||
            session.futureScheduledMessageCount > 0 || session.backgroundTaskCount > 0)

@Composable
internal fun SessionActivity(session: SessionSummary) {
    val progress = session.todoProgress?.takeIf { it.total > 0 && it.completed in 0..it.total }
    val details = buildList {
        if (progress != null) add("待办 ${progress.completed}/${progress.total}")
        if (!session.active && session.pendingRequestsCount > 0) add("${session.pendingRequestsCount} 项请求需重新核对")
        if (session.backgroundTaskCount > 0) add("后台任务 ${session.backgroundTaskCount}")
        if (session.futureScheduledMessageCount > 0) {
            val time = session.nextScheduledAt?.takeIf { it > 0L }?.let(::formatActivityTime)
            add("计划发送 ${session.futureScheduledMessageCount} 条" + (time?.let { " · $it" } ?: ""))
        }
    }
    if (details.isEmpty()) return
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (progress != null) {
            LinearProgressIndicator(
                progress = { progress.completed.toFloat() / progress.total },
                modifier = Modifier.width(66.dp),
                color = MaterialTheme.colorScheme.secondary,
                trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
            )
        }
        Text(details.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
    onNewInDirectory: (() -> Unit)? = null,
    onRename: (() -> Unit)? = null,
    onArchive: (() -> Unit)? = null,
    onUnarchive: (() -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
    followUp: FollowUpAction? = null,
    showFlavorBadge: Boolean = true,
    searchSnippet: String? = null,
    matchStart: Int = -1,
    matchEnd: Int = -1,
    onConfiguration: (() -> Unit)? = null,
) {
    val status = sessionDisplayStatus(session, offline)
    val shortTitle = sessionShortTitle(session)
    val rawDirName = sessionDirectoryName(session)
    // Suppress redundant dir subtitle when title already equals directory name (e.g. DLH · DLH, #17)
    val dirName = rawDirName?.takeIf { !it.equals(shortTitle, ignoreCase = true) }
    val branch = session.metadata?.worktree?.branch?.takeIf { it.isNotBlank() }
    val relTime = formatRelativeTime(session.updatedAt.takeIf { it > 0 } ?: session.lastUserMessageAt ?: session.createdAt)
    var menuOpen by remember(session.id) { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 2.dp, top = 7.dp, bottom = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (unread) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(MaterialTheme.colorScheme.tertiary))
                    }
                    if (session.pinned == true || session.globalPinned == true) {
                        Text("★", color = MaterialTheme.colorScheme.tertiary, fontSize = 12.sp)
                    }
                    Text(
                        text = shortTitle,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (relTime.isNotEmpty()) {
                        Text(relTime, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                val compact = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp < 370 ||
                    androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.2f
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (showFlavorBadge) {
                        val flavor = session.metadata?.flavor
                        val icon = if (compact) Modifier.clearAndSetSemantics {
                            contentDescription = agentDisplayName(flavor)
                        } else Modifier
                        AgentFlavorIcon(flavor = flavor, modifier = icon.size(14.dp))
                        if (!compact) Text(
                            agentDisplayName(flavor), style = MaterialTheme.typography.labelSmall,
                            maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 100.dp),
                        )
                    }
                    if (!compact) SessionOriginBadge(session.metadata?.sessionOrigin)
                    Text(
                        text = status.label,
                        color = when {
                            status.priority == 0 -> MaterialTheme.colorScheme.primary
                            status.priority == 1 -> MaterialTheme.colorScheme.secondary
                            else -> MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        style = MaterialTheme.typography.labelMedium,
                        maxLines = 1,
                    )
                    val contextTail = listOfNotNull(dirName.takeIf { showDirectory }, branch).joinToString(" · ")
                    if (contextTail.isNotEmpty()) {
                        Text(
                            text = contextTail,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.MiddleEllipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
                if (!WorkbenchSearchMerger.isArchived(session)) SessionActivity(session)
                if (!searchSnippet.isNullOrBlank()) {
                    val accent = MaterialTheme.colorScheme.tertiary
                    val highlighted = remember(searchSnippet, matchStart, matchEnd, accent) {
                        buildAnnotatedString {
                            if (matchStart in 0 until searchSnippet.length && matchEnd in (matchStart + 1)..searchSnippet.length) {
                                append(searchSnippet.substring(0, matchStart))
                                withStyle(SpanStyle(color = accent, fontWeight = FontWeight.SemiBold)) {
                                    append(searchSnippet.substring(matchStart, matchEnd))
                                }
                                append(searchSnippet.substring(matchEnd))
                            } else {
                                append(searchSnippet)
                            }
                        }
                    }
                    Text(
                        text = highlighted,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (followUp?.marked == true) FollowUpButton(followUp)
            Box {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(Icons.Default.MoreVert, contentDescription = "更多操作", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    if (followUp != null) {
                        DropdownMenuItem(
                            text = { Text(followUp.label) },
                            onClick = { menuOpen = false; followUp.open() },
                        )
                    }
                    if (onConfiguration != null) {
                        DropdownMenuItem(
                            text = { Text("会话设置") },
                            onClick = { menuOpen = false; onConfiguration() },
                        )
                    }
                    if (onUnarchive == null) {
                        if (onNewInDirectory != null && !session.metadata?.machineId.isNullOrBlank() &&
                            !session.metadata?.path.isNullOrBlank()) {
                            DropdownMenuItem(
                                text = { Text("在同一目录新建任务") },
                                onClick = { menuOpen = false; onNewInDirectory() },
                            )
                        }
                        DropdownMenuItem(text = { Text("在灵动岛中关注") }, onClick = { menuOpen = false; onWatch() })
                        DropdownMenuItem(
                            text = {
                                Text(when {
                                    session.globalPinned == true -> "取消全局置顶"
                                    session.pinned == true -> "取消目录置顶"
                                    else -> "目录置顶"
                                })
                            },
                            onClick = { menuOpen = false; onTogglePin() },
                        )
                        if (onRename != null) {
                            DropdownMenuItem(text = { Text("重命名") }, onClick = { menuOpen = false; onRename() })
                        }
                    }
                    if (onArchive != null && session.metadata?.lifecycleState != "archived") {
                        DropdownMenuItem(text = { Text("归档窗口") }, onClick = { menuOpen = false; onArchive() })
                    }
                    if (onUnarchive != null) {
                        DropdownMenuItem(text = { Text("恢复归档") }, onClick = { menuOpen = false; onUnarchive() })
                    }
                    if (onDelete != null && !session.active) {
                        DropdownMenuItem(
                            text = { Text("永久删除", color = MaterialTheme.colorScheme.error) },
                            onClick = { menuOpen = false; onDelete() },
                        )
                    }
                }
            }
        }
    }
}

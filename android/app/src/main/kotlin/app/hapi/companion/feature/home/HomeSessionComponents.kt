package app.hapi.companion.feature.home

import android.text.format.DateUtils
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.protocol.wire.SessionSummary

/** Shared compact Agent brand badge with vector icon (AGY / Codex / DSH / ...). */
@Composable
internal fun AgentFlavorBadge(
    flavor: String?,
    modifier: Modifier = Modifier,
    showLabel: Boolean = true,
) {
    if (!showLabel) {
        AgentFlavorIcon(flavor = flavor, modifier = modifier.size(16.dp))
        return
    }
    val tint = agentBadgeColor(flavor)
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
                color = tint,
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

internal fun formatRelativeTime(timestampMs: Long?): String {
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

internal fun isSubstantiveSession(session: SessionSummary): Boolean =
    session.metadata?.lifecycleState != "archived" &&
        (session.hasConversationContent || session.active || session.pendingRequestsCount > 0)

@Composable
internal fun PendingApprovalCard(
    session: SessionSummary,
    busy: Boolean,
    commandPreview: String? = null,
    onOpen: () -> Unit,
    onAllow: (() -> Unit)?,
    onDenyWithNote: ((String) -> Unit)?,
) {
    val request = session.pendingRequests.firstOrNull()
    val dirName = sessionDirectoryName(session)
    val isInput = request?.kind == "input" || "input" in session.pendingRequestKinds
    var denyNote by remember(session.id, request?.id) { mutableStateOf("") }
    val previewLine = when {
        isInput -> "等待你的回答"
        !commandPreview.isNullOrBlank() -> "${request?.tool ?: "工具"} · $commandPreview"
        else -> "请求执行：${request?.tool ?: "权限确认"}"
    }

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
                if (session.pendingRequestsCount > 1) {
                    Surface(
                        color = MaterialTheme.colorScheme.primaryContainer,
                        shape = RoundedCornerShape(6.dp),
                    ) {
                        Text(
                            text = "1/${session.pendingRequestsCount}",
                            color = MaterialTheme.colorScheme.tertiary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                    }
                }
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
                        previewLine,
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
    onRename: (() -> Unit)? = null,
    onArchive: (() -> Unit)? = null,
    onUnarchive: (() -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
    showFlavorBadge: Boolean = true,
    searchSnippet: String? = null,
    matchStart: Int = -1,
    matchEnd: Int = -1,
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
                        text = shortTitle,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                val isLargeFont = androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.25f
                val compactStatusLabel = if (isLargeFont && status.label.startsWith("休眠")) "休眠" else status.label
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (showFlavorBadge) {
                        AgentFlavorBadge(session.metadata?.flavor)
                    }
                    if (!isLargeFont) {
                        SessionOriginBadge(session.metadata?.sessionOrigin)
                    }
                    Text(
                        text = compactStatusLabel,
                        color = status.color,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        softWrap = false,
                    )
                    val contextTail = buildString {
                        if (showDirectory && dirName != null) {
                            append(dirName)
                            if (branch != null) append(" · $branch")
                        } else if (branch != null) {
                            append(branch)
                        }
                    }
                    if (contextTail.isNotEmpty()) {
                        Text(
                            text = "· $contextTail",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                    if (relTime.isNotEmpty()) {
                        Text(
                            text = "· $relTime",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 11.sp,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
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
            Box {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(Icons.Default.MoreVert, contentDescription = "更多操作", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    if (onUnarchive == null) {
                        DropdownMenuItem(text = { Text("在灵动岛中关注") }, onClick = { menuOpen = false; onWatch() })
                        DropdownMenuItem(
                            text = { Text(if (session.pinned == true) "取消置顶" else "置顶") },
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

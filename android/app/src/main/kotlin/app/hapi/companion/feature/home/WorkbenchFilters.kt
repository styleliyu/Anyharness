package app.hapi.companion.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.taskwatch.normalizeAgentFilters

internal fun agentFilterOptions(
    flavors: List<Pair<String?, String>>,
    selected: Set<String>,
): List<Pair<String?, String>> {
    val available = normalizeAgentFilters(flavors.mapNotNull { it.first })
    val options = flavors.filter { it.first == null || it.first in available }
    // A persisted filter must remain removable if the next Hub has a different catalog.
    return options + (selected - available).sorted().map { it to it }
}

@Composable
internal fun WorkbenchFilters(
    filter: WorkbenchFilterState,
    flavors: List<Pair<String?, String>>,
    unreadCount: Int,
    cleanupCount: Int,
    onAgent: (String?) -> Unit,
    onUnread: () -> Unit,
    onTime: (SearchTimeWindow) -> Unit,
    onMarkRead: () -> Unit,
    onCleanup: () -> Unit,
) {
    val agents = filter.selectedFlavors
    val options = remember(flavors, agents) { agentFilterOptions(flavors, agents) }
    fun picked(key: String?) = if (key == null) agents.isEmpty() else key in agents
    val style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val slot = (maxWidth - 15.dp) / (options.size + 2.25f)
        val inline = options.size <= 4 && density.fontScale < 1.2f && slot >= 50.dp &&
            options.all { (_, label) -> measurer.measure(label, style).size.width <= with(density) { (slot - 6.dp).toPx() } }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            if (inline) {
                options.forEach { (key, label) ->
                    FilterAction(Modifier.weight(1f), label, picked(key), if (key == null) "全部 Agent" else label) {
                        onAgent(key)
                    }
                }
            } else {
                Box(Modifier.weight(1.55f)) {
                    var open by remember { mutableStateOf(false) }
                    val selection = options.filter { it.first in agents }.map { it.second }
                    val label = when (selection.size) {
                        0 -> "全部 Agent"
                        1 -> selection.first()
                        else -> "Agent · ${selection.size}"
                    }
                    val description = if (agents.isEmpty()) "全部 Agent" else "筛选 Agent，已选 ${selection.joinToString("、")}"
                    FilterAction(Modifier.fillMaxWidth(), label, agents.isNotEmpty(), description, menu = true) { open = true }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        options.forEach { (key, name) ->
                            FilterMenuItem(if (key == null) "全部 Agent" else name, picked(key)) {
                                onAgent(key)
                                if (key == null) open = false
                            }
                        }
                    }
                }
            }
            FilterAction(Modifier.weight(1f), "未读", filter.onlyUnread, "未读", onClick = onUnread)
            Box(Modifier.weight(1.25f)) {
                var open by remember { mutableStateOf(false) }
                val time = filter.timeWindow
                val label = when (time) {
                    SearchTimeWindow.ALL -> "更多"
                    SearchTimeWindow.TODAY -> "24h"
                    SearchTimeWindow.SEVEN_DAYS -> "近7天"
                }
                FilterAction(Modifier.fillMaxWidth(), label, time != SearchTimeWindow.ALL,
                    "更多筛选和列表操作，${time.menuTitle}", menu = true) { open = true }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    SearchTimeWindow.entries.forEach { window ->
                        FilterMenuItem(window.menuTitle, window == time) { open = false; onTime(window) }
                    }
                    HorizontalDivider()
                    DropdownMenuItem(
                        text = { Text("当前列表标已读 · $unreadCount") }, enabled = unreadCount > 0,
                        onClick = { open = false; onMarkRead() },
                    )
                    DropdownMenuItem(
                        text = { Text("清理历史 · $cleanupCount") }, enabled = cleanupCount >= 2,
                        onClick = { open = false; onCleanup() },
                    )
                }
            }
        }
    }
}

private val SearchTimeWindow.menuTitle get() = if (this == SearchTimeWindow.TODAY) "近 24 小时" else labelZh

@Composable
private fun FilterMenuItem(label: String, active: Boolean, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label) },
        modifier = Modifier.semantics { selected = active },
        trailingIcon = { if (active) Icon(Icons.Default.Check, null) },
        onClick = onClick,
    )
}

@Composable
private fun FilterAction(
    modifier: Modifier,
    label: String,
    active: Boolean,
    description: String,
    menu: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val color = if (active) colors.onPrimaryContainer else colors.onSurfaceVariant
    val shape = RoundedCornerShape(8.dp)
    Box(
        modifier.heightIn(min = 48.dp).clip(shape).clickable(role = Role.Button, onClick = onClick)
            .semantics { selected = active },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.fillMaxWidth().background(if (active) colors.primaryContainer else colors.surfaceContainerLow, shape)
                .heightIn(min = 32.dp).padding(horizontal = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
        ) {
            Text(
                label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = color,
                modifier = Modifier.weight(1f, fill = false).clearAndSetSemantics { contentDescription = description },
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            if (menu) Icon(Icons.Default.KeyboardArrowDown, null, Modifier.size(16.dp), tint = color)
        }
    }
}

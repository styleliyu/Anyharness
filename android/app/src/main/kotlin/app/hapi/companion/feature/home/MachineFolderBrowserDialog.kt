package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.directorybrowser.RemoteDirectoryBreadcrumb
import app.hapi.companion.feature.directorybrowser.RemoteDirectoryPath
import app.hapi.companion.feature.files.FolderGlyph
import app.hapi.companion.ui.components.SyncDialogSystemBars
import app.hapi.protocol.wire.MachineDirectoryEntry
import app.hapi.protocol.wire.MachineListDirectoryResponse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@Composable
internal fun MachineFolderBrowserDialog(
    hub: HubGraph,
    machineId: String,
    initialPath: String,
    isCurrent: () -> Boolean,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
) {
    key(hub) {
        MachineFolderPicker(
            machineId = machineId,
            initialPath = initialPath,
            isCurrent = isCurrent,
            listDirectory = { id, path -> hub.session.api.listMachineDirectory(id, path, includeHidden = false) },
            onDismiss = onDismiss,
            onSelect = onSelect,
        )
    }
}

// A retry or return to the same path must invalidate every callback from its previous listing.
private class FolderRequest(val path: String)

@Composable
internal fun MachineFolderPicker(
    machineId: String,
    initialPath: String,
    isCurrent: () -> Boolean,
    listDirectory: suspend (String, String) -> MachineListDirectoryResponse,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
) {
    var activeRequest by remember(machineId, initialPath) { mutableStateOf(FolderRequest(initialPath)) }
    val request = activeRequest
    val trail = remember(request) { machineFolderBreadcrumbs(request.path) }
    val parent = trail.getOrNull(trail.lastIndex - 1)
    var listing by remember(request) { mutableStateOf<MachineFolderListing>(MachineFolderListing.Loading) }
    var filter by remember(request) { mutableStateOf("") }
    val loaded = listing is MachineFolderListing.Loaded

    fun canAct(): Boolean {
        if (request !== activeRequest) return false
        if (isCurrent()) return true
        listing = MachineFolderListing.SelectionChanged
        return false
    }

    fun navigate(path: String) {
        if (canAct()) activeRequest = FolderRequest(path)
    }

    LaunchedEffect(request) {
        listing = readMachineFolders(isCurrent = { request === activeRequest && isCurrent() }) {
            listDirectory(machineId, request.path)
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "选择电脑目录",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    enabled = parent != null && listing != MachineFolderListing.SelectionChanged,
                    onClick = { parent?.let { navigate(it.path) } },
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                ) {
                    Text("↑ 上级", style = MaterialTheme.typography.labelMedium)
                }
            }
        },
        text = {
            SyncDialogSystemBars()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                FolderBreadcrumbs(trail, enabled = listing != MachineFolderListing.SelectionChanged, onNavigate = ::navigate)
                OutlinedTextField(
                    value = filter,
                    onValueChange = { filter = it },
                    modifier = Modifier.fillMaxWidth(),
                    enabled = loaded,
                    singleLine = true,
                    placeholder = { Text("过滤当前目录文件夹…", style = MaterialTheme.typography.bodySmall) },
                    textStyle = MaterialTheme.typography.bodySmall,
                )
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth().height(320.dp),
                ) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        when (val state = listing) {
                            MachineFolderListing.Loading -> {
                                var delayed by remember(request) { mutableStateOf(false) }
                                LaunchedEffect(request) {
                                    delay(150)
                                    delayed = true
                                }
                                if (delayed) {
                                    LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp).align(Alignment.TopCenter))
                                    Text("正在读取电脑文件夹…", style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            MachineFolderListing.Failed -> Column(
                                modifier = Modifier.padding(16.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                Text(DIRECTORY_READ_ISSUE, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                                TextButton(onClick = { navigate(request.path) }) { Text("重试") }
                            }
                            MachineFolderListing.SelectionChanged -> Text(
                                "当前电脑或账号已更改，请返回工作台重新选择。",
                                modifier = Modifier.padding(16.dp),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                            )
                            is MachineFolderListing.Loaded -> FolderRows(state.folders, filter.trim()) { name ->
                                navigate(RemoteDirectoryPath.join(request.path, name))
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                enabled = loaded,
                onClick = {
                    if (canAct() && listing is MachineFolderListing.Loaded) onSelect(request.path)
                },
            ) { Text("选择此目录") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

@Composable
private fun FolderBreadcrumbs(
    trail: List<RemoteDirectoryBreadcrumb>,
    enabled: Boolean,
    onNavigate: (String) -> Unit,
) {
    val scroll = rememberScrollState()
    LaunchedEffect(trail, scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(scroll).padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            trail.forEachIndexed { index, item ->
                if (index > 0) {
                    Text(
                        "›",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                        modifier = Modifier.padding(horizontal = 2.dp),
                    )
                }
                val selected = index == trail.lastIndex
                Surface(
                    enabled = enabled && !selected,
                    onClick = { onNavigate(item.path) },
                    shape = RoundedCornerShape(6.dp),
                    color = if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.65f) else Color.Transparent,
                ) {
                    Text(
                        text = item.label,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun FolderRows(
    folders: List<MachineDirectoryEntry>,
    query: String,
    onOpen: (String) -> Unit,
) {
    var matches by remember(folders, query) { mutableStateOf(folders.takeIf { query.isEmpty() }) }
    LaunchedEffect(folders, query) {
        if (query.isNotEmpty()) {
            matches = withContext(Dispatchers.Default) { folders.filter { it.name.contains(query, ignoreCase = true) } }
        }
    }
    val rows = matches ?: return
    if (rows.isEmpty()) {
        Text(
            if (query.isEmpty()) "此目录下暂无可见的子文件夹" else "未找到匹配的文件夹",
            modifier = Modifier.padding(16.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 4.dp)) {
        itemsIndexed(rows, key = { _, item -> item.name }) { index, item ->
            Surface(
                onClick = { onOpen(item.name) },
                color = Color.Transparent,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(FolderGlyph, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                    Text(
                        text = item.name,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (item.isGitRepo == true) {
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f),
                        ) {
                            Text(
                                "Git",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                    Text("›", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f))
                }
            }
            if (index < rows.lastIndex) {
                HorizontalDivider(
                    modifier = Modifier.padding(start = 40.dp, end = 12.dp),
                    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                )
            }
        }
    }
}

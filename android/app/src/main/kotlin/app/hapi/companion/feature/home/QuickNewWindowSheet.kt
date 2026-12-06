package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.NewTaskChoice
import app.hapi.companion.feature.taskwatch.createDirectoryTask
import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.SendMessageRequest
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val PRIMARY_AGENT_ORDER = listOf("agy", "codex", "dsh")

internal data class DirectoryCandidate(
    val machineId: String,
    val path: String,
    val displayName: String,
    val machineLabel: String,
    val isScratch: Boolean = false,
)

/**
 * Single-hand batch-default native multi-CLI window creation sheet (FR-1, FR-2.3, RL-9).
 * Automatically pre-selects the last-used Agent for the directory/batch without
 * concurrent-write warning banners or forced Worktree creation.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun QuickNewWindowSheet(
    hub: HubGraph,
    initialMachineId: String? = null,
    initialDirectory: String? = null,
    initialDisplayName: String? = null,
    initialAgent: String? = null,
    onDismiss: () -> Unit,
    onCreated: (sessionId: String) -> Unit,
    onOpenAdvancedForm: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val prefs = remember(context) { HarnessPrefs(context) }
    val scope = rememberCoroutineScope()
    val machines by hub.machineStore.machines.collectAsState()
    val projectState by hub.projectStore.state.collectAsState()
    val sessions by hub.sessionStore.sessions.collectAsState()

    val candidates = remember(machines, projectState.snapshot.projects, sessions, initialMachineId, initialDirectory, initialDisplayName) {
        val visibleProjects = projectState.snapshot.projects.filter { it.visibility != "removed" }
        val projectPathsByMachine = visibleProjects.groupBy { it.machineId }.mapValues { (_, list) ->
            list.map { it.path }.toSet()
        }
        val scratchByMachine = machines.mapNotNull { m ->
            resolveMachineScratchRoot(m, projectPathsByMachine[m.id].orEmpty())?.let { m.id to it }
        }.toMap()
        val scratchPathKeys = scratchByMachine.map { (mId, p) -> directoryKey(mId, p) }.toSet()

        buildList {
            if (!initialMachineId.isNullOrBlank() && !initialDirectory.isNullOrBlank()) {
                val m = machines.find { it.id == initialMachineId }
                val initIsScratch = directoryKey(initialMachineId, initialDirectory) in scratchPathKeys
                add(
                    DirectoryCandidate(
                        machineId = initialMachineId,
                        path = initialDirectory,
                        displayName = initialDisplayName?.takeIf { it.isNotBlank() }
                            ?: if (initIsScratch) "自由对话（不绑定项目目录）" else displayNameForPath(initialDirectory),
                        machineLabel = m?.metadata?.displayName ?: m?.metadata?.host ?: initialMachineId,
                        isScratch = initIsScratch,
                    ),
                )
            }
            // Dedicated 1-tap Scratch Chat option targeting the controlled scratch directory (FR-3.2, RL-8).
            machines.filter { it.active }.forEach { m ->
                val scratchPath = scratchByMachine[m.id] ?: return@forEach
                val label = m.metadata?.displayName ?: m.metadata?.host ?: m.id
                add(
                    DirectoryCandidate(
                        machineId = m.id,
                        path = scratchPath,
                        displayName = "自由对话（不绑定项目目录）",
                        machineLabel = label,
                        isScratch = true,
                    ),
                )
            }
            visibleProjects.forEach { proj ->
                if (directoryKey(proj.machineId, proj.path) in scratchPathKeys) return@forEach
                val m = machines.find { it.id == proj.machineId }
                add(
                    DirectoryCandidate(
                        machineId = proj.machineId,
                        path = proj.path,
                        displayName = proj.displayName.ifBlank { displayNameForPath(proj.path) },
                        machineLabel = m?.metadata?.displayName ?: m?.metadata?.host ?: proj.machineId,
                    ),
                )
            }
            machines.filter { it.active }.forEach { m ->
                val label = m.metadata?.displayName ?: m.metadata?.host ?: m.id
                m.metadata?.workspaceRoots.orEmpty().forEach { root ->
                    if (directoryKey(m.id, root) in scratchPathKeys) return@forEach
                    add(
                        DirectoryCandidate(
                            machineId = m.id,
                            path = root,
                            displayName = displayNameForPath(root),
                            machineLabel = label,
                        ),
                    )
                }
            }
        }.distinctBy { directoryKey(it.machineId, it.path) }
    }

    val lastDirPrefs = remember(context) { context.getSharedPreferences("anyharness_new_window", android.content.Context.MODE_PRIVATE) }
    var customCandidate by remember { mutableStateOf<DirectoryCandidate?>(null) }
    var browsingMachineFolder by remember { mutableStateOf(false) }
    val allCandidates = remember(candidates, customCandidate) {
        val extra = customCandidate
        if (extra != null && candidates.none { directoryKey(it.machineId, it.path) == directoryKey(extra.machineId, extra.path) }) {
            listOf(extra) + candidates
        } else {
            candidates
        }
    }
    var selectedCandidate by remember(allCandidates, initialDirectory) {
        val savedPath = lastDirPrefs.getString("last_dir_path", null)
        val initialPick = when {
            initialDirectory != null -> allCandidates.firstOrNull { it.path.equals(initialDirectory, ignoreCase = true) }
            savedPath != null -> allCandidates.firstOrNull { it.path.equals(savedPath, ignoreCase = true) }
            else -> null
        } ?: allCandidates.firstOrNull()
        mutableStateOf(initialPick)
    }
    var availableAgents by remember { mutableStateOf<List<String>>(emptyList()) }
    var loadingAgents by remember { mutableStateOf(false) }
    var selectedAgent by remember { mutableStateOf<String?>(null) }
    var promptText by remember { mutableStateOf("") }
    var creating by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var pendingLocalId by remember { mutableStateOf<String?>(null) }
    var createdSessionId by remember { mutableStateOf<String?>(null) }

    val targetMachineId = selectedCandidate?.machineId
    val targetDirectory = selectedCandidate?.path
    val directoryKey = remember(targetMachineId, targetDirectory) {
        if (targetMachineId != null && targetDirectory != null) "$targetMachineId::${targetDirectory.replace('\\', '/').trimEnd('/').lowercase()}" else null
    }

    LaunchedEffect(targetMachineId, directoryKey, initialAgent) {
        val machineId = targetMachineId ?: return@LaunchedEffect
        loadingAgents = true
        error = null
        try {
            val response = hub.session.api.getMachineAgentAvailability(machineId)
            val available = response.agents.filter { it.available }.map { it.agent }
            val primaryAvailable = PRIMARY_AGENT_ORDER.filter { it in available }
            val ordered = primaryAvailable.ifEmpty { available }
            availableAgents = ordered

            // Priority: active single-agent filter → directory preference → most recent window in directory → global preference → first available.
            val dirRecentFlavor = targetDirectory?.let { dir ->
                sessions.filter {
                    it.metadata?.machineId == machineId &&
                        sessionDirectoryPath(it)?.let { path -> isPathWithinDirectory(path, dir) } == true &&
                        !it.metadata?.flavor.isNullOrBlank()
                }.maxByOrNull { it.updatedAt }?.metadata?.flavor
            }
            val preferred = listOfNotNull(
                initialAgent,
                prefs.lastAgent(directoryKey),
                dirRecentFlavor,
                prefs.lastAgent(null),
            ).firstOrNull { it in ordered }
            selectedAgent = preferred ?: ordered.firstOrNull()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.message ?: "无法检测电脑可用 Agent，请确认电脑在线"
        } finally {
            loadingAgents = false
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!creating) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("新建对话窗口", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                if (onOpenAdvancedForm != null) {
                    TextButton(enabled = !creating, onClick = { onDismiss(); onOpenAdvancedForm() }) {
                        Text("高级选项")
                    }
                }
            }

            // Directory selector row (when multiple directories exist)
            if (candidates.isEmpty()) {
                Text(
                    "电脑尚未开放工作目录，请先在「工作目录」导入或在 Windows 底座开放目录。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("工作目录", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (targetMachineId != null) {
                        TextButton(
                            enabled = !creating,
                            onClick = { browsingMachineFolder = true },
                        ) {
                            Text("浏览电脑目录…", style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    allCandidates.forEach { item ->
                        val picked = selectedCandidate == item
                        FilterChip(
                            selected = picked,
                            onClick = {
                                if (!creating) {
                                    selectedCandidate = item
                                    lastDirPrefs.edit().putString("last_dir_path", item.path).apply()
                                }
                            },
                            label = {
                                Text(item.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            },
                        )
                    }
                }
                selectedCandidate?.let { current ->
                    Text(
                        "${current.machineLabel} · ${current.path}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                    )
                }
            }

            // Native CLI agent selector
            Text(
                if (initialAgent != null && selectedAgent == initialAgent) "选择电脑工具（已按当前筛选预选）" else "选择电脑工具",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (loadingAgents) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    Text("正在读取电脑可用 CLI…", style = MaterialTheme.typography.bodySmall)
                }
            } else if (availableAgents.isEmpty() && targetMachineId != null) {
                Text(
                    "该电脑暂未检测到可用的原生 CLI（AGY / Codex / DSH），请在电脑工作台检查环境。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            } else {
                val primaryAvailable = availableAgents.filter { it in PRIMARY_AGENT_ORDER }
                val secondaryAvailable = availableAgents.filterNot { it in PRIMARY_AGENT_ORDER }
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    (primaryAvailable + secondaryAvailable).forEach { agent ->
                        val chosen = selectedAgent == agent
                        val tint = agentBadgeColor(agent)
                        FilterChip(
                            selected = chosen,
                            onClick = { if (!creating) selectedAgent = agent },
                            label = {
                                Text(
                                    agentDisplayName(agent),
                                    fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = tint.copy(alpha = 0.22f),
                                selectedLabelColor = tint,
                            ),
                            border = FilterChipDefaults.filterChipBorder(
                                enabled = true,
                                selected = chosen,
                                selectedBorderColor = tint.copy(alpha = 0.55f),
                            ),
                        )
                    }
                }
                // Honest capability hint per RL-5 (never promise interactive approvals for headless AGY).
                if (selectedAgent == "agy") {
                    Surface(
                        color = AnyHarnessColors.AgyTint.copy(alpha = 0.12f),
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, AnyHarnessColors.AgyTint.copy(alpha = 0.25f)),
                    ) {
                        Text(
                            "AGY 当前按无头模式执行，不提供交互式弹窗审批；需要人工逐条确认命令时可切换 Codex 或 DSH。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }

            OutlinedTextField(
                value = promptText,
                onValueChange = { if (!creating) promptText = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("首条指令（可选，留空直接进入空窗口）") },
                placeholder = { Text("例如：检查登录续期逻辑并补上边界测试") },
                minLines = 2,
                maxLines = 4,
            )

            error?.let { msg ->
                Text(msg, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(enabled = !creating, onClick = onDismiss) { Text("取消") }
                Button(
                    enabled = !creating && selectedCandidate != null && selectedAgent != null,
                    onClick = {
                        val target = selectedCandidate ?: return@Button
                        val agent = selectedAgent ?: return@Button
                        creating = true
                        error = null
                        scope.launch {
                            try {
                                prefs.saveLastAgent(agent, directoryKey)
                                lastDirPrefs.edit().putString("last_dir_path", target.path).apply()
                                val choice = NewTaskChoice(target.machineId, target.path, availableAgents)
                                val sessionId = createdSessionId ?: createDirectoryTask(context, hub, prefs, choice, agent).also {
                                    createdSessionId = it
                                }
                                val trimmedPrompt = promptText.trim()
                                if (trimmedPrompt.isNotEmpty()) {
                                    val localId = pendingLocalId ?: UUID.randomUUID().toString().also { pendingLocalId = it }
                                    val request = SendMessageRequest(text = trimmedPrompt, localId = localId)
                                    // Newly spawned DSH sessions take ~1-3s for ACP config + queue sync;
                                    // retry only explicit 409 startup-not-ready rejections with the same localId.
                                    var attempt = 0
                                    while (true) {
                                        try {
                                            hub.session.api.sendMessage(sessionId, request)
                                            break
                                        } catch (apiErr: ApiError) {
                                            val startupNotReady = apiErr.status == 409 &&
                                                apiErr.code in setOf("configuration_unconfirmed", "control_unsettled")
                                            if (!startupNotReady || attempt >= 12) throw apiErr
                                            attempt++
                                            delay(500)
                                        }
                                    }
                                }
                                pendingLocalId = null
                                createdSessionId = null
                                onDismiss()
                                onCreated(sessionId)
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (failure: Exception) {
                                error = failure.message ?: "无法创建窗口，请稍后重试"
                            } finally {
                                creating = false
                            }
                        }
                    },
                ) {
                    if (creating) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                        Spacer(Modifier.size(8.dp))
                    }
                    Text(
                        if (creating) "启动中…" else "用 ${agentDisplayName(selectedAgent)} 开新窗",
                        fontSize = 14.sp,
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }

    if (browsingMachineFolder && targetMachineId != null) {
        val startPath = selectedCandidate?.path?.takeIf { !selectedCandidate!!.isScratch }
            ?: machines.find { it.id == targetMachineId }?.metadata?.workspaceRoots?.firstOrNull()
            ?: "D:\\"
        val machineLabel = selectedCandidate?.machineLabel
            ?: machines.find { it.id == targetMachineId }?.metadata?.displayName
            ?: targetMachineId
        MachineFolderBrowserDialog(
            hub = hub,
            machineId = targetMachineId,
            initialPath = startPath,
            onDismiss = { browsingMachineFolder = false },
            onSelect = { chosenPath ->
                val picked = DirectoryCandidate(
                    machineId = targetMachineId,
                    path = chosenPath,
                    displayName = displayNameForPath(chosenPath),
                    machineLabel = machineLabel,
                )
                customCandidate = picked
                selectedCandidate = picked
                lastDirPrefs.edit().putString("last_dir_path", chosenPath).apply()
                browsingMachineFolder = false
            },
        )
    }
}

@Composable
private fun MachineFolderBrowserDialog(
    hub: HubGraph,
    machineId: String,
    initialPath: String,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
) {
    var currentPath by remember(initialPath) { mutableStateOf(initialPath) }
    var entries by remember { mutableStateOf<List<app.hapi.protocol.wire.MachineDirectoryEntry>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(machineId, currentPath) {
        loading = true
        loadError = null
        try {
            val res = hub.session.api.listMachineDirectory(machineId, currentPath, includeHidden = false)
            if (!res.success) {
                loadError = res.error ?: "无法读取该目录"
                entries = emptyList()
            } else {
                entries = res.entries.orEmpty().filter { it.type == "directory" }.sortedBy { it.name.lowercase() }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (err: Exception) {
            loadError = err.message ?: "无法读取电脑目录"
            entries = emptyList()
        } finally {
            loading = false
        }
    }

    val parentPath = remember(currentPath) {
        val norm = currentPath.trimEnd('\\', '/')
        val idx = maxOf(norm.lastIndexOf('\\'), norm.lastIndexOf('/'))
        when {
            idx < 0 -> null
            idx == 2 && norm.length >= 2 && norm[1] == ':' -> norm.substring(0, 3)
            idx > 0 -> norm.substring(0, idx).let { if (it.length == 2 && it[1] == ':') "$it\\" else it }
            else -> null
        }?.takeIf { !it.equals(currentPath, ignoreCase = true) }
    }

    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择电脑目录", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = currentPath,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (parentPath != null) {
                    TextButton(onClick = { currentPath = parentPath }) {
                        Text("↑ 返回上级目录")
                    }
                }
                if (loading) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                        Text("正在读取电脑文件夹…", style = MaterialTheme.typography.bodySmall)
                    }
                } else if (loadError != null) {
                    Text(loadError!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                } else if (entries.isEmpty()) {
                    Text("此目录下暂无子文件夹", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    androidx.compose.foundation.lazy.LazyColumn(
                        modifier = Modifier.fillMaxWidth().height(260.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        items(entries.size) { index ->
                            val item = entries[index]
                            val nextPath = if (currentPath.endsWith("\\") || currentPath.endsWith("/")) {
                                "$currentPath${item.name}"
                            } else {
                                val sep = if (currentPath.contains('\\')) '\\' else '/'
                                "$currentPath$sep${item.name}"
                            }
                            Surface(
                                onClick = { currentPath = nextPath },
                                shape = RoundedCornerShape(8.dp),
                                color = MaterialTheme.colorScheme.surfaceContainerLow,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 9.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = item.name,
                                        style = MaterialTheme.typography.bodyMedium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (item.isGitRepo == true) {
                                        Text("Git", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.tertiary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { onSelect(currentPath) }) {
                Text("选择此目录")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

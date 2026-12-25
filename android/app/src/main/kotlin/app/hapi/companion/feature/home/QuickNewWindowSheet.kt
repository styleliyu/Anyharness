package app.hapi.companion.feature.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.AssistChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.settings.PromptLibrarySheet
import app.hapi.companion.feature.settings.insertPrompt
import app.hapi.companion.feature.settings.promptScope
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.NewTaskChoice
import app.hapi.companion.feature.taskwatch.createDirectoryTask
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.SyncDialogSystemBars
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.companion.di.LocalAppGraph
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun QuickNewWindowSheet(
    hub: HubGraph,
    initial: DirectoryCandidate? = null,
    initialAgent: String? = null,
    onDismiss: () -> Unit,
    onCreated: (sessionId: String) -> Unit,
    onOpenAdvancedForm: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val prefs = remember(context) { HarnessPrefs(context) }
    val local = remember(context) { context.getSharedPreferences("anyharness_new_window", android.content.Context.MODE_PRIVATE) }
    val scope = rememberCoroutineScope()
    val machines by hub.machineStore.machines.collectAsState()
    val projectState by hub.projectStore.state.collectAsState()
    val sessions by hub.sessionStore.sessions.collectAsState()
    val quickPrompts by LocalAppGraph.current.quickPrompts.collectAsState()
    val homeKey = "last:${hub.hubUrl.length}:${hub.hubUrl}"
    val candidates = remember(machines, projectState.snapshot.projects, sessions, initial) {
        launchDirectories(buildDirectoryGrouping(projectState.snapshot.projects, sessions, machines), machines, initial)
    }
    var customCandidate by remember(hub) { mutableStateOf<DirectoryCandidate?>(null) }
    var browsingMachineFolder by remember { mutableStateOf(false) }
    val allCandidates = remember(candidates, customCandidate, machines) {
        val extra = customCandidate?.takeIf { candidate -> machines.any { it.active && it.id == candidate.machineId } }
        (listOfNotNull(extra) + candidates).distinctBy { it.key }
    }
    var targetKey by remember(hub, initial) { mutableStateOf(initial?.key ?: local.getString(homeKey, null)) }
    val selectedCandidate = pickDirectory(allCandidates, targetKey)
    val targetMachineId = selectedCandidate?.machineId
    val directoryKey = selectedCandidate?.key
    var creating by remember { mutableStateOf(false) }
    var error by remember(hub, directoryKey) { mutableStateOf<String?>(null) }
    var refresh by remember { mutableStateOf(0) }
    var availableAgents by remember(hub, directoryKey, refresh) { mutableStateOf<List<String>>(emptyList()) }
    var selectedAgent by remember(hub, directoryKey, refresh) { mutableStateOf<String?>(null) }
    var loadingAgents by remember(hub, directoryKey, refresh) { mutableStateOf(selectedCandidate != null) }

    LaunchedEffect(hub, directoryKey, refresh) {
        val target = selectedCandidate ?: return@LaunchedEffect
        if (targetKey == null) targetKey = target.key
        error = null
        try {
            val response = hub.session.api.getMachineAgentAvailability(target.machineId)
            val ordered = orderLaunchAgents(response.agents.filter { it.available }.map { it.agent })
            availableAgents = ordered
            val recent = sessions.filter {
                it.metadata?.machineId == target.machineId &&
                    sessionDirectoryPath(it)?.let { path -> isPathWithinDirectory(path, target.path) } == true
            }.maxByOrNull { it.updatedAt }?.metadata?.flavor
            selectedAgent = listOfNotNull(
                initialAgent?.takeIf { initial == null || target.key == initial.key },
                local.getString("$homeKey:${target.key}", null), recent, prefs.lastAgent(null),
            ).firstOrNull { it in ordered } ?: ordered.firstOrNull()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法读取可用工具，请检查电脑连接。"
        } finally {
            loadingAgents = false
        }
    }

    val draftKey = selectedAgent?.let { selectedCandidate?.draftKey(hub.hubUrl, it) }
    var promptField by remember(hub, draftKey) {
        val saved = draftKey?.let { local.getString(it, null) }.orEmpty()
        mutableStateOf(TextFieldValue(saved, TextRange(saved.length)))
    }
    val promptText = promptField.text
    var promptsOpen by remember(hub, draftKey) { mutableStateOf(false) }
    var reviewId by remember(draftKey) { mutableStateOf(draftKey?.let { local.getString("review:$it", null) }) }
    fun updatePrompt(field: TextFieldValue) {
        if (draftKey == null || creating || reviewId != null) return
        val value = field.text
        val changed = value != promptField.text
        promptField = field
        if (!changed) return
        local.edit().apply {
            if (value.isEmpty()) remove(draftKey) else putString(draftKey, value)
            putString(homeKey, directoryKey)
            putString("$homeKey:$directoryKey", selectedAgent)
        }.apply()
    }

    fun launchTask() {
        val target = selectedCandidate ?: return
        val agent = selectedAgent ?: return
        val key = draftKey ?: return
        if (creating || reviewId != null || agent !in availableAgents) return
        val message = promptText
        val choice = NewTaskChoice(target.machineId, target.path, availableAgents)
        creating = true
        error = null
        scope.launch {
            try {
                prefs.saveLastAgent(agent, target.key)
                local.edit().putString(homeKey, target.key).putString("$homeKey:${target.key}", agent).apply()
                val sessionId = createDirectoryTask(context, hub, prefs, choice, agent)
                if (message.isNotBlank()) {
                    local.edit().putString("review:$key", sessionId).apply()
                    sendOpeningMessage(message) { hub.session.api.sendMessage(sessionId, it) }
                }
                local.edit().remove(key).remove("review:$key").apply()
                onDismiss()
                onCreated(sessionId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                reviewId = local.getString("review:$key", null)
                if (reviewId == null) error = "未确认窗口是否创建成功。请先在工作台核对，再决定是否重试。"
            } finally {
                creating = false
            }
        }
    }

    HapiModalBottomSheet(
        onDismissRequest = { if (!creating) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("新建任务", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                if (onOpenAdvancedForm != null) {
                    TextButton(enabled = !creating, onClick = { onDismiss(); onOpenAdvancedForm() }) { Text("高级选项") }
                }
            }
            Column(
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (allCandidates.isEmpty()) {
                    Text(
                        if (machines.none { it.active }) "还没有在线电脑。请先启动电脑端服务。"
                        else "请在电脑的「工作目录」中添加并开放项目。",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("工作目录", style = MaterialTheme.typography.labelLarge)
                        if (targetMachineId != null) {
                            TextButton(enabled = !creating, onClick = { browsingMachineFolder = true }) { Text("浏览电脑目录") }
                        }
                    }
                    val choices = rememberLazyListState()
                    LaunchedEffect(directoryKey) {
                        val index = allCandidates.indexOfFirst { it.key == directoryKey }
                        if (index >= 0 && choices.layoutInfo.visibleItemsInfo.none { it.index == index }) choices.scrollToItem(index)
                    }
                    LazyRow(state = choices, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(allCandidates.size, key = { allCandidates[it].key }) { index ->
                            val item = allCandidates[index]
                            FilterChip(
                                selected = directoryKey == item.key,
                                enabled = !creating,
                                onClick = {
                                    targetKey = item.key
                                    local.edit().putString(homeKey, item.key).apply()
                                },
                                label = { Text(item.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                colors = hapiFilterChipColors(),
                            )
                        }
                    }
                    Text(
                        selectedCandidate?.let { "${it.machineLabel} · ${if (it.isScratch) "自由对话" else it.path}" }
                            ?: "上次使用的目录暂不可用，请重新选择。",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (selectedCandidate != null) {
                    if (loadingAgents) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                    } else if (availableAgents.isEmpty()) {
                        TextButton(enabled = !creating, onClick = { refresh++ }) { Text("未找到可用工具，重新检测") }
                    } else {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            availableAgents.forEach { agent ->
                                FilterChip(
                                    selected = selectedAgent == agent,
                                    enabled = !creating,
                                    onClick = { selectedAgent = agent; error = null },
                                    label = { Text(agentDisplayName(agent)) },
                                    leadingIcon = { AgentFlavorIcon(flavor = agent) },
                                    colors = hapiFilterChipColors(),
                                )
                            }
                        }
                        if (selectedAgent == "agy") {
                            Text("AGY 在后台运行，不支持逐条弹窗审批。", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }

                if (draftKey != null) {
                    OutlinedTextField(
                        value = promptField,
                        onValueChange = ::updatePrompt,
                        readOnly = creating || reviewId != null,
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("首条指令 · 可选") },
                        placeholder = { Text("留空时只创建窗口") },
                        shape = RoundedCornerShape(14.dp),
                        minLines = 1,
                        maxLines = 5,
                    )
                    if (reviewId == null) {
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            AssistChip(
                                enabled = !creating,
                                onClick = { promptsOpen = true },
                                label = { Text("常用指令", color = MaterialTheme.colorScheme.primary) },
                            )
                            quickPrompts.forEach { phrase ->
                                AssistChip(
                                    enabled = !creating,
                                    onClick = { updatePrompt(insertPrompt(promptField.text, promptField.selection.end, phrase)) },
                                    label = { Text(phrase, maxLines = 1) },
                                )
                            }
                        }
                        if (promptText.isNotEmpty()) Text(
                            "草稿已保存在本机，切换目录或 Agent 时分别保留。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        Text("窗口已创建，首条指令的发送结果待核对。请先打开原窗口查看。", color = MaterialTheme.colorScheme.error)
                    }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
            HorizontalDivider()
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val review = reviewId
                if (review != null && draftKey != null) {
                    TextButton(onClick = {
                        local.edit().remove("review:$draftKey").remove(draftKey).apply()
                        reviewId = null
                        promptField = TextFieldValue()
                    }) { Text("清除草稿") }
                    Button(onClick = { onDismiss(); onCreated(review) }) { Text("打开原窗口") }
                } else {
                    TextButton(enabled = !creating, onClick = onDismiss) { Text("关闭") }
                    Button(enabled = !creating && draftKey != null && !loadingAgents, onClick = ::launchTask) {
                        if (creating) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                        Text(if (creating) " 正在创建…" else if (promptText.isBlank()) "创建窗口" else "创建并发送")
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }

    if (promptsOpen && draftKey != null && reviewId == null && !creating) {
        val namespace by hub.namespace.collectAsState()
        val machine = machines.firstOrNull { it.id == targetMachineId && it.namespace == namespace }
        PromptLibrarySheet(
            directory = promptScope(hub.hubUrl, namespace, machine?.id, selectedCandidate?.takeUnless { it.isScratch }?.path),
            draft = promptField.text,
            onInsert = { updatePrompt(insertPrompt(promptField.text, promptField.selection.end, it)) },
            onDismiss = { promptsOpen = false },
        )
    }

    if (browsingMachineFolder && targetMachineId != null) {
        val startPath = selectedCandidate?.takeUnless { it.isScratch }?.path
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
                targetKey = picked.key
                local.edit().putString(homeKey, picked.key).apply()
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
    var hasLoadedOnce by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var showDelayedProgress by remember { mutableStateOf(false) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var filterQuery by remember { mutableStateOf("") }

    // Only surface slim progress bar if directory listing takes > 150ms (zero flash on fast LAN, B18).
    LaunchedEffect(loading) {
        if (loading) {
            delay(150)
            showDelayedProgress = true
        } else {
            showDelayedProgress = false
        }
    }

    LaunchedEffect(machineId, currentPath) {
        loading = true
        loadError = null
        filterQuery = ""
        try {
            val res = hub.session.api.listMachineDirectory(machineId, currentPath, includeHidden = false)
            if (!res.success) {
                loadError = res.error ?: "无法读取该目录"
            } else {
                entries = res.entries.orEmpty().filter { it.type == "directory" }.sortedBy { it.name.lowercase() }
                hasLoadedOnce = true
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (err: Exception) {
            loadError = err.message ?: "无法读取电脑目录"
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

    val breadcrumbs = remember(currentPath) {
        val isWin = currentPath.contains('\\') || (currentPath.length >= 2 && currentPath[1] == ':')
        val sep = if (isWin) '\\' else '/'
        val parts = currentPath.replace('\\', '/').trimEnd('/').split('/').filter { it.isNotEmpty() }
        buildList {
            var acc = ""
            parts.forEachIndexed { idx, seg ->
                acc = when {
                    idx == 0 && isWin -> "$seg\\"
                    idx == 0 && !isWin -> "/$seg"
                    acc.endsWith("\\") || acc.endsWith("/") -> "$acc$seg"
                    else -> "$acc$sep$seg"
                }
                add(seg to acc)
            }
        }
    }

    val filteredEntries = remember(entries, filterQuery) {
        val q = filterQuery.trim()
        if (q.isEmpty()) entries else entries.filter { it.name.contains(q, ignoreCase = true) }
    }

    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("选择电脑目录", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                TextButton(
                    enabled = parentPath != null,
                    onClick = { parentPath?.let { currentPath = it } },
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                ) {
                    Text("↑ 上级", style = MaterialTheme.typography.labelMedium)
                }
            }
        },
        text = {
            SyncDialogSystemBars()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                // Compact horizontal breadcrumb bar
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        if (breadcrumbs.isEmpty()) {
                            Text(
                                text = currentPath,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else {
                            breadcrumbs.forEachIndexed { idx, (label, path) ->
                                if (idx > 0) {
                                    Text(
                                        text = "›",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                                        modifier = Modifier.padding(horizontal = 2.dp),
                                    )
                                }
                                val isLast = idx == breadcrumbs.lastIndex
                                Surface(
                                    onClick = { if (!isLast) currentPath = path },
                                    shape = RoundedCornerShape(6.dp),
                                    color = if (isLast) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.65f) else androidx.compose.ui.graphics.Color.Transparent,
                                ) {
                                    Text(
                                        text = label,
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = if (isLast) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (isLast) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }
                    }
                }

                // Quick folder filter input
                OutlinedTextField(
                    value = filterQuery,
                    onValueChange = { filterQuery = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    placeholder = { Text("过滤当前目录文件夹…", style = MaterialTheme.typography.bodySmall) },
                    textStyle = MaterialTheme.typography.bodySmall,
                )

                // Fixed-height 320dp container: zero collapse/flicker during directory transitions (B18).
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth().height(320.dp),
                ) {
                    Box(modifier = Modifier.fillMaxSize()) {
                        when {
                            loadError != null && !loading -> {
                                Box(Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.Center) {
                                    Text(loadError!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                                }
                            }
                            !hasLoadedOnce && loading -> {
                                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                                        Text("正在读取电脑文件夹…", style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                            }
                            filteredEntries.isEmpty() -> {
                                Box(Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.Center) {
                                    Text(
                                        if (filterQuery.isNotBlank()) "未找到匹配「${filterQuery.trim()}」的文件夹" else "此目录下暂无子文件夹",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            else -> {
                                androidx.compose.foundation.lazy.LazyColumn(
                                    modifier = Modifier.fillMaxSize(),
                                    contentPadding = PaddingValues(vertical = 4.dp),
                                ) {
                                    items(filteredEntries.size, key = { filteredEntries[it].name }) { index ->
                                        val item = filteredEntries[index]
                                        val nextPath = if (currentPath.endsWith("\\") || currentPath.endsWith("/")) {
                                            "$currentPath${item.name}"
                                        } else {
                                            val sep = if (currentPath.contains('\\')) '\\' else '/'
                                            "$currentPath$sep${item.name}"
                                        }
                                        Surface(
                                            onClick = { currentPath = nextPath },
                                            color = androidx.compose.ui.graphics.Color.Transparent,
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            ) {
                                                Icon(
                                                    imageVector = app.hapi.companion.feature.files.FolderGlyph,
                                                    contentDescription = null,
                                                    tint = MaterialTheme.colorScheme.primary,
                                                    modifier = Modifier.size(18.dp),
                                                )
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
                                                Text(
                                                    text = "›",
                                                    style = MaterialTheme.typography.titleSmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
                                                )
                                            }
                                        }
                                        if (index < filteredEntries.lastIndex) {
                                            HorizontalDivider(
                                                modifier = Modifier.padding(start = 40.dp, end = 12.dp),
                                                color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        if (showDelayedProgress) {
                            LinearProgressIndicator(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(2.dp)
                                    .align(Alignment.TopCenter),
                            )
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

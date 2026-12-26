package app.hapi.companion.feature.home

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.AssistChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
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
import app.hapi.companion.feature.newsession.LaunchAccount
import app.hapi.companion.feature.newsession.NewSessionPrefsData
import app.hapi.companion.feature.newsession.QuickLaunchApproval
import app.hapi.companion.feature.newsession.QuickLaunchPermissionChanged
import app.hapi.companion.feature.newsession.isCurrentLaunchAccount
import app.hapi.companion.feature.newsession.launchAccount
import app.hapi.companion.feature.settings.PromptLibrarySheet
import app.hapi.companion.feature.settings.PromptTemplate
import app.hapi.companion.feature.settings.SavedPrompt
import app.hapi.companion.feature.settings.insertPrompt
import app.hapi.companion.feature.settings.promptScope
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.ConfirmQuickLaunchWithoutApproval
import app.hapi.companion.feature.taskwatch.NewTaskChoice
import app.hapi.companion.feature.taskwatch.createDirectoryTask
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.companion.di.LocalAppGraph
import app.hapi.protocol.wire.Machine
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val QUICK_SELECTION_CHANGED = "账号、电脑或选择已变化，请重新核对后再试。"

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
    val graph = LocalAppGraph.current
    val openingHub = remember { hub }
    val account = remember { launchAccount(hub) }
    val activeHub by graph.activeHubGraph.collectAsState()
    val registry by graph.hubRegistry.state.collectAsState()
    val namespace by hub.namespace.collectAsState()
    if (account == null || openingHub !== hub || activeHub !== hub ||
        namespace != account.namespace || registry.pairingRevision != hub.pairingRevision ||
        !isCurrentLaunchAccount(graph, hub, account)
    ) {
        AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text("暂时无法新建任务") },
            text = { Text("无法确认当前账号和电脑。请返回工作台核对连接后重试。") },
            confirmButton = { TextButton(onClick = onDismiss) { Text("关闭") } },
        )
        return
    }
    androidx.compose.runtime.key(hub, account, initial?.key) {
        QuickWindowContent(hub, account, initial, initialAgent, onDismiss, onCreated, onOpenAdvancedForm)
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun QuickWindowContent(
    hub: HubGraph,
    account: LaunchAccount,
    initial: DirectoryCandidate?,
    initialAgent: String?,
    onDismiss: () -> Unit,
    onCreated: (String) -> Unit,
    onOpenAdvancedForm: (() -> Unit)?,
) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val prefs = remember(context) { HarnessPrefs(context) }
    val legacy = remember(context) { context.getSharedPreferences("anyharness_new_window", Context.MODE_PRIVATE) }
    val local = remember(context, account) {
        context.getSharedPreferences("anyharness_quick_v2_${account.key}", Context.MODE_PRIVATE)
    }
    val drafts = remember(local, account) { QuickDraftStore(local, account) }
    var savedDrafts by remember(drafts) { mutableStateOf(drafts.items()) }
    var browsingDrafts by remember { mutableStateOf(false) }
    var restored by remember { mutableStateOf<QuickDraftTarget?>(null) }
    DisposableEffect(drafts) {
        val listen = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
            if (key == null || key.startsWith("target:") || key.startsWith("review:")) savedDrafts = drafts.items()
        }
        local.registerOnSharedPreferenceChangeListener(listen)
        onDispose { local.unregisterOnSharedPreferenceChangeListener(listen) }
    }
    val scope = rememberCoroutineScope()
    val machineSnapshot by hub.machineStore.machines.collectAsState()
    val machines = remember(machineSnapshot, account) { launchMachines(account, machineSnapshot) }
    val projectState by hub.projectStore.state.collectAsState()
    val sessions by hub.sessionStore.sessions.collectAsState()
    val homeKey = account.quickLastDirectoryKey
    val candidates = remember(machines, projectState.snapshot.projects, sessions, initial) {
        val online = machines.filter { it.active }.associateBy { it.id }
        launchDirectories(buildDirectoryGrouping(projectState.snapshot.projects, sessions, machines), machines, initial)
            .mapNotNull { item -> online[item.machineId]?.let { QuickDirectory(account, item, it.createdAt) } }
    }
    var customCandidate by remember { mutableStateOf<QuickDirectory?>(null) }
    val allCandidates = remember(candidates, customCandidate, machines) {
        val extra = customCandidate?.takeIf { it.matches(machines) }?.let { original ->
            val machine = machines.single { it.id == original.candidate.machineId }
            original.copy(candidate = original.candidate.copy(machineLabel = machineLabel(machine, machines)))
        }
        (listOfNotNull(extra) + candidates).distinctBy { it.selectionKey }
    }
    var targetKey by remember {
        mutableStateOf(if (initial == null) local.getString(homeKey, null) else null)
    }
    val selected = pickDirectory(allCandidates, targetKey, initial)
    val selectedCandidate = selected?.candidate
    val targetMachineId = selectedCandidate?.machineId
    val directoryKey = selected?.selectionKey
    var browsingMachineFolder by remember(directoryKey) { mutableStateOf(false) }
    val latestDirectory by rememberUpdatedState(directoryKey)
    var submitting by remember { mutableStateOf(false) }
    var error by remember(directoryKey) { mutableStateOf<String?>(null) }
    var refresh by remember { mutableStateOf(0) }
    var availableAgents by remember(directoryKey, refresh) { mutableStateOf<List<String>>(emptyList()) }
    var launchSettings by remember(directoryKey, refresh) { mutableStateOf<NewSessionPrefsData?>(null) }
    var selectedAgent by remember(directoryKey, refresh) { mutableStateOf<String?>(null) }
    var loadingAgents by remember(directoryKey, refresh) { mutableStateOf(selectedCandidate != null) }

    fun accountCurrent() = scope.isActive && isCurrentLaunchAccount(graph, hub, account)
    fun directoryCurrent(directory: QuickDirectory) =
        accountCurrent() && latestDirectory == directory.selectionKey && targetKey == directory.selectionKey &&
            directory.matches(hub.machineStore.machines.value)

    LaunchedEffect(directoryKey, refresh) {
        val directory = selected ?: return@LaunchedEffect
        val target = directory.candidate
        if (targetKey == null) targetKey = directory.selectionKey
        error = null
        try {
            if (!directoryCurrent(directory)) return@LaunchedEffect
            val saved = local.getString(directory.lastAgentKey, null)
            val pending = saved?.takeIf { local.contains("review:${directory.draftKey(it)}") }
            val chosenDraft = restored?.takeIf { it.directory.selectionKey == directory.selectionKey }?.agent
            selectedAgent = chosenDraft ?: pending
            val response = hub.session.api.getMachineAgentAvailability(target.machineId)
            val settings = graph.newSessionPrefs(hub, account).readPrefs()
            if (!directoryCurrent(directory)) return@LaunchedEffect
            launchSettings = settings
            val ordered = orderLaunchAgents(response.agents.filter { it.available && it.agent.isNotBlank() }.map { it.agent })
            availableAgents = ordered
            val recent = sessions.filter {
                it.metadata?.machineId == target.machineId &&
                    sessionDirectoryPath(it)?.let { path -> isPathWithinDirectory(path, target.path) } == true
            }.maxByOrNull { it.updatedAt }?.metadata?.flavor
            selectedAgent = chosenDraft ?: pending ?: listOfNotNull(
                initialAgent?.takeIf { initial == null || target.key == initial.key }, saved, recent,
            ).firstOrNull { it in ordered } ?: ordered.firstOrNull()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法读取可用工具，请检查电脑连接。"
        } finally {
            loadingAgents = false
        }
    }

    val draft = selectedAgent?.let { if (selected != null) QuickDraftTarget(selected, it) else null }
    val draftKey = draft?.key
    val latestDraft by rememberUpdatedState(draftKey)
    val pendingDrafts by launchingDrafts.collectAsState()
    val pendingHere = draftKey != null && draftKey in pendingDrafts
    val creating = submitting || pendingHere
    val reviewId = remember(draftKey, pendingHere, savedDrafts) { draft?.let { drafts.read(it).reviewId } }
    var promptField by remember(draftKey, reviewId) {
        val saved = draft?.let { drafts.read(it).text }.orEmpty()
        mutableStateOf(TextFieldValue(saved, TextRange(saved.length)))
    }
    val promptText = promptField.text
    val approval = draft?.let { target ->
        launchSettings?.let { QuickLaunchApproval.resolve(it, target.directory.candidate.machineId, target.agent) }
    }
    var confirmPermission by remember(draftKey, promptText, reviewId, approval) { mutableStateOf(false) }
    var promptsOpen by remember(draftKey) { mutableStateOf(false) }
    var promptShortcut by remember(draftKey) { mutableStateOf<SavedPrompt?>(null) }
    var clearReview by remember(draftKey) { mutableStateOf<QuickDraftValue?>(null) }
    val hasLegacyDraft = remember(draftKey) {
        val previous = selectedAgent?.let { selectedCandidate?.legacyDraftKey(hub.hubUrl, it) }
        previous != null && (legacy.contains(previous) || legacy.contains("review:$previous"))
    }

    fun draftCurrent(key: String): Boolean {
        val directory = selected ?: return false
        val agent = selectedAgent ?: return false
        return key == latestDraft && key == directory.draftKey(agent) && directoryCurrent(directory)
    }

    fun updatePrompt(field: TextFieldValue) {
        val current = draft ?: return
        if (submitting || current.key in launchingDrafts.value || !draftCurrent(current.key) || reviewId != null) return
        if (field.text != promptField.text) {
            if (!drafts.replace(current, QuickDraftValue(promptField.text), QuickDraftValue(field.text))) {
                error = "草稿已在其他窗口更新，请重新选择。"
                return
            }
            local.edit().putString(homeKey, current.directory.selectionKey)
                .putString(current.directory.lastAgentKey, current.agent).apply()
        }
        promptField = field
    }

    fun matchesWindow(id: String, target: QuickDraftTarget): Boolean {
        val detail = hub.sessionStore.currentDetail(id)
        if (detail != null && (detail.id != id || detail.namespace != account.namespace)) return false
        detail?.metadata?.let { if (!target.acceptsSession(it.machineId, it.path, it.flavor)) return false }
        return hub.sessionStore.sessions.value.none { row ->
            row.id == id && row.metadata?.let { !target.acceptsSession(it.machineId, it.path, it.flavor) } == true
        }
    }

    fun launchTask(approved: QuickLaunchApproval) {
        val current = draft ?: return
        val directory = current.directory
        val target = directory.candidate
        val agent = current.agent
        val key = current.key
        if (submitting || key in launchingDrafts.value || reviewId != null || agent !in availableAgents ||
            approved != approval || approved.agent != agent
        ) return
        val message = promptText
        val choice = NewTaskChoice(target.machineId, target.path, availableAgents, directory.machineCreatedAt)
        var expected = QuickDraftValue(message)
        fun selectionCurrent(): Boolean = draftCurrent(key) && agent == selectedAgent && agent in availableAgents &&
            drafts.read(current) == expected &&
            expected.reviewId?.takeIf { it.isNotBlank() }?.let { matchesWindow(it, current) } != false
        fun recordReview(id: String) {
            val next = expected.copy(reviewId = id)
            if (!drafts.replace(current, expected, next)) throw QuickSelectionChanged()
            expected = next
        }
        if (!selectionCurrent()) {
            error = QUICK_SELECTION_CHANGED
            return
        }
        submitting = true
        error = null
        scope.launch {
            try {
                val sessionId = submitQuickLaunch(
                    draftKey = key,
                    message = message,
                    isCurrent = ::selectionCurrent,
                    create = { stillCurrent ->
                        createDirectoryTask(
                            context, hub, prefs, choice, approved, account, stillCurrent,
                            beforeSpawn = { recordReview("") },
                        )
                    },
                    rememberCreated = { id ->
                        recordReview(id)
                        local.edit().putString(homeKey, directory.selectionKey).putString(directory.lastAgentKey, agent).apply()
                    },
                    send = { id, request -> hub.session.api.sendMessage(id, request) },
                )
                if (!selectionCurrent() || !drafts.replace(current, expected, QuickDraftValue())) throw QuickSelectionChanged()
                onDismiss()
                onCreated(sessionId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (draftCurrent(key) && drafts.read(current).reviewId == null) {
                    error = when (failure) {
                        is QuickSelectionChanged -> QUICK_SELECTION_CHANGED
                        is QuickLaunchPermissionChanged -> {
                            launchSettings = null
                            "启动权限已变化，请重新读取并核对权限。"
                        }
                        else -> "暂时无法创建窗口，请核对电脑连接和所选助手。"
                    }
                }
            } finally {
                submitting = false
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
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("新建任务", Modifier.align(Alignment.CenterVertically), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                if (savedDrafts.isNotEmpty()) {
                    TextButton(enabled = !creating, onClick = { if (accountCurrent()) browsingDrafts = true }) {
                        Text("本机草稿 · ${savedDrafts.size}")
                    }
                }
                if (onOpenAdvancedForm != null) {
                    TextButton(enabled = !creating, onClick = {
                        if (accountCurrent() && !submitting) {
                            onDismiss()
                            onOpenAdvancedForm()
                        }
                    }) { Text("高级选项") }
                }
            }
            Column(
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (onOpenAdvancedForm != null) {
                    Text(
                        "高级选项会打开独立表单，不带入这里的选择和指令。请重新核对电脑、目录和助手。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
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
                        val index = allCandidates.indexOfFirst { it.selectionKey == directoryKey }
                        if (index >= 0 && choices.layoutInfo.visibleItemsInfo.none { it.index == index }) choices.scrollToItem(index)
                    }
                    LazyRow(state = choices, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(allCandidates.size, key = { allCandidates[it].selectionKey }) { index ->
                            val item = allCandidates[index]
                            FilterChip(
                                selected = directoryKey == item.selectionKey,
                                enabled = !creating,
                                onClick = {
                                    if (!submitting && accountCurrent() && item.matches(hub.machineStore.machines.value)) {
                                        restored = null
                                        targetKey = item.selectionKey
                                        local.edit().putString(homeKey, item.selectionKey).apply()
                                    } else error = QUICK_SELECTION_CHANGED
                                },
                                label = { Text(item.candidate.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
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
                if (selected != null) {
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
                                    onClick = {
                                        if (!submitting && directoryCurrent(selected) && agent in availableAgents) {
                                            restored = null
                                            selectedAgent = agent
                                            error = null
                                            local.edit().putString(homeKey, selected.selectionKey)
                                                .putString(selected.lastAgentKey, agent).apply()
                                        } else error = QUICK_SELECTION_CHANGED
                                    },
                                    label = { Text(agentDisplayName(agent)) },
                                    leadingIcon = { AgentFlavorIcon(flavor = agent) },
                                    colors = hapiFilterChipColors(),
                                )
                            }
                        }
                        if (approval != null && reviewId == null) {
                            Text(
                                "权限 · ${approval.description}",
                                style = MaterialTheme.typography.bodySmall,
                                color = if (approval.skipsApproval) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else if (launchSettings == null) {
                            TextButton(enabled = !creating, onClick = { refresh++ }) { Text("重新读取权限") }
                        }
                    }
                }

                if (draftKey != null) {
                    val restoredAgent = selectedAgent
                    if (!loadingAgents && restoredAgent != null && restoredAgent !in availableAgents) {
                        Text(
                            "这份草稿使用 ${agentDisplayName(restoredAgent)}。目前无法确认该助手可用，已暂停创建。",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    if (hasLegacyDraft) Text(
                        "旧版草稿无法确认所属账号，已原样留在本机，不自动填入。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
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
                        val quickPrompts by LocalAppGraph.current.quickPrompts.collectAsState(initial = emptyList())
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            AssistChip(
                                enabled = !creating,
                                onClick = { promptsOpen = true },
                                label = { Text("常用指令", color = MaterialTheme.colorScheme.primary) },
                            )
                            quickPrompts.forEach { prompt ->
                                QuickPromptChip(
                                    prompt = prompt,
                                    enabled = !creating,
                                    onInsert = { updatePrompt(insertPrompt(promptField.text, promptField.selection.end, it)) },
                                    onFill = { promptShortcut = prompt },
                                )
                            }
                        }
                        if (promptText.isNotEmpty()) Text(
                            "草稿留在本机，按账号、电脑、目录和助手分别保存。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else if (!creating) {
                        Text(
                            when {
                                reviewId.isBlank() -> "窗口是否创建成功尚未确认，请先到工作台核对。不会自动重试。"
                                promptText.isBlank() -> "窗口已创建，请先打开原窗口核对。"
                                else -> "窗口已创建，首条指令的发送结果待核对。请先打开原窗口查看。"
                            },
                            color = MaterialTheme.colorScheme.error,
                        )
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
                if (!creating && review != null && draft != null) {
                    val expected = QuickDraftValue(promptText, review)
                    fun reviewCurrent() = draft.key !in launchingDrafts.value && draftCurrent(draft.key) &&
                        drafts.read(draft) == expected
                    TextButton(onClick = {
                        if (reviewCurrent()) clearReview = expected else error = QUICK_SELECTION_CHANGED
                    }) { Text("清除草稿") }
                    if (review.isBlank()) TextButton(onClick = onDismiss) { Text("关闭") }
                    else Button(onClick = {
                        if (reviewCurrent() && matchesWindow(review, draft)) {
                            onDismiss()
                            onCreated(review)
                        } else error = QUICK_SELECTION_CHANGED
                    }) { Text("打开原窗口") }
                } else {
                    TextButton(enabled = !creating, onClick = onDismiss) { Text("关闭") }
                    Button(
                        enabled = !creating && approval != null && approval.agent in availableAgents && !loadingAgents,
                        onClick = {
                            if (approval != null) {
                                if (approval.skipsApproval) confirmPermission = true else launchTask(approval)
                            }
                        },
                    ) {
                        if (creating) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                        Text(if (creating) " 正在创建…" else if (promptText.isBlank()) "创建窗口" else "创建并发送")
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }

    if (confirmPermission && approval?.skipsApproval == true && !creating) {
        ConfirmQuickLaunchWithoutApproval(
            sendImmediately = promptText.isNotBlank(),
            onDismiss = { confirmPermission = false },
            onConfirm = {
                confirmPermission = false
                launchTask(approval)
            },
        )
    }
    val clearing = clearReview
    if (clearing != null && draft != null) {
        AlertDialog(
            onDismissRequest = { clearReview = null },
            title = { Text("清除待核对的草稿？") },
            text = {
                Text("将删除这份本机草稿和待核对标记。电脑上的窗口和消息会保留，正在发送的指令也不会取消。请先核对原窗口。")
            },
            confirmButton = {
                TextButton(onClick = {
                    if (!draftCurrent(draft.key) || draft.key in launchingDrafts.value ||
                        !drafts.replace(draft, clearing, QuickDraftValue())
                    ) error = QUICK_SELECTION_CHANGED
                    clearReview = null
                }) { Text("确认清除") }
            },
            dismissButton = { TextButton(onClick = { clearReview = null }) { Text("取消") } },
        )
    }

    if (browsingDrafts && !creating) {
        QuickDraftBrowser(
            items = savedDrafts,
            machines = machines,
            pending = pendingDrafts,
            read = { if (accountCurrent()) drafts.read(it) else null },
            onDismiss = { browsingDrafts = false },
            onChoose = { target, snapshot ->
                val directory = target.directory
                if (accountCurrent() && target.key !in launchingDrafts.value &&
                    directory.matches(hub.machineStore.machines.value) && drafts.read(target) == snapshot
                ) {
                    customCandidate = directory
                    restored = target
                    targetKey = directory.selectionKey
                    local.edit().putString(homeKey, directory.selectionKey).putString(directory.lastAgentKey, target.agent).apply()
                    refresh++
                } else error = QUICK_SELECTION_CHANGED
                browsingDrafts = false
            },
        )
    }

    if ((promptsOpen || promptShortcut != null) && draftKey != null && reviewId == null && !creating) {
        PromptLibrarySheet(
            directory = promptScope(hub.hubUrl, account.namespace, targetMachineId, selectedCandidate?.takeUnless { it.isScratch }?.path),
            draft = promptField.text,
            onInsert = { updatePrompt(insertPrompt(promptField.text, promptField.selection.end, it)) },
            onDismiss = { promptsOpen = false; promptShortcut = null },
            initialGlobalPrompt = promptShortcut,
        )
    }

    if (browsingMachineFolder && targetMachineId != null) {
        val startPath = if (selected.candidate.isScratch) {
            machines.firstOrNull { it.id == targetMachineId }?.metadata?.workspaceRoots?.firstOrNull { it.isNotBlank() }
                ?: selected.candidate.path
        } else selected.candidate.path
        val machineLabel = selected.candidate.machineLabel
        MachineFolderBrowserDialog(
            hub = hub,
            machineId = targetMachineId,
            initialPath = startPath,
            isCurrent = { directoryCurrent(selected) && !submitting },
            onDismiss = { browsingMachineFolder = false },
            onSelect = { chosenPath ->
                val picked = DirectoryCandidate(
                    machineId = targetMachineId,
                    path = chosenPath,
                    displayName = displayNameForPath(chosenPath),
                    machineLabel = machineLabel,
                )
                val directory = selected.copy(candidate = picked)
                restored = null
                customCandidate = directory
                targetKey = directory.selectionKey
                local.edit().putString(homeKey, directory.selectionKey).apply()
                browsingMachineFolder = false
            },
        )
    }
}

@Composable
internal fun QuickDraftBrowser(
    items: List<QuickDraftItem>,
    machines: List<Machine>,
    pending: Set<String>,
    read: (QuickDraftTarget) -> QuickDraftValue?,
    onChoose: (QuickDraftTarget, QuickDraftValue) -> Unit,
    onDismiss: () -> Unit,
) {
    var previewKey by remember { mutableStateOf<String?>(null) }
    val preview = items.firstOrNull { it.target.key == previewKey }
    val snapshot = preview?.let { read(it.target) }
    fun title(target: QuickDraftTarget): String {
        val directory = target.directory
        val live = machines.singleOrNull { it.id == directory.candidate.machineId && it.createdAt == directory.machineCreatedAt }
        val label = live?.let { machineLabel(it, machines) } ?: directory.candidate.machineLabel
        return "$label · ${agentDisplayName(target.agent)}"
    }
    fun status(item: QuickDraftItem) = when {
        item.target.key in pending -> "处理中"
        item.reviewId == null -> "未发送"
        item.reviewId.isBlank() -> "创建待核对"
        else -> "已创建，待核对"
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (preview == null) "本机草稿" else "核对草稿") },
        text = {
            if (preview == null) {
                LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp)) {
                    items(items, key = { it.target.key }) { item ->
                        TextButton(
                            onClick = { previewKey = item.target.key },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(Modifier.fillMaxWidth()) {
                                Text(title(item.target))
                                Text(item.target.directory.candidate.path, style = MaterialTheme.typography.bodySmall)
                                Text(status(item), style = MaterialTheme.typography.labelMedium)
                            }
                        }
                    }
                }
            } else {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(title(preview.target), style = MaterialTheme.typography.titleSmall)
                    Text(preview.target.directory.candidate.path, style = MaterialTheme.typography.bodySmall)
                    Text(status(preview))
                    if (snapshot != null && snapshot.text.isNotEmpty()) {
                        SelectionContainer { Text(snapshot.text) }
                    }
                    Text(
                        when {
                            snapshot == null -> "当前账号已变化，请关闭后重新选择。"
                            !preview.target.directory.matches(machines) -> "原电脑不可用，只能查看本机草稿。"
                            preview.target.key in pending -> "操作尚未结束，请稍后核对结果。"
                            else -> "恢复选择只切换电脑目录和助手，不会创建窗口或发送指令。"
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        },
        confirmButton = {
            if (preview != null && snapshot != null && preview.target.key !in pending &&
                preview.target.directory.matches(machines)
            ) {
                TextButton(onClick = { onChoose(preview.target, snapshot) }) { Text("恢复选择") }
            } else {
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
        },
        dismissButton = {
            if (preview != null) TextButton(onClick = { previewKey = null }) { Text("返回列表") }
        },
    )
}

@Composable
internal fun QuickPromptChip(
    prompt: SavedPrompt,
    enabled: Boolean,
    onInsert: (String) -> Unit,
    onFill: () -> Unit,
) {
    AssistChip(
        enabled = enabled,
        onClick = {
            if (PromptTemplate.parse(prompt.body) == null) onInsert(prompt.body) else onFill()
        },
        label = { Text(prompt.body, maxLines = 1) },
    )
}

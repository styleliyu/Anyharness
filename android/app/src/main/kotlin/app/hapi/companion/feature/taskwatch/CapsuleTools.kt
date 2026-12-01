package app.hapi.companion.feature.taskwatch

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.HapiApp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.ChatViewModel
import app.hapi.companion.feature.chat.SessionConfigSheetContent
import app.hapi.protocol.wire.*
import kotlinx.coroutines.launch
import java.util.UUID

internal data class NewTaskChoice(val machine: String, val path: String, val agents: List<String>)

internal suspend fun createDirectoryTask(context: android.content.Context, hub: HubGraph, prefs: HarnessPrefs, choice: NewTaskChoice, agent: String): String {
    val storage = (context.applicationContext as HapiApp).appGraph.newSessionPrefs
    val stored = storage.readPrefs()
    val launch = app.hapi.companion.feature.newsession.NewSessionLogic.resolvePreferredLaunchSettings(agent, stored.launchSettings[choice.machine]?.get(agent))
    val form = app.hapi.companion.feature.newsession.NewSessionForm(machineId = choice.machine, directory = choice.path,
        agent = agent, model = prefs.model(agent) ?: launch.model, effort = launch.effort,
        modelReasoningEffort = launch.modelReasoningEffort, permissionMode = launch.permissionMode ?: "default")
    val result = hub.session.api.spawnSession(choice.machine, app.hapi.companion.feature.newsession.NewSessionLogic.buildSpawnRequest(form, false))
    val id = result.sessionId
    check(result.type == "success" && id != null) { result.message ?: "Cannot create task" }
    storage.writePrefs(stored.copy(lastMachineId = choice.machine, recentPaths = stored.recentPaths +
        (choice.machine to app.hapi.companion.feature.newsession.NewSessionLogic.pushRecent(stored.recentPaths[choice.machine].orEmpty(), choice.path))))
    return id
}

@Composable
internal fun NewTaskDialog(choice: NewTaskChoice, prefs: HarnessPrefs, onDismiss: () -> Unit, onCreate: (String) -> Unit) {
    AlertDialog(onDismissRequest = onDismiss, title = { Text(stringResource(R.string.harness_new_here)) }, text = {
        app.hapi.companion.ui.components.OverlayDialogWindow()
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(choice.path, fontSize = 12.sp)
            if (choice.agents.isEmpty()) Text(stringResource(R.string.harness_no_agents))
            choice.agents.forEach { agent -> TextButton(onClick = { onCreate(agent) }) {
                Text("$agent · ${prefs.model(agent) ?: stringResource(R.string.harness_default_config)}", maxLines = 2)
            } }
        }
    }, confirmButton = {}, dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.harness_cancel)) } })
}

@Composable
internal fun TaskSelector(hub: HubGraph, sessions: List<SessionSummary>, machines: List<Machine>, prefs: HarnessPrefs,
    onSelect: (String) -> Unit, onBack: () -> Unit, selectedSessionId: String? = null,
    initialDirectory: Pair<String, String>? = null, onNew: (String, String) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val appGraph = (context.applicationContext as HapiApp).appGraph
    var recent by remember { mutableStateOf<Map<String, List<String>>>(emptyMap()) }
    var directory by remember { mutableStateOf(initialDirectory) }
    val readState by hub.lastSeenStore.state.collectAsState()
    var archive by remember { mutableStateOf<SessionSummary?>(null) }
    var search by remember { mutableStateOf("") }
    var details by remember { mutableStateOf<String?>(null) }
    var newPath by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    fun archiveTask(row: SessionSummary) { scope.launch {
        try { hub.sessionStore.archiveSession(row.id) }
        catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.message }
    } }
    archive?.let { row -> AlertDialog(onDismissRequest = { archive = null },
        title = { Text(stringResource(R.string.harness_archive)) },
        text = { app.hapi.companion.ui.components.OverlayDialogWindow(); Text(stringResource(R.string.harness_archive_running)) },
        confirmButton = { TextButton(onClick = { archive = null; archiveTask(row) }) { Text(stringResource(R.string.harness_archive)) } },
        dismissButton = { TextButton(onClick = { archive = null }) { Text(stringResource(R.string.harness_cancel)) } }) }
    LaunchedEffect(hub) {
        try { hub.sessionStore.refresh(); hub.machineStore.refresh(); recent = appGraph.newSessionPrefs.readPrefs().recentPaths }
        catch (failure: Exception) { error = failure.message }
    }
    val directories = buildList {
        sessions.forEach { row -> row.metadata?.let { add((it.machineId ?: "") to it.path) } }
        machines.forEach { machine ->
            (machine.metadata?.workspaceRoots.orEmpty() + recent[machine.id].orEmpty() + prefs.list("dirs:${hub.hubUrl}:${machine.id}")).forEach { add(machine.id to it) }
        }
    }.distinct()
    Column(Modifier.fillMaxWidth().heightIn(max = 440.dp)) {
        Row {
            TextButton(onClick = { if (directory != null) directory = null else onBack() }) { Text(stringResource(R.string.harness_directories)) }
            directory?.let { selected -> TextButton(onClick = { onNew(selected.first, selected.second) }) { Text(stringResource(R.string.harness_new_task)) } }
        }
        OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(stringResource(R.string.harness_search)) })
        details?.let { Text(it, Modifier.clickable { details = null }.padding(6.dp), fontSize = 12.sp) }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        LazyColumn(Modifier.weight(1f, fill = false)) {
            val selected = directory
            if (selected == null) {
                items(directories.filter { it.second.contains(search, true) }) { item ->
                    Row(Modifier.fillMaxWidth()) {
                        TextButton(onClick = { directory = item; search = "" }, modifier = Modifier.weight(1f)) { Text(item.second.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')) }
                        TextButton(onClick = { details = "${machines.firstOrNull { it.id == item.first }?.metadata?.host ?: item.first}\n${item.second}" }) { Text("ⓘ") }
                    }
                }
                item {
                    OutlinedTextField(newPath, { newPath = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.harness_add_directory)) })
                    machines.filter { it.active }.forEach { machine -> TextButton(enabled = !refreshing && newPath.isNotBlank(), onClick = {
                        scope.launch {
                            refreshing = true
                            try {
                                val result = hub.session.api.listMachineDirectory(machine.id, newPath)
                                if (!result.success) error(result.error ?: "Directory unavailable")
                                val key = "dirs:${hub.hubUrl}:${machine.id}"
                                prefs.saveList(key, (prefs.list(key) + newPath).distinct())
                                directory = machine.id to newPath; newPath = ""
                            } catch (failure: Exception) { error = failure.message }
                            finally { refreshing = false }
                        }
                    }) { Text(stringResource(R.string.harness_add_to, machine.metadata?.displayName ?: machine.metadata?.host ?: machine.id)) } }
                }
            } else {
                val rows = sessions.filter { it.metadata?.machineId.orEmpty() == selected.first && it.metadata?.path == selected.second && it.metadata?.lifecycleState != "archived" }
                    .filter { (it.metadata?.name ?: it.metadata?.summary?.text ?: it.id).contains(search, true) }
                    .sortedWith(compareByDescending<SessionSummary> { it.pinned == true }.thenByDescending { it.lastUserMessageAt ?: it.createdAt ?: 0 })
                if (rows.isEmpty()) item { Text(stringResource(R.string.harness_empty_directory), Modifier.padding(12.dp)) }
                items(rows, key = { it.id }) { row ->
                    val unread = app.hapi.data.store.LastSeenStore.isUnread(row, readState)
                    var menu by remember(row.id) { mutableStateOf(false) }
                    Row(Modifier.fillMaxWidth().background(if (row.id == selectedSessionId) MaterialTheme.colorScheme.surfaceContainerHigh else Color.Transparent).padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f).clickable { onSelect(row.id) }.padding(8.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (unread) Text("●", color = Color(0xFF4B9FFF), fontSize = 9.sp, modifier = Modifier.padding(end = 6.dp))
                                Text(row.metadata?.name ?: row.metadata?.summary?.text ?: row.id.take(8), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            val stage = when { "input" in row.pendingRequestKinds -> R.string.watch_input
                                row.pendingRequestsCount > 0 -> R.string.watch_approval
                                row.thinking -> R.string.watch_running; !row.active -> R.string.watch_stopped; else -> R.string.watch_idle }
                            val time = (row.lastUserMessageAt ?: row.createdAt)?.let { java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(it)) }
                            Text(stringResource(stage) + (time?.let { " · $it" } ?: ""), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Box {
                            IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, stringResource(R.string.harness_settings)) }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(if (row.pinned == true) stringResource(R.string.harness_unpin) else stringResource(R.string.harness_pin)) }, onClick = { menu = false; scope.launch {
                                try { hub.sessionStore.setPinMode(row.id, if (row.pinned == true) "none" else "project") }
                                catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
                                catch (failure: Exception) { error = failure.message }
                            } })
                            DropdownMenuItem(text = { Text(stringResource(R.string.harness_archive)) }, onClick = { menu = false; if (row.active) archive = row else archiveTask(row) })
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ComputerFiles(hub: HubGraph, model: ChatViewModel, onSelected: () -> Unit) {
    var path by remember(model.sessionId) { mutableStateOf("") }
    var entries by remember { mutableStateOf<List<DirectoryEntry>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    LaunchedEffect(path) {
        loading = true
        try {
            val result = hub.session.api.listSessionDirectory(model.sessionId, path)
            if (!result.success) error(result.error ?: "Directory unavailable")
            entries = result.entries.orEmpty(); error = null
        } catch (failure: Exception) { error = failure.message }
        finally { loading = false }
    }
    Column {
        Text(stringResource(R.string.harness_files_note), fontSize = 12.sp)
        if (path.isNotEmpty()) TextButton(onClick = { path = path.substringBeforeLast('/', "") }) { Text(stringResource(R.string.harness_parent)) }
        if (loading) CircularProgressIndicator()
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        LazyColumn {
            items(entries, key = { it.name }) { entry -> TextButton(onClick = {
                val next = listOf(path, entry.name).filter { it.isNotEmpty() }.joinToString("/")
                if (entry.type == "directory") path = next
                else if (entry.type == "file") {
                    val base = model.uiState.value.basePath.orEmpty().trimEnd('/', '\\')
                    val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(entry.name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
                    model.attachments.addReference(AttachmentMetadata(UUID.randomUUID().toString(), entry.name, mime, entry.size ?: 0, "$base/$next"))
                    onSelected()
                }
            }) { Text((if (entry.type == "directory") "▸ " else "＋ ") + entry.name, maxLines = 1) } }
        }
    }
}

@Composable
internal fun AgentMenu(hub: HubGraph, model: ChatViewModel, prefs: HarnessPrefs, onSettings: () -> Unit, onSelected: () -> Unit) {
    var commands by remember { mutableStateOf<List<SlashCommand>>(emptyList()) }
    var skills by remember { mutableStateOf<List<SkillSummary>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    val state by model.uiState.collectAsState()
    val flavor = state.flavor.orEmpty()
    LaunchedEffect(model.sessionId) {
        try { commands = hub.session.api.getSlashCommands(model.sessionId).commands.orEmpty(); skills = hub.session.api.getSkills(model.sessionId).skills.orEmpty() }
        catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.message }
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        val selected = prefs.list("commands:$flavor")
        if (selected.isEmpty()) TextButton(onClick = onSettings) { Text(stringResource(R.string.harness_pick_commands)) }
        selected.mapNotNull { name -> commands.firstOrNull { it.name == name } }.forEach { command ->
            TextButton(onClick = { model.selectSlashCommand(command); onSelected() }) { Text("/${command.name}") }
        }
        Text(stringResource(R.string.harness_skills), fontSize = 12.sp)
        skills.forEach { skill -> TextButton(onClick = { model.insertComposerText("\$${skill.name} "); onSelected() }) { Text(skill.name) } }
        Text(stringResource(R.string.harness_mcp_note), fontSize = 12.sp)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
internal fun CapsuleSettings(hub: HubGraph, model: ChatViewModel, prefs: HarnessPrefs, onChanged: () -> Unit) {
    val config by model.config.collectAsState()
    var commands by remember { mutableStateOf<List<String>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(model.sessionId) {
        model.loadModelOptions()
        try { commands = hub.session.api.getSlashCommands(model.sessionId).commands.orEmpty().map { it.name } }
        catch (failure: Exception) { error = failure.message }
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Text(stringResource(R.string.harness_default_model))
        config.modelOptions?.forEach { option -> TextButton(onClick = { prefs.saveModel(config.flavor.orEmpty(), option.value); model.setModel(option.value) }) { Text(option.label) } }
        Text("/ 命令 · ${config.flavor}")
        OrderedOptions(commands, "commands:${config.flavor.orEmpty()}", emptyList(), prefs, onChanged)
        Text(stringResource(R.string.harness_capsule_actions))
        OrderedOptions(HarnessPrefs.CAPSULE_ACTIONS, "capsule", HarnessPrefs.CAPSULE_ACTIONS, prefs, onChanged)
        Text(stringResource(R.string.harness_notification_actions))
        OrderedOptions(HarnessPrefs.NOTIFICATION_ACTIONS, "notification", HarnessPrefs.NOTIFICATION_ACTIONS, prefs, onChanged)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
private fun OrderedOptions(catalog: List<String>, key: String, defaults: List<String>, prefs: HarnessPrefs, onChanged: () -> Unit) {
    var selected by remember(key) { mutableStateOf(prefs.list(key, defaults)) }
    var order by remember(key, catalog) { mutableStateOf((selected + catalog).distinct()) }
    fun save() { prefs.saveList(key, order.filter { it in selected }); onChanged() }
    order.forEachIndexed { index, item ->
        Row(Modifier.fillMaxWidth().pointerInput(order, item) {
            var distance = 0f
            detectDragGesturesAfterLongPress(onDragStart = { distance = 0f }, onDragEnd = {
                val target = (index + (distance / 50.dp.toPx()).toInt()).coerceIn(0, order.lastIndex)
                order = order.toMutableList().apply { removeAt(index); add(target, item) }; save()
            }, onDrag = { change, delta -> change.consume(); distance += delta.y })
        }) {
            Checkbox(item in selected, onCheckedChange = { checked -> selected = if (checked) selected + item else selected - item; save() })
            Text(if (key.startsWith("commands:")) "/$item" else actionLabel(item), Modifier.padding(vertical = 12.dp).weight(1f))
            Text("≡", Modifier.padding(12.dp))
        }
    }
}

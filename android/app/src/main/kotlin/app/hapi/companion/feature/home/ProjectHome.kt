package app.hapi.companion.feature.home

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.HarnessProject
import app.hapi.protocol.wire.HarnessProjectImportEntry
import app.hapi.protocol.wire.HarnessProjectImportRequest
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.coroutines.cancellation.CancellationException

/** Projects are persistent Hub records. Directory browsing is only an import action. */
@Composable
internal fun ProjectHome(
    hub: HubGraph,
    onOpenSession: (String) -> Unit,
    onOpenTask: (app.hapi.protocol.wire.HarnessTask) -> Unit,
    onNewTask: ((HarnessProject) -> Unit)?,
    onUnassociatedHistory: () -> Unit,
) {
    val state by hub.projectStore.state.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val scope = rememberCoroutineScope()
    var selectedProjectId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var search by rememberSaveable(hub.hubUrl, selectedProjectId) { mutableStateOf("") }
    var archived by rememberSaveable(hub.hubUrl, selectedProjectId) { mutableStateOf(false) }
    var importing by rememberSaveable(hub.hubUrl) { mutableStateOf(false) }
    var importMachineId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var importPath by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var directories by remember { mutableStateOf<List<String>>(emptyList()) }
    var browsing by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var importingOperationId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var workerSettingsTaskId by rememberSaveable(hub.hubUrl) { mutableStateOf<String?>(null) }
    var editingDefaults by rememberSaveable(hub.hubUrl, selectedProjectId) { mutableStateOf(false) }
    var selectedMembersTaskId by rememberSaveable(hub.hubUrl, selectedProjectId) { mutableStateOf<String?>(null) }
    var renameTaskId by rememberSaveable(hub.hubUrl, selectedProjectId) { mutableStateOf<String?>(null) }
    var name by rememberSaveable(hub.hubUrl, selectedProjectId) { mutableStateOf("") }
    val project = state.snapshot.projects.find { it.projectId == selectedProjectId }

    LaunchedEffect(hub) { hub.projectStore.refresh() }
    LaunchedEffect(selectedProjectId, archived) {
        val id = selectedProjectId
        if (id == null) hub.projectStore.leaveProject()
        else {
            hub.projectStore.openProject(id, archived)
            while (isActive) {
                delay(5000)
                hub.projectStore.refreshTaskStatus(id, archived)
            }
        }
    }
    LaunchedEffect(importMachineId, importPath, importing) {
        actionError = null
        directories = emptyList()
        val machineId = importMachineId
        val path = importPath
        if (!importing || machineId == null || path == null) return@LaunchedEffect
        browsing = true
        try {
            val result = hub.session.api.listMachineDirectory(machineId, path)
            if (!result.success) error(result.error ?: "无法读取目录")
            val separator = if (path.contains('\\')) "\\" else "/"
            directories = result.entries.orEmpty().filter { it.type == "directory" }.map { path.trimEnd('/', '\\') + separator + it.name }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (failure: Exception) { actionError = failure.message }
        finally { browsing = false }
    }
    BackHandler(enabled = importing || selectedProjectId != null) {
        if (importing) { importing = false; importMachineId = null; importPath = null }
        else { selectedProjectId = null; hub.projectStore.leaveProject() }
    }

    Column(Modifier.fillMaxSize()) {
        if (state.offline) Text("电脑离线或尚未同步 · 上次同步：${state.snapshot.syncedAt?.let { java.text.DateFormat.getDateTimeInstance().format(java.util.Date(it)) } ?: "暂无"}", Modifier.padding(16.dp))
        if (state.loading || browsing) LinearProgressIndicator(Modifier.fillMaxWidth())
        (actionError ?: state.error)?.let { Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error) }
        if (importing) {
            Text("导入电脑项目", Modifier.padding(16.dp), style = MaterialTheme.typography.titleLarge)
            TextButton(onClick = { importing = false; importMachineId = null; importPath = null }) { Text("取消导入") }
            val machine = machines.find { it.id == importMachineId }
            if (machine == null) LazyColumn {
                items(machines, key = { it.id }) { value ->
                    ListItem(headlineContent = { Text(value.metadata?.displayName ?: value.metadata?.host ?: value.id) },
                        supportingContent = { Text(if (value.active) "选择这台电脑的开放目录" else "电脑离线") },
                        modifier = Modifier.clickable(enabled = value.active) { importMachineId = value.id })
                }
                if (machines.isEmpty()) item { Text("没有已连接的电脑。请先在电脑启动服务并配对。", Modifier.padding(16.dp)) }
            } else {
                Text(machine.metadata?.displayName ?: machine.metadata?.host ?: machine.id, Modifier.padding(horizontal = 16.dp))
                val roots = machine.metadata?.workspaceRoots.orEmpty()
                if (roots.isEmpty()) Text("电脑尚未开放可浏览目录，请在电脑的“项目与目录”中设置。", Modifier.padding(16.dp))
                if (importPath == null) LazyColumn {
                    items(roots, key = { it }) { root ->
                        ListItem(headlineContent = { Text(root) }, modifier = Modifier.clickable { importPath = root })
                    }
                } else {
                    Text(importPath.orEmpty(), Modifier.padding(16.dp))
                    Row {
                        TextButton(onClick = {
                            val path = importPath.orEmpty().trimEnd('/', '\\')
                            val parent = path.substringBeforeLast(if (path.contains('\\')) '\\' else '/', "")
                            importPath = if (path in roots.map { it.trimEnd('/', '\\') }) null else roots.find { it.trimEnd('/', '\\') == parent } ?: parent.takeIf { it.isNotEmpty() }
                        }) { Text("上一层") }
                        Button(enabled = machine.active && !browsing && actionError == null, onClick = {
                            val path = importPath ?: return@Button
                            scope.launch {
                                try {
                                    val operationId = importingOperationId ?: UUID.randomUUID().toString().also { importingOperationId = it }
                                    val response = hub.session.api.importProjects(HarnessProjectImportRequest(operationId, machine.id, listOf(HarnessProjectImportEntry("0", path))))
                                    val item = response.items.singleOrNull()
                                    if (response.operation.state in listOf("failed", "partial")) importingOperationId = null
                                    val imported = item?.project ?: error(item?.error ?: "导入结果待确认，请重试查询原操作")
                                    importingOperationId = null
                                    hub.projectStore.refresh()
                                    importing = false; selectedProjectId = imported.projectId; importPath = null; importMachineId = null
                                } catch (cancelled: CancellationException) { throw cancelled }
                                catch (failure: Exception) { actionError = failure.message }
                            }
                        }) { Text("导入此文件夹") }
                    }
                    Text("保存电脑目录关联，不复制文件。", Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall)
                    LazyColumn { items(directories, key = { it }) { path ->
                        ListItem(headlineContent = { Text(path.substringAfterLast(if (path.contains('\\')) '\\' else '/')) }, modifier = Modifier.clickable { importPath = path; importingOperationId = null })
                    } }
                }
            }
        } else if (project == null) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("项目", style = MaterialTheme.typography.headlineSmall)
                TextButton(onClick = { importing = true; actionError = null; importingOperationId = null }) { Text("导入项目") }
            }
            OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth().padding(16.dp), placeholder = { Text("搜索已导入项目") }, singleLine = true)
            LazyColumn(Modifier.weight(1f)) {
                items(state.snapshot.projects.filter { it.displayName.contains(search, true) || it.path.contains(search, true) }, key = { it.projectId }) { value ->
                    ListItem(headlineContent = { Text(value.displayName, maxLines = 2) }, supportingContent = { Text(value.path, maxLines = 2) },
                        modifier = Modifier.clickable { selectedProjectId = value.projectId })
                }
                if (state.snapshot.projects.isEmpty() && !state.loading) item { Text("还没有导入项目。", Modifier.padding(16.dp)) }
                item { TextButton(onClick = onUnassociatedHistory) { Text("待关联历史与原有记录") } }
            }
        } else {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { selectedProjectId = null }) { Text("‹ 项目") }
                Text(project.displayName, Modifier.weight(1f).padding(12.dp), maxLines = 2)
                TextButton(enabled = onNewTask != null, onClick = { onNewTask?.invoke(project) }) { Text("＋ 新任务") }
            }
            if (onNewTask == null) Text("项目运行配置尚未就绪，请先在电脑配置运行环境与模型。", Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall)
            Row {
                TextButton(enabled = !state.offline, onClick = { editingDefaults = true }) { Text("项目默认设置") }
                TextButton(onClick = { archived = !archived }) { Text(if (archived) "返回当前任务" else "历史与归档") }
                TextButton(onClick = { scope.launch { hub.projectStore.openProject(project.projectId, archived) } }) { Text("刷新") }
            }
            OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp), placeholder = { Text("搜索任务") }, singleLine = true)
            val tasks = state.snapshot.tasks[project.projectId]
            tasks?.sources?.filter { it.status !in listOf("available", "complete") }?.forEach { source -> Text(source.error ?: "部分历史尚未读取：${source.source}", Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error) }
            LazyColumn(Modifier.weight(1f)) {
                items(tasks?.items.orEmpty().filter { it.archived == archived && it.title.contains(search, true) }, key = { it.taskId }) { task ->
                    var restoreId by rememberSaveable(task.taskId) { mutableStateOf<String?>(null) }
                    var restoreRevision by rememberSaveable(task.taskId) { mutableStateOf(task.revision) }
                    ListItem(headlineContent = { Text((if (task.pinned) "★ " else "") + task.title, maxLines = 2) },
                        supportingContent = { Text(taskStatusLabel(task.status, state.offline) + when (task.status?.access) {
                            "live" -> " · 可继续对话"
                            "read_only" -> " · 可查看历史"
                            "unavailable" -> " · 对话暂不可用"
                            else -> ""
                        }) },
                        trailingContent = {
                            var menu by remember { mutableStateOf(false) }
                            Box {
                                TextButton(onClick = { menu = true }) { Text("⋮") }
                                DropdownMenu(menu, { menu = false }) {
                                    DropdownMenuItem(text = { Text("重命名任务") }, enabled = !state.offline, onClick = {
                                        menu = false; name = task.title; renameTaskId = task.taskId
                                    })
                                    DropdownMenuItem(text = { Text("恢复或核对原任务（旧输入保持冻结）") }, enabled = !state.offline, onClick = {
                                        menu = false
                                        scope.launch {
                                            try {
                                                val previous = task.restoreOperationId?.let { hub.session.api.getHarnessOperation(it).operation }
                                                val operation = if (previous?.state in listOf("running", "waiting_confirmation")) previous!! else {
                                                    val id = restoreId ?: UUID.randomUUID().toString().also { restoreId = it; restoreRevision = task.revision }
                                                    hub.session.api.restoreHarnessTask(task.taskId, id, restoreRevision).operation
                                                }
                                                if (operation.state == "failed") { restoreId = null; actionError = operation.error ?: "恢复已结束，原历史和旧输入保留，可重新恢复" }
                                                else if (operation.state == "succeeded") { restoreId = null; actionError = null }
                                                else actionError = "恢复结果待确认，旧输入已保留；请继续核对原操作"
                                                hub.projectStore.openProject(project.projectId, archived)
                                            } catch (cancelled: CancellationException) { throw cancelled }
                                            catch (failure: Exception) { actionError = failure.message ?: "恢复未完成，原任务已保留" }
                                        }
                                    })
                                    if (task.restoreOperationId != null && task.control?.phase == "unknown") DropdownMenuItem(text = { Text("取消待确认的恢复（停止相关成员，保留历史）") }, enabled = !state.offline, onClick = {
                                        menu = false
                                        scope.launch {
                                            try {
                                                val operation = hub.session.api.cancelHarnessRestore(task.taskId, task.restoreOperationId ?: error("恢复操作已变化")).operation
                                                if (operation.state == "failed") { restoreId = null; actionError = "恢复已取消，旧输入保持冻结；可以重新恢复原任务" }
                                                else actionError = "取消恢复的结果待确认，请查询原操作"
                                                hub.projectStore.openProject(project.projectId, archived)
                                            } catch (cancelled: CancellationException) { throw cancelled }
                                            catch (failure: Exception) { actionError = failure.message }
                                        }
                                    })
                                    DropdownMenuItem(text = { Text("此任务的协作模型") }, enabled = !state.offline, onClick = { menu = false; workerSettingsTaskId = task.taskId })
                                    DropdownMenuItem(text = { Text("协作成员（${task.members.size}）") }, onClick = {
                                        menu = false; selectedMembersTaskId = task.taskId
                                        scope.launch { hub.projectStore.openProject(project.projectId, archived) }
                                    })
                                    DropdownMenuItem(text = { Text(if (task.pinned) "取消置顶" else "置顶") }, onClick = { menu = false; scope.launch { try {
                                        hub.session.api.patchTask(task.taskId, task.revision, buildJsonObject { put("pinned", !task.pinned) }); hub.projectStore.openProject(project.projectId, archived)
                                    } catch (cancelled: CancellationException) { throw cancelled } catch (failure: Exception) { actionError = failure.message } } })
                                    DropdownMenuItem(text = { Text(if (task.archived) "恢复记录" else "归档（电脑工作继续）") }, onClick = { menu = false; scope.launch { try {
                                        hub.session.api.patchTask(task.taskId, task.revision, buildJsonObject { put("archived", !task.archived) }); hub.projectStore.openProject(project.projectId, archived)
                                    } catch (cancelled: CancellationException) { throw cancelled } catch (failure: Exception) { actionError = failure.message } } })
                                }
                            }
                        }, modifier = Modifier.clickable { onOpenTask(task) })
                }
                if (tasks != null && tasks.items.isEmpty() && !state.loading) item { Text(if (archived) "暂无归档任务" else "开始这个项目的第一项任务", Modifier.padding(16.dp)) }
            }
        }
    }
    val renaming = project?.let { state.snapshot.tasks[it.projectId]?.items?.find { task -> task.taskId == renameTaskId } }
    if (renaming != null && project != null) AlertDialog(onDismissRequest = { renameTaskId = null },
        title = { Text("重命名任务") },
        text = { OutlinedTextField(value = name, onValueChange = { name = it }, singleLine = true, label = { Text("任务名称") }) },
        confirmButton = {
            TextButton(enabled = name.isNotBlank(), onClick = {
                renameTaskId = null
                val title = name.trim()
                scope.launch {
                    try {
                        hub.session.api.patchTask(renaming.taskId, renaming.revision, buildJsonObject { put("title", title) })
                        hub.projectStore.refreshTaskStatus(project.projectId, archived)
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (failure: Exception) { actionError = failure.message }
                }
            }) { Text("保存") }
        }, dismissButton = { TextButton(onClick = { renameTaskId = null }) { Text("取消") } })
    workerSettingsTaskId?.let { id -> project?.let { TaskWorkerSheet(hub, it, id, onDismiss = { workerSettingsTaskId = null }) } }
    if (editingDefaults && project != null) {
        val model = viewModel<ProjectDefaultsViewModel>(key = "project-defaults:${hub.hubUrl}:${project.projectId}",
            factory = viewModelFactory { initializer { ProjectDefaultsViewModel(hub, project) } })
        ProjectDefaultsSheet(model, onDismiss = { editingDefaults = false })
    }
    selectedMembersTaskId?.let { taskId ->
        val task = project?.let { state.snapshot.tasks[it.projectId]?.items?.find { item -> item.taskId == taskId } }
        TaskMembersSheet(task?.members.orEmpty(), state.offline, state.loading, onDismiss = { selectedMembersTaskId = null },
            onRefresh = { project?.let { scope.launch { hub.projectStore.openProject(it.projectId, archived) } } },
            onOpenSession = { id -> selectedMembersTaskId = null; onOpenSession(id) })
    }
}

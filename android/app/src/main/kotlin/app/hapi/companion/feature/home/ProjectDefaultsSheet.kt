package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*
import app.hapi.protocol.wire.HarnessModelChoice

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProjectDefaultsSheet(model: ProjectDefaultsViewModel, onDismiss: () -> Unit) {
    val state by model.state.collectAsState()
    LaunchedEffect(model) { model.open() }
    var picker by remember { mutableStateOf<String?>(null) }
    var discard by remember { mutableStateOf(false) }
    val editable = !state.loading && !state.busy && state.draft?.pending == null
    fun modelLabel(choice: HarnessModelChoice?): String {
        if (choice == null) return "尚未配置"
        val connection = state.connections.find { it.connectionId == choice.connectionId }
        val entry = connection?.models?.find { it.providerId == choice.providerId && it.modelId == choice.modelId }
        return "${entry?.name ?: choice.modelId} · ${connection?.displayName ?: choice.providerId}"
    }
    fun thinkingLabel(value: String) = when (value) {
        "inherit" -> "继承默认"; "model-default" -> "模型默认"; "off" -> "关闭"; else -> value
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        LazyColumn(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
            item {
                Text("项目默认设置", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), style = MaterialTheme.typography.titleLarge)
                Text(model.project.displayName, Modifier.padding(horizontal = 20.dp), style = MaterialTheme.typography.bodyMedium)
                Text("用于之后新建的任务。正在执行和已经排队的工作保留各自设置。", Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall)
                if (state.loading || state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                state.error?.let { Text(it, Modifier.padding(20.dp), color = MaterialTheme.colorScheme.error) }
                state.notice?.let { Text(it, Modifier.padding(20.dp)) }
                if (state.conflict) Text("电脑或其他设备已修改默认设置。本地选择已保留，请重新读取后再保存。", Modifier.padding(20.dp), color = MaterialTheme.colorScheme.error)
            }
            for ((name, worker) in listOf("主 Agent" to false, "工作成员" to true)) {
                item {
                    val local = (if (worker) state.draft?.worker else state.draft?.main) ?: DefaultRoleDraft()
                    val effective = model.effective(worker)
                    Text(name, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), style = MaterialTheme.typography.titleMedium)
                    val roleName = state.roles.find { it["roleDefinitionId"]?.jsonPrimitive?.content == effective.roleDefinitionId }?.get("name")?.jsonPrimitive?.content
                    ListItem(headlineContent = { Text("角色与工具范围") }, supportingContent = { Text(roleName ?: if (local.roleDefinitionId == "none") "不指定角色，使用标准权限" else "继承默认角色") },
                        trailingContent = { TextButton(enabled = editable, onClick = { picker = if (worker) "worker-role" else "main-role" }) { Text("更改") } })
                    ListItem(headlineContent = { Text("模型") }, supportingContent = {
                        Text(if (local.model == null) "继承默认 · ${modelLabel(effective.model)}" else modelLabel(local.model))
                    }, trailingContent = { TextButton(enabled = editable, onClick = { picker = if (worker) "worker-model" else "main-model" }) { Text("更改") } })
                    ListItem(headlineContent = { Text("思考") }, supportingContent = {
                        Text(if (local.thinking == "inherit") "继承默认 · ${thinkingLabel(effective.thinking)}" else thinkingLabel(local.thinking))
                    }, trailingContent = { TextButton(enabled = editable, onClick = { picker = if (worker) "worker-thinking" else "main-thinking" }) { Text("更改") } })
                }
            }
            item {
                Text("工作成员使用独立的持久会话，执行审批可在成员对话中处理。默认设置用于之后新建的任务。", Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall)
                Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(enabled = !state.loading && !state.busy && state.draft?.pending == null, onClick = { discard = true }) { Text("重新读取") }
                    Button(enabled = !state.loading && !state.busy && !state.conflict && state.draft != null, onClick = model::saveOrCheck) {
                        Text(if (state.draft?.pending != null) "查询原保存操作" else "保存默认设置")
                    }
                }
            }
        }
    }
    if (discard) AlertDialog(onDismissRequest = { discard = false }, title = { Text("重新读取默认设置？") },
        text = { Text("将放弃此页未保存的选择，读取电脑当前值。") },
        confirmButton = { TextButton(onClick = { discard = false; model.reload(discardDraft = true) }) { Text("重新读取") } },
        dismissButton = { TextButton(onClick = { discard = false }) { Text("保留选择") } })

    picker?.let { selection ->
        val worker = selection.startsWith("worker")
        if (selection.endsWith("role")) {
            AlertDialog(onDismissRequest = { picker = null }, title = { Text("选择声明式角色") }, text = {
                LazyColumn {
                    item { TextButton(enabled = editable, onClick = { model.selectRole(worker, null); picker = null }) { Text("继承默认") } }
                    item { TextButton(enabled = editable, onClick = { model.selectRole(worker, "none"); picker = null }) { Text("不指定角色，使用标准权限") } }
                    for (definition in state.roles) item {
                        TextButton(enabled = editable, onClick = { model.selectRole(worker, definition.getValue("roleDefinitionId").jsonPrimitive.content); picker = null }) {
                            Text(definition.getValue("name").jsonPrimitive.content + "\n工具：" + definition["allowedTools"]?.jsonArray.orEmpty().joinToString { it.jsonPrimitive.content })
                        }
                    }
                    if (state.roles.isEmpty()) item { Text("请先在电脑模型与服务页导入声明式角色。") }
                }
            }, confirmButton = { TextButton(onClick = { picker = null }) { Text("关闭") } })
            return@let
        }
        val effective = model.effective(worker)
        val selectedModel = state.connections.find { it.connectionId == effective.model?.connectionId }?.models
            ?.find { it.modelId == effective.model?.modelId && it.providerId == effective.model?.providerId }
        AlertDialog(onDismissRequest = { picker = null }, title = { Text(if (selection.endsWith("model")) "选择模型" else "选择思考设置") },
            text = {
                LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
                    if (selection.endsWith("model")) {
                        item { TextButton(enabled = editable, onClick = { model.edit(worker, changeModel = true); picker = null }) { Text("继承默认") } }
                        for (connection in state.connections) {
                            item { Text(connection.displayName, style = MaterialTheme.typography.titleSmall) }
                            items(connection.models, key = { "${connection.connectionId}:${it.providerId}:${it.modelId}" }) { entry ->
                                TextButton(enabled = editable && connection.credentialStatus == "configured" && connection.catalogStatus == "available", onClick = {
                                    model.edit(worker, HarnessModelChoice(connection.connectionId, entry.providerId, entry.modelId), changeModel = true); picker = null
                                }) { Text("${entry.name}\n${entry.providerId} · ${entry.modelId}") }
                            }
                        }
                        if (state.connections.isEmpty()) item { Text("请先在电脑添加并授权模型服务。") }
                    } else {
                        items(listOf("inherit", "model-default") + selectedModel?.thinkingLevels.orEmpty()) { value ->
                            TextButton(enabled = editable, onClick = { model.edit(worker, thinking = value); picker = null }) { Text(thinkingLabel(value)) }
                        }
                        if (selectedModel?.thinkingLevels == null) item { Text("模型尚未明确或没有可用档位；任务启动时会核对实际设置。") }
                    }
                }
            }, confirmButton = { TextButton(onClick = { picker = null }) { Text("关闭") } })
    }
}

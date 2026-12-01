package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.UUID

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TaskWorkerSheet(hub: HubGraph, project: HarnessProject, taskId: String, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val key = "task-worker:$taskId"
    var revision by remember { mutableStateOf(0L) }
    var connections by remember { mutableStateOf<List<HarnessConnection>>(emptyList()) }
    var choice by remember { mutableStateOf<HarnessModelChoice?>(null) }
    var thinking by remember { mutableStateOf("model-default") }
    var pending by remember { mutableStateOf<JsonObject?>(null) }
    var ready by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var confirmClose by remember { mutableStateOf(false) }
    var dirty by remember { mutableStateOf(false) }
    suspend fun load() {
        val read = hub.session.api.getTaskWorkerConfiguration(taskId)
        revision = read.getValue("revision").jsonPrimitive.long
        val worker = read.getValue("worker").jsonObject
        choice = HapiJson.decodeFromJsonElement<HarnessModelChoice>(worker.getValue("model"))
        val option = worker.getValue("thinking").jsonObject
        thinking = option["value"]?.jsonPrimitive?.content ?: "model-default"
        connections = hub.session.api.getHarnessConnections(project.machineId).items
        pending = hub.chatDrafts.load(key)?.takeIf { it.isNotBlank() }?.let { HapiJson.parseToJsonElement(it).jsonObject }
        dirty = false; ready = true
    }
    LaunchedEffect(taskId) { try { load() } catch (cancelled: CancellationException) { throw cancelled } catch (failure: Exception) { error = failure.message } }
    ModalBottomSheet(onDismissRequest = { if (dirty) confirmClose = true else onDismiss() }) {
        LazyColumn(Modifier.fillMaxWidth().padding(20.dp)) {
            item {
                Text("当前任务的协作模型", style = MaterialTheme.typography.titleLarge)
                Text("仅影响之后新发送输入所创建的成员。当前执行和旧队列保持原配置；主 Agent 和已有成员可在各自对话中修改模型。", Modifier.padding(vertical = 12.dp))
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                notice?.let { Text(it) }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            for (connection in connections) {
                item { Text(connection.displayName, style = MaterialTheme.typography.titleMedium) }
                for (model in connection.models) item {
                    val value = HarnessModelChoice(connection.connectionId, model.providerId, model.modelId)
                    TextButton(enabled = ready && !busy && pending == null && connection.credentialStatus == "configured" && connection.catalogStatus == "available", onClick = {
                        choice = value; thinking = "model-default"; dirty = true
                    }) { Text((if (choice == value) "● " else "○ ") + model.name + " · " + model.providerId) }
                }
            }
            item {
                val model = connections.find { it.connectionId == choice?.connectionId }?.models?.find { it.modelId == choice?.modelId }
                Text("思考设置", style = MaterialTheme.typography.titleMedium)
                for (value in listOf("model-default") + model?.thinkingLevels.orEmpty()) TextButton(enabled = ready && !busy && pending == null, onClick = { thinking = value; dirty = true }) {
                    Text((if (thinking == value) "● " else "○ ") + if (value == "model-default") "模型默认" else value)
                }
                Button(enabled = ready && !busy && choice != null, onClick = {
                    busy = true; error = null
                    scope.launch {
                        try {
                            val request = pending ?: buildJsonObject {
                                put("operationId", UUID.randomUUID().toString()); put("expectedRevision", revision)
                                putJsonObject("worker") {
                                    put("model", HapiJson.encodeToJsonElement(HarnessModelChoice.serializer(), choice!!))
                                    putJsonObject("thinking") {
                                        put("mode", if (thinking == "model-default") "model-default" else "value")
                                        if (thinking != "model-default") put("value", thinking)
                                    }
                                }
                            }
                            pending = request; hub.chatDrafts.save(key, request.toString())
                            val result = hub.session.api.setTaskWorkerConfiguration(taskId, request)
                            check(result.operation.state == "succeeded") { "保存结果待确认，请查询原操作" }
                            hub.chatDrafts.save(key, ""); pending = null; dirty = false
                            load(); notice = "已保存；之后的新输入使用此协作模型，旧输入不变"
                        } catch (cancelled: CancellationException) { throw cancelled }
                        catch (failure: Exception) {
                            if (failure is app.hapi.data.api.ApiError && failure.status in listOf(400, 404, 409, 422)) {
                                hub.chatDrafts.save(key, ""); pending = null
                            }
                            error = failure.message
                        }
                        finally { busy = false }
                    }
                }) { Text(if (pending == null) "保存到当前任务" else "查询原保存操作") }
                TextButton(enabled = !busy && pending == null, onClick = { scope.launch {
                    try { hub.chatDrafts.save(key, ""); pending = null; load(); error = null }
                    catch (cancelled: CancellationException) { throw cancelled }
                    catch (failure: Exception) { error = failure.message }
                } }) { Text("放弃未生效选择，重新读取") }
            }
        }
    }
    if (confirmClose) AlertDialog(onDismissRequest = { confirmClose = false }, title = { Text("选择尚未保存") },
        text = { Text("返回会放弃未保存选择；已经提交而待确认的操作仍保留。") },
        confirmButton = { TextButton(onClick = onDismiss) { Text("放弃选择并返回") } },
        dismissButton = { TextButton(onClick = { confirmClose = false }) { Text("继续编辑") } })
}

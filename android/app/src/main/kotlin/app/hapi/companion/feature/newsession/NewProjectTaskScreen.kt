package app.hapi.companion.feature.newsession

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.hapi.protocol.wire.HarnessModelChoice

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewProjectTaskScreen(viewModel: NewProjectTaskViewModel, onBack: () -> Unit, onSent: (String, String) -> Unit) {
    val state by viewModel.state.collectAsState()
    val context = LocalContext.current
    var panel by remember { mutableStateOf<String?>(null) }
    var fileError by remember { mutableStateOf<String?>(null) }
    val editable = state.editable
    val canChangeConfig = editable && !state.loading && state.draft.create == null
    val preview = state.preview ?: state.draft.lastPreview
    val effectiveModel = preview?.main?.model ?: state.draft.model
    val selected = state.connections.find { it.connectionId == effectiveModel?.connectionId }
    val model = selected?.models?.find { it.modelId == effectiveModel?.modelId }
    val modelSource = when (preview?.modelSource) {
        "task" -> "本任务"
        "project" -> "项目默认"
        "machine" -> "电脑默认"
        else -> null
    }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val retained = uris.filter { uri ->
            try { context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); true }
            catch (_: SecurityException) { fileError = "无法保留部分文件的读取授权，请重新选择"; false }
        }
        viewModel.addFiles(retained)
    }
    LaunchedEffect(state.sentSessionId, state.sentTaskId) {
        val sessionId = state.sentSessionId
        val taskId = state.sentTaskId
        if (sessionId != null && taskId != null) onSent(taskId, sessionId)
    }
    Scaffold(topBar = { TopAppBar(title = { Text(state.project?.displayName ?: "新任务") },
        navigationIcon = { TextButton(onClick = onBack) { Text("返回") } }) }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).imePadding().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (state.draft.repairTaskId != null) "修正原任务的首条消息" else "新任务", style = MaterialTheme.typography.titleMedium)
            if (state.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            (state.error ?: state.readinessError ?: fileError)?.let { message ->
                Text(message, color = MaterialTheme.colorScheme.error)
                if (!state.busy && state.draft.create == null) TextButton(onClick = viewModel::reload) { Text("重新读取环境") }
            }
            state.status?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            if (effectiveModel != null) {
                val modelSummary = listOfNotNull(selected?.displayName, model?.name ?: effectiveModel.modelId, modelSource)
                val freshness = if (state.preview == null && state.draft.create == null) " · 待重新核对" else ""
                Text(modelSummary.joinToString(" · ") + freshness, style = MaterialTheme.typography.bodySmall)
            }
            OutlinedTextField(value = state.draft.text, onValueChange = viewModel::text, enabled = editable,
                modifier = Modifier.weight(1f).fillMaxWidth(), placeholder = { Text("描述希望完成的工作…") })
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { items(state.draft.files, key = { it.uri }) { file ->
                InputChip(selected = false, onClick = { if (editable) viewModel.removeFile(file.uri) }, enabled = editable,
                    label = { Text(file.uploaded?.filename ?: Uri.parse(file.uri).lastPathSegment?.substringAfterLast('/') ?: "附件", maxLines = 1) },
                    trailingIcon = { Text("×") })
            } }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { panel = "model" }, enabled = canChangeConfig, modifier = Modifier.weight(1f)) { Text("选择模型", maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) }
                TextButton(onClick = { panel = "thinking" }, enabled = canChangeConfig) { Text(when (state.draft.thinking) {
                    "inherit" -> "思考：继承默认"; "model-default" -> "思考：模型默认"; else -> "思考：${state.draft.thinking}"
                }) }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { files.launch(arrayOf("*/*")) }, enabled = editable) { Text("添加附件") }
                Button(onClick = { viewModel.sendOrCheck() },
                    enabled = !state.loading && !state.busy && state.project != null &&
                        (state.draft.create != null || state.preview != null && state.readinessError == null) &&
                        (state.draft.text.isNotBlank() || state.draft.files.isNotEmpty())) {
                    Text(when {
                        state.busy -> "处理中…"
                        state.draft.sendPending -> "查询发送结果"
                        state.draft.repairTaskId != null -> "发送到原任务"
                        state.draft.create != null -> "核对任务启动"
                        else -> "发送"
                    })
                }
            }
            if (state.canRetryInput && state.draft.sendPending) {
                TextButton(onClick = { viewModel.sendOrCheck(retryInput = true) }, enabled = !state.busy) { Text("重试原输入") }
            }
            Text("发送前保留本机草稿。运行配置有差异时会暂停，等待核对。", style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(8.dp))
        }
    }
    if (panel != null) ModalBottomSheet(onDismissRequest = { panel = null }) {
        LazyColumn(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
            if (panel == "model") {
                item { ListItem(headlineContent = { Text("沿用项目或电脑默认") }, trailingContent = { TextButton(onClick = { viewModel.model(null); panel = null }) { Text("选择") } }) }
                items(state.connections, key = { it.connectionId }) { connection ->
                    Text(connection.displayName, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = MaterialTheme.typography.titleSmall)
                    if (connection.models.isEmpty()) Text("暂无可用模型，请在电脑配置并刷新服务", Modifier.padding(16.dp))
                    connection.models.forEach { entry ->
                        ListItem(headlineContent = { Text(entry.name) }, supportingContent = { Text("${entry.providerId} · ${entry.modelId}") },
                            trailingContent = { TextButton(enabled = connection.credentialStatus == "configured" && connection.catalogStatus == "available",
                                onClick = { viewModel.model(HarnessModelChoice(connection.connectionId, connection.providerId, entry.modelId)); panel = null }) { Text("选择") } })
                    }
                }
                if (state.connections.isEmpty()) item { Text("请先在电脑添加模型服务，手机随后读取同一份清单。", Modifier.padding(16.dp)) }
            } else {
                item { Text("思考设置", Modifier.padding(16.dp), style = MaterialTheme.typography.titleMedium) }
                items(listOf("inherit", "model-default") + (model?.thinkingLevels ?: emptyList())) { level ->
                    ListItem(headlineContent = { Text(when (level) { "inherit" -> "继承项目/电脑默认"; "model-default" -> "模型默认"; "off" -> "关闭"; else -> level }) },
                        trailingContent = { TextButton(onClick = { viewModel.thinking(level); panel = null }) { Text(if (state.draft.thinking == level) "已选" else "选择") } })
                }
                if (model?.thinkingLevels == null) item { Text("选择明确模型后显示可用档位；启动时会再核对实际设置。", Modifier.padding(16.dp)) }
            }
        }
    }
}

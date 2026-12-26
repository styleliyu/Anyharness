package app.hapi.companion.feature.settings

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
internal fun PromptTemplateHint(body: String) {
    val template = remember(body) { PromptTemplate.parse(body) }
    val colors = MaterialTheme.colorScheme
    Text(
        text = template?.problem ?: when {
            template == null -> "写成「检查 {{模块}} 的改动」，插入时就能填写模块名。同名参数只填一次。"
            else -> "插入时填写 ${template.fields.size} 项 · ${template.fields.joinToString("、")}"
        },
        style = MaterialTheme.typography.bodySmall,
        color = if (template?.problem == null) colors.onSurfaceVariant else colors.error,
        modifier = Modifier.padding(vertical = 8.dp),
    )
}

@Composable
internal fun ColumnScope.PromptLibraryPreview(
    prompt: SavedPrompt,
    directory: PromptScope?,
    deleting: Boolean,
    saving: Boolean,
    onDelete: () -> Unit,
    onEditOrCancel: () -> Unit,
    onInsert: (String) -> Unit,
) = key(prompt, directory) {
    val colors = MaterialTheme.colorScheme
    val template = remember { PromptTemplate.parse(prompt.body) }
    val filling = template != null && template.problem == null && !deleting
    var values by remember { mutableStateOf(emptyMap<String, String>()) }
    val preview = remember(values, filling) { if (filling) template?.preview(values) else null }
    val manage: @Composable () -> Unit = {
        TextButton(enabled = !saving, onClick = onDelete) {
            Text(if (deleting) "确认删除" else "删除", color = colors.error)
        }
        TextButton(enabled = !saving, onClick = onEditOrCancel) { Text(if (deleting) "取消" else "编辑") }
    }

    Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())) {
        if (template != null && preview != null) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(prompt.name.ifBlank { "填写参数" }, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                manage()
            }
            template.fields.forEach { name ->
                OutlinedTextField(
                    value = values[name].orEmpty(),
                    onValueChange = { values = values + (name to it) },
                    label = { Text(name) },
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
                )
            }
            Text(
                text = when {
                    preview.text == null -> "填入后超过 ${PromptTemplate.MAX_LENGTH} 字，请缩短内容。"
                    preview.remaining > 0 -> "插入预览 · 还需填写 ${preview.remaining} 项"
                    else -> "插入预览 · 仅用于本次草稿"
                },
                modifier = Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.labelLarge,
                color = if (preview.text == null) colors.error else colors.primary,
            )
        } else {
            if (prompt.name.isNotEmpty()) Text(prompt.name, fontWeight = FontWeight.SemiBold)
            template?.problem?.let { Text(it, color = colors.error, style = MaterialTheme.typography.bodySmall) }
        }
        val text = if (preview == null) prompt.body else preview.text
        if (text != null) SelectionContainer { Text(text, style = MaterialTheme.typography.bodyMedium) }
    }
    if (deleting) Text("确定删除这条指令？", color = colors.error)
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (preview == null) manage() else {
            TextButton(onClick = { onInsert(prompt.body) }) { Text("插入原文") }
        }
        Spacer(Modifier.weight(1f))
        if (!deleting) {
            val insertion = if (preview == null) prompt.body else preview.text?.takeIf { preview.canInsert }
            Button(enabled = !saving && insertion != null, onClick = { insertion?.let(onInsert) }) {
                Text(if (template?.problem == null) "插入" else "插入原文")
            }
        }
    }
}

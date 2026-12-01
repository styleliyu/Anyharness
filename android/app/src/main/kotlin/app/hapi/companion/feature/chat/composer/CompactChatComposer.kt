package app.hapi.companion.feature.chat.composer

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentUi

@Composable
internal fun CompactChatComposer(state: ComposerUiState, onTextChange: (String, Int, Int) -> Unit,
    onSend: () -> Unit, onAbort: () -> Unit, attachments: List<ComposerAttachmentUi>,
    onAdd: (() -> Unit)?, onRemove: (String) -> Unit, referencesPresent: Boolean,
    slashSuggestions: List<app.hapi.protocol.wire.SlashCommand>,
    onSlashCommandSelected: (app.hapi.protocol.wire.SlashCommand) -> Unit) {
    fun selection() = androidx.compose.ui.text.TextRange(
        state.selectionStart.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length,
        state.caretPosition.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length)
    var value by remember { mutableStateOf(TextFieldValue(state.text, selection())) }
    LaunchedEffect(state.text) { if (value.text != state.text) value = TextFieldValue(state.text, selection()) }
    val hasContent = state.text.isNotBlank() || attachments.isNotEmpty() || referencesPresent
    val canSend = hasContent && !state.isSending && !state.sendBlocked && attachments.all { it.status == ComposerAttachmentStatus.Ready }
    Column {
        if (slashSuggestions.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            slashSuggestions.forEach { command -> TextButton(onClick = { onSlashCommandSelected(command) }) { Text("/${command.name}") } }
        }
        if (attachments.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            attachments.forEach { file -> InputChip(selected = false, onClick = { onRemove(file.id) },
                label = { Text("${file.filename}${if (file.status != ComposerAttachmentStatus.Ready) stringResource(R.string.harness_pending_attachment) else ""} ×", maxLines = 1) }) }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { onAdd?.invoke() }, contentPadding = PaddingValues(0.dp), modifier = Modifier.width(40.dp)) { Text("＋") }
            OutlinedTextField(value, { value = it; onTextChange(it.text, it.selection.start, it.selection.end) },
                Modifier.weight(1f), minLines = 1, maxLines = 4, placeholder = { Text(stringResource(R.string.harness_input)) })
            TextButton(onClick = { if (!hasContent && state.canSteer) onAbort() else onSend() },
                enabled = !state.isSending && (canSend || (!hasContent && state.canSteer)),
                modifier = Modifier.width(44.dp), contentPadding = PaddingValues(0.dp)) { Text(if (!hasContent && state.canSteer) "■" else "▶") }
        }
    }
}

package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentUi
import app.hapi.protocol.wire.SlashCommand

private val IslandInputSurface = Color(0xFF23201D)
private val IslandInputBorder = Color(0x2AEFE9DD)
private val IslandInputInk = Color(0xFFF2ECE1)
private val IslandInputHint = Color(0xFF9A9286)
private val IslandAccentTerracotta = Color(0xFFD67A59)

/**
 * Concentric rounded pill composer for the Dynamic Island (DESIGN.md #arch-island §7.3):
 * replaces the bulky rectangular OutlinedTextField with a compact 40dp-high
 * pill surface matching the outer island curvature.
 */
@Composable
internal fun CompactChatComposer(
    state: ComposerUiState,
    onTextChange: (String, Int, Int) -> Unit,
    onSend: () -> Unit,
    onAbort: () -> Unit,
    attachments: List<ComposerAttachmentUi>,
    onAdd: (() -> Unit)?,
    onRemove: (String) -> Unit,
    referencesPresent: Boolean,
    slashSuggestions: List<SlashCommand>,
    onSlashCommandSelected: (SlashCommand) -> Unit,
    onRetry: ((String) -> Unit)? = null,
    onSendSteer: (() -> Unit)? = null,
    supportsSteer: Boolean = false,
    quickPrompts: List<String> = emptyList(),
    onSendQuickPrompt: ((String) -> Unit)? = null,
) {
    fun selection() = TextRange(
        state.selectionStart.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length,
        state.caretPosition.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length,
    )
    var value by remember { mutableStateOf(TextFieldValue(state.text, selection())) }
    LaunchedEffect(state.text) {
        if (value.text != state.text) value = TextFieldValue(state.text, selection())
    }
    val hasContent = state.text.isNotBlank() || attachments.isNotEmpty() || referencesPresent
    val canSend = hasContent && !state.isSending && !state.sendBlocked &&
        attachments.all { it.status == ComposerAttachmentStatus.Ready }
    val showAbort = !hasContent && state.canSteer

    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        if (quickPrompts.isNotEmpty() && onSendQuickPrompt != null && state.text.isEmpty() && slashSuggestions.isEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                quickPrompts.forEach { phrase ->
                    Surface(
                        onClick = { onSendQuickPrompt(phrase) },
                        shape = RoundedCornerShape(50),
                        color = Color(0xFF282521),
                        border = BorderStroke(0.5.dp, IslandInputBorder),
                    ) {
                        Text(
                            text = phrase,
                            color = IslandInputInk.copy(alpha = 0.9f),
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
        if (slashSuggestions.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                slashSuggestions.forEach { command ->
                    Surface(
                        onClick = { onSlashCommandSelected(command) },
                        shape = RoundedCornerShape(50),
                        color = Color(0xFF2C2925),
                        border = BorderStroke(0.5.dp, IslandInputBorder),
                    ) {
                        Text(
                            text = "/${command.name}",
                            color = IslandInputInk,
                            fontSize = 11.5.sp,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
        if (attachments.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                attachments.forEach { file ->
                    val statusSuffix = when (file.status) {
                        ComposerAttachmentStatus.Uploading -> {
                            val pct = file.progress?.let { " ${(it * 100).toInt()}%" } ?: "…"
                            pct
                        }
                        ComposerAttachmentStatus.Failed -> " · 失败(点重试)"
                        ComposerAttachmentStatus.Ready -> ""
                    }
                    Surface(
                        onClick = {
                            if (file.status == ComposerAttachmentStatus.Failed && onRetry != null) {
                                onRetry(file.id)
                            } else {
                                onRemove(file.id)
                            }
                        },
                        shape = RoundedCornerShape(10.dp),
                        color = if (file.status == ComposerAttachmentStatus.Failed) Color(0xFF4A2525) else Color(0xFF2C2925),
                        border = BorderStroke(0.5.dp, IslandInputBorder),
                    ) {
                        Text(
                            text = "${file.filename}$statusSuffix ×",
                            color = IslandInputInk,
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = IslandInputSurface,
            border = BorderStroke(0.75.dp, IslandInputBorder),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 40.dp)
                    .padding(horizontal = 5.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (onAdd != null) {
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .clickable(onClick = onAdd),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = PlusGlyph,
                            contentDescription = stringResource(R.string.chat_composer_add_attachment),
                            tint = IslandInputInk.copy(alpha = 0.85f),
                            modifier = Modifier.size(17.dp),
                        )
                    }
                }
                BasicTextField(
                    value = value,
                    onValueChange = {
                        value = it
                        onTextChange(it.text, it.selection.start, it.selection.end)
                    },
                    textStyle = TextStyle(
                        color = IslandInputInk,
                        fontSize = 14.sp,
                        lineHeight = 19.sp,
                    ),
                    cursorBrush = SolidColor(IslandAccentTerracotta),
                    maxLines = 4,
                    modifier = Modifier
                        .weight(1f)
                        .padding(vertical = 4.dp, horizontal = 2.dp),
                    decorationBox = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (state.text.isEmpty()) {
                                Text(
                                    text = stringResource(R.string.harness_input),
                                    color = IslandInputHint,
                                    fontSize = 13.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            inner()
                        }
                    },
                )
                if (supportsSteer && onSendSteer != null && state.canSteer && canSend) {
                    Surface(
                        onClick = onSendSteer,
                        shape = RoundedCornerShape(50),
                        color = Color(0xFF3A2821),
                        border = BorderStroke(0.75.dp, IslandAccentTerracotta.copy(alpha = 0.7f)),
                    ) {
                        Text(
                            text = "插队",
                            color = IslandAccentTerracotta,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                        )
                    }
                }
                val actionEnabled = !state.isSending && (canSend || showAbort)
                Surface(
                    onClick = { if (showAbort) onAbort() else onSend() },
                    enabled = actionEnabled,
                    shape = CircleShape,
                    color = when {
                        showAbort -> MaterialTheme.colorScheme.error
                        canSend -> IslandAccentTerracotta
                        else -> Color(0xFF332F2A)
                    },
                    modifier = Modifier.size(32.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = if (showAbort) StopGlyph else ArrowUpGlyph,
                            contentDescription = if (showAbort) "中断" else "发送",
                            tint = if (actionEnabled) Color(0xFFFDFBF7) else IslandInputHint,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }
        }
    }
}

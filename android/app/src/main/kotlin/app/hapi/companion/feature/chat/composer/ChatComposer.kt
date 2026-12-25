package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentUi
import app.hapi.companion.feature.chat.attachments.rememberChipThumbnail
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.SlashCommand
import kotlinx.coroutines.delay

/**
 * The chat input card (B-M3a, extended in B-M3ce/B-M3f/B-M16b): attachments and the
 * multiline text field grow above a fixed bottom action row. The trailing
 * primary action is stateful: Stop while a turn runs with an empty draft,
 * otherwise Send (long-press offers "Send & steer" during a turn). The card
 * also hosts dictation, attachment and schedule-send controls, while slash /
 * mention suggestions stay outside so the popup cannot be clipped by the
 * rounded surface.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatComposer(
    state: ComposerUiState,
    /** User edit (text + live selection start/end) from the field's TextFieldValue, as one atomic report. */
    onTextChange: (String, Int, Int) -> Unit,
    onSend: () -> Unit,
    onSendSteer: () -> Unit,
    onAbort: () -> Unit,
    modifier: Modifier = Modifier,
    attachments: List<ComposerAttachmentUi> = emptyList(),
    onAddAttachment: (() -> Unit)? = null,
    onAttachmentRetry: (String) -> Unit = {},
    onAttachmentRemove: (String) -> Unit = {},
    slashSuggestions: List<SlashCommand> = emptyList(),
    onSlashCommandSelected: (SlashCommand) -> Unit = {},
    /** `@word` mention rows (B-M16a); rendered when the slash dropdown is empty. */
    mentionSuggestions: List<MentionSuggestion> = emptyList(),
    onMentionSelected: (MentionSuggestion) -> Unit = {},
    /** Deprecated schedule params kept for source compatibility; UI removed per RL-5. */
    pendingSchedule: PendingSchedule? = null,
    onScheduleSelected: (PendingSchedule) -> Unit = {},
    onClearSchedule: () -> Unit = {},
    referencesPresent: Boolean = false,
    compact: Boolean = false,
    supportsSteer: Boolean = true,
    /** Tier 1 inline model/effort pill (e.g. `Claude Opus · High`). */
    modelPillLabel: String? = null,
    onOpenModelPicker: (() -> Unit)? = null,
    /** Tier 1 inline permission mode pill (e.g. `默认审批`, `自动编辑`). */
    permissionPillLabel: String? = null,
    permissionPillTone: app.hapi.protocol.catalog.PermissionModeTone? = null,
    onOpenPermissionPicker: (() -> Unit)? = null,
    /** Compact linear vector `+` menu actions (replaces half-screen emoji modal). */
    onPickPhotos: (() -> Unit)? = null,
    onTakePhoto: (() -> Unit)? = null,
    onPickFiles: (() -> Unit)? = null,
    onInsertMention: (() -> Unit)? = null,
    /** 5th `+` menu item: 5h cooldown auto-continue mini-plugin (PRD #fr-2). */
    onOpenCooldownResume: (() -> Unit)? = null,
    onOpenPrompts: (() -> Unit)? = null,
) {
    if (compact) {
        CompactChatComposer(
            state = state,
            onTextChange = onTextChange,
            onSend = onSend,
            onSendSteer = onSendSteer,
            supportsSteer = supportsSteer,
            onAbort = onAbort,
            attachments = attachments,
            onAdd = onAddAttachment,
            onRemove = onAttachmentRemove,
            referencesPresent = referencesPresent,
            slashSuggestions = slashSuggestions,
            onSlashCommandSelected = onSlashCommandSelected,
            onRetry = onAttachmentRetry,
        )
        return
    }
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    // Do not replay an old focus intent when returning from an inspector.
    var handledFocusRequest by remember { mutableLongStateOf(state.focusRequest) }
    var plusMenuOpen by remember { mutableStateOf(false) }
    val hasInlinePlusMenu = onPickPhotos != null || onTakePhoto != null || onPickFiles != null ||
        onInsertMention != null || onOpenCooldownResume != null || onOpenPrompts != null
    LaunchedEffect(state.focusRequest) {
        if (state.focusRequest != handledFocusRequest) {
            handledFocusRequest = state.focusRequest
            focusRequester.requestFocus()
            keyboard?.show()
        }
    }
    // The field owns the caret; the text stays VM-driven (draft prefill,
    // send-clear, slash/mention inserts). External text edits adopt the VM's
    // resting caret ([ComposerUiState.caretPosition] — a mention insert lands
    // mid-draft, other programmatic sets rest at the tail); user edits and
    // caret moves never adopt, so typing mid-draft keeps its position.
    var field by remember { mutableStateOf(TextFieldValue(state.text, TextRange(
        state.selectionStart.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length,
        state.caretPosition.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length))) }
    LaunchedEffect(state.text, state.selectionStart, state.caretPosition) {
        val caret = state.caretPosition.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: state.text.length
        val selection = TextRange(state.selectionStart.takeIf { it >= 0 }?.coerceAtMost(state.text.length) ?: caret, caret)
        if (field.text != state.text) {
            field = TextFieldValue(state.text, selection)
        } else if (field.selection != selection && field.composition == null) {
            field = field.copy(selection = selection)
        }
    }
    Surface(color = MaterialTheme.colorScheme.background, modifier = modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) {
            if (slashSuggestions.isNotEmpty()) {
                SlashCommandDropdown(
                    suggestions = slashSuggestions,
                    onSelect = onSlashCommandSelected,
                    modifier = Modifier.padding(bottom = 6.dp),
                )
            } else if (mentionSuggestions.isNotEmpty()) {
                MentionDropdown(
                    suggestions = mentionSuggestions,
                    onSelect = onMentionSelected,
                    modifier = Modifier.padding(bottom = 6.dp),
                )
            }
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                shape = RoundedCornerShape(18.dp),
                tonalElevation = 0.dp,
                shadowElevation = 0.dp,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    if (state.isImportingShare) {
                        Text(stringResource(R.string.share_importing), style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
                    }
                    if (attachments.isNotEmpty()) {
                        val openPreview = app.hapi.companion.feature.chat.attachments.LocalInlineImagePreview.current
                        val previewableImages = remember(attachments) {
                            attachments.filter {
                                it.status != ComposerAttachmentStatus.Failed &&
                                    (it.highResPreviewBytes != null || it.previewBytes != null)
                            }
                        }
                        LazyRow(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 2.dp),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            items(attachments, key = { it.id }) { attachment ->
                                ComposerAttachmentChip(
                                    attachment = attachment,
                                    onRetry = { onAttachmentRetry(attachment.id) },
                                    onRemove = { onAttachmentRemove(attachment.id) },
                                    onPreview = {
                                        val idx = previewableImages.indexOfFirst { it.id == attachment.id }
                                        if (idx >= 0 && openPreview != null) {
                                            openPreview(
                                                app.hapi.companion.feature.chat.attachments.InlineImagePreviewState(
                                                    items = previewableImages.map { item ->
                                                        app.hapi.companion.feature.chat.attachments.InlineImagePreviewItem(
                                                            id = item.id,
                                                            filename = item.filename,
                                                            highResBytes = item.highResPreviewBytes ?: item.previewBytes,
                                                        )
                                                    },
                                                    initialIndex = idx,
                                                ),
                                            )
                                        }
                                    },
                                )
                            }
                        }
                        val firstFailedError = attachments.firstOrNull {
                            it.status == ComposerAttachmentStatus.Failed && !it.errorMessage.isNullOrBlank()
                        }?.errorMessage
                        if (!firstFailedError.isNullOrBlank()) {
                            Text(
                                text = firstFailedError,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.error,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 2.dp),
                            )
                        }
                    }
                    BasicTextField(
                        value = field,
                        enabled = !state.isImportingShare,
                        onValueChange = { value ->
                            field = value
                            onTextChange(value.text, value.selection.start, value.selection.end)
                        },
                        textStyle = app.hapi.companion.ui.theme.HapiTypography.body.copy(
                            color = MaterialTheme.colorScheme.onSurface,
                        ),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                        maxLines = 4,
                        modifier = Modifier
                            .focusRequester(focusRequester)
                            .testTag("chat-composer-input")
                            .fillMaxWidth()
                            .padding(start = 14.dp, end = 14.dp, top = 14.dp, bottom = 10.dp),
                        decorationBox = { inner ->
                            Box {
                                if (state.text.isEmpty()) {
                                    Text(
                                        text = stringResource(R.string.chat_composer_placeholder),
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = MaterialTheme.hapi.hint,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                inner()
                            }
                        },
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 8.dp, end = 8.dp, bottom = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (hasInlinePlusMenu || onAddAttachment != null) {
                            Box {
                                ComposerActionButton(
                                    contentDescription = stringResource(R.string.chat_composer_add_attachment),
                                    onClick = {
                                        if (hasInlinePlusMenu) plusMenuOpen = true
                                        else onAddAttachment?.invoke()
                                    },
                                ) {
                                    Icon(PlusGlyph, contentDescription = null, modifier = Modifier.size(19.dp))
                                }
                                if (hasInlinePlusMenu) {
                                    DropdownMenu(
                                        expanded = plusMenuOpen,
                                        onDismissRequest = { plusMenuOpen = false },
                                        shape = RoundedCornerShape(16.dp),
                                        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                                    ) {
                                        onPickPhotos?.let { pickPhotos ->
                                            DropdownMenuItem(
                                                text = { Text("相册 / 截图", style = MaterialTheme.typography.bodyMedium) },
                                                leadingIcon = { Icon(PhotoGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                                onClick = { plusMenuOpen = false; pickPhotos() },
                                            )
                                        }
                                        onTakePhoto?.let { takePhoto ->
                                            DropdownMenuItem(
                                                text = { Text("拍照", style = MaterialTheme.typography.bodyMedium) },
                                                leadingIcon = { Icon(CameraGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                                onClick = { plusMenuOpen = false; takePhoto() },
                                            )
                                        }
                                        onPickFiles?.let { pickFiles ->
                                            DropdownMenuItem(
                                                text = { Text("文件", style = MaterialTheme.typography.bodyMedium) },
                                                leadingIcon = { Icon(DocumentGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                                onClick = { plusMenuOpen = false; pickFiles() },
                                            )
                                        }
                                        onInsertMention?.let { insertMention ->
                                            DropdownMenuItem(
                                                text = { Text("引用项目文件 (@)", style = MaterialTheme.typography.bodyMedium) },
                                                leadingIcon = { Icon(MentionAtGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                                onClick = {
                                                    plusMenuOpen = false
                                                    insertMention()
                                                },
                                            )
                                        }
                                        onOpenPrompts?.let { openPrompts ->
                                            DropdownMenuItem(
                                                text = { Text("常用指令", style = MaterialTheme.typography.bodyMedium) },
                                                leadingIcon = { Icon(WindowStatusGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                                enabled = !state.isImportingShare && !state.isSending,
                                                onClick = { plusMenuOpen = false; openPrompts() },
                                            )
                                        }
                                        onOpenCooldownResume?.let { openCooldown ->
                                            DropdownMenuItem(
                                                text = { Text("限流续跑", style = MaterialTheme.typography.bodyMedium) },
                                                leadingIcon = { Icon(CooldownTimerGlyph, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                                onClick = {
                                                    plusMenuOpen = false
                                                    openCooldown()
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        Row(
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (modelPillLabel != null && onOpenModelPicker != null) {
                                InlineComposerPill(
                                    label = modelPillLabel,
                                    onClick = onOpenModelPicker,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                            }
                            if (permissionPillLabel != null && onOpenPermissionPicker != null) {
                                val toneColor = when (permissionPillTone) {
                                    app.hapi.protocol.catalog.PermissionModeTone.Danger -> MaterialTheme.colorScheme.error
                                    app.hapi.protocol.catalog.PermissionModeTone.Warning -> MaterialTheme.hapi.warning
                                    app.hapi.protocol.catalog.PermissionModeTone.Info -> MaterialTheme.colorScheme.primary
                                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                                }
                                InlineComposerPill(
                                    label = permissionPillLabel,
                                    contentColor = toneColor,
                                    onClick = onOpenPermissionPicker,
                                )
                            }
                        }
                        if (supportsSteer && state.canSteer && state.text.isNotBlank() && !state.isSending) {
                            Surface(
                                onClick = onSendSteer,
                                shape = RoundedCornerShape(50),
                                color = MaterialTheme.colorScheme.primaryContainer,
                                border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.5f)),
                            ) {
                                Text(
                                    text = "插队发送",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.tertiary,
                                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                                )
                            }
                        }
                        PrimaryActionButton(
                            state = state,
                            attachments = attachments,
                            onSend = onSend,
                            onSendSteer = onSendSteer,
                            onAbort = onAbort,
                            referencesPresent = referencesPresent,
                            supportsSteer = supportsSteer,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun InlineComposerPill(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    contentColor: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(50),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
        modifier = modifier,
    ) {
        Text(
            text = "$label ▾",
            style = MaterialTheme.typography.labelSmall,
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
        )
    }
}

// ---------------------------------------------------------- attachments --

/**
 * One tray chip: 36 dp thumb (image preview / MIME glyph, spinner while
 * uploading), filename + status line, ✕ to remove. A failed chip tints error
 * and taps to retry.
 */
@Composable
private fun ComposerAttachmentChip(
    attachment: ComposerAttachmentUi,
    onRetry: () -> Unit,
    onRemove: () -> Unit,
    onPreview: () -> Unit,
) {
    val failed = attachment.status == ComposerAttachmentStatus.Failed
    val canPreview = !failed && (attachment.highResPreviewBytes != null || attachment.previewBytes != null)
    val isImageThumb = attachment.previewBytes != null
    if (isImageThumb) {
        // Compact 60dp rounded square thumbnail with top-right × badge (#24).
        Box(
            modifier = Modifier
                .size(60.dp)
                .clip(RoundedCornerShape(10.dp))
                .clickable(enabled = failed || canPreview) {
                    if (failed) onRetry()
                    else if (canPreview) onPreview()
                },
        ) {
            val thumbnail = rememberChipThumbnail(attachment.previewBytes)
            if (thumbnail != null) {
                Image(
                    bitmap = thumbnail,
                    contentDescription = attachment.filename,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .size(60.dp)
                        .graphicsLayer {
                            alpha = when (attachment.status) {
                                ComposerAttachmentStatus.Uploading -> 0.45f
                                ComposerAttachmentStatus.Failed -> 0.35f
                                ComposerAttachmentStatus.Ready -> 1f
                            }
                        },
                )
            }
            if (attachment.status == ComposerAttachmentStatus.Uploading) {
                CircularProgressIndicator(
                    modifier = Modifier.size(20.dp).align(Alignment.Center),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.primary,
                )
            } else if (failed) {
                Surface(
                    color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.92f),
                    shape = RoundedCornerShape(6.dp),
                    modifier = Modifier.align(Alignment.Center).padding(horizontal = 4.dp),
                ) {
                    Text(
                        text = "重试",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
                    )
                }
            }
            Surface(
                onClick = onRemove,
                shape = CircleShape,
                color = MaterialTheme.colorScheme.scrim.copy(alpha = 0.68f),
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(3.dp)
                    .size(18.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(
                        text = "×",
                        color = androidx.compose.ui.graphics.Color.White,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
    } else {
        Surface(
            color = if (failed) {
                MaterialTheme.colorScheme.errorContainer
            } else {
                MaterialTheme.colorScheme.surfaceContainerHigh
            },
            contentColor = if (failed) {
                MaterialTheme.colorScheme.onErrorContainer
            } else {
                MaterialTheme.colorScheme.onSurface
            },
            shape = RoundedCornerShape(10.dp),
            onClick = {
                if (failed) onRetry()
                else if (canPreview) onPreview()
            },
            enabled = failed || canPreview,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(start = 6.dp, top = 6.dp, bottom = 6.dp),
            ) {
                ChipThumb(attachment)
                Column(modifier = Modifier.padding(start = 8.dp).widthIn(max = 132.dp)) {
                    Text(
                        text = attachment.filename,
                        style = MaterialTheme.typography.labelMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = when (attachment.status) {
                            ComposerAttachmentStatus.Uploading -> stringResource(R.string.chat_attachment_uploading)
                            ComposerAttachmentStatus.Failed -> attachment.errorMessage ?: stringResource(R.string.chat_attachment_failed_retry)
                            ComposerAttachmentStatus.Ready -> formatChipSize(attachment.sizeBytes)
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.hapi.hint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    text = "✕",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.hapi.hint,
                    modifier = Modifier
                        .clip(CircleShape)
                        .clickable(onClick = onRemove)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun ChipThumb(attachment: ComposerAttachmentUi) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(36.dp)
            .clip(RoundedCornerShape(8.dp)),
    ) {
        val thumbnail = rememberChipThumbnail(attachment.previewBytes)
        if (thumbnail != null) {
            Image(
                bitmap = thumbnail,
                contentDescription = attachment.filename,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(36.dp)
                    .graphicsLayer {
                        alpha = if (attachment.status == ComposerAttachmentStatus.Uploading) 0.4f else 1f
                    },
            )
        } else {
            Surface(color = MaterialTheme.colorScheme.surfaceContainerHighest, modifier = Modifier.size(36.dp)) {}
            Icon(
                imageVector = if (attachment.mimeType.startsWith("image/")) PhotoGlyph else DocumentGlyph,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
        if (attachment.status == ComposerAttachmentStatus.Uploading) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        }
    }
}

/** `12.3 MB` / `456 KB` / `789 B` chip size label. */
internal fun formatChipSize(bytes: Long): String = when {
    bytes >= 1024 * 1024 -> "%.1f MB".format(bytes / (1024.0 * 1024.0))
    bytes >= 1024 -> "%.0f KB".format(bytes / 1024.0)
    else -> "$bytes B"
}

/** Shared 48 dp touch target with a centered 38 dp visual circle. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ComposerActionButton(
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onLongClick: (() -> Unit)? = null,
    color: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.surfaceContainerHigh,
    contentColor: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .size(48.dp)
            .clip(CircleShape)
            .combinedClickable(
                enabled = enabled,
                onClick = onClick,
                onLongClick = onLongClick,
            )
            .semantics(mergeDescendants = true) {
                this.contentDescription = contentDescription
                role = Role.Button
                if (!enabled) disabled()
            },
    ) {
        Surface(
            color = color,
            contentColor = contentColor,
            shape = CircleShape,
            modifier = Modifier.size(38.dp),
        ) {
            Box(contentAlignment = Alignment.Center) { content() }
        }
    }
}

// -------------------------------------------------------- slash dropdown --

/**
 * Filtered command list above the input (web `Autocomplete.tsx` twin):
 * name + description rows, tap inserts `/name `.
 */
@Composable
private fun SlashCommandDropdown(
    suggestions: List<SlashCommand>,
    onSelect: (SlashCommand) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = RoundedCornerShape(12.dp),
        tonalElevation = 2.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        LazyColumn(modifier = Modifier.heightIn(max = 240.dp)) {
            items(suggestions, key = { "${it.source}:${it.name}" }) { command ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .combinedClickable(onClick = { onSelect(command) })
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    Text(
                        text = "/${command.name}",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    command.description?.takeIf { it.isNotBlank() }?.let { description ->
                        Text(
                            text = description,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.hapi.hint,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.surfaceContainerHighest)
            }
        }
    }
}

// -------------------------------------------------------- mention dropdown --

/**
 * `@` mention rows above the input (B-M16a, web `Autocomplete.tsx` twin):
 * session chips (`@<title>` + `Session · <id8> [· active]`) ahead of file hits
 * (`@<fileName>` + path); tap swaps the active word for the insert text.
 */
@Composable
private fun MentionDropdown(
    suggestions: List<MentionSuggestion>,
    onSelect: (MentionSuggestion) -> Unit,
    modifier: Modifier = Modifier,
) {
    val mentionSuggestionsDescription = stringResource(R.string.chat_mention_suggestions)
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = RoundedCornerShape(12.dp),
        tonalElevation = 2.dp,
        modifier = modifier
            .fillMaxWidth()
            .semantics { contentDescription = mentionSuggestionsDescription },
    ) {
        LazyColumn(modifier = Modifier.heightIn(max = 240.dp)) {
            items(suggestions, key = { it.key }) { suggestion ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .combinedClickable(onClick = { onSelect(suggestion) })
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    Text(
                        text = suggestion.label,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = suggestion.description,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.hapi.hint,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.surfaceContainerHighest)
            }
        }
    }
}

// ---------------------------------------------------------------- actions --

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PrimaryActionButton(
    state: ComposerUiState,
    attachments: List<ComposerAttachmentUi>,
    onSend: () -> Unit,
    onSendSteer: () -> Unit,
    onAbort: () -> Unit,
    referencesPresent: Boolean = false,
    supportsSteer: Boolean = true,
) {
    var steerMenuOpen by remember { mutableStateOf(false) }
    val hasText = state.text.isNotBlank()
    val hasDraft = hasText || attachments.isNotEmpty() || referencesPresent
    // Attachments gate the send like the web: every chip must settle Ready
    // (uploading waits, failed must be retried or removed); a ready tray
    // allows an attachments-only send (wire: text or attachments required).
    val attachmentsBusy = attachments.any { it.status != ComposerAttachmentStatus.Ready }
    val attachmentsReady = attachments.isNotEmpty() && !attachmentsBusy
    val canSubmit = (hasText || attachmentsReady || referencesPresent) && !attachmentsBusy && !state.isSending && !state.isImportingShare
    val action = when {
        state.isSending || state.isImportingShare -> ComposerPrimaryAction.Sending
        state.canSteer && !hasDraft -> ComposerPrimaryAction.Stop
        else -> ComposerPrimaryAction.Send
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (state.canSteer && hasDraft && action == ComposerPrimaryAction.Send) {
            ComposerActionButton(
                contentDescription = stringResource(R.string.chat_composer_abort),
                onClick = onAbort,
                color = MaterialTheme.colorScheme.error,
                contentColor = MaterialTheme.colorScheme.onError,
            ) {
                Icon(StopGlyph, contentDescription = null, modifier = Modifier.size(19.dp))
            }
        }
        Box {
            when (action) {
                ComposerPrimaryAction.Sending -> ComposerActionButton(
                    contentDescription = stringResource(R.string.chat_composer_send),
                    onClick = {},
                    enabled = false,
                    contentColor = MaterialTheme.hapi.hint,
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.hapi.hint,
                    )
                }
                ComposerPrimaryAction.Stop -> ComposerActionButton(
                    contentDescription = stringResource(R.string.chat_composer_abort),
                    onClick = onAbort,
                    color = MaterialTheme.colorScheme.error,
                    contentColor = MaterialTheme.colorScheme.onError,
                ) {
                    Icon(StopGlyph, contentDescription = null, modifier = Modifier.size(19.dp))
                }
                ComposerPrimaryAction.Send -> ComposerActionButton(
                    contentDescription = stringResource(R.string.chat_composer_send),
                    onClick = onSend,
                    onLongClick = if (supportsSteer && state.canSteer && canSubmit) {
                        { steerMenuOpen = true }
                    } else {
                        null
                    },
                    enabled = canSubmit,
                    color = if (canSubmit) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.surfaceContainerHigh
                    },
                    contentColor = if (canSubmit) {
                        MaterialTheme.colorScheme.onPrimary
                    } else {
                        MaterialTheme.hapi.hint
                    },
                ) {
                    Icon(ArrowUpGlyph, contentDescription = null, modifier = Modifier.size(20.dp))
                }
            }
            if (action == ComposerPrimaryAction.Send) {
                DropdownMenu(expanded = steerMenuOpen, onDismissRequest = { steerMenuOpen = false }) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.chat_send_steer)) },
                        onClick = {
                            steerMenuOpen = false
                            onSendSteer()
                        },
                    )
                }
            }
        }
    }
}

private enum class ComposerPrimaryAction {
    Sending,
    Stop,
    Send,
}

// -------------------------------------------------------------- previews --

@Preview(showBackground = true)
@Composable
private fun ChatComposerPreview() {
    HapiTheme {
        Surface {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ChatComposer(
                    state = ComposerUiState(text = "", isSending = false, canSteer = false),
                    onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                )
                ChatComposer(
                    state = ComposerUiState(text = "", isSending = false, canSteer = true),
                    onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                    onAddAttachment = {},
                )
                ChatComposer(
                    state = ComposerUiState(
                        text = "Run the tests and summarize failures\nThen propose the smallest safe fix.",
                        isSending = false,
                        canSteer = true,
                    ),
                    onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                )
                ChatComposer(
                    state = ComposerUiState(text = "Sending…", isSending = true, canSteer = false),
                    onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                    onAddAttachment = {},
                    attachments = listOf(
                        ComposerAttachmentUi(
                            id = "a1",
                            filename = "screenshot.png",
                            mimeType = "image/png",
                            sizeBytes = 1_843_200,
                            previewBytes = null,
                            status = ComposerAttachmentStatus.Ready,
                        ),
                    ),
                )
            }
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun AttachmentChipsComposerPreview() {
    HapiTheme {
        Surface {
            ChatComposer(
                state = ComposerUiState(text = "", isSending = false, canSteer = true),
                onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                onAddAttachment = {},
                attachments = listOf(
                    ComposerAttachmentUi(
                        id = "up",
                        filename = "IMG_20260818_133702.jpg",
                        mimeType = "image/jpeg",
                        sizeBytes = 2_411_000,
                        previewBytes = null,
                        status = ComposerAttachmentStatus.Uploading,
                    ),
                    ComposerAttachmentUi(
                        id = "ok",
                        filename = "build-log.txt",
                        mimeType = "text/plain",
                        sizeBytes = 48_500,
                        previewBytes = null,
                        status = ComposerAttachmentStatus.Ready,
                    ),
                    ComposerAttachmentUi(
                        id = "bad",
                        filename = "trace.bin",
                        mimeType = "application/octet-stream",
                        sizeBytes = 9_000_000,
                        previewBytes = null,
                        status = ComposerAttachmentStatus.Failed,
                    ),
                ),
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun SlashDropdownComposerPreview() {
    HapiTheme {
        Surface {
            ChatComposer(
                state = ComposerUiState(text = "/co", isSending = false, canSteer = false),
                onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                slashSuggestions = listOf(
                    SlashCommand(
                        name = "compact",
                        description = "Clear conversation history but keep a summary in context",
                        source = "builtin",
                    ),
                    SlashCommand(
                        name = "context",
                        description = "Visualize current context usage as a colored grid",
                        source = "builtin",
                    ),
                    SlashCommand(name = "code-review", description = null, source = "project"),
                ),
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun MentionDropdownComposerPreview() {
    HapiTheme {
        Surface {
            ChatComposer(
                state = ComposerUiState(text = "@ref", isSending = false, canSteer = false),
                onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                mentionSuggestions = listOf(
                    MentionSuggestion.SessionMention(
                        id = "3f9d2c1b8e7a4d60",
                        title = "Refactor auth flow",
                        key = "session:3f9d2c1b8e7a4d60",
                        label = "@Refactor auth flow",
                        description = "Session · 3f9d2c1b",
                        insertText = "See session \"Refactor auth flow\" (/sessions/3f9d2c1b8e7a4d60) for context.",
                    ),
                    MentionSuggestion.FileMention(
                        key = "@docs/auth.md",
                        label = "@auth.md",
                        description = "docs/auth.md",
                        insertText = "@docs/auth.md",
                    ),
                ),
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun ScheduledComposerPreview() {
    HapiTheme {
        Surface {
            ChatComposer(
                state = ComposerUiState(
                    text = "Wrap up the release notes and ping me",
                    isSending = false,
                    canSteer = false,
                ),
                onTextChange = { _, _, _ -> }, onSend = {}, onSendSteer = {}, onAbort = {},
                pendingSchedule = PendingSchedule.Preset("+30m"),
                onScheduleSelected = {},
                onClearSchedule = {},
            )
        }
    }
}

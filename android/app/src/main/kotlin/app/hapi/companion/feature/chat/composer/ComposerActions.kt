package app.hapi.companion.feature.chat.composer

import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentUi

internal data class ComposerActions(
    val hasDraft: Boolean,
    val canSend: Boolean,
    val canSteer: Boolean,
)

internal fun ComposerUiState.actions(
    attachments: List<ComposerAttachmentUi>,
    referencesPresent: Boolean,
    supportsSteer: Boolean,
): ComposerActions {
    val hasDraft = text.isNotBlank() || attachments.isNotEmpty() || referencesPresent
    val canSend = hasDraft && !sendBlocked && !isSending && !isImportingShare &&
        attachments.all { it.status == ComposerAttachmentStatus.Ready }
    return ComposerActions(hasDraft, canSend, canSend && canSteer && supportsSteer)
}

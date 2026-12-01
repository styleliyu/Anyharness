package app.hapi.companion.feature.chat.composer

import app.hapi.companion.feature.chat.attachments.DraftAttachment
import kotlinx.serialization.Serializable

@Serializable
data class DraftQuote(val id: String, val text: String)

@Serializable
data class SavedInput(val text: String = "", val attachments: List<DraftAttachment> = emptyList(),
    val quotes: List<DraftQuote> = emptyList(), val selectionStart: Int = -1, val selectionEnd: Int = -1)

@Serializable
data class SavedComposer(
    val current: SavedInput = SavedInput(),
    val editing: Boolean = false,
    val normal: SavedInput? = null,
    val edit: SavedInput? = null,
)

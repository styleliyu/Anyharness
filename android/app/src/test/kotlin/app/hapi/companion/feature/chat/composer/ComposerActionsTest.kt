package app.hapi.companion.feature.chat.composer

import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentUi
import kotlin.test.Test
import kotlin.test.assertEquals

class ComposerActionsTest {
    private val composer = ComposerUiState(text = "run", isSending = false, canSteer = true)
    private val ready = ComposerAttachmentUi(
        id = "a", filename = "log.txt", mimeType = "text/plain", sizeBytes = 3, previewBytes = null,
        status = ComposerAttachmentStatus.Ready,
    )
    private val disabled = ComposerActions(hasDraft = true, canSend = false, canSteer = false)
    private val enabled = ComposerActions(hasDraft = true, canSend = true, canSteer = true)

    @Test
    fun pendingPromptOrImportBlocksSendAndSteerWithoutLosingText() {
        for (state in listOf(
            composer.copy(sendBlocked = true),
            composer.copy(isSending = true),
            composer.copy(isImportingShare = true),
        )) {
            assertEquals(disabled, state.actions(emptyList(), false, true))
            assertEquals(disabled, state.actions(listOf(ready), true, true))
        }
        assertEquals(enabled, composer.actions(emptyList(), false, true))
    }

    @Test
    fun everyAttachmentMustBeReadyEvenWhenTextAndQuotesExist() {
        for (status in listOf(ComposerAttachmentStatus.Uploading, ComposerAttachmentStatus.Failed)) {
            assertEquals(disabled, composer.actions(listOf(ready, ready.copy(id = "b", status = status)), true, true))
        }
    }

    @Test
    fun emptyComposerStillAllowsStopWhileTextQuotesAndAttachmentsSupportSend() {
        val empty = composer.copy(text = "  ")
        assertEquals(ComposerActions(false, false, false), empty.actions(emptyList(), false, true))
        assertEquals(enabled, empty.actions(listOf(ready), false, true))
        assertEquals(enabled, empty.actions(emptyList(), true, true))
        assertEquals(enabled.copy(canSteer = false), composer.actions(emptyList(), false, false))
        assertEquals(enabled.copy(canSteer = false), composer.copy(canSteer = false).actions(emptyList(), false, true))
    }
}

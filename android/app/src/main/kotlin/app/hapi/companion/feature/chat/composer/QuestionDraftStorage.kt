package app.hapi.companion.feature.chat.composer

import androidx.compose.runtime.staticCompositionLocalOf

data class QuestionDraftStorage(val drafts: ChatDrafts, val sessionId: String)
val LocalQuestionDraftStorage = staticCompositionLocalOf<QuestionDraftStorage?> { null }

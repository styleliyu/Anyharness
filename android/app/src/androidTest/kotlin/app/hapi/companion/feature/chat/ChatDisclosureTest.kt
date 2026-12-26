package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.ui.theme.HapiTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class ChatDisclosureTest {
    @get:Rule val compose = createComposeRule()

    @Test fun detailsRequireAnExplicitChoiceForEachWindow() {
        val initial = ChatHeaderUi(
            title = "修复排版", subtitle = null, active = true, thinking = false,
            fullPath = "D:/private/demo", nativeSessionId = "internal-example-1",
        )
        val current = mutableStateOf(initial)
        val copied = mutableListOf<String>()
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                Column { ChatWindowDetails(current.value, { copied.add(it) }, { copied.add(it) }) }
            }
        }
        compose.onNodeWithText("D:/private/demo").assertDoesNotExist()
        compose.onNodeWithText("internal-example-1").assertDoesNotExist()
        compose.onNodeWithText("技术信息").performClick()
        compose.onNodeWithText("D:/private/demo").assertIsDisplayed()
        compose.onNodeWithText("internal-example-1").assertIsDisplayed()
        compose.onNodeWithText("复制完整路径").performClick()
        compose.onNodeWithText("复制会话 ID").performClick()
        compose.runOnIdle {
            assertEquals(listOf("D:/private/demo", "internal-example-1"), copied)
            current.value = initial.copy(nativeSessionId = "internal-example-2")
        }
        compose.onNodeWithText("internal-example-1").assertDoesNotExist()
        compose.onNodeWithText("internal-example-2").assertDoesNotExist()
        compose.onNodeWithText("技术信息").performClick()
        compose.onNodeWithText("internal-example-2").assertIsDisplayed()
        compose.runOnIdle { current.value = initial.copy(nativeSessionId = " ", fullPath = null) }
        compose.onNodeWithText("技术信息").assertDoesNotExist()
        compose.onNodeWithText("复制完整路径").assertDoesNotExist()
    }

    @Test fun actionNoticesDoNotRenderDiagnosticsAndDistinguishAnUnsubmittedRequest() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val diagnostic = "internal-example-1"
        listOf(
            ChatNotice.RenameFailed(diagnostic), ChatNotice.DeleteFailed(diagnostic),
            ChatNotice.ConfigUpdateFailed(diagnostic), ChatNotice.AbortFailed(diagnostic),
            ChatNotice.ReadStateFailed(diagnostic), ChatNotice.ModelsLoadFailed(diagnostic),
            ChatNotice.AgyBridgeRelaunchFailed(diagnostic), ChatNotice.BridgeUiMismatch(diagnostic),
            ChatNotice.CancelQueuedFailed(diagnostic), ChatNotice.SteerFailed(diagnostic),
        ).forEach { notice -> assertFalse(chatNoticeText(context, notice).contains(diagnostic)) }
        assertTrue(chatNoticeText(context, ChatNotice.PermissionRequestFailed(true)).contains("尚未提交"))
        assertTrue(chatNoticeText(context, ChatNotice.PermissionRequestFailed()).contains("无法确认"))
    }
}

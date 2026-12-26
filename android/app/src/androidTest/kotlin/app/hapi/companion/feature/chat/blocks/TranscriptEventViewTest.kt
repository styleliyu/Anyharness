package app.hapi.companion.feature.chat.blocks

import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test

class TranscriptEventViewTest {
    @get:Rule val compose = createComposeRule()

    private fun event(type: String, message: String) = AgentEventBlock(
        type, 0, null,
        event = AgentEvent.of(buildJsonObject {
            put("type", type)
            put("requestId", "internal")
            put("message", message)
        }),
        meta = null,
    )

    @Test fun diagnosticCardsExposeNeitherRawTextNorCopyActionsAndKeepOrdinaryMessages() {
        val failure = "java.io.IOException: https://example.invalid/?token=sample"
        val message = "讨论 error 文案\n第一行\n第二行\n第三行\n保留最后一行"
        compose.setContent {
            HapiTheme {
                Column {
                    AgentEventBlockView(event("error", failure))
                    AgentEventBlockView(event("launcher-update", failure))
                    AgentEventBlockView(event("message", message))
                }
            }
        }
        compose.onNodeWithText("请在电脑上检查会话状态", substring = true).assertIsDisplayed()
        compose.onNodeWithText("会话状态已更新").assertIsDisplayed()
        compose.onNodeWithText("requestId", substring = true).assertDoesNotExist()
        compose.onNodeWithText("example.invalid", substring = true).assertDoesNotExist()
        compose.onNodeWithText("复制错误").assertDoesNotExist()
        compose.onNodeWithText(message).assertIsDisplayed()
    }
}

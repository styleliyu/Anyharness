package app.hapi.companion.feature.chat

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.ToolState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AgentRunBrowserTest {
    @get:Rule val compose = createComposeRule()

    private fun report(status: String) = previewToolCall(
        "run-card", "CodexAgent", ToolState.RUNNING, input = mapOf("agentId" to "private-id"),
    ).apply { tool = tool.copy(reportedAgentStatus = status) }

    private fun awaitText(text: String) = compose.waitUntil(timeoutMillis = 10_000) {
        compose.onAllNodes(hasText(text)).fetchSemanticsNodes().size == 1
    }

    @Test fun opensTheLatestExecutionAndKeepsTheSelectedRecordWhenHistoryIsTrimmed() {
        val inspection = ChatInspectionState()
        inspection.update(listOf(report("running")), epoch = 1L)
        val visible = mutableStateOf(true)
        val actions = mutableListOf<String>()
        val inspector = object : ChatInspectionActions {
            override fun openTool(id: String) { actions.add(id) }
            override fun openGroup(id: String) = error("Unexpected group")
            override fun openMessage(id: String) = error("Unexpected message")
        }
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                if (visible.value) AgentRunBrowser(inspection, 0L, inspector) {
                    visible.value = false
                    actions.add("dismiss")
                }
            }
        }
        awaitText("运行中")
        compose.onNodeWithText("private-id", substring = true).assertDoesNotExist()
        compose.runOnIdle { inspection.update(listOf(report("completed")), epoch = 1L) }
        awaitText("已完成")
        compose.onNodeWithText("子代理 1").performClick()
        compose.runOnIdle {
            assertEquals(listOf("dismiss", "run-card"), actions)
            inspection.update(emptyList(), epoch = 1L)
            val saved = requireNotNull(inspection.tool("run-card"))
            assertTrue(saved.stale)
            assertEquals("completed", saved.value.tool.reportedAgentStatus)
            inspection.update(emptyList(), epoch = 2L)
            assertTrue(inspection.tool("run-card") == null)
        }
    }
}

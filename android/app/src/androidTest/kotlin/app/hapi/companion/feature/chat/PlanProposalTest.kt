package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.R
import app.hapi.companion.feature.chat.blocks.ToolCallBlockView
import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.ToolPermission
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.chat.ToolCallBlock
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class PlanProposalTest {
    @get:Rule val compose = createComposeRule()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun SemanticsNodeInteraction.visibleBounds(): androidx.compose.ui.geometry.Rect {
        val root = compose.onRoot().fetchSemanticsNode()
        val node = fetchSemanticsNode()
        // Syntax highlighting can redraw while the instrumentation thread is reading geometry.
        return compose.runOnIdle {
            val bounds = node.boundsInWindow
            assertTrue("Node is not displayed: $bounds", node.layoutInfo.isPlaced &&
                bounds.width > 0 && bounds.height > 0 && bounds.overlaps(root.boundsInWindow))
            bounds
        }
    }

    private fun assertRendered(text: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(text).visibleBounds()
    }

    private fun ToolCallBlock.withTool(value: ChatToolCall) = ToolCallBlock(
        id = id, localId = localId, createdAt = createdAt, invokedAt = invokedAt,
        tool = value, children = children, meta = meta,
    )

    @Test fun plansStartExpandedUpdateInPlaceAndKeepSourceAndErrors() {
        val block = mutableStateOf(previewToolCall("proposal", "ExitPlanMode", input = mapOf("plan" to "# 实施计划\n\nRead **input.plan**.")))
        block.value = block.value.withTool(block.value.tool.copy(result = JsonNull))
        val projection = TranscriptProjection()
        compose.setContent {
            HapiTheme {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    ToolCallBlockView(projection.project(listOf(block.value)).single() as ToolCallBlock, null)
                }
            }
        }
        assertRendered("实施计划")
        compose.onNodeWithText("Read input.plan.").visibleBounds()
        compose.onNodeWithText(context.getString(R.string.settings_usage_input)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.chat_result)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.chat_tool_awaiting_approval)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.tool_plan_proposal)).performClick()
        compose.onNodeWithText("实施计划").assertDoesNotExist()
        // The same call keeps the user's explicit folding through updates.
        compose.runOnIdle {
            block.value = block.value.withTool(block.value.tool.copy(input = JsonObject(mapOf("plan" to JsonPrimitive("# Revised plan\n\nUpdated document.")))))
        }
        compose.onNodeWithText("Revised plan").assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.tool_plan_proposal)).performClick()
        assertRendered("Revised plan")
        compose.onNodeWithText("实施计划").assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.files_viewer_source)).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("\"plan\"", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(context.getString(R.string.settings_usage_input)).visibleBounds()
        compose.onNodeWithText(context.getString(R.string.files_viewer_source)).performClick()
        compose.runOnIdle {
            block.value = block.value.withTool(block.value.tool.copy(state = "error", result = JsonPrimitive("Plan failed to apply")))
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Plan failed to apply", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Plan failed to apply", substring = true).performScrollTo().visibleBounds()
    }

    @Test fun lowercaseProposalOpensWhenInputArrivesAndPrecedesApproval() {
        val block = mutableStateOf(previewToolCall("proposal", "unknown"))
        compose.setContent {
            HapiTheme { Column(Modifier.verticalScroll(rememberScrollState())) { ToolCallBlockView(block.value, null) } }
        }
        compose.runOnIdle {
            block.value = previewToolCall("proposal", "exit_plan_mode", input = mapOf("plan" to "## Review first\n\nThen approve."),
                permission = ToolPermission(id = "approval", status = "pending", presence = emptySet()))
        }
        assertRendered("Review first")
        val document = compose.onNodeWithText("Then approve.").visibleBounds()
        val approval = compose.onNodeWithText(context.getString(R.string.chat_tool_awaiting_approval_badge)).visibleBounds()
        assertTrue("Read the plan before approval", document.bottom <= approval.top)
    }

    @Test fun longPlansRemainFullMarkdownInsteadOfPagedToolSource() {
        val source = "# Long plan\n\n" + "A complete paragraph 中文. ".repeat(1_000) + "\n\n## Last heading"
        assertTrue(source.length > 20_000)
        val block = previewToolCall("long-plan", "exit_plan_mode", input = mapOf("plan" to source))
        compose.setContent {
            HapiTheme { Column(Modifier.verticalScroll(rememberScrollState())) { ToolCallBlockView(block, null) } }
        }
        assertRendered("Long plan")
        compose.onNodeWithText("Last heading").performScrollTo().visibleBounds()
        compose.onNodeWithText(context.getString(R.string.chat_load_more_content)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.files_viewer_source)).assertExists()
    }

    @Test fun ordinaryToolsRemainCollapsedAndMalformedPlanInputStaysAccessible() {
        val block = mutableStateOf(previewToolCall("ordinary", "Bash", input = mapOf("command" to "echo hidden")))
        compose.setContent {
            HapiTheme { Column(Modifier.verticalScroll(rememberScrollState())) { ToolCallBlockView(block.value, null) } }
        }
        compose.onNodeWithText(context.getString(R.string.files_viewer_source)).assertDoesNotExist()
        compose.runOnIdle { block.value = previewToolCall("malformed", "ExitPlanMode", input = mapOf("unexpected" to "retained")) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("retained", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("retained", substring = true).visibleBounds()
    }

    @Test fun plansReflowAcrossThemeAndFontScaleChanges() {
        val dark = mutableStateOf(false)
        val scale = mutableStateOf(1f)
        val plan = "# 实施计划\n\n- Inspect **input.plan**\n\n| Client | Ready |\n| --- | --- |\n| Android | Yes |\n\n```kotlin\nval ready = true\n```\n\n[Documentation](https://hapi.run)\n\nEnd of plan"
        val block = previewToolCall("theme-plan", "ExitPlanMode", input = mapOf("plan" to plan))
        compose.setContent {
            HapiTheme(darkTheme = dark.value, dynamicColor = false) {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = scale.value)) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { ToolCallBlockView(block, null) }
                }
            }
        }
        assertRendered("实施计划")
        val normalHeight = compose.onNodeWithText("End of plan").performScrollTo().visibleBounds().height
        compose.runOnIdle { dark.value = true }
        compose.onNodeWithText("End of plan").performScrollTo().visibleBounds()
        compose.runOnIdle { scale.value = 2f }
        compose.onNodeWithText("实施计划").performScrollTo().visibleBounds()
        val enlargedHeight = compose.onNodeWithText("End of plan").performScrollTo().visibleBounds().height
        assertTrue(enlargedHeight > normalHeight)
    }
}

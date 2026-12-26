package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.chat.blocks.ToolCallBlockView
import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.ToolPermission
import app.hapi.protocol.chat.ToolState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class CompactPermissionTest {
    @get:Rule val compose = createComposeRule()

    private val inspected = mutableListOf<String>()
    private val decisions = mutableListOf<Pair<String, PermissionAction>>()

    private fun show(
        command: String = "git status --short",
        width: Int = 350,
        scale: Float = 1f,
        flavor: String = "codex",
        override: PermissionRowOverride? = null,
        permissionsEnabled: Boolean = true,
    ) {
        val block = previewToolCall(
            "shell-block", "Bash", ToolState.PENDING, mapOf("command" to command),
            permission = ToolPermission(id = "approval-id", status = "pending", presence = emptySet()),
        )
        val inspection = object : ChatInspectionActions {
            override fun openTool(id: String) { inspected += id }
            override fun openGroup(id: String) = error("Unexpected group")
            override fun openMessage(id: String) = error("Unexpected message")
        }
        val interactions = ChatInteractions(
            flavor = flavor, permissionOverrides = override?.let { mapOf("approval-id" to it) }.orEmpty(),
            resolvePermission = { id, action -> decisions += id to action }, retryFailedMessage = {},
            permissionsEnabled = permissionsEnabled,
        )
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(
                    LocalDensity provides Density(LocalDensity.current.density, fontScale = scale),
                    LocalChatInspection provides inspection,
                    LocalChatInteractions provides interactions,
                ) {
                    Box(Modifier.width(width.dp)) { ToolCallBlockView(block, basePath = null) }
                }
            }
        }
    }

    @Test fun shortCommandKeepsInspectionAndDecisionsInOneRow() {
        show()
        compose.onNodeWithText("git status --short").assertIsDisplayed()
        val status = compose.onNodeWithText("等待审批").assertIsDisplayed().getUnclippedBoundsInRoot()
        val inspect = compose.onNodeWithText("查看完整输入")
        val targets = listOf(
            inspect, compose.onNodeWithText("允许"), compose.onNodeWithText("中止"),
            compose.onNodeWithContentDescription("更多审批选项"),
        ).map { it.assertIsDisplayed().assertHasClickAction().getUnclippedBoundsInRoot() }
        val row = targets + status
        assertTrue("Approval actions wrapped below the summary", row.maxOf { it.top } < row.minOf { it.bottom })
        targets.sortedBy { it.left }.zipWithNext { left, right ->
            assertTrue("Approval targets overlap", left.right <= right.left)
        }
        inspect.performClick()
        compose.runOnIdle {
            assertEquals(listOf("shell-block"), inspected)
            assertTrue(decisions.isEmpty())
        }
    }

    @Test fun nonCodexRejectDoesNotAbortTheTurn() {
        show(flavor = "agy")
        compose.onNodeWithText("中止").assertDoesNotExist()
        compose.onNodeWithText("拒绝").performClick()
        compose.runOnIdle { assertEquals(listOf("approval-id" to PermissionAction.Deny), decisions) }
    }

    @Test fun dshOnlyOffersOneTimeApprovalAndKeepsTheRejectionNote() {
        show(flavor = "dsh")
        compose.onNodeWithText("拒绝").assertIsDisplayed()
        compose.onNodeWithText("允许一次").performClick()
        compose.onNodeWithContentDescription("更多审批选项").performClick()
        compose.onNodeWithText("附言打回", substring = true).assertIsDisplayed()
        compose.onNodeWithText("本会话允许").assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf("approval-id" to PermissionAction.Allow), decisions) }
    }

    @Test fun resolutionKeepsInspectionAndDisablesFurtherDecisions() {
        show(override = PermissionRowOverride.Resolving)
        compose.onNodeWithText("允许").assertIsNotEnabled()
        compose.onNodeWithText("中止").assertIsNotEnabled()
        compose.onNodeWithContentDescription("更多审批选项").assertDoesNotExist()
        compose.onNodeWithText("查看完整输入").performClick()
        compose.runOnIdle { assertTrue(decisions.isEmpty()) }
    }

    @Test fun unavailableTargetKeepsActionsOffTheTranscript() {
        show(permissionsEnabled = false)
        compose.onNodeWithText("审批暂不可用").assertIsDisplayed()
        compose.onNodeWithText("git status --short").assertIsDisplayed()
        compose.onNodeWithText("允许").assertDoesNotExist()
        compose.onNodeWithText("中止").assertDoesNotExist()
        compose.onNodeWithContentDescription("更多审批选项").assertDoesNotExist()
        compose.onNodeWithText("查看完整输入").performClick()
        compose.runOnIdle {
            assertEquals(listOf("shell-block"), inspected)
            assertTrue(decisions.isEmpty())
        }
    }

    @Test fun codexNoteOnlyAbortsAfterExplicitConfirmation() {
        show()
        compose.onNodeWithContentDescription("更多审批选项").performClick()
        compose.onNodeWithText("附言中止", substring = true).performClick()
        compose.onNode(hasSetTextAction()).performTextInput("请先核对路径")
        compose.runOnIdle { assertTrue(decisions.isEmpty()) }
        compose.onNodeWithText("确认中止").assertIsDisplayed().performClick()
        compose.runOnIdle {
            assertEquals(listOf("approval-id" to PermissionAction.DenyWithNote("请先核对路径", abort = true)), decisions)
        }
    }

    @Test fun longCommandKeepsInspectionAvailableAtLargeFontOnANarrowScreen() {
        show(command = "git status --short " + "desktop/ android/ ".repeat(32), width = 300, scale = 1.5f)
        compose.onNodeWithText("git status", substring = true).assertIsDisplayed()
        compose.onNodeWithText("允许").assertIsDisplayed()
        compose.onNodeWithText("中止").assertIsDisplayed()
        compose.onNodeWithContentDescription("更多审批选项").assertIsDisplayed()
        compose.onNodeWithText("查看完整输入").assertIsDisplayed().performClick()
        compose.runOnIdle {
            assertEquals(listOf("shell-block"), inspected)
            assertTrue(decisions.isEmpty())
        }
    }
}

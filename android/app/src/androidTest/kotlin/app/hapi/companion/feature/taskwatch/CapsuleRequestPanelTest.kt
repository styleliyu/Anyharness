package app.hapi.companion.feature.taskwatch

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.chat.PermissionAction
import app.hapi.companion.feature.chat.PermissionRowOverride
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.wire.AgentStateRequest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class CapsuleRequestPanelTest {
    @get:Rule val compose = createComposeRule()

    private val decisions = mutableListOf<Pair<String, PermissionAction>>()
    private val problem = mutableStateOf<String?>(null)
    private val rowOverride = mutableStateOf<PermissionRowOverride?>(null)
    private var returned = false

    private fun show(multiple: Boolean = false) {
        val pending = linkedMapOf(
            "first" to AgentStateRequest("CodexBash", buildJsonObject { put("command", "git status") }),
            "second" to AgentStateRequest("CodexBash", buildJsonObject { put("command", "git diff") }),
        ).entries.take(if (multiple) 2 else 1)
        val selected = mutableStateOf(pending.first())
        val height = 156.dp
        compose.setContent {
            HapiTheme(darkTheme = true, dynamicColor = false) {
                Box(Modifier.width(340.dp).heightIn(max = height)) {
                    val entry = selected.value
                    key(entry.key) {
                        CapsuleRequestPanel(
                            pending = pending, selected = entry, codex = true,
                            problem = problem.value, override = rowOverride.value, maxHeight = height,
                            onSelect = { id -> selected.value = pending.single { it.key == id } },
                            onBack = { returned = true },
                            onAction = { decisions += entry.key to it },
                        )
                    }
                }
            }
        }
    }

    @Test fun shortCommandShowsOnePairOfActionsOnOneRow() {
        show()
        compose.onNodeWithText("git status").assertIsDisplayed()
        val (deny, allow) = listOf("拒绝", "允许一次").map { label ->
            compose.onAllNodesWithText(label).assertCountEquals(1)
            compose.onNodeWithText(label).assertIsDisplayed().assertHasClickAction().getUnclippedBoundsInRoot()
        }
        assertTrue(deny.right <= allow.left && maxOf(deny.top, allow.top) < minOf(deny.bottom, allow.bottom))
        compose.onNodeWithText("允许一次").performClick()
        compose.runOnIdle { assertEquals(listOf("first" to PermissionAction.Allow), decisions) }
    }

    private fun chooseMore(label: String, expected: PermissionAction) {
        show()
        compose.onNodeWithText("中止本轮").assertDoesNotExist()
        compose.onNodeWithText("本会话允许").assertDoesNotExist()
        compose.onNodeWithText("更多").performClick()
        compose.runOnIdle { assertTrue(decisions.isEmpty()) }
        compose.onNodeWithText(label).performScrollTo().assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(listOf("first" to expected), decisions) }
    }

    @Test fun codexAbortIsReachableInTheBoundedPanel() {
        chooseMore("中止本轮", PermissionAction.Abort)
    }

    @Test fun codexSessionApprovalIsReachableInTheBoundedPanel() {
        chooseMore("本会话允许", PermissionAction.AllowForSession)
    }

    private fun assertReadOnly(message: String) {
        compose.onNodeWithText(message).assertIsDisplayed()
        for (label in listOf("允许一次", "拒绝", "更多", "中止本轮", "本会话允许")) {
            compose.onNodeWithText(label).assertDoesNotExist()
        }
        compose.onNodeWithText("返回对话").assertIsDisplayed().performClick()
        compose.runOnIdle {
            assertTrue(returned)
            assertTrue(decisions.isEmpty())
        }
    }

    @Test fun disconnectionWithdrawsEvenAnAlreadyExpandedApproval() {
        show()
        compose.onNodeWithText("更多").performClick()
        compose.onNodeWithText("本会话允许").performScrollTo().assertIsDisplayed()
        compose.runOnIdle { problem.value = "等待连接和同步后再处理" }
        assertReadOnly("等待连接和同步后再处理")
    }

    @Test fun handledRequestCannotBeApprovedAgain() {
        show()
        compose.onNodeWithText("允许一次").assertIsDisplayed()
        compose.runOnIdle { rowOverride.value = PermissionRowOverride.AlreadyHandled }
        assertReadOnly("请求已处理")
    }

    @Test fun switchingBetweenTwoRequestsForTheSameToolTargetsOnlyTheSelectedRequest() {
        show(multiple = true)
        compose.onNodeWithText("git status").assertIsDisplayed()
        compose.onNodeWithText("切换 1/2").performClick()
        compose.onNodeWithText("允许一次").assertDoesNotExist()
        compose.onNodeWithText("2 · CodexBash").performScrollTo().performClick()
        compose.onNodeWithText("切换 2/2").assertIsDisplayed()
        compose.onNodeWithText("git status").assertDoesNotExist()
        compose.onNodeWithText("git diff").assertIsDisplayed()
        compose.onNodeWithText("拒绝").performClick()
        compose.runOnIdle { assertEquals(listOf("second" to PermissionAction.Deny), decisions) }
    }
}

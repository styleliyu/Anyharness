package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.PermissionMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class DshSessionPermissionsTest {
    @get:Rule val compose = createComposeRule()

    private val legacy = SessionConfigUi(
        flavor = "dsh",
        active = true,
        controlledByUser = false,
        permissionMode = "plan",
        permissionModes = listOf(PermissionMode.Auto, PermissionMode.Plan),
        model = null,
        modelOptions = listOf(CatalogOption("deepseek-chat", "DeepSeek Chat")),
        modelOptionsLoading = false,
        effort = null,
        effortOptions = listOf(CatalogOption("high", "高")),
        executionMode = "plan",
        executionModes = listOf(CatalogOption("plan", "Plan"), CatalogOption("auto", "Auto")),
        sandboxSupported = true,
        sandboxEnabled = true,
    )

    @Test fun legacyDshConfigKeepsModelAndEffortWithoutClaimingEnforcedModes() {
        val changes = mutableListOf<String>()
        compose.setContent {
            HapiTheme(darkTheme = false, dynamicColor = false) {
                Column {
                    PermissionModeChip(legacy, onClick = { error("No session mode") })
                    SessionConfigSheetContent(
                        config = legacy,
                        onSetPermissionMode = { error("No permission change") },
                        onSetExecutionMode = { error("No execution mode") },
                        onSetSandbox = { error("No sandbox change") },
                        onSetModel = { changes.add("model=$it") },
                        onSetEffort = { changes.add("effort=$it") },
                    )
                }
            }
        }
        compose.onNodeWithText("助手请求授权时，逐次确认。授权仅对当前请求生效。").assertExists()
        for (label in listOf("自动执行", "仅规划", "全自动", "执行模式", "安全沙箱", "已开启终端沙箱隔离")) {
            compose.onNodeWithText(label).assertDoesNotExist()
        }
        compose.onNodeWithText("DeepSeek Chat").performClick()
        compose.onNodeWithText("高").performClick()
        compose.runOnIdle { assertEquals(listOf("model=deepseek-chat", "effort=high"), changes) }
    }

    @Test fun switchingToDshDismissesPendingApprovalModeConfirmation() {
        val config = mutableStateOf(
            legacy.copy(
                flavor = "agy",
                permissionMode = "request-review",
                permissionModes = listOf(PermissionMode.RequestReview, PermissionMode.AlwaysProceed),
            ),
        )
        compose.setContent {
            HapiTheme(darkTheme = false, dynamicColor = false) {
                SessionConfigSheetContent(
                    config = config.value,
                    onSetPermissionMode = { error("No confirmation") },
                    onSetModel = {},
                    onSetEffort = {},
                    section = ConfigSheetSection.PERMISSION,
                )
            }
        }
        compose.onNodeWithText("无限制").performClick()
        compose.onNodeWithText("确认开启").assertExists()
        compose.runOnIdle { config.value = legacy }
        compose.onNodeWithText("确认开启").assertDoesNotExist()
        compose.onNodeWithText("仅规划").assertDoesNotExist()
        compose.onNodeWithText("助手请求授权时，逐次确认。授权仅对当前请求生效。").assertExists()
    }
}

package app.hapi.companion.feature.newsession

import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.theme.HapiTheme
import org.junit.Rule
import org.junit.Test

class NewSessionDisclosureTest {
    @get:Rule val compose = createComposeRule()

    @Test fun anonymousComputerNeedsExplicitVerificationAndStillShowsPermissionAndPathWarnings() {
        val first = "test-machine-a"
        val second = "test-machine-b"
        val selected = mutableStateOf(first)
        val warning = "请选择这台电脑允许访问的工作区内的目录。"
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.4f)) {
                    NewSessionContent(
                        modifier = Modifier.width(300.dp).height(420.dp),
                        state = NewSessionUiState(
                            form = NewSessionForm(machineId = selected.value, directory = "/outside", agent = "agy"),
                            machines = listOf(MachineOptionUi(first, ""), MachineOptionUi(second, "")),
                            machinesLoading = false,
                            previousLaunchFailed = true,
                            suggestions = emptyList(),
                            recentPaths = emptyList(),
                            directoryStatus = DirectoryStatusUi(warning, isError = true),
                            agents = listOf(OptionItem("agy", "Antigravity")),
                            agentAvailabilityLoading = false,
                            agentAvailabilityError = null,
                            modelOptions = null,
                            modelsLoading = false,
                            modelsError = null,
                            effortOptions = null,
                            reasoningEffortOptions = null,
                            permission = PermissionUi.YoloToggle(null),
                            showCollaborationMode = false,
                            collaborationModeOptions = emptyList(),
                            showFastMode = false,
                            worktreeNameError = null,
                            isSpawning = false,
                            spawnError = null,
                            canCreate = false,
                            confirmCreateDirectory = false,
                        ),
                        onMachineSelected = { selected.value = it },
                        onDirectoryChange = {},
                        onSuggestionPicked = {},
                        onRecentPathPicked = {},
                        onSessionTypeChange = {},
                        onWorktreeNameChange = {},
                        onAgentSelected = {},
                        onModelSelected = {},
                        onEffortSelected = {},
                        onReasoningEffortSelected = {},
                        onPermissionModeSelected = {},
                        onYoloToggle = {},
                        onCollaborationModeSelected = {},
                        onServiceTierSelected = {},
                        onCreate = { error("The invalid directory must block creation") },
                    )
                }
            }
        }

        compose.onNodeWithText("未命名电脑 1").assertExists()
        compose.onNodeWithText("test-machine", substring = true).assertDoesNotExist()
        compose.onNodeWithText("上次未能启动窗口", substring = true).assertExists()
        compose.onNodeWithText("核对电脑编号").performScrollTo().performClick()
        compose.onNodeWithText(first).performScrollTo().assertIsDisplayed()
        compose.runOnIdle { selected.value = second }
        compose.onNodeWithText("未命名电脑 2").assertExists()
        compose.onNodeWithText("test-machine", substring = true).assertDoesNotExist()
        compose.onNodeWithText(warning).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("跳过审批和沙箱").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("创建").performScrollTo().assertIsNotEnabled()
    }
}

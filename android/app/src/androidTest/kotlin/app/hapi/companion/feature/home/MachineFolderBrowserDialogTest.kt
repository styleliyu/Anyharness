package app.hapi.companion.feature.home

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.wire.MachineDirectoryEntry
import app.hapi.protocol.wire.MachineListDirectoryResponse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class MachineFolderBrowserDialogTest {
    @get:Rule val compose = createComposeRule()
    private val selections = mutableListOf<String>()
    private val machine = mutableStateOf("first")
    private var current = true

    private fun folders(vararg names: String) = MachineListDirectoryResponse(
        success = true,
        entries = names.map { MachineDirectoryEntry(it, "directory") },
    )

    private fun mount(
        start: String,
        read: suspend (String, String) -> MachineListDirectoryResponse,
    ) {
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                MachineFolderPicker(
                    machineId = machine.value,
                    initialPath = start,
                    isCurrent = { current },
                    listDirectory = read,
                    onDismiss = {},
                    onSelect = { selections.add(it) },
                )
            }
        }
    }

    private fun awaitText(value: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(value).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(value).assertIsDisplayed()
    }

    @Test
    fun slowChildReplacesThePreviousRowsAndRetryOnlySelectsTheSuccessfullyReadPath() {
        val failed = CompletableDeferred<MachineListDirectoryResponse>()
        val visits = mutableListOf<String>()
        val rawError = "EACCES D:\\private\\long-folder-name"
        mount("D:\\") { _, path ->
            visits += path
            when (visits.size) {
                1 -> folders("项目 🌱", "其他目录")
                2 -> failed.await()
                else -> folders()
            }
        }
        awaitText("其他目录")
        compose.onNodeWithText("项目 🌱").performClick()
        awaitText("正在读取电脑文件夹…")
        compose.onNodeWithText("其他目录").assertDoesNotExist()
        compose.onNodeWithText("此目录下暂无可见的子文件夹").assertDoesNotExist()
        compose.onNodeWithText("选择此目录").assertIsNotEnabled()
        failed.complete(MachineListDirectoryResponse(false, error = rawError))
        awaitText(DIRECTORY_READ_ISSUE)
        compose.onNodeWithText(rawError).assertDoesNotExist()
        compose.onNodeWithText("此目录下暂无可见的子文件夹").assertDoesNotExist()
        compose.onNodeWithText("选择此目录").assertIsNotEnabled()
        compose.onNodeWithText("重试").performClick()
        awaitText("此目录下暂无可见的子文件夹")
        compose.onNodeWithText("选择此目录").assertIsEnabled().performClick()
        compose.runOnIdle {
            assertEquals(listOf("D:\\", "D:\\项目 🌱", "D:\\项目 🌱"), visits)
            assertEquals(listOf("D:\\项目 🌱"), selections)
        }
    }

    @Test
    fun canReturnToAnUncShareWhileAChildIsLoadingAndIgnoreItsLateResponse() {
        val root = "\\\\2001-db8--12.ipv6-literal.net\\共享"
        val late = CompletableDeferred<MachineListDirectoryResponse>()
        val visits = mutableListOf<String>()
        mount(root) { _, path ->
            visits += path
            when (visits.size) {
                1 -> folders("子目录")
                2 -> withContext(NonCancellable) { late.await() }
                else -> folders("新结果")
            }
        }
        awaitText("子目录")
        compose.onNodeWithText("↑ 上级").assertIsNotEnabled()
        compose.onNodeWithText("子目录").performClick()
        try {
            awaitText("正在读取电脑文件夹…")
            compose.onNodeWithText("↑ 上级").assertIsEnabled().performClick()
            awaitText("新结果")
        } finally {
            late.complete(folders("陈旧条目"))
        }
        compose.waitForIdle()
        compose.onNodeWithText("陈旧条目").assertDoesNotExist()
        compose.onNodeWithText("新结果").assertIsDisplayed()
        compose.onNodeWithText("↑ 上级").assertIsNotEnabled()
        compose.onNodeWithText("选择此目录").performClick()
        compose.runOnIdle {
            assertEquals(listOf(root, "$root\\子目录", root), visits)
            assertEquals(listOf(root), selections)
        }
    }

    @Test
    fun machineChangeClearsTheFilterAndAnotherIdentityCannotConfirmTheLoadedDirectory() {
        val nextMachine = CompletableDeferred<MachineListDirectoryResponse>()
        mount("/projects") { id, _ -> if (id == "first") folders("原项目") else nextMachine.await() }
        awaitText("原项目")
        compose.onNode(hasSetTextAction()).performTextReplacement("xyz")
        awaitText("未找到匹配的文件夹")
        compose.runOnIdle { machine.value = "second" }
        awaitText("正在读取电脑文件夹…")
        compose.onNodeWithText("未找到匹配的文件夹").assertDoesNotExist()
        compose.onNodeWithText("选择此目录").assertIsNotEnabled()
        nextMachine.complete(folders("第二台电脑"))
        awaitText("第二台电脑")
        compose.runOnIdle { current = false }
        compose.onNodeWithText("选择此目录").performClick()
        awaitText("当前电脑或账号已更改，请返回工作台重新选择。")
        compose.onNodeWithText("选择此目录").assertIsNotEnabled()
        compose.runOnIdle { assertTrue(selections.isEmpty()) }
    }
}

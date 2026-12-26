package app.hapi.companion.feature.home

import android.content.ClipData
import android.content.ClipDescription
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.AgentActivityResponse
import app.hapi.protocol.wire.AgentActivitySession
import app.hapi.protocol.wire.AgentActivityTurn
import app.hapi.protocol.wire.AgentActivityWait
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class ComputerActivityPaneTest {
    @get:Rule val compose = createComposeRule()
    private val visible = mutableStateOf(true)
    private val epoch = mutableStateOf<Long?>(1L)
    private val query = mutableStateOf("")
    private val account = AtomicBoolean(true)
    private val sessions = mutableStateOf(listOf(SessionSummary(
        id = "one", active = true, metadata = SessionSummaryMetadata(name = "Build UI", path = "D:/demo"),
    )))
    private val requests = CopyOnWriteArrayList<ActivityRange>()
    private val opened = mutableListOf<String>()
    private val copies = mutableListOf<ClipData>()
    private var denyCopy = false
    private val example = AgentActivitySession(
        id = "one", title = "Build UI", flavor = "codex", path = "D:/demo", machineName = "Laptop",
        turns = listOf(AgentActivityTurn(1_000, null, null, "agent")),
        waits = listOf(AgentActivityWait(2_000, 5_000, "permission", "Bash")),
    )
    private val response = AgentActivityResponse(0, 10_000, 10_000, listOf(example))

    private fun mount(loader: suspend (ActivityRange) -> AgentActivityResponse = { response }) {
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                ComputerActivityBrowser(
                    query = query.value, visible = visible.value, connectedEpoch = epoch.value, sessions = sessions.value,
                    sameAccount = account::get,
                    load = { period -> requests.add(period); loader(period) },
                    open = { row -> opened.add(row.id); true },
                    copyHandoff = { clip ->
                        if (denyCopy) throw SecurityException()
                        copies.add(clip)
                    },
                )
            }
        }
    }

    private fun awaitText(text: String) {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
    }

    @Test fun searchStaysLocalAndOnlyOpenNavigates() {
        mount()
        awaitText("Build UI")
        compose.onNodeWithText("执行 6 秒 · 等待 3 秒").assertIsDisplayed()
        compose.runOnIdle { query.value = "other" }
        awaitText("没有匹配的电脑记录")
        compose.runOnIdle { query.value = "DeMo" }
        awaitText("Build UI")
        compose.onNodeWithText("Build UI").performScrollTo().performClick()
        awaitText("执行 6 秒 · 等待审批 3 秒")
        compose.runOnIdle {
            assertTrue(opened.isEmpty())
            assertEquals(listOf(ActivityRange.DAY), requests.toList())
        }
        compose.onNodeWithText("打开窗口").performClick()
        compose.runOnIdle { assertEquals(listOf("one"), opened) }
    }

    @Test fun privatePathRequiresAnExplicitRevealAndClosesWithTheDetail() {
        mount()
        awaitText("Build UI")
        compose.onNodeWithText("Laptop · demo", substring = true).assertExists()
        compose.onNodeWithText("D:/demo", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Build UI").performScrollTo().performClick()
        awaitText("完整路径")
        compose.onNodeWithText("D:/demo", substring = true).assertDoesNotExist()
        compose.onNodeWithText("完整路径").performScrollTo().performClick()
        awaitText("D:/demo")
        compose.onNodeWithText("收起路径").performScrollTo().performClick()
        awaitText("完整路径")
        compose.onNodeWithText("D:/demo", substring = true).assertDoesNotExist()
        compose.onNodeWithText("完整路径").performScrollTo().performClick()
        compose.onNodeWithText("关闭").performClick()
        awaitText("Build UI")
        compose.onNodeWithText("Build UI").performScrollTo().performClick()
        awaitText("完整路径")
        compose.onNodeWithText("D:/demo", substring = true).assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf(ActivityRange.DAY), requests.toList()) }
    }

    @Test fun failureOnlyShowsAUserMessage() {
        mount { throw IllegalStateException("private-device D:/private") }
        awaitText("未能获取电脑记录，请重试。")
        compose.onNodeWithText("private", substring = true).assertDoesNotExist()
    }

    @Test fun directoryFocusIsLocalAndLimitsHandoffWithoutCopyingTheDirectory() {
        val project = example.copy(machineId = "studio")
        val other = project.copy(id = "two", title = "Other PC", machineId = "other")
        mount { response.copy(sessions = listOf(project, other)) }
        awaitText("2 个窗口 · 2 轮")
        compose.onNodeWithText("Build UI").performScrollTo().performClick()
        awaitText("只看此目录")
        compose.onNodeWithText("只看此目录").performScrollTo().performClick()
        awaitText("1 个窗口 · 1 轮")
        compose.onNodeWithText("D:/demo", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Other PC").assertDoesNotExist()
        compose.onNodeWithText("交接摘要").performScrollTo().performClick()
        awaitText("复制摘要")
        compose.onNodeWithText("复制摘要").performClick()
        compose.runOnIdle {
            val text = copies.single().getItemAt(0).text.toString()
            assertTrue("筛选结果" in text && "1 个窗口" in text)
            assertTrue("D:/demo" !in text && "Laptop" !in text && "studio" !in text)
        }
        compose.onNodeWithText("关闭").performClick()
        awaitText("全部目录")
        compose.onNodeWithText("全部目录").performScrollTo().performClick()
        awaitText("2 个窗口 · 2 轮")
        compose.runOnIdle {
            assertTrue(opened.isEmpty())
            assertEquals(listOf(ActivityRange.DAY), requests.toList())
        }
    }

    @Test fun waitingOnlyAndSortAreLocalAndHandoffUsesOnlyMatchingRows() {
        val other = example.copy(id = "two", title = "No waits", waits = emptyList())
        mount { response.copy(sessions = listOf(example, other)) }
        awaitText("2 个窗口 · 2 轮")
        compose.onNodeWithText("最近活动").performClick()
        compose.onNodeWithText("等待最长").performClick()
        compose.onNodeWithText("仅有等待").performClick()
        awaitText("1 个窗口 · 1 轮")
        compose.onNodeWithText("No waits").assertDoesNotExist()
        compose.onNodeWithText("交接摘要").performClick()
        awaitText("复制摘要")
        compose.onNodeWithText("复制摘要").performClick()
        compose.runOnIdle {
            val text = copies.single().getItemAt(0).text.toString()
            assertTrue(text.contains("筛选结果"))
            assertTrue(text.contains("1 个窗口 · 1 轮"))
            assertTrue(text.contains("窗口 1") && !text.contains("Build UI"))
            assertEquals(listOf(ActivityRange.DAY), requests.toList())
        }
    }

    @Test fun switchesRangeDuringLoadThenHandlesOfflineReconnectAndArchivedSession() {
        val cancelled = AtomicBoolean(false)
        mount { period ->
            if (period == ActivityRange.DAY) {
                try { awaitCancellation() } finally { cancelled.set(true) }
            }
            response
        }
        compose.waitUntil(10_000) { requests.isNotEmpty() }
        compose.onNodeWithText("近 7 天").performClick()
        awaitText("Build UI")
        compose.waitUntil(10_000) { cancelled.get() }
        compose.runOnIdle { epoch.value = null }
        awaitText("电脑已断开，以下为上次查询结果。")
        compose.onNodeWithText("Build UI").assertExists()
        compose.onNodeWithContentDescription("刷新电脑记录").assertIsNotEnabled()
        compose.runOnIdle { epoch.value = 2L }
        compose.waitUntil(10_000) { requests.size == 3 }
        compose.onNodeWithText("Build UI").performScrollTo().performClick()
        awaitText("打开窗口")
        compose.runOnIdle {
            sessions.value = listOf(SessionSummary("one", active = false,
                metadata = SessionSummaryMetadata(path = "D:/demo", lifecycleState = "archived")))
        }
        awaitText("窗口已归档，仅可回顾。")
        compose.onNodeWithText("打开窗口").assertDoesNotExist()
        compose.onNodeWithText("关闭").performClick()
        compose.runOnIdle {
            assertTrue(opened.isEmpty())
            assertEquals(listOf(ActivityRange.DAY, ActivityRange.WEEK, ActivityRange.WEEK), requests.toList())
        }
    }

    @Test fun hiddenTabDoesNotLoadAndCredentialsAreRecheckedAfterRefresh() {
        visible.value = false
        mount {
            when (requests.size) {
                1 -> throw ApiError(503, body = "private response")
                2 -> response.copy(sessions = emptyList())
                3 -> response
                4 -> throw ApiError(503)
                else -> response.also { account.set(false) }
            }
        }
        compose.runOnIdle {
            assertTrue(requests.isEmpty())
            visible.value = true
        }
        awaitText("未能获取电脑记录，请重试。")
        compose.onNodeWithText("private response", substring = true).assertDoesNotExist()
        compose.onNodeWithContentDescription("刷新电脑记录").performClick()
        awaitText("这段时间没有执行记录。")
        compose.onNodeWithContentDescription("刷新电脑记录").performClick()
        awaitText("Build UI")
        compose.onNodeWithContentDescription("刷新电脑记录").performClick()
        awaitText("刷新失败，以下为上次查询结果。")
        compose.onNodeWithText("Build UI").assertExists()
        compose.onNodeWithContentDescription("刷新电脑记录").performClick()
        awaitText("无法核对账号，请重新连接电脑。")
        compose.onNodeWithText("Build UI").assertDoesNotExist()
    }

    @Test fun compactActivityTabsRetainDistinctAccessibleLabelsAndDoNotEnterTheChatSwitcher() {
        val mode = mutableStateOf(NavigatorMode.HISTORY)
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                HapiTheme(darkTheme = true, dynamicColor = false) {
                    Column(Modifier.width(320.dp)) {
                        ActivityTabs(mode.value) { mode.value = it }
                    }
                }
            }
        }
        compose.onNodeWithContentDescription("本机记录").assertIsSelected()
        compose.onNodeWithContentDescription("电脑记录").assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
        compose.onNodeWithContentDescription("电脑记录").assertIsSelected()
        compose.onNodeWithContentDescription("本机记录").assertIsNotSelected()
        assertTrue(NavigatorMode.COMPUTER !in NavigatorMode.windowTabs)
    }

    @Test fun handoffRequiresManualCopyAndReactsToFilterChanges() {
        query.value = "demo"
        mount { response.copy(sessions = listOf(example, example.copy(id = "two", title = "Other", path = "D:/other"))) }
        awaitText("交接摘要")
        compose.onNodeWithText("交接摘要").performClick()
        awaitText("窗口标题可能含私人信息，复制前请核对。")
        compose.runOnIdle { assertTrue(copies.isEmpty()) }
        compose.onNodeWithText("隐藏窗口标题").assertIsOn().performClick()
        compose.onNodeWithText("复制摘要").performClick()
        awaitText("已复制摘要")
        compose.runOnIdle {
            val clip = copies.single()
            val text = clip.getItemAt(0).text.toString()
            assertTrue(clip.description.extras?.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE) == true)
            assertTrue(text.contains("Build UI") && !text.contains("demo") && !text.contains("Other"))
            assertTrue(text.contains("执行 6 秒 · 等待 3 秒"))
        }
        compose.onNodeWithText("隐藏窗口标题").performClick()
        awaitText("复制摘要")
        compose.onNodeWithText("复制摘要").performClick()
        compose.runOnIdle {
            assertEquals(2, copies.size)
            assertTrue(!copies.last().getItemAt(0).text.toString().contains("Build UI"))
            query.value = "other"
        }
        awaitText("Other")
        compose.onNodeWithText("预览交接摘要").assertDoesNotExist()
        compose.runOnIdle {
            assertTrue(opened.isEmpty())
            assertEquals(listOf(ActivityRange.DAY), requests.toList())
        }
    }

    @Test fun handoffKeepsFailedCopyLocalAndRejectsStaleAccount() {
        mount()
        awaitText("交接摘要")
        compose.onNodeWithText("交接摘要").performClick()
        awaitText("复制摘要")
        compose.runOnIdle { denyCopy = true }
        compose.onNodeWithText("复制摘要").performClick()
        awaitText("复制失败，点此重试")
        compose.runOnIdle {
            denyCopy = false
            account.set(false)
        }
        compose.onNodeWithText("复制失败，点此重试").performClick()
        awaitText("无法核对账号，请重新连接电脑。")
        compose.onNodeWithText("预览交接摘要").assertDoesNotExist()
        compose.runOnIdle { assertTrue(copies.isEmpty()) }
    }
}

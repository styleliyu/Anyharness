package app.hapi.companion.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.Density
import app.hapi.companion.ui.theme.HapiTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AgentRunSheetTest {
    @get:Rule val compose = createComposeRule()
    private val rows = mutableStateOf(emptyList<AgentRunRow>())
    private val showing = mutableStateOf(true)
    private val notice = mutableStateOf<String?>(null)
    private val opened = mutableListOf<String>()

    private fun row(number: Int, status: AgentRunStatus) = AgentRunRow(
        id = "private-key-$number",
        label = "子代理 $number",
        status = status,
        request = null,
        requestToolId = null,
        runToolId = "private-run-$number",
    )

    private fun mount(initial: List<AgentRunRow>, dark: Boolean = false, narrow: Boolean = false) {
        rows.value = initial
        compose.setContent {
            val density = LocalDensity.current
            val width = LocalConfiguration.current.screenWidthDp
            val display = if (narrow) Density(density.density * (width / 320f).coerceAtLeast(1f), 1.6f) else density
            CompositionLocalProvider(LocalDensity provides display) {
                HapiTheme(darkTheme = dark, dynamicColor = false) {
                    if (showing.value) AgentRunSheet(
                        rows.value,
                        onOpenTool = { opened.add(it) },
                        onDismiss = { showing.value = false },
                        notice = notice.value,
                    )
                }
            }
        }
    }

    private fun chip(name: String) = compose.onNodeWithTag("agent-run-filter-$name")

    @Test fun emptyLoadedHistoryHasNoInventedRowsAndCanBeDismissed() {
        mount(emptyList())
        compose.onNodeWithText("子代理记录").assertIsDisplayed()
        compose.onNodeWithText("已加载 0 条").assertIsDisplayed()
        compose.onNodeWithText("已加载的对话中暂无子代理记录。").assertIsDisplayed()
        chip("ALL").assertDoesNotExist()
        compose.onNodeWithContentDescription("关闭子代理记录").performClick()
        compose.onNodeWithTag("agent-run-sheet").assertDoesNotExist()
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
    }

    @Test fun lastReportedStatusesCanBeFilteredAndResetAfterRowsChange() {
        val initial = listOf(
            row(1, AgentRunStatus.RUNNING), row(2, AgentRunStatus.PENDING),
            row(3, AgentRunStatus.COMPLETED), row(4, AgentRunStatus.FAILED),
            row(5, AgentRunStatus.CANCELLED), row(6, AgentRunStatus.UNKNOWN),
        )
        mount(initial, dark = true)
        compose.onNodeWithText("已加载 6 条").assertIsDisplayed()
        compose.onNodeWithText("状态取自最近一次上报，可能已变化。启动参数仅代表请求。").assertIsDisplayed()
        chip("ALL").assertIsSelected().assertTextContains("全部 6")
        chip("ACTIVE").performScrollTo().assertTextContains("活跃 2").performClick()
        compose.onNodeWithText("运行中 1 · 等待中 1").assertIsDisplayed()
        compose.onNodeWithText("子代理 6").assertDoesNotExist()
        compose.onNodeWithText("等待中").assertIsDisplayed()
        val updated = initial.map {
            when (it.status) {
                AgentRunStatus.RUNNING, AgentRunStatus.PENDING -> it.copy(status = AgentRunStatus.COMPLETED)
                else -> it
            }
        }
        compose.runOnIdle { rows.value = updated }
        chip("ACTIVE").assertIsSelected().assertTextContains("活跃 0")
        compose.onNodeWithText("暂无「活跃」记录，点「全部」查看其他状态。").assertIsDisplayed()
        compose.runOnIdle { rows.value = updated + row(7, AgentRunStatus.RUNNING) }
        chip("ACTIVE").assertIsSelected().assertTextContains("活跃 1")
        compose.onNodeWithText("子代理 7").assertIsDisplayed()
        chip("ISSUES").performScrollTo().assertTextContains("异常 2").performClick()
        compose.onNodeWithText("失败 1 · 已取消 1").assertIsDisplayed()
        compose.onNodeWithText("已取消").assertIsDisplayed()
        chip("UNKNOWN").performScrollTo().assertTextContains("未知 1").performClick()
        compose.onNodeWithText("子代理 6").assertIsDisplayed()
        compose.onNodeWithText("未知").assertIsDisplayed()
        chip("COMPLETED").performScrollTo().assertTextContains("已完成 3").performClick()
        compose.onNodeWithText("子代理 3").assertIsDisplayed()
        chip("COMPLETED").assertIsSelected().performClick()
        chip("ALL").assertIsSelected().assertTextContains("全部 7")
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
    }

    @Test fun separateLaunchAndExecutionTargetsAreBothAvailableWithoutExposingIds() {
        val record = row(1, AgentRunStatus.RUNNING).copy(
            request = AgentLaunchRequest("fixture-model", "high", "fast", "全部继承"),
            requestToolId = "private-spawn",
        )
        mount(listOf(record))
        for (value in listOf("请求模型 fixture-model", "推理强度 high", "服务档位 fast", "上下文 全部继承")) {
            compose.onNodeWithText(value, useUnmergedTree = true).performScrollTo().assertIsDisplayed()
        }
        compose.onNodeWithText("private-", substring = true, useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("启动请求").performScrollTo().performClick()
        compose.onNodeWithText("执行详情").assertHasClickAction().performClick()
        compose.runOnIdle { assertEquals(listOf("private-spawn", "private-run-1"), opened) }
    }

    @Test fun sharedOrMissingTargetsNeverOfferDuplicateOrUnavailableActions() {
        val record = row(1, AgentRunStatus.UNKNOWN).copy(requestToolId = "private-run-1")
        mount(listOf(record))
        compose.onNodeWithText("启动请求").assertDoesNotExist()
        compose.onNodeWithText("执行详情").assertDoesNotExist()
        compose.onNodeWithText("工具详情").assertHasClickAction().performClick()
        compose.runOnIdle { rows.value = listOf(record.copy(runToolId = null, requestToolId = "private-request")) }
        compose.onNodeWithText("启动请求").assertHasClickAction().performClick()
        compose.runOnIdle { rows.value = listOf(record.copy(runToolId = " ", requestToolId = null)) }
        compose.onNodeWithText("暂无工具详情").assertHasNoClickAction()
        compose.onNodeWithText("未记录启动参数").assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf("private-run-1", "private-request"), opened) }
    }

    @Test fun narrowDarkSheetWrapsTheRequestAndKeepsMissingAndUnrecognizedValuesDistinct() {
        val model = "test-" + "extended-model-".repeat(6)
        val record = row(1, AgentRunStatus.FAILED).copy(
            request = AgentLaunchRequest(model, null, "未识别", null),
            requestToolId = "private-launch",
        )
        mount(listOf(record), dark = true, narrow = true)
        chip("ISSUES").performScrollTo().performClick()
        chip("ALL").assertIsDisplayed()
        for (value in listOf("请求模型 $model", "推理强度 未指定", "服务档位 未识别", "上下文 未指定")) {
            compose.onNodeWithText(value, useUnmergedTree = true).performScrollTo().assertIsDisplayed()
        }
        compose.onNodeWithText("fast", substring = true).assertDoesNotExist()
        compose.onNodeWithText("启动请求").performScrollTo().assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(listOf("private-launch"), opened) }
        chip("ALL").performClick()
        chip("ALL").assertIsSelected()
    }

    @Test fun updatedRecordsShowTheNoticeWithoutDismissingTheSheetOrResettingTheFilter() {
        mount(listOf(row(1, AgentRunStatus.RUNNING)), narrow = true)
        chip("ACTIVE").performScrollTo().performClick()
        compose.onNodeWithTag("agent-run-notice").assertDoesNotExist()
        compose.onNodeWithText("子代理 1").performClick()
        compose.runOnIdle {
            notice.value = "记录已更新，请重新选择"
            rows.value = listOf(row(2, AgentRunStatus.PENDING))
        }
        compose.onNodeWithText("记录已更新，请重新选择").assertIsDisplayed()
        chip("ACTIVE").assertIsSelected()
        compose.onNodeWithText("子代理 2").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals(listOf("private-run-1", "private-run-2"), opened)
            notice.value = null
        }
        compose.onNodeWithTag("agent-run-notice").assertDoesNotExist()
    }

    @Test fun newestRowsComeFirstAndSelectingAFilterReturnsToItsFirstResult() {
        mount((1..30).map { row(it, if (it == 20) AgentRunStatus.PENDING else AgentRunStatus.COMPLETED) })
        compose.onNodeWithText("子代理 30").assertIsDisplayed()
        compose.onNodeWithTag("agent-run-list").performScrollToIndex(30)
        compose.onNodeWithText("子代理 1").assertIsDisplayed()
        chip("ACTIVE").performScrollTo().performClick()
        compose.onNodeWithText("子代理 20").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(listOf("private-run-20"), opened) }
    }
}

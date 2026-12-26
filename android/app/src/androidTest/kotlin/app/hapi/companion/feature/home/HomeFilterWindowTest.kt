package app.hapi.companion.feature.home

import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.ui.theme.HapiTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class HomeFilterWindowTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val automation = instrumentation.uiAutomation

    private fun await(description: String, condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 10_000
        while (SystemClock.uptimeMillis() < deadline) {
            if (condition()) return
            SystemClock.sleep(20)
        }
        val tree = descendants().joinToString("\n") {
            "${it.className}: text=${it.text}, description=${it.contentDescription}, clickable=${it.isClickable}, visible=${it.isVisibleToUser}"
        }
        fail("Timed out: $description\n$tree")
    }

    private fun descendants(): List<AccessibilityNodeInfo> {
        fun visit(node: AccessibilityNodeInfo): List<AccessibilityNodeInfo> = buildList {
            add(node)
            repeat(node.childCount) { index -> node.getChild(index)?.let { addAll(visit(it)) } }
        }
        return automation.rootInActiveWindow?.let(::visit).orEmpty()
    }

    private fun nodes(text: String): List<AccessibilityNodeInfo> = descendants().filter {
        it.text?.contains(text) == true || it.contentDescription?.contains(text) == true
    }

    private fun click(text: String) {
        await("click $text") {
            val candidates = nodes(text).filter { it.isVisibleToUser }
            if (candidates.isEmpty()) {
                descendants().firstOrNull { it.isScrollable }
                    ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            }
            candidates.any { node ->
                var target = node
                while (!target.isClickable) target = target.parent ?: return@any false
                target.isEnabled && target.isVisibleToUser && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
        }
    }

    private fun visible(text: String) = nodes(text).any { it.isVisibleToUser }

    @Test fun largeTextTaskMenuTogglesFocusAndClearsCombinedFilters() {
        val initial = WorkbenchFilterState(
            selectedFlavors = setOf("codex"), phase = WindowPhase.HISTORY, onlyUnread = true,
            timeWindow = SearchTimeWindow.SEVEN_DAYS,
        )
        val filter = mutableStateOf(initial)
        val counts = mapOf(TaskFocus.ALL to 15, TaskFocus.SCHEDULED to 2, TaskFocus.PINNED to 3)
        val scenario = ActivityScenario.launch(ComponentActivity::class.java)
        try {
            scenario.onActivity { activity ->
                activity.setContent {
                    CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                        HapiTheme(dynamicColor = false) {
                            Box(Modifier.width(290.dp)) {
                                WorkbenchFilters(
                                    filter = filter.value, flavors = listOf(null to "全部", "codex" to "Codex"),
                                    focusCounts = counts, unreadCount = 2, cleanupCount = 0, searching = true,
                                    markReadEnabled = true, cleanupEnabled = true,
                                    onFocus = { filter.value = filter.value.copy(focus = it) },
                                    onClear = { filter.value = WorkbenchFilterState() },
                                    onAgent = {}, onUnread = {}, onTime = {}, onMarkRead = {}, onCleanup = {},
                                )
                            }
                        }
                    }
                }
            }
            click("任务筛选，全部任务，15 个窗口")
            click("计划发送 · 2")
            await("scheduled focus") { visible("任务筛选，计划发送，2 个窗口") }
            assertEquals(initial.copy(focus = TaskFocus.SCHEDULED), filter.value)
            click("任务筛选，计划发送")
            click("计划发送 · 2")
            await("same selection removes focus") { visible("任务筛选，全部任务") }
            assertEquals(initial, filter.value)
            click("任务筛选，全部任务")
            click("置顶 · 3")
            await("pinned") { visible("任务筛选，置顶，3 个窗口") }
            click("更多筛选和列表操作，近 7 天")
            click("清除筛选")
            await("clear all conditions") { visible("全部 Agent") && visible("更多筛选和列表操作，全部时间") }
            assertEquals(WorkbenchFilterState(), filter.value)
        } finally {
            scenario.close()
        }
    }

    @Test fun compactAgentMenuKeepsSelectionsWhenTimeFilterIsDismissedOrReset() {
        val filter = mutableStateOf(WorkbenchFilterState())
        val flavors = listOf(null to "全部", "codex" to "Codex", "agy" to "Antigravity", "dsh" to "DeepSeek")
        val scenario = ActivityScenario.launch(ComponentActivity::class.java)
        try {
            scenario.onActivity { activity ->
                activity.setContent {
                    HapiTheme(dynamicColor = false) {
                        Box(Modifier.width(290.dp)) {
                            WorkbenchFilters(
                                filter = filter.value, flavors = flavors, unreadCount = 0, cleanupCount = 0,
                                markReadEnabled = true, cleanupEnabled = true, searching = false,
                                focusCounts = emptyMap(), onFocus = { filter.value = filter.value.copy(focus = it) },
                                onClear = { filter.value = WorkbenchFilterState() },
                                onAgent = { filter.value = filter.value.toggleFlavor(it) },
                                onUnread = { filter.value = filter.value.copy(onlyUnread = !filter.value.onlyUnread) },
                                onTime = { filter.value = filter.value.copy(timeWindow = it) },
                                onMarkRead = {}, onCleanup = {},
                            )
                        }
                    }
                }
            }
            click("全部 Agent")
            click("Codex")
            await("keep menu open after selection") {
                filter.value.selectedFlavors == setOf("codex") && visible("Antigravity")
            }
            click("Antigravity")
            val agents = setOf("codex", "agy")
            await("multi-select agents") { filter.value.selectedFlavors == agents && visible("DeepSeek") }
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            val selected = "筛选 Agent，已选 Codex、Antigravity"
            await("selected agents remain accessible") { visible(selected) }

            click("更多筛选和列表操作，全部时间")
            await("time choices") { visible("近 24 小时") }
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            await("cancel returns to filters") { visible(selected) && !visible("近 24 小时") }
            assertEquals(SearchTimeWindow.ALL, filter.value.timeWindow)

            click("更多筛选和列表操作，全部时间")
            click("近 24 小时")
            await("time selected") { visible("更多筛选和列表操作，近 24 小时") && visible(selected) }
            assertEquals(SearchTimeWindow.TODAY, filter.value.timeWindow)
            assertEquals(agents, filter.value.selectedFlavors)
            click("更多筛选和列表操作，近 24 小时")
            click("全部时间")
            await("reset only time") { visible("更多筛选和列表操作，全部时间") && visible(selected) }
            assertEquals(WorkbenchFilterState(selectedFlavors = agents), filter.value)
            click(selected)
            click("全部 Agent")
            await("clear all agents and close menu") {
                filter.value.selectedFlavors.isEmpty() && visible("全部 Agent") && !visible("Codex")
            }
            assertEquals(WorkbenchFilterState(), filter.value)
        } finally {
            scenario.close()
        }
    }
}

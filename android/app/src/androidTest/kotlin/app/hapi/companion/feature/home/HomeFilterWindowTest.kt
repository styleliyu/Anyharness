package app.hapi.companion.feature.home

import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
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

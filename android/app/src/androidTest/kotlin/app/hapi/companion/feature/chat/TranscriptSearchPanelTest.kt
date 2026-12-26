package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.companion.ui.markdown.LocalMarkdownRenderCache
import app.hapi.companion.ui.markdown.MarkdownRenderCache
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.store.ChatHistoryPagingState
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class TranscriptSearchPanelTest {
    @get:Rule val compose = createComposeRule()
    private val mode = mutableStateOf(TranscriptSearchMode.RESULTS)
    private val inspection = ChatInspectionState()
    private val reading = TranscriptReadingState()
    private val rows = mutableStateOf<List<VisibleChatBlock>>(emptyList())
    private val markdown = MarkdownRenderCache()
    private lateinit var transcript: LazyListState

    private fun reply(i: Int, matched: Boolean = false) = AgentTextBlock(
        id = "m$i", localId = null, createdAt = i.toLong(), invokedAt = null, meta = null,
        text = if (matched) "Line $i contains Needle here" else "Content of message $i",
    )

    private fun publish(blocks: List<VisibleChatBlock>) {
        markdown.prepare(blocks.filterIsInstance<AgentTextBlock>().map { it.text }.toSet())
        inspection.update(blocks)
        rows.value = TranscriptProjection().project(blocks)
    }

    private fun mount(blocks: List<VisibleChatBlock>, actions: ChatInspectionActions? = null) {
        publish(blocks)
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(
                    LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.5f),
                    LocalMarkdownRenderCache provides markdown,
                    LocalChatInspection provides actions,
                ) {
                    transcript = rememberLazyListState()
                    Column(Modifier.width(320.dp).height(440.dp)) {
                        if (mode.value != TranscriptSearchMode.CLOSED) {
                            TranscriptSearchPanel(
                                mode.value, { mode.value = it }, rows.value, inspection, transcript, reading,
                                jumpingLatest = false,
                            )
                        }
                        ChatTranscript(
                            state = ChatUiState(
                                sessionId = "test",
                                header = ChatHeaderUi("Search", active = false, thinking = false, subtitle = null),
                                flavor = null, basePath = null, blocks = rows.value, permissionOverrides = emptyMap(),
                                hasMore = false, isLoadingOlder = false, isSyncingTail = false,
                                isInitialLoading = false, loadFailed = false, warning = null, tailRevision = 0,
                            ),
                            paging = ChatHistoryPagingState(), jumpToken = 0, jumpingLatest = false,
                            onViewport = { _, _ -> }, onLayout = { _, _ -> }, onRetryHistory = {}, onJumpToLatest = {},
                            listState = transcript, readingState = reading, modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        compose.onNodeWithTag("chat-search-query").performTextInput("needle")
    }

    private fun waitForText(text: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun waitForTag(tag: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun assertAt(id: String) {
        compose.waitForIdle()
        compose.onNodeWithTag("chat-row-$id").assertIsDisplayed()
        compose.runOnIdle {
            assertFalse(reading.followsTail)
            assertEquals(id, transcript.layoutInfo.visibleItemsInfo.first { it.index == transcript.firstVisibleItemIndex }.key)
        }
    }

    @Test fun jumpingAndCyclingStayOnTheSelectedRowAcrossNewMessagesAndHistoryPrepend() {
        val original = (1..65).map { reply(it, it == 12 || it == 40) }
        mount(original)
        waitForTag("chat-search-hit-m12")
        compose.onNodeWithTag("chat-search-hit-m12").performClick()
        waitForText("1/2 · 回复")
        assertAt("m12")
        compose.onNodeWithContentDescription("上一条匹配").assertIsDisplayed().performClick()
        assertAt("m40")
        compose.runOnIdle { publish(listOf(reply(0, true)) + original + reply(66)) }
        waitForText("3/3 · 回复")
        assertAt("m40")
        compose.onNodeWithContentDescription("下一条匹配").assertIsDisplayed().performClick()
        assertAt("m0")
        compose.onNodeWithTag("chat-search-summary").performClick()
        waitForTag("chat-search-hit-m0")
        compose.onNodeWithContentDescription("关闭搜索").performClick()
        compose.onNodeWithTag("chat-search-summary").assertDoesNotExist()
        assertAt("m0")
    }

    @Test fun imeSearchKeepsTheConfirmedChineseQueryAndAnnouncesTheResultWithoutOpeningIt() {
        mount((1..60).map { row -> reply(row).apply { if (row == 8) text = "检查修复𠀀完成" } })
        val field = compose.onNodeWithTag("chat-search-query")
        field.performTextReplacement("修复𠀀")
        field.performImeAction()
        waitForTag("chat-search-hit-m8")
        field.assertIsNotFocused().assertTextContains("修复𠀀")
        compose.runOnIdle { assertEquals(TranscriptSearchMode.RESULTS, mode.value) }
        val status = compose.onNodeWithTag("chat-search-status").fetchSemanticsNode().config
        assertEquals(LiveRegionMode.Polite, status[SemanticsProperties.LiveRegion])
        val hit = compose.onNodeWithTag("chat-search-hit-m8").assertIsDisplayed()
        val semantics = hit.fetchSemanticsNode().config
        assertEquals(Role.Button, semantics[SemanticsProperties.Role])
        assertEquals("第 1 条，当前显示 1 条", semantics[SemanticsProperties.StateDescription])
        assertEquals("跳到对应消息", semantics[SemanticsActions.OnClick].label)
        hit.performClick()
        assertAt("m8")
    }

    @Test fun changingFilterOrToolOutputInvalidatesResultsEvenWithUnchangedProjection() {
        fun call(output: String) = previewToolCall("tool", "Read").also {
            it.tool = it.tool.copy(result = JsonPrimitive(output))
        }
        val reply = reply(1, true)
        mount(listOf(reply, call("needle in tool")))
        waitForText("2 条匹配 · 点选回到原消息")
        compose.onNodeWithTag("chat-search-scope-TOOL").performScrollTo().performClick()
        waitForText("1 条匹配 · 点选回到原消息")
        compose.onNodeWithTag("chat-search-hit-m1").assertDoesNotExist()
        waitForTag("chat-search-hit-tool")
        compose.runOnIdle { inspection.update(listOf(reply, call("changed"))) }
        waitForText("工具中没有匹配，点「全部」查看其他来源")
        waitForText("工具 0")
        waitForText("全部 1")
        compose.onNodeWithTag("chat-search-query").performTextReplacement("changed")
        waitForTag("chat-search-hit-tool")
        compose.runOnIdle { inspection.invalidate() }
        compose.waitUntil(10_000) { mode.value == TranscriptSearchMode.CLOSED }
        compose.onNodeWithTag("chat-search-hit-tool").assertDoesNotExist()
    }

    @Test fun sourceCountsFollowMatchOptionsAndFoldedStepsNavigateToTheirParent() {
        val mine = UserTextBlock("me", null, 0, null, "needle", null, null, null, null)
        val code = reply(1).apply { text = "```kotlin\nval needle = 1\n```" }
        val parent = previewToolCall("parent", "Task").apply {
            children = listOf(reply(99).apply { text = "found needle" })
        }
        val event = AgentEvent.TitleChanged(JsonObject(mapOf(
            "type" to JsonPrimitive("title-changed"), "title" to JsonPrimitive("needle"),
        )))
        mount(
            listOf(
                mine, code, reply(2, true), reply(3).apply { text = "needle_1" }, parent,
                AgentEventBlock("event", 0, null, event = event, meta = null),
            ) + (4..60).map { reply(it) },
        )
        compose.onNodeWithTag("chat-search-query").performImeAction()
        waitForText("全部 6")
        waitForText("我的消息 1")
        waitForText("助手 3")
        waitForText("事件 1")
        compose.onNodeWithText("区分大小写").performScrollTo().performClick()
        waitForText("全部 5")
        compose.onNodeWithText("整词").performScrollTo().performClick()
        waitForText("助手 1")
        val tools = compose.onNodeWithTag("chat-search-scope-TOOL")
        tools.performScrollTo().performClick()
        waitForText("1 条匹配 · 点选回到原消息")
        compose.onNodeWithTag("chat-search-hit-parent").performScrollTo().performClick()
        assertAt("parent")
        compose.onNodeWithTag("chat-search-summary").performClick()
        tools.assertIsSelected()
        compose.onNodeWithTag("chat-search-scope-ALL").assertIsDisplayed().performClick()
        waitForText("4 条匹配 · 点选回到原消息")
        waitForText("当前 · 工具步骤 · 回复")
        val user = compose.onNodeWithTag("chat-search-scope-USER")
        user.performScrollTo().performClick()
        waitForTag("chat-search-hit-me")
        user.assertIsSelected().performClick()
        compose.onNodeWithTag("chat-search-scope-ALL").assertIsSelected()
        compose.onNodeWithTag("chat-search-scope-EVENT").performScrollTo().performClick()
        waitForTag("chat-search-hit-event")
        compose.onNodeWithText("清空").performClick()
        compose.onNodeWithTag("chat-search-scope-ALL").assertIsSelected()
        compose.onNodeWithTag("chat-search-hit-event").assertDoesNotExist()
    }

    @Test fun largeSubagentOutputOnlyJumpsToTheParentAndNeverOpensAnInspector() {
        val opened = mutableListOf<String>()
        val actions = object : ChatInspectionActions {
            override fun openTool(id: String) { opened.add(id) }
            override fun openGroup(id: String) { opened.add(id) }
            override fun openMessage(id: String) { opened.add(id) }
        }
        val step = previewToolCall("nested", "Read").apply {
            tool = tool.copy(result = JsonPrimitive("x".repeat(60_000) + " needle " + "y".repeat(60_000)))
        }
        val parent = previewToolCall("agent", "Agent").apply { children = listOf(step) }
        mount(listOf(reply(1), parent) + (2..60).map { reply(it) }, actions)
        compose.onNodeWithTag("chat-search-query").performImeAction()
        waitForText("工具 1")
        waitForTag("chat-search-hit-agent")
        compose.onNodeWithTag("chat-search-hit-nested").assertDoesNotExist()
        compose.onNodeWithTag("chat-search-hit-agent")
            .assertTextContains("工具步骤 · 工具 · Read · 输出")
            .performClick()
        assertAt("agent")
        compose.onNodeWithTag("chat-row-nested").assertDoesNotExist()
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
    }

    @Test fun anOversizedToolShowsPartialCountsAndDoesNotMaskOtherSources() {
        val tool = previewToolCall("many", "Task").apply {
            children = List(TRANSCRIPT_TOOL_STEP_LIMIT + 1) { reply(it, it == TRANSCRIPT_TOOL_STEP_LIMIT) }
        }
        mount(listOf(reply(55_000, true), tool))
        compose.onNodeWithTag("chat-search-query").performImeAction()
        waitForText("全部 1+")
        waitForText("工具 0+")
        compose.onNodeWithTag("chat-search-scope-TOOL").performScrollTo().performClick()
        waitForText("部分工具内容未查完，其余内容没有匹配项")
        compose.onNodeWithTag("chat-search-scope-REPLY").performScrollTo().performClick()
        waitForText("1 条匹配 · 点选回到原消息")
        waitForTag("chat-search-hit-m55000")
    }

    @Test fun matchOptionsKeepTheExactHighlightAndCursorWhenRowsChange() {
        val original = (1..60).map { index ->
            reply(index).apply {
                text = when (index) {
                    10 -> "Needle"
                    20 -> "needle_1"
                    30 -> "中文needle"
                    40 -> "needlePart, then needle!"
                    else -> text
                }
            }
        }
        mount(original)
        compose.onNodeWithTag("chat-search-query").performImeAction()
        waitForText("4 条匹配 · 点选回到原消息")
        compose.onNodeWithText("区分大小写").assertIsNotSelected().performScrollTo().performClick()
        waitForText("3 条匹配 · 点选回到原消息")
        compose.onNodeWithText("整词").assertIsNotSelected().performScrollTo().performClick()
        waitForText("1 条匹配 · 点选回到原消息")
        val hit = compose.onNodeWithTag("chat-search-hit-m40").assertIsDisplayed()
        val excerpt = hit.fetchSemanticsNode().config[SemanticsProperties.Text].single { it.text.contains("then") }
        val start = excerpt.text.lastIndexOf("needle")
        assertTrue(excerpt.spanStyles.any { it.start == start && it.end == start + "needle".length })
        hit.performClick()
        assertAt("m40")
        compose.runOnIdle {
            publish(original.map { if (it.id == "m20") reply(20).apply { text = "needle" } else it })
        }
        waitForText("2/2 · 回复")
        compose.onNodeWithContentDescription("下一条匹配").performClick()
        assertAt("m20")
        compose.onNodeWithTag("chat-search-summary").performClick()
        compose.onNodeWithText("区分大小写").assertIsSelected()
        compose.onNodeWithText("整词").assertIsSelected()
    }

    @Test fun tooLongAndClearedQueriesHaveNoStaleMatches() {
        val maximum = "a".repeat(TRANSCRIPT_QUERY_LIMIT)
        mount(listOf(reply(1, true), reply(2).apply { text = maximum }))
        waitForTag("chat-search-hit-m1")
        val field = compose.onNodeWithTag("chat-search-query")
        field.performTextReplacement(maximum + "a")
        waitForText("关键词最多 $TRANSCRIPT_QUERY_LIMIT 个字符，请缩短后查找")
        compose.onNodeWithTag("chat-search-hit-m1").assertDoesNotExist()
        compose.onNodeWithTag("chat-search-hit-m2").assertDoesNotExist()
        field.performTextReplacement(maximum)
        waitForTag("chat-search-hit-m2")
        compose.onNodeWithText("清空").performClick()
        waitForText("输入关键词，可查找消息和工具输入输出")
        compose.onNodeWithTag("chat-search-hit-m2").assertDoesNotExist()
    }
}

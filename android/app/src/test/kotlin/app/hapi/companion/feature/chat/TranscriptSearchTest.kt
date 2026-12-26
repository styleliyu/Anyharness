package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.ChatAttachment
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolGroupingOptions
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.buildVisibleChatBlocks
import kotlin.coroutines.cancellation.CancellationException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

class TranscriptSearchTest {
    private fun reply(id: String, text: String = "answer") =
        AgentTextBlock(id, null, 0, null, text = text, meta = null)

    private fun read(id: String, output: String) = previewToolCall(
        id, "Read", input = mapOf("file_path" to "docs/$id.md"),
    ).also {
        it.tool = it.tool.copy(result = JsonObject(mapOf("content" to JsonArray(listOf(JsonPrimitive(output))))))
    }

    @Test fun scopesUseOneHitPerVisibleBlockAndKeepOriginalCase() {
        val rows = listOf(
            UserTextBlock("u", null, 0, null, "问 Needle needle", null, null, null, null),
            reply("a", "答：NeEdle!"),
            read("t", "nEEdle"),
        )
        val results = searchTranscript(rows, " needle ")
        fun matches(scope: TranscriptScope) = results[scope].hits
        assertEquals(listOf("u", "a", "t"), matches(TranscriptScope.ALL).map { it.id })
        assertEquals("Needle", matches(TranscriptScope.USER).single().match)
        assertEquals(TranscriptHit("a", "回复", "答：", "NeEdle", "!"), matches(TranscriptScope.REPLY).single())
        assertEquals("工具 · Read · 输出", matches(TranscriptScope.TOOL).single().label)
        assertTrue(searchTranscript(rows, "   ").all.hits.isEmpty())
        assertTrue(searchTranscript(rows, "x".repeat(TRANSCRIPT_QUERY_LIMIT + 1)).all.hits.isEmpty())
    }

    @Test fun scopesIncludeTerminalsFoldedReasoningEventsFencedCodeAndAttachmentNames() {
        fun terminal(source: String) = CliOutputBlock(
            "cli-$source", null, 0, null, text = "echo Token", source = source, meta = null,
        )
        val event = AgentEvent.TitleChanged(JsonObject(mapOf(
            "type" to JsonPrimitive("title-changed"), "title" to JsonPrimitive("Token"),
        )))
        val rows = listOf(
            terminal("user"),
            UserTextBlock(
                "file", null, 0, null, "附件",
                listOf(ChatAttachment("f", "Token.kt", "text/plain", 6.0, "/private-path/Token.kt")),
                null, null, null,
            ),
            terminal("assistant"),
            reply("code", "```kotlin\nval Token = 10\n```"),
            AgentReasoningBlock("reason", null, 0, null, text = "Token", meta = null),
            AgentEventBlock("event", 0, null, event = event, meta = null),
            read("read", "Token Token"),
            reply("partial", "token Token_1"),
        )
        val matches = searchTranscript(rows, "Token", options = TranscriptSearchOptions(true, true))
        fun ids(scope: TranscriptScope) = matches[scope].hits.map { it.id }
        assertEquals(listOf("cli-user", "file"), ids(TranscriptScope.USER))
        assertEquals(listOf("cli-assistant", "code", "reason"), ids(TranscriptScope.REPLY))
        assertEquals(listOf("event"), ids(TranscriptScope.EVENT))
        assertEquals(listOf("read"), ids(TranscriptScope.TOOL))
        assertEquals(7, matches.all.total)
        assertEquals(matches.all.total, TranscriptScope.entries.filterNot { it == TranscriptScope.ALL }.sumOf { matches[it].total })
        assertEquals(0, searchTranscript(rows, "private-path").all.total)
    }

    @Test fun nestedStepsCountOnlyOnceUnderTheVisibleToolAndRefreshWithItsInspector() {
        fun parent(text: String) = read("parent", "done").apply {
            children = listOf(read("step", "ok").apply {
                children = listOf(reply("internal", text), read("nested", text))
            })
        }
        val original = parent("```kt\nval needle = 42\n```")
        val inspection = ChatInspectionState().also { it.update(listOf(original)) }
        val rows = TranscriptProjection().project(listOf(original))
        fun matches() = searchTranscript(rows, "needle", inspection, TranscriptSearchOptions(true, true))
        val pages = matches()
        assertEquals(1, pages.all.total)
        assertEquals(0, pages[TranscriptScope.REPLY].total)
        val hit = pages[TranscriptScope.TOOL].hits.single()
        assertEquals("parent", hit.id)
        assertEquals("工具步骤 · 回复", hit.label)
        assertEquals("needle", hit.match)
        inspection.update(listOf(parent("needle_value")))
        assertEquals(0, matches().all.total)
    }

    @Test fun largeSubagentOutputsReturnOnlyAnExcerptAnchoredToTheTopLevelTool() {
        val payload = "x".repeat(60_000) + " Token " + "y".repeat(60_000)
        val parent = previewToolCall("agent", "Agent").apply {
            children = listOf(read("nested", payload))
        }
        val inspection = ChatInspectionState().also { it.update(listOf(parent)) }
        val visible = TranscriptProjection().project(listOf(reply("intro"), parent, reply("after")))
        val pages = searchTranscript(visible, "Token", inspection, TranscriptSearchOptions(true, true))
        val hit = pages[TranscriptScope.TOOL].hits.single()
        assertEquals(1, visible.indexOfFirst { it.stableId == hit.id })
        assertEquals("agent", hit.id)
        assertEquals("工具步骤 · 工具 · Read · 输出", hit.label)
        assertEquals("…" + "x".repeat(23) + " ", hit.before)
        assertEquals("Token", hit.match)
        assertEquals(" " + "y".repeat(63) + "…", hit.after)
        assertEquals(hit, pages.all.hits.single())
    }

    @Test fun caseAndWordSwitchesFindTheFirstQualifyingExcerptInTheSameMessage() {
        val row = reply("a", "Test_1 test2 TEST! test?")
        fun find(caseSensitive: Boolean, wholeWord: Boolean) =
            searchTranscript(listOf(row), "test", options = TranscriptSearchOptions(caseSensitive, wholeWord)).all.hits.single()
        assertEquals("Test", find(false, false).match)
        assertEquals("Test_1 ", find(true, false).before)
        assertEquals("TEST", find(false, true).match)
        assertEquals(TranscriptHit("a", "回复", "Test_1 test2 TEST! ", "test", "?"), find(true, true))
    }

    @Test fun wholeWordsRespectMixedIdentifiersCombiningMarksAndSupplementaryLetters() {
        val whole = TranscriptSearchOptions(wholeWord = true)
        fun matches(query: String, text: String) =
            searchTranscript(listOf(reply("row", text)), query, options = whole).all.hits
        for (part in listOf("字", "A", "９", "_", "𠀀", "𐐀", "Ⅳ", "‿", "\u0301", "\u20DD", "\u200C", "\u200D")) {
            assertTrue(matches("运行", "运行$part").isEmpty(), "Trailing $part")
            assertTrue(matches("run", "${part}run").isEmpty(), "Leading $part")
        }
        assertEquals("运行", matches("运行", "（运行）").single().match)
        assertEquals("RUN", matches("run", "🌸RUN!").single().match)
        assertEquals("e\u0301", matches("e\u0301", " e\u0301 ").single().match)
        assertEquals("git status", matches("git status", "git status --short").single().match)
        assertEquals("xa-", matches("a-a", "xa-a-a").single().before)
        assertEquals("run", matches("run", "\u200Brun\u200B").single().match)
    }

    @Test fun supplementaryCasePairsKeepTheirOriginalOffsetsAndDoNotMatchHalfAnEmoji() {
        val rows = listOf(reply("row", "😀𐐨_run 𐐀!"))
        val whole = TranscriptSearchOptions(wholeWord = true)
        val hit = searchTranscript(rows, "𐐨", options = whole).all.hits.single()
        assertEquals(TranscriptHit("row", "回复", "😀𐐨_run ", "𐐀", "!"), hit)
        assertTrue(searchTranscript(rows, "𐐨", options = whole.copy(caseSensitive = true)).all.hits.isEmpty())
        assertTrue(searchTranscript(rows, "\uD83D").all.hits.isEmpty())
        assertTrue(searchTranscript(rows, "\uDE00").all.hits.isEmpty())
        assertEquals("𐐨_run 𐐀", searchTranscript(rows, "𐐀_run 𐐨").all.hits.single().match)
    }

    @Test fun queryLimitsCountUnicodeCodePointsAndNeverSplitTheOverflowCharacter() {
        val full = "𠀀".repeat(TRANSCRIPT_QUERY_LIMIT)
        assertFalse(isTranscriptQueryTooLong(full))
        assertEquals(full, boundedTranscriptQuery(full))
        assertEquals(full, searchTranscript(listOf(reply("cjk", full)), full).all.hits.single().match)
        val overflow = boundedTranscriptQuery(full + "🌿" + "tail".repeat(20_000))
        assertEquals(full + "🌿", overflow)
        assertTrue(isTranscriptQueryTooLong(overflow))
        assertEquals(0, searchTranscript(listOf(reply("cjk", overflow)), overflow).all.total)
    }

    @Test fun combinedOptionsFilterBothToolPayloadsAndTextBeforeCycling() {
        val rows = listOf(
            UserTextBlock("u", null, 0, null, "Alpha", null, null, null, null),
            reply("a", "AlphaBeta ALPHA"),
            read("Alpha", "alpha"),
            read("other", "aLpHa Alpha_2 (Alpha)"),
        )
        val options = TranscriptSearchOptions(caseSensitive = true, wholeWord = true)
        val pages = searchTranscript(rows, "Alpha", options = options)
        val matches = pages.all
        assertEquals(listOf("u", "Alpha", "other"), matches.hits.map { it.id })
        assertEquals("u", matches.adjacent("other", false)?.id)
        assertEquals("other", matches.adjacent("u", true)?.id)
        val tools = pages[TranscriptScope.TOOL]
        assertEquals(listOf("工具 · Read · 输入", "工具 · Read · 输出"), tools.hits.map { it.label })
        assertEquals("aLpHa Alpha_2 (", tools.hits.last().before)
        assertTrue(pages[TranscriptScope.REPLY].hits.isEmpty())
    }

    @Test fun veryLongSingleOutputsCanBeCancelledAndOverlongQueriesNeverMatchAPrefix() {
        val maximum = "a".repeat(TRANSCRIPT_QUERY_LIMIT)
        val rows = listOf(reply("long", "a".repeat(200_000)))
        assertEquals(maximum, searchTranscript(rows, maximum).all.hits.single().match)
        assertTrue(searchTranscript(rows, maximum + "a").all.hits.isEmpty())
        assertTrue(searchTranscript(rows, maximum + " ").all.hits.isEmpty())
        var checks = 0
        assertFailsWith<CancellationException> {
            searchTranscript(rows, maximum, options = TranscriptSearchOptions(wholeWord = true)) {
                if (++checks == 5) throw CancellationException()
            }
        }
    }

    @Test fun longRepeatedPrefixesCanRejectEveryPartialWordOrCancelMidLine() {
        val whole = TranscriptSearchOptions(wholeWord = true)
        val partial = "needle_1 ".repeat(8_000)
        val line = partial + "needle."
        val found = searchTranscript(listOf(reply("tail", line)), "needle", options = whole).all.hits.single()
        assertEquals("…" + partial.takeLast(24), found.before)
        assertEquals(".", found.after)
        for (text in listOf(partial, "z".repeat(75_000))) {
            val rows = listOf(reply("long", text))
            assertEquals(0, searchTranscript(rows, "needle", options = whole).all.total)
            var checks = 0
            assertFailsWith<CancellationException> {
                searchTranscript(rows, "needle", options = whole) {
                    if (++checks == 8) throw CancellationException()
                }
            }
        }
    }

    @Test fun aToolStepBudgetIsSharedWithinOneRowButNotAcrossRowsOrOtherSources() {
        val common = reply("skip", "nothing")
        val many = List(TRANSCRIPT_TOOL_STEP_LIMIT - 1) { common }
        val atLimit = read("visible", "").apply { children = many + reply("last", "needle") }
        val overLimit = read("limited", "").apply {
            children = listOf(read("nested", "").apply { children = many + reply("excess", "needle") })
        }
        val complete = searchTranscript(listOf(atLimit), "needle")
        assertFalse(complete.all.incomplete)
        assertEquals("visible", complete.all.hits.single().id)
        val partial = searchTranscript(listOf(reply("plain", "needle"), atLimit, overLimit), "needle")
        assertTrue(partial.all.incomplete)
        assertEquals(listOf("plain", "visible"), partial.all.hits.map { it.id })
        assertTrue(partial[TranscriptScope.TOOL].incomplete)
        assertFalse(partial[TranscriptScope.REPLY].incomplete)
        assertEquals(1, partial[TranscriptScope.REPLY].total)
        assertFalse(partial[TranscriptScope.USER].incomplete)
        var checks = 0
        assertFailsWith<CancellationException> {
            searchTranscript(listOf(overLimit), "missing") {
                if (++checks == 100) throw CancellationException()
            }
        }
    }

    @Test fun deeplyNestedToolBranchesAreBoundedWithoutHidingTheNextMatchingSibling() {
        var branch = read("leaf", "needle")
        repeat(50) { level ->
            val child = branch
            branch = read("level-$level", "").apply { children = listOf(child) }
        }
        val pages = searchTranscript(listOf(branch), "needle")
        assertTrue(pages.all.incomplete)
        assertTrue(pages.all.hits.isEmpty())
        branch.children = branch.children + reply("sibling", "needle")
        val found = searchTranscript(listOf(branch), "needle")
        assertFalse(found.all.incomplete)
        assertEquals(branch.id, found.all.hits.single().id)
    }

    @Test fun projectedRowsUseLiveToolsWithoutRetainedInspectorResultsOrExportingOutputs() {
        val inspection = ChatInspectionState()
        val call = read("t", "before")
        val rows = TranscriptProjection().project(listOf(call))
        inspection.update(listOf(call))
        inspection.retainTool(call.id)
        fun matches(query: String) = searchTranscript(rows, query, inspection)[TranscriptScope.TOOL].hits
        assertEquals("t", matches("before").single().id)
        assertEquals("t", matches("docs/t.md").single().id)
        inspection.update(listOf(read("t", "new output")))
        assertTrue(matches("before").isEmpty())
        assertEquals("t", matches("new output").single().id)
        inspection.update(emptyList())
        assertTrue(matches("new output").isEmpty())
        assertFalse(TranscriptExporter.exportToMarkdown("Chat", null, listOf(call)).contains("before"))
    }

    @Test fun groupsAnchorHitsToTheirVisibleParentEvenWhenSeveralMembersMatch() {
        val calls = (1..12).map { read("read-$it", "line 1\r\nmatched output $it") }
        val group = buildVisibleChatBlocks(calls, ToolGroupingOptions(hasMoreMessages = false))
            .filterIsInstance<ToolGroupBlock>().single()
        val inspection = ChatInspectionState().also { it.update(listOf(group)) }
        val rows = TranscriptProjection().project(listOf(group))
        val hit = searchTranscript(rows, "matched output", inspection)[TranscriptScope.TOOL].hits.single()
        assertEquals(group.id, hit.id)
        assertEquals("工具组 · Read · 输出", hit.label)
        assertFalse(hit.before.contains('\n'))
        assertFalse(hit.before.contains('\r'))
        assertEquals("matched output", hit.match)
    }

    @Test fun cyclingUsesStableIdsAfterPrependOrRemoval() {
        val rows = listOf(reply("a"), reply("b"), reply("c"))
        val matches = searchTranscript(rows, "answer").all
        assertEquals("a", matches.adjacent(null, false)?.id)
        assertEquals("c", matches.adjacent("a", true)?.id)
        assertEquals("a", matches.adjacent("c", false)?.id)
        val prepended = searchTranscript(listOf(reply("older")) + rows, "answer").all
        assertEquals("older", prepended.adjacent("a", true)?.id)
        assertEquals("b", prepended.adjacent("a", false)?.id)
        val removed = searchTranscript(rows.drop(1), "answer").all
        assertEquals("b", removed.adjacent("a", false)?.id)
        assertNull(searchTranscript(emptyList(), "answer").all.adjacent(null, true))
    }

    @Test fun capKeepsRecentRowsInOrderAndAppliesAfterScope() {
        val rows = (1..TRANSCRIPT_RESULT_LIMIT).map { reply("row-$it") }
        assertFalse(searchTranscript(rows, "answer").all.truncated)
        val pages = searchTranscript(listOf(read("tool", "answer"), reply("discarded")) + rows, "answer")
        assertTrue(pages.all.truncated)
        assertEquals(rows.size + 2, pages.all.total)
        assertEquals(rows.size + 1, pages[TranscriptScope.REPLY].total)
        assertEquals(rows.map { it.id }, pages.all.hits.map { it.id })
        assertEquals(rows.map { it.id }, pages[TranscriptScope.REPLY].hits.map { it.id })
        val tools = pages[TranscriptScope.TOOL]
        assertEquals(1, tools.total)
        assertFalse(tools.truncated)
        assertEquals("tool", tools.hits.single().id)
    }

    @Test fun snippetBoundariesPreserveSupplementaryCharactersAroundLongText() {
        val text = "a".repeat(100_000) + "🌸" + "甲".repeat(23) + "定位" + "乙".repeat(63) + "🌿" + "z".repeat(100_000)
        val hit = searchTranscript(listOf(reply("row", text)), "定位").all.hits.single()
        assertEquals("…🌸" + "甲".repeat(23), hit.before)
        assertEquals("定位", hit.match)
        assertEquals("乙".repeat(63) + "🌿…", hit.after)
    }

    @Test fun cancelledSearchStopsWithoutReturningAPartialPage() {
        var checks = 0
        assertFailsWith<CancellationException> {
            searchTranscript((1..100).map { reply("row-$it") }, "answer") {
                if (++checks == 6) throw CancellationException()
            }
        }
    }
}

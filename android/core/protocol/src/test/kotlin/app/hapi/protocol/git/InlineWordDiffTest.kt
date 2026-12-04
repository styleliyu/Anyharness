package app.hapi.protocol.git

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class InlineWordDiffTest {
    @Test
    fun `highlights changed word inside a modified line`() {
        val oldLine = "val timeout = 30_000L"
        val newLine = "val timeout = 120_000L"
        val paired = InlineWordDiff.diffLines(oldLine, newLine)
        assertNotNull(paired)
        val removedEmph = paired.removeSpans.filter { it.emphasized }.map { oldLine.substring(it.start, it.end) }
        val addedEmph = paired.addSpans.filter { it.emphasized }.map { newLine.substring(it.start, it.end) }
        assertEquals(listOf("30_000L"), removedEmph)
        assertEquals(listOf("120_000L"), addedEmph)
    }

    @Test
    fun `degrades safely to line-level when line exceeds 500 chars`() {
        val longOld = "a".repeat(505)
        val longNew = "a".repeat(504) + "b"
        assertNull(InlineWordDiff.diffLines(longOld, longNew))
    }

    @Test
    fun `computes hunk gaps and expands 20-line slices accurately`() {
        val file = UnifiedDiffParser.parse(
            """
            diff --git a/demo.kt b/demo.kt
            --- a/demo.kt
            +++ b/demo.kt
            @@ -5,2 +5,2 @@
            -old5
            +new5
             ctx6
            @@ -60,2 +60,2 @@
            -old60
            +new60
             ctx61
            """.trimIndent(),
        ).single()

        val gaps = DiffGapExpander.computeGaps(file)
        assertEquals(2, gaps.size)
        assertEquals(0, gaps[0].beforeHunkIndex)
        assertEquals(4, gaps[0].lineCount)
        assertEquals(1, gaps[1].beforeHunkIndex)
        assertEquals(53, gaps[1].lineCount)

        val fullLines = (1..70).map { "line-$it" }
        val (expanded, remaining) = DiffGapExpander.expandGap(fullLines, gaps[1], chunkSize = 20)
        assertEquals(20, expanded.size)
        assertEquals(7, expanded.first().newLineNumber)
        assertEquals("line-7", expanded.first().text)
        assertNotNull(remaining)
        assertEquals(33, remaining.lineCount)
    }

    @Test
    fun `builds synthetic DiffFile from Edit old and new text`() {
        val diff = SyntheticDiffBuilder.buildFromEdit(
            path = "src/App.kt",
            oldText = "line1\nval x = 1\nline3",
            newText = "line1\nval x = 2\nline3",
        )
        assertEquals("src/App.kt", diff.displayPath)
        assertEquals(1, diff.additions)
        assertEquals(1, diff.deletions)
        val highlights = InlineWordDiff.computeHunkHighlights(diff.hunks.single().lines)
        assertTrue(highlights.isNotEmpty())
    }
}

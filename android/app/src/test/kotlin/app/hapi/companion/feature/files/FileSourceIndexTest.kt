package app.hapi.companion.feature.files

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class FileSourceIndexTest {
    @Test
    fun mixedLineEndingsAndTrailingBlankUseOneBasedEditorLines() = runTest {
        val document = FileSourceIndex.build("abc\r\n\n中\rD\n")
        assertEquals(5, document.lineCount)
        assertEquals(listOf("abc", "", "中", "D", ""), (1..5).map { document.rowForLine(it)?.text })
        assertEquals(2, document.rowForOffset(6).index)
        assertNull(document.rowForLine(0))
        assertNull(document.rowForLine(6))
        assertEquals("", FileSourceIndex.build("").rowForLine(1)?.text)
    }

    @Test
    fun hugeLineSpansCheckpointsAndSurrogatesStayTogether() = runTest {
        val long = "a".repeat(95) + "🎯" + "字".repeat(50_000)
        val document = FileSourceIndex.build("one\n$long\r\nthree")
        val parts = (1 until document.rowCount - 1).map(document::row)
        assertEquals(long, parts.joinToString("") { it.text })
        assertTrue(parts.all { it.line == 2 && it.text.length <= 96 })
        assertTrue(parts.none { it.text.first().isLowSurrogate() || it.text.last().isHighSurrogate() })
        assertFalse(parts.first().continuation)
        assertTrue(parts.last().continuation)
        assertEquals(parts.first(), document.rowForLine(2))
        assertEquals(parts.last(), document.rowForOffset(4 + long.lastIndex))
        assertEquals("three", document.rowForLine(3)?.text)
        assertEquals(3, document.lineCount)
    }

    @Test
    fun matchesAreLiteralCaseInsensitiveNonOverlappingAndMayCrossDisplayRows() = runTest {
        val source = "a".repeat(95) + "[X] [x]\nKkK\n重复重复"
        val document = FileSourceIndex.build(source)
        assertEquals(listOf(95, 99), document.find("[x]").offsets)
        assertEquals(0, document.rowForOffset(95).index)
        assertEquals(1, document.rowForOffset(99).index)
        assertEquals(1, document.find("kk").offsets.size)
        assertEquals(2, document.find("重复").offsets.size)
        assertTrue(document.find("不存在").offsets.isEmpty())
    }

    @Test
    fun exactLimitAndOverflowAreDistinguished() = runTest {
        val document = FileSourceIndex.build("ab".repeat(FILE_MATCH_LIMIT) + "a")
        val exact = document.find("AB")
        assertEquals(FILE_MATCH_LIMIT, exact.offsets.size)
        assertFalse(exact.hasMore)
        val capped = document.find("a")
        assertTrue(capped.hasMore)
        assertEquals(exact.offsets, capped.offsets)
    }

    @Test
    fun denseNewlinesAndRepetitiveNearMatchesStayAddressable() = runTest {
        val blankLines = 1_000_000
        val prefix = "a".repeat(FILE_QUERY_LIMIT - 1)
        val source = "\n".repeat(blankLines) + "a".repeat(500_000) + "b"
        val document = FileSourceIndex.build(source)
        assertEquals(blankLines + 1, document.lineCount)
        assertEquals(blankLines - 1, document.rowForLine(blankLines)?.index)
        val match = document.find(prefix + "B").offsets.single()
        assertEquals(source.length - FILE_QUERY_LIMIT, match)
        assertEquals(blankLines + 1, document.rowForOffset(match).line)
    }

    @Test
    fun mixedSourcesRoundTripAndAgreeWithLiteralSearch() = runTest {
        val random = Random(921)
        val text = buildString {
            repeat(500) {
                repeat(random.nextInt(0, 210)) { append("ABb1中"[random.nextInt(5)]) }
                append(listOf("\r", "\n", "\r\n").random(random))
            }
        }
        val document = FileSourceIndex.build(text)
        val expected = text.lines()
        assertEquals(expected.size, document.lineCount)
        val rows = (0 until document.rowCount).map(document::row)
        for ((number, parts) in rows.groupBy { it.line }) {
            assertEquals(expected[number - 1], parts.joinToString("") { it.text })
            assertEquals(parts.first(), document.rowForLine(number))
            for (row in parts) {
                if (row.text.isNotEmpty()) {
                    assertEquals(row, document.rowForOffset(row.start))
                    assertEquals(row, document.rowForOffset(row.start + row.text.lastIndex))
                }
            }
        }
        for (query in listOf("aBBab", "a1中", "BbBB", "BaaB1", "中")) {
            val matches = buildList {
                var offset = 0
                while (true) {
                    val hit = text.indexOf(query, offset, ignoreCase = true)
                    if (hit < 0) break
                    add(hit)
                    offset = hit + query.length
                }
            }
            val actual = document.find(query)
            assertEquals(matches.take(FILE_MATCH_LIMIT), actual.offsets)
            assertEquals(matches.size > FILE_MATCH_LIMIT, actual.hasMore)
        }
    }
}

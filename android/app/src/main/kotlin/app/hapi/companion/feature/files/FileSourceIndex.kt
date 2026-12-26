package app.hapi.companion.feature.files

import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.ensureActive

private const val ROW_LENGTH = 96
private const val STRIDE = 64
internal const val FILE_QUERY_LIMIT = 128
internal const val FILE_MATCH_LIMIT = 500

internal data class SourceRow(
    val index: Int,
    val line: Int,
    val start: Int,
    val text: String,
    val continuation: Boolean,
)

internal class FileMatches(val offsets: List<Int>, val hasMore: Boolean)

/**
 * Very long physical lines are divided into bounded display rows. Only every
 * 64th row needs a checkpoint, even for a file consisting entirely of newlines.
 */
internal class FileSourceIndex private constructor(
    private val text: String,
    private val offsets: IntArray,
    private val lines: IntArray,
    val rowCount: Int,
    val lineCount: Int,
) {
    fun row(index: Int): SourceRow {
        require(index in 0 until rowCount)
        val page = index / STRIDE
        return text.scan(page * STRIDE, lines[page], offsets[page]) { row, _, _, _ -> row == index }
    }

    fun rowForLine(line: Int): SourceRow? {
        if (line !in 1..lineCount) return null
        val page = checkpointBefore(lines, line)
        return text.scan(page * STRIDE, lines[page], offsets[page]) { _, number, _, _ -> number == line }
    }

    fun rowForOffset(offset: Int): SourceRow {
        require(offset in text.indices)
        val page = checkpointBefore(offsets, offset)
        return text.scan(page * STRIDE, lines[page], offsets[page]) { _, _, _, end -> offset < end }
    }

    // Multiple checkpoints can belong to a single long line. Start before its first one.
    private fun checkpointBefore(keys: IntArray, target: Int): Int {
        var low = 0
        var high = (rowCount - 1) / STRIDE + 1
        while (low < high) {
            val mid = (low + high) ushr 1
            if (keys[mid] < target) low = mid + 1 else high = mid
        }
        return (low - 1).coerceAtLeast(0)
    }

    /** Literal, case-insensitive, non-overlapping matches, including across display row breaks. */
    suspend fun find(query: String): FileMatches {
        require(query.length in 1..FILE_QUERY_LIMIT && '\n' !in query && '\r' !in query)
        // A prefix table bounds work for repetitive sources and near-matches.
        val prefix = IntArray(query.length)
        fun advance(matched: Int, next: Char): Int {
            var n = matched
            while (n > 0 && !next.equals(query[n], ignoreCase = true)) n = prefix[n - 1]
            return if (next.equals(query[n], ignoreCase = true)) n + 1 else 0
        }
        for (i in 1 until query.length) prefix[i] = advance(prefix[i - 1], query[i])
        val hits = mutableListOf<Int>()
        var matched = 0
        for (i in text.indices) {
            if (i % 8192 == 0) coroutineContext.ensureActive()
            matched = advance(matched, text[i])
            if (matched == query.length) {
                if (hits.size == FILE_MATCH_LIMIT) return FileMatches(hits, hasMore = true)
                hits += i + 1 - matched
                matched = 0
            }
        }
        return FileMatches(hits, hasMore = false)
    }

    companion object {
        suspend fun build(text: String): FileSourceIndex {
            val offsets = IntArray(text.length / STRIDE + 1)
            val lines = IntArray(offsets.size)
            val last = text.scan(0, 1, 0) { row, line, start, _ ->
                if (row % STRIDE == 0) {
                    coroutineContext.ensureActive()
                    offsets[row / STRIDE] = start
                    lines[row / STRIDE] = line
                }
                false
            }
            return FileSourceIndex(text, offsets, lines, last.index + 1, last.line)
        }
    }
}

private inline fun String.scan(
    firstRow: Int,
    firstLine: Int,
    firstOffset: Int,
    stop: (row: Int, line: Int, start: Int, end: Int) -> Boolean,
): SourceRow {
    var row = firstRow
    var line = firstLine
    var start = firstOffset
    while (true) {
        var end = start
        val limit = minOf(start + ROW_LENGTH, length)
        while (end < limit && this[end] != '\n' && this[end] != '\r') end++
        if (end < length && this[end].isLowSurrogate() && this[end - 1].isHighSurrogate()) end--
        if (stop(row, line, start, end) || end == length) {
            return SourceRow(
                row, line, start, substring(start, end),
                continuation = start > 0 && this[start - 1] != '\r' && this[start - 1] != '\n',
            )
        }
        row++
        start = end
        if (this[end] == '\r' || this[end] == '\n') {
            line++
            start += if (this[end] == '\r' && getOrNull(end + 1) == '\n') 2 else 1
        }
    }
}

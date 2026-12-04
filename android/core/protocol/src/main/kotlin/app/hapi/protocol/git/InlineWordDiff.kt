package app.hapi.protocol.git

/** Character range `[start, end)` within a single diff line. */
data class DiffHighlightSpan(
    val start: Int,
    val end: Int,
    val emphasized: Boolean,
)

/** Paired intra-line highlight spans for a removed/added line pair. */
data class PairedLineHighlights(
    val removeSpans: List<DiffHighlightSpan>,
    val addSpans: List<DiffHighlightSpan>,
)

/**
 * Pure Kotlin Intra-line Word Diff engine (`v0.8.0` Stage 1).
 *
 * Uses lightweight word/punctuation/whitespace tokenization + LCS DP on
 * adjacent REMOVE/ADD line pairs. Lines exceeding [MAX_LINE_LENGTH] or
 * [MAX_TOKENS] degrade automatically to line-level rendering to guarantee
 * bounded memory & ≥55fps scrolling (`NFR-2.3` / `RL-6`).
 */
object InlineWordDiff {
    const val MAX_LINE_LENGTH = 500
    const val MAX_TOKENS = 180

    private val TOKEN_REGEX = Regex("""[\p{L}\p{N}_]+|\s+|[^\s\p{L}\p{N}_]""")

    private data class Token(val text: String, val start: Int, val end: Int)

    private fun tokenize(line: String): List<Token> {
        if (line.isEmpty()) return emptyList()
        val result = ArrayList<Token>()
        for (match in TOKEN_REGEX.findAll(line)) {
            result += Token(match.value, match.range.first, match.range.last + 1)
        }
        return result
    }

    /**
     * Computes word-level highlights between [oldLine] and [newLine].
     * Returns `null` when degraded (empty, identical, or exceeding line/token bounds).
     */
    fun diffLines(oldLine: String, newLine: String): PairedLineHighlights? {
        if (oldLine == newLine) return null
        if (oldLine.isEmpty() || newLine.isEmpty()) return null
        if (oldLine.length > MAX_LINE_LENGTH || newLine.length > MAX_LINE_LENGTH) return null

        val a = tokenize(oldLine)
        val b = tokenize(newLine)
        if (a.size > MAX_TOKENS || b.size > MAX_TOKENS) return null

        val n = a.size
        val m = b.size
        // Flat (n+1)*(m+1) LCS length table (max ~181*181 ints ≈ 130 KB).
        val stride = m + 1
        val dp = IntArray((n + 1) * stride)
        for (i in n - 1 downTo 0) {
            val rowOff = i * stride
            val nextRowOff = (i + 1) * stride
            val tokA = a[i].text
            for (j in m - 1 downTo 0) {
                dp[rowOff + j] = if (tokA == b[j].text) {
                    dp[nextRowOff + j + 1] + 1
                } else {
                    maxOf(dp[nextRowOff + j], dp[rowOff + j + 1])
                }
            }
        }

        // If nothing is shared at all, whole-line highlight is cleaner than emphasizing every token.
        val commonCount = dp[0]
        if (commonCount == 0) return null

        val aMatched = BooleanArray(n)
        val bMatched = BooleanArray(m)
        var i = 0
        var j = 0
        while (i < n && j < m) {
            if (a[i].text == b[j].text) {
                aMatched[i] = true
                bMatched[j] = true
                i++
                j++
            } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
                i++
            } else {
                j++
            }
        }

        return PairedLineHighlights(
            removeSpans = mergeSpans(a, aMatched),
            addSpans = mergeSpans(b, bMatched),
        )
    }

    private fun mergeSpans(tokens: List<Token>, matched: BooleanArray): List<DiffHighlightSpan> {
        if (tokens.isEmpty()) return emptyList()
        val spans = ArrayList<DiffHighlightSpan>()
        var curStart = tokens[0].start
        var curEnd = tokens[0].end
        var curEmph = !matched[0]
        for (k in 1 until tokens.size) {
            val emph = !matched[k]
            if (emph == curEmph) {
                curEnd = tokens[k].end
            } else {
                spans += DiffHighlightSpan(curStart, curEnd, curEmph)
                curStart = tokens[k].start
                curEnd = tokens[k].end
                curEmph = emph
            }
        }
        spans += DiffHighlightSpan(curStart, curEnd, curEmph)
        return spans
    }

    /**
     * Pairs contiguous REMOVE blocks with immediately following ADD blocks inside a hunk,
     * returning a map from line index within [lines] to its intra-line highlight spans.
     */
    fun computeHunkHighlights(lines: List<DiffLine>): Map<Int, List<DiffHighlightSpan>> {
        val result = HashMap<Int, List<DiffHighlightSpan>>()
        var idx = 0
        val size = lines.size
        while (idx < size) {
            if (lines[idx].kind != DiffLineKind.REMOVE) {
                idx++
                continue
            }
            val removeStart = idx
            while (idx < size && lines[idx].kind == DiffLineKind.REMOVE) idx++
            val removeEnd = idx
            val addStart = idx
            while (idx < size && lines[idx].kind == DiffLineKind.ADD) idx++
            val addEnd = idx

            val pairCount = minOf(removeEnd - removeStart, addEnd - addStart)
            for (p in 0 until pairCount) {
                val rIdx = removeStart + p
                val aIdx = addStart + p
                val paired = diffLines(lines[rIdx].text, lines[aIdx].text) ?: continue
                result[rIdx] = paired.removeSpans
                result[aIdx] = paired.addSpans
            }
        }
        return result
    }
}

/** Represents a collapsed gap of unmodified lines between or before hunks. */
data class DiffHunkGap(
    /** Index of the hunk this gap precedes (`0` = leading gap before hunk 0; `hunks.size` = trailing). */
    val beforeHunkIndex: Int,
    val startOldLine: Int,
    val endOldLine: Int,
    val startNewLine: Int,
    val endNewLine: Int,
) {
    val lineCount: Int get() = maxOf(0, endNewLine - startNewLine + 1)
}

/** Computes `N unmodified lines` gaps and slices real context lines when expanded. */
object DiffGapExpander {
    const val DEFAULT_EXPAND_CHUNK = 20

    fun computeGaps(file: DiffFile, totalNewFileLines: Int? = null): List<DiffHunkGap> {
        if (file.hunks.isEmpty() || file.isBinary) return emptyList()
        val gaps = mutableListOf<DiffHunkGap>()
        val first = file.hunks.first()
        if (first.newStart > 1 && first.oldStart > 1) {
            val count = minOf(first.oldStart - 1, first.newStart - 1)
            if (count > 0) {
                gaps += DiffHunkGap(
                    beforeHunkIndex = 0,
                    startOldLine = first.oldStart - count,
                    endOldLine = first.oldStart - 1,
                    startNewLine = first.newStart - count,
                    endNewLine = first.newStart - 1,
                )
            }
        }

        for (i in 1 until file.hunks.size) {
            val prev = file.hunks[i - 1]
            val next = file.hunks[i]
            val prevOldEnd = prev.oldStart + maxOf(0, prev.oldCount) - 1
            val prevNewEnd = prev.newStart + maxOf(0, prev.newCount) - 1
            val gapStartOld = prevOldEnd + 1
            val gapEndOld = next.oldStart - 1
            val gapStartNew = prevNewEnd + 1
            val gapEndNew = next.newStart - 1
            if (gapEndNew >= gapStartNew && gapEndOld >= gapStartOld) {
                gaps += DiffHunkGap(
                    beforeHunkIndex = i,
                    startOldLine = gapStartOld,
                    endOldLine = gapEndOld,
                    startNewLine = gapStartNew,
                    endNewLine = gapEndNew,
                )
            }
        }

        if (totalNewFileLines != null) {
            val last = file.hunks.last()
            val lastOldEnd = last.oldStart + maxOf(0, last.oldCount) - 1
            val lastNewEnd = last.newStart + maxOf(0, last.newCount) - 1
            if (totalNewFileLines > lastNewEnd) {
                val trailingCount = totalNewFileLines - lastNewEnd
                gaps += DiffHunkGap(
                    beforeHunkIndex = file.hunks.size,
                    startOldLine = lastOldEnd + 1,
                    endOldLine = lastOldEnd + trailingCount,
                    startNewLine = lastNewEnd + 1,
                    endNewLine = totalNewFileLines,
                )
            }
        }
        return gaps
    }

    /**
     * Expands up to [chunkSize] lines from [fileLines] (0-indexed new-file content) for [gap].
     * Returns the expanded [DiffLine]s and any remaining unexpanded gap (or `null` when fully expanded).
     */
    fun expandGap(
        fileLines: List<String>,
        gap: DiffHunkGap,
        chunkSize: Int = DEFAULT_EXPAND_CHUNK,
    ): Pair<List<DiffLine>, DiffHunkGap?> {
        if (gap.lineCount <= 0 || fileLines.isEmpty()) return emptyList<DiffLine>() to null
        val expandAll = gap.lineCount <= chunkSize * 2
        val count = if (expandAll) gap.lineCount else minOf(chunkSize, gap.lineCount)
        val expanded = ArrayList<DiffLine>(count)
        for (offset in 0 until count) {
            val newLineNo = gap.startNewLine + offset
            val oldLineNo = gap.startOldLine + offset
            val text = fileLines.getOrNull(newLineNo - 1) ?: break
            expanded += DiffLine(
                kind = DiffLineKind.CONTEXT,
                oldLineNumber = oldLineNo,
                newLineNumber = newLineNo,
                text = text,
            )
        }
        val remaining = if (expandAll || expanded.size >= gap.lineCount) {
            null
        } else {
            DiffHunkGap(
                beforeHunkIndex = gap.beforeHunkIndex,
                startOldLine = gap.startOldLine + expanded.size,
                endOldLine = gap.endOldLine,
                startNewLine = gap.startNewLine + expanded.size,
                endNewLine = gap.endNewLine,
            )
        }
        return expanded to remaining
    }
}

/**
 * Builds synthetic [DiffFile] instances from `(oldString, newString)` edit payloads
 * so `Edit` and `MultiEdit` chat tool cards reuse the unified red/green + word-level [DiffView].
 */
object SyntheticDiffBuilder {
    private const val MAX_LCS_LINES = 250

    fun buildFromEdit(path: String, oldText: String, newText: String): DiffFile =
        buildFromMultiEdit(path, listOf(oldText to newText))

    fun buildFromMultiEdit(path: String, edits: List<Pair<String, String>>): DiffFile {
        val hunks = edits.mapIndexedNotNull { index, (oldText, newText) ->
            buildHunk(oldText, newText, editIndex = index)
        }
        return DiffFile(
            oldPath = path,
            newPath = path,
            changeKind = DiffChangeKind.MODIFY,
            isBinary = false,
            oldMode = null,
            newMode = null,
            similarity = null,
            hunks = hunks,
        )
    }

    private fun buildHunk(oldText: String, newText: String, editIndex: Int): DiffHunk? {
        if (oldText.isEmpty() && newText.isEmpty()) return null
        val oldLines = if (oldText.isEmpty()) emptyList() else oldText.replace("\r\n", "\n").split('\n')
        val newLines = if (newText.isEmpty()) emptyList() else newText.replace("\r\n", "\n").split('\n')

        val diffLines = if (oldLines.size <= MAX_LCS_LINES && newLines.size <= MAX_LCS_LINES) {
            lcsDiffLines(oldLines, newLines)
        } else {
            fallbackDiffLines(oldLines, newLines)
        }

        val header = if (editIndex == 0) {
            "@@ -1,${oldLines.size} +1,${newLines.size} @@"
        } else {
            "@@ -1,${oldLines.size} +1,${newLines.size} @@ Edit #${editIndex + 1}"
        }
        return DiffHunk(
            header = header,
            oldStart = 1,
            oldCount = oldLines.size,
            newStart = 1,
            newCount = newLines.size,
            sectionHeading = if (editIndex > 0) "Edit #${editIndex + 1}" else null,
            lines = diffLines,
        )
    }

    private fun lcsDiffLines(oldLines: List<String>, newLines: List<String>): List<DiffLine> {
        val n = oldLines.size
        val m = newLines.size
        val stride = m + 1
        val dp = IntArray((n + 1) * stride)
        for (i in n - 1 downTo 0) {
            val rowOff = i * stride
            val nextRowOff = (i + 1) * stride
            val lineA = oldLines[i]
            for (j in m - 1 downTo 0) {
                dp[rowOff + j] = if (lineA == newLines[j]) {
                    dp[nextRowOff + j + 1] + 1
                } else {
                    maxOf(dp[nextRowOff + j], dp[rowOff + j + 1])
                }
            }
        }
        val out = ArrayList<DiffLine>(n + m)
        var i = 0
        var j = 0
        while (i < n && j < m) {
            if (oldLines[i] == newLines[j]) {
                out += DiffLine(DiffLineKind.CONTEXT, i + 1, j + 1, oldLines[i])
                i++
                j++
            } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
                out += DiffLine(DiffLineKind.REMOVE, i + 1, null, oldLines[i])
                i++
            } else {
                out += DiffLine(DiffLineKind.ADD, null, j + 1, newLines[j])
                j++
            }
        }
        while (i < n) {
            out += DiffLine(DiffLineKind.REMOVE, i + 1, null, oldLines[i])
            i++
        }
        while (j < m) {
            out += DiffLine(DiffLineKind.ADD, null, j + 1, newLines[j])
            j++
        }
        return out
    }

    private fun fallbackDiffLines(oldLines: List<String>, newLines: List<String>): List<DiffLine> {
        val out = ArrayList<DiffLine>(oldLines.size + newLines.size)
        oldLines.forEachIndexed { idx, line -> out += DiffLine(DiffLineKind.REMOVE, idx + 1, null, line) }
        newLines.forEachIndexed { idx, line -> out += DiffLine(DiffLineKind.ADD, null, idx + 1, line) }
        return out
    }
}

package app.hapi.companion.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiExtendedColors
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.git.DiffChangeKind
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.DiffGapExpander
import app.hapi.protocol.git.DiffHighlightSpan
import app.hapi.protocol.git.DiffHunkGap
import app.hapi.protocol.git.DiffLine
import app.hapi.protocol.git.DiffLineKind
import app.hapi.protocol.git.InlineWordDiff
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Global preference mirror for Diff soft-wrapping (default `true`, configured in Settings → 外观与阅读). */
val LocalDiffSoftWrapEnabled = staticCompositionLocalOf { true }

/** Line-range selection anchor passed when the user taps `+` to annotate a diff selection. */
data class DiffAnnotationAnchor(
    val path: String,
    val startLine: Int,
    val endLine: Int,
    val snippet: String,
)

/**
 * Upgraded Codex-portable [DiffView] (`v0.8.0` Stage 1):
 * - Defaults to `softWrap = true` (from [LocalDiffSoftWrapEnabled]) for mobile readability, with optional horizontal scroll toggle;
 * - Solid left red/green accent bar + compact line-number gutter + adaptive wrapping code region;
 * - Intra-line word diff highlighting + lightweight syntax coloring computed off the main thread (`Dispatchers.Default`);
 * - Clickable `N unmodified lines` gap bars that expand context in place;
 * - Line click / multi-line range selection with floating `+ 批注` callback;
 * - Safe truncation & degradation for binary files or files > [maxRenderLines] (`RL-6` / `NFR-2.3`).
 */
@Composable
fun DiffView(
    file: DiffFile,
    modifier: Modifier = Modifier,
    compact: Boolean = true,
    compactLineLimit: Int = 12,
    showHeader: Boolean = true,
    softWrap: Boolean = LocalDiffSoftWrapEnabled.current,
    maxRenderLines: Int = 2000,
    onExpandGap: (suspend (DiffHunkGap) -> Pair<List<DiffLine>, DiffHunkGap?>?)? = null,
    onAnnotateSelection: ((DiffAnnotationAnchor) -> Unit)? = null,
) {
    val colors = MaterialTheme.hapi
    val scope = rememberCoroutineScope()
    var expanded by rememberSaveable(file.displayPath, file.hunks.size) { mutableStateOf(!compact) }
    val expandedGaps = remember(file.displayPath, file.hunks.size) { mutableStateMapOf<Int, List<DiffLine>>() }
    val remainingGaps = remember(file.displayPath, file.hunks.size) {
        mutableStateMapOf<Int, DiffHunkGap?>().apply {
            DiffGapExpander.computeGaps(file).forEach { gap -> put(gap.beforeHunkIndex, gap) }
        }
    }
    val loadingGaps = remember(file.displayPath, file.hunks.size) { mutableStateMapOf<Int, Boolean>() }
    var selectionStartIdx by remember(file.displayPath, file.hunks.size) { mutableStateOf<Int?>(null) }
    var selectionEndIdx by remember(file.displayPath, file.hunks.size) { mutableStateOf<Int?>(null) }

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(colors.codeBackground),
    ) {
        if (showHeader) {
            DiffHeader(file, colors)
        }

        if (file.isBinary) {
            Text(
                text = stringResource(R.string.diff_binary_file),
                fontSize = 13.sp,
                color = colors.hint,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            )
            return@Column
        }
        if (file.hunks.isEmpty()) return@Column

        val expandedSnapshot = expandedGaps.toMap()
        val remainingSnapshot = remainingGaps.toMap()
        val computed by produceState<ComputedDiffRows?>(
            initialValue = null,
            file,
            colors,
            expandedSnapshot,
            remainingSnapshot,
            maxRenderLines,
        ) {
            value = withContext(Dispatchers.Default) {
                buildDiffRows(
                    file = file,
                    colors = colors,
                    expandedGaps = expandedSnapshot,
                    remainingGaps = remainingSnapshot,
                    maxRenderLines = maxRenderLines,
                    includeGapBars = onExpandGap != null,
                )
            }
        }

        val allRows = computed?.rows ?: return@Column
        val truncatedCount = computed?.truncatedLineCount ?: 0
        val visible = if (expanded) allRows else allRows.take(compactLineLimit)
        val hidden = allRows.size - visible.size
        val selRange: IntRange? = if (selectionStartIdx != null && selectionEndIdx != null) {
            minOf(selectionStartIdx!!, selectionEndIdx!!)..maxOf(selectionStartIdx!!, selectionEndIdx!!)
        } else null

        val contentModifier = if (softWrap) {
            Modifier.fillMaxWidth().padding(vertical = 4.dp)
        } else {
            Modifier.horizontalScroll(rememberScrollState()).width(IntrinsicSize.Max).padding(vertical = 4.dp)
        }

        Column(modifier = contentModifier) {
            visible.forEachIndexed { idx, row ->
                when (row) {
                    is DiffRenderRow.GapBar -> {
                        val isGapLoading = loadingGaps[row.gap.beforeHunkIndex] == true
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(colors.diffHunkBackground.copy(alpha = 0.7f))
                                .clickable(enabled = !isGapLoading && onExpandGap != null) {
                                    val gap = row.gap
                                    loadingGaps[gap.beforeHunkIndex] = true
                                    scope.launch {
                                        try {
                                            val result = onExpandGap?.invoke(gap)
                                            if (result != null) {
                                                val (newLines, nextGap) = result
                                                val prior = expandedGaps[gap.beforeHunkIndex].orEmpty()
                                                expandedGaps[gap.beforeHunkIndex] = prior + newLines
                                                remainingGaps[gap.beforeHunkIndex] = nextGap
                                            }
                                        } finally {
                                            loadingGaps.remove(gap.beforeHunkIndex)
                                        }
                                    }
                                }
                                .padding(horizontal = 12.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = if (isGapLoading) "正在展开上下文…" else "↕ ${row.gap.lineCount} unmodified lines · 点击展开",
                                fontFamily = FontFamily.Monospace,
                                fontSize = 11.sp,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }

                    is DiffRenderRow.HunkHeader -> {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(colors.diffHunkBackground)
                                .padding(horizontal = 10.dp, vertical = 3.dp),
                        ) {
                            Text(
                                text = row.header,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 11.sp,
                                color = colors.hint,
                                maxLines = if (softWrap) Int.MAX_VALUE else 1,
                                softWrap = softWrap,
                            )
                        }
                    }

                    is DiffRenderRow.CodeLine -> {
                        val isSelected = selRange != null && idx in selRange
                        val rowBg = when {
                            isSelected -> MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
                            else -> row.background
                        }
                        val clickMod = if (onAnnotateSelection != null) {
                            Modifier.clickable {
                                val start = selectionStartIdx
                                val end = selectionEndIdx
                                when {
                                    start == null -> {
                                        selectionStartIdx = idx
                                        selectionEndIdx = idx
                                    }
                                    start == idx && end == idx -> {
                                        selectionStartIdx = null
                                        selectionEndIdx = null
                                    }
                                    start == end && kotlin.math.abs(idx - start) <= 40 -> {
                                        selectionEndIdx = idx
                                    }
                                    else -> {
                                        selectionStartIdx = idx
                                        selectionEndIdx = idx
                                    }
                                }
                            }
                        } else Modifier

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(IntrinsicSize.Min)
                                .background(rowBg)
                                .then(clickMod),
                            verticalAlignment = Alignment.Top,
                        ) {
                            // Solid left red/green accent bar
                            Box(
                                modifier = Modifier
                                    .width(3.dp)
                                    .fillMaxHeight()
                                    .background(row.accentBarColor),
                            )
                            Text(
                                text = row.gutter,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 11.sp,
                                lineHeight = 19.sp,
                                color = colors.hint.copy(alpha = 0.78f),
                                softWrap = false,
                                maxLines = 1,
                                modifier = Modifier.padding(start = 6.dp, end = 6.dp, top = 1.dp, bottom = 1.dp),
                            )
                            Text(
                                text = row.codeText,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 13.sp,
                                lineHeight = 19.sp,
                                softWrap = softWrap,
                                maxLines = if (softWrap) Int.MAX_VALUE else 1,
                                modifier = Modifier
                                    .then(if (softWrap) Modifier.weight(1f) else Modifier)
                                    .padding(end = 8.dp, top = 1.dp, bottom = 1.dp),
                            )
                        }

                        if (onAnnotateSelection != null && selRange != null && idx == selRange.last) {
                            val selectedCodeRows = visible.subList(selRange.first, selRange.last + 1)
                                .filterIsInstance<DiffRenderRow.CodeLine>()
                            if (selectedCodeRows.isNotEmpty()) {
                                val lineNums = selectedCodeRows.mapNotNull { it.line.newLineNumber ?: it.line.oldLineNumber }
                                val startLine = lineNums.minOrNull() ?: 1
                                val endLine = lineNums.maxOrNull() ?: startLine
                                val snippet = selectedCodeRows.joinToString("\n") { r ->
                                    val prefix = when (r.line.kind) {
                                        DiffLineKind.ADD -> "+"
                                        DiffLineKind.REMOVE -> "-"
                                        DiffLineKind.CONTEXT -> " "
                                    }
                                    "$prefix${r.line.text}"
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(MaterialTheme.colorScheme.surfaceContainerHighest.copy(alpha = 0.85f))
                                        .padding(horizontal = 10.dp, vertical = 4.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (startLine == endLine) "已选第 $startLine 行" else "已选第 $startLine–$endLine 行",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.clickable {
                                            onAnnotateSelection(
                                                DiffAnnotationAnchor(
                                                    path = file.displayPath,
                                                    startLine = startLine,
                                                    endLine = endLine,
                                                    snippet = snippet,
                                                ),
                                            )
                                            selectionStartIdx = null
                                            selectionEndIdx = null
                                        },
                                    ) {
                                        Text(
                                            text = "+ 批注",
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = MaterialTheme.colorScheme.onPrimary,
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (truncatedCount > 0) {
            Text(
                text = "大文件安全降级：已截断其余 $truncatedCount 行（上限 $maxRenderLines 行），点击「查看」浏览全文。",
                fontSize = 11.sp,
                color = colors.hint,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }

        if (hidden > 0 || (expanded && allRows.size > compactLineLimit)) {
            Text(
                text = if (hidden > 0) {
                    stringResource(R.string.diff_show_more, hidden)
                } else {
                    stringResource(R.string.diff_collapse)
                },
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }
    }
}

@Composable
private fun DiffHeader(file: DiffFile, colors: HapiExtendedColors) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.codeHeaderBackground)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val title = when {
            file.changeKind == DiffChangeKind.RENAME || file.changeKind == DiffChangeKind.COPY ->
                "${file.oldPath ?: "?"} → ${file.newPath ?: "?"}"
            else -> file.displayPath
        }
        Text(
            text = title,
            fontFamily = FontFamily.Monospace,
            fontSize = 11.sp,
            letterSpacing = 0.4.sp,
            color = colors.codeHeaderForeground,
            maxLines = 1,
            overflow = TextOverflow.MiddleEllipsis,
            modifier = Modifier.weight(1f),
        )
        val kindLabel = when (file.changeKind) {
            DiffChangeKind.ADD -> "new"
            DiffChangeKind.DELETE -> "deleted"
            DiffChangeKind.RENAME -> "renamed"
            DiffChangeKind.COPY -> "copied"
            DiffChangeKind.MODIFY -> null
        }
        if (kindLabel != null) {
            Text(text = kindLabel, fontSize = 10.sp, color = colors.hint)
        }
        DiffStatBadge(added = true, value = file.additions, colors = colors)
        DiffStatBadge(added = false, value = file.deletions, colors = colors)
    }
}

@Composable
private fun DiffStatBadge(added: Boolean, value: Int, colors: HapiExtendedColors) {
    Text(
        text = (if (added) "+" else "-") + value,
        fontSize = 10.sp,
        fontWeight = FontWeight.Medium,
        color = if (added) colors.diffAddText else colors.diffRemoveText,
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(if (added) colors.diffAddBackground else colors.diffRemoveBackground)
            .padding(horizontal = 7.dp, vertical = 1.dp),
    )
}

private sealed interface DiffRenderRow {
    data class GapBar(val gap: DiffHunkGap) : DiffRenderRow
    data class HunkHeader(val header: String) : DiffRenderRow
    data class CodeLine(
        val line: DiffLine,
        val gutter: String,
        val codeText: AnnotatedString,
        val background: Color,
        val accentBarColor: Color,
    ) : DiffRenderRow
}

private data class ComputedDiffRows(
    val rows: List<DiffRenderRow>,
    val truncatedLineCount: Int,
)

private val SYNTAX_KEYWORDS = Regex(
    """\b(fun|val|var|class|interface|object|data|sealed|enum|return|if|else|when|for|while|import|package|suspend|async|await|const|let|function|export|type|def|struct|impl|pub|private|internal|override|try|catch|finally|throw|true|false|null)\b""",
)
private val SYNTAX_STRING = Regex(""""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'""")
private val SYNTAX_COMMENT = Regex("""(//.*$|#.*$)""")

private fun buildDiffRows(
    file: DiffFile,
    colors: HapiExtendedColors,
    expandedGaps: Map<Int, List<DiffLine>>,
    remainingGaps: Map<Int, DiffHunkGap?>,
    maxRenderLines: Int,
    includeGapBars: Boolean,
): ComputedDiffRows {
    val maxOld = file.hunks.maxOfOrNull { it.oldStart + it.oldCount } ?: 1
    val maxNew = file.hunks.maxOfOrNull { it.newStart + it.newCount } ?: 1
    val numWidth = maxOf(maxOld.toString().length, maxNew.toString().length, 2)

    val rows = ArrayList<DiffRenderRow>()
    var emittedCodeLines = 0
    var truncated = 0

    fun appendLine(line: DiffLine, highlights: List<DiffHighlightSpan>?) {
        if (emittedCodeLines >= maxRenderLines) {
            truncated++
            return
        }
        emittedCodeLines++
        val (marker, bg, textColor, barColor, emphBg) = when (line.kind) {
            DiffLineKind.ADD -> RowPalette(
                marker = '+',
                bg = colors.diffAddBackground,
                fg = colors.diffAddText,
                bar = colors.diffAddText.copy(alpha = 0.85f),
                emphBg = colors.diffAddText.copy(alpha = 0.24f),
            )
            DiffLineKind.REMOVE -> RowPalette(
                marker = '-',
                bg = colors.diffRemoveBackground,
                fg = colors.diffRemoveText,
                bar = colors.diffRemoveText.copy(alpha = 0.85f),
                emphBg = colors.diffRemoveText.copy(alpha = 0.24f),
            )
            DiffLineKind.CONTEXT -> RowPalette(
                marker = ' ',
                bg = Color.Transparent,
                fg = colors.inlineCodeForeground,
                bar = Color.Transparent,
                emphBg = Color.Transparent,
            )
        }
        val displayLineNo = (line.newLineNumber ?: line.oldLineNumber)?.toString() ?: ""
        val gutter = "${displayLineNo.padStart(numWidth)} $marker"
        val codeText = renderStyledCodeLine(line.text, textColor, emphBg, highlights, colors)
        rows += DiffRenderRow.CodeLine(
            line = line,
            gutter = gutter,
            codeText = codeText,
            background = bg,
            accentBarColor = barColor,
        )
    }

    file.hunks.forEachIndexed { hunkIdx, hunk ->
        val expandedBefore = expandedGaps[hunkIdx].orEmpty()
        expandedBefore.forEach { appendLine(it, null) }

        if (includeGapBars) {
            val gap = remainingGaps[hunkIdx]
            if (gap != null && gap.lineCount > 0 && emittedCodeLines < maxRenderLines) {
                rows += DiffRenderRow.GapBar(gap)
            }
        }

        if (emittedCodeLines < maxRenderLines) {
            rows += DiffRenderRow.HunkHeader(hunk.header)
        }

        val hunkHighlights = InlineWordDiff.computeHunkHighlights(hunk.lines)
        hunk.lines.forEachIndexed { lineIdx, line ->
            appendLine(line, hunkHighlights[lineIdx])
        }
    }

    return ComputedDiffRows(rows = rows, truncatedLineCount = truncated)
}

private data class RowPalette(
    val marker: Char,
    val bg: Color,
    val fg: Color,
    val bar: Color,
    val emphBg: Color,
)

private fun renderStyledCodeLine(
    text: String,
    baseColor: Color,
    emphBg: Color,
    highlights: List<DiffHighlightSpan>?,
    colors: HapiExtendedColors,
): AnnotatedString = buildAnnotatedString {
    withStyle(SpanStyle(color = baseColor)) {
        append(text)
    }
    // Lightweight syntax coloring (keywords, strings, comments) bounded to <= 500 chars for 60fps
    if (text.length <= InlineWordDiff.MAX_LINE_LENGTH) {
        val keywordColor = Color(0xFF7AA2F7)
        val stringColor = colors.diffAddText.copy(alpha = 0.90f)
        val commentColor = colors.hint
        for (m in SYNTAX_KEYWORDS.findAll(text)) {
            addStyle(SpanStyle(color = keywordColor, fontWeight = FontWeight.Medium), m.range.first, m.range.last + 1)
        }
        for (m in SYNTAX_STRING.findAll(text)) {
            addStyle(SpanStyle(color = stringColor), m.range.first, m.range.last + 1)
        }
        SYNTAX_COMMENT.find(text)?.let { m ->
            addStyle(SpanStyle(color = commentColor), m.range.first, m.range.last + 1)
        }
    }
    // Two-layer intra-line word highlight overlay
    if (!highlights.isNullOrEmpty() && emphBg != Color.Transparent) {
        for (span in highlights) {
            if (span.emphasized && span.start < span.end && span.end <= text.length) {
                addStyle(
                    SpanStyle(background = emphBg, fontWeight = FontWeight.SemiBold),
                    span.start,
                    span.end,
                )
            }
        }
    }
}

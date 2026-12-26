package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.transcriptEventPresentation
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.CodexReviewBlock
import app.hapi.protocol.chat.GeneratedImageBlock
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.visibleBlockRole
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal const val TRANSCRIPT_RESULT_LIMIT = 200
internal const val TRANSCRIPT_QUERY_LIMIT = 256
internal const val TRANSCRIPT_TOOL_STEP_LIMIT = 1_024
private const val MAX_SEARCH_DEPTH = 32

private fun queryEnd(text: String, limit: Int): Int {
    if (text.length <= limit) return text.length
    var end = 0
    repeat(limit) {
        if (end == text.length) return end
        end += Character.charCount(Character.codePointAt(text, end))
    }
    return end
}

internal fun isTranscriptQueryTooLong(text: String): Boolean = queryEnd(text, TRANSCRIPT_QUERY_LIMIT) < text.length

// Retain one extra code point for the length error, without splitting a surrogate pair on paste.
internal fun boundedTranscriptQuery(text: String): String = text.take(queryEnd(text, TRANSCRIPT_QUERY_LIMIT + 1))

internal data class TranscriptSearchOptions(val caseSensitive: Boolean = false, val wholeWord: Boolean = false)

internal enum class TranscriptScope(val label: String) {
    ALL("全部"), USER("我的消息"), REPLY("助手"), TOOL("工具"), EVENT("事件");

    companion object {
        fun of(block: VisibleChatBlock): TranscriptScope = when (block) {
            is ToolCallBlock, is ToolGroupBlock -> TOOL
            is AgentEventBlock -> EVENT
            else -> if (visibleBlockRole(block) == "user") USER else REPLY
        }
    }
}

internal data class TranscriptHit(
    val id: String,
    val label: String,
    val before: String,
    val match: String,
    val after: String,
)

internal data class TranscriptResults(val hits: List<TranscriptHit>, val total: Int, val incomplete: Boolean) {
    val truncated: Boolean get() = hits.size < total

    fun adjacent(selectedId: String?, previous: Boolean): TranscriptHit? {
        if (hits.isEmpty()) return null
        val index = hits.indexOfFirst { it.id == selectedId }
        return when {
            previous && index <= 0 -> hits.last()
            previous -> hits[index - 1]
            index == hits.lastIndex -> hits.first()
            else -> hits[index + 1]
        }
    }
}

internal class TranscriptMatches(private val pages: Map<TranscriptScope, TranscriptResults>) {
    operator fun get(scope: TranscriptScope): TranscriptResults = pages.getValue(scope)
    val all: TranscriptResults get() = get(TranscriptScope.ALL)
}

private class ResultBuffer {
    private val hits = ArrayList<TranscriptHit>()
    private var total = 0
    var incomplete = false
    val needsPreview: Boolean get() = hits.size < TRANSCRIPT_RESULT_LIMIT

    fun add(hit: TranscriptHit?) {
        total++
        if (hit != null && needsPreview) hits.add(hit)
    }

    fun results() = TranscriptResults(hits.asReversed(), total, incomplete)
}

/** Scan each visible row once. Each scope keeps its own recent page, including older rows outside "all". */
internal fun searchTranscript(
    blocks: List<VisibleChatBlock>,
    query: String,
    inspection: ChatInspectionState? = null,
    options: TranscriptSearchOptions = TranscriptSearchOptions(),
    checkActive: () -> Unit = {},
): TranscriptMatches {
    val buffers = TranscriptScope.entries.associateWith { ResultBuffer() }
    fun results() = TranscriptMatches(buffers.mapValues { it.value.results() })
    if (isTranscriptQueryTooLong(query) || query.isBlank()) return results()
    val needle = query.trim()
    val all = buffers.getValue(TranscriptScope.ALL)
    val matcher = TranscriptMatcher(needle, options, checkActive)
    for (index in blocks.indices.reversed()) {
        checkActive()
        val block = blocks[index]
        // TranscriptProjection omits large outputs and group members. Never search
        // inspector snapshots retained after the live row left the window.
        val source = when (block) {
            is ToolCallBlock -> inspection?.tool(block.id)?.takeUnless { it.stale }?.value ?: block
            is ToolGroupBlock -> inspection?.group(block.id)?.takeUnless { it.stale }?.value ?: block
            else -> block
        }
        val match = matcher.find(source)
        if (match == null && !matcher.incomplete) continue
        val scoped = buffers.getValue(TranscriptScope.of(block))
        if (match == null) {
            all.incomplete = true
            scoped.incomplete = true
            continue
        }
        val hit = if (all.needsPreview || scoped.needsPreview) match.excerpt(block.stableId) else null
        all.add(hit)
        scoped.add(hit)
    }
    checkActive()
    return results()
}

internal class TranscriptMatcher(
    needle: String,
    private val options: TranscriptSearchOptions = TranscriptSearchOptions(),
    private val checkActive: () -> Unit = {},
) {
    // Reuse the KMP tables and a ring of source offsets. The transcript itself stays in UTF-16.
    private val pattern = IntArray(Character.codePointCount(needle, 0, needle.length))
    private val prefix = IntArray(pattern.size)
    private val starts = IntArray(pattern.size)
    private var stepsLeft = 0
    var incomplete = false
        private set

    init {
        require(needle.isNotEmpty())
        var offset = 0
        for (i in pattern.indices) {
            val point = Character.codePointAt(needle, offset)
            offset += Character.charCount(point)
            pattern[i] = fold(point)
            if (i > 0) prefix[i] = advance(prefix[i - 1], pattern[i])
        }
    }

    private fun fold(point: Int): Int = when {
        options.caseSensitive -> point
        point in 'A'.code..'Z'.code -> point + ('a'.code - 'A'.code)
        point < 128 -> point
        else -> Character.toLowerCase(Character.toUpperCase(point))
    }

    private fun advance(matched: Int, next: Int): Int {
        var length = matched
        while (next != pattern[length]) {
            if (length == 0) return 0
            length = prefix[length - 1]
        }
        return length + 1
    }

    private fun findText(label: String, text: String?): Match? {
        if (text == null || text.length < pattern.size) return null
        var matched = 0
        var cursor = 0
        var offset = 0
        var nextCheck = 0
        while (offset < text.length) {
            if (offset >= nextCheck) {
                checkActive()
                nextCheck = offset + 4096
            }
            starts[cursor] = offset
            if (++cursor == starts.size) cursor = 0
            val point = Character.codePointAt(text, offset)
            offset += Character.charCount(point)
            matched = advance(matched, fold(point))
            if (matched != pattern.size) continue
            val start = starts[cursor]
            if (!options.wholeWord || isWholeWord(text, start, offset)) return Match(label, text, start, offset)
            matched = prefix[matched - 1]
        }
        return null
    }

    private fun isWholeWord(text: String, start: Int, end: Int): Boolean =
        (start == 0 || !isWordPart(Character.codePointBefore(text, start))) &&
            (end == text.length || !isWordPart(Character.codePointAt(text, end)))

    private fun isWordPart(codePoint: Int): Boolean = when (codePoint) {
        0x200C, 0x200D -> true // Join controls used inside identifiers.
        else -> Character.getType(codePoint) == Character.ENCLOSING_MARK.toInt() ||
            (Character.isUnicodeIdentifierPart(codePoint) && !Character.isIdentifierIgnorable(codePoint))
    }

    fun find(block: VisibleChatBlock): Match? {
        stepsLeft = TRANSCRIPT_TOOL_STEP_LIMIT
        incomplete = false
        return findBlock(block, 0)
    }

    private fun findBlock(block: VisibleChatBlock, depth: Int): Match? {
        checkActive()
        return when (block) {
            is UserTextBlock -> findText("我的消息", block.text)
                ?: block.attachments?.firstNotNullOfOrNull {
                    checkActive()
                    findText("我的附件", it.filename)
                }
            is AgentTextBlock -> findText("回复", block.text)
            is AgentReasoningBlock -> findText("思考", block.text)
            is AgentEventBlock -> findText("事件", transcriptEventPresentation(block.event).text)
            is CliOutputBlock -> findText(if (block.source == "user") "我的消息 · 终端" else "回复 · 终端", block.text)
            is GeneratedImageBlock -> findText("图片", block.fileName)
            is CodexReviewBlock -> findText("审阅", block.review.overallExplanation)
                ?: findText("审阅", block.review.overallCorrectness)
                ?: block.review.findings.firstNotNullOfOrNull {
                    checkActive()
                    findText("审阅", it.title) ?: findText("审阅", it.body) ?: findText("审阅", it.filePath)
                }
            is ToolCallBlock -> findTool(block, "工具", depth)
            is ToolGroupBlock -> {
                findText("工具组", block.activityTitle)?.let { return it }
                for (tool in block.tools) {
                    if (!takeStep()) return null
                    findTool(tool, "工具组", depth)?.let { return it }
                }
                null
            }
        }
    }

    // One shared budget per visible row, including all members of a collapsed group.
    private fun takeStep(): Boolean {
        if (stepsLeft == 0) {
            incomplete = true
            return false
        }
        stepsLeft--
        return true
    }

    private fun findTool(block: ToolCallBlock, prefix: String, depth: Int): Match? {
        checkActive()
        val tool = block.tool
        val label = "$prefix · ${tool.name.take(40)}"
        val direct = findText(label, tool.name) ?: findText(label, tool.description)
            ?: findText(label, tool.nativeTitle) ?: findJson("$label · 输入", tool.input)
            ?: findJson("$label · 输出", tool.result)
        if (direct != null || block.children.isEmpty()) return direct
        if (depth >= MAX_SEARCH_DEPTH) {
            incomplete = true
            return null
        }
        for (child in block.children) {
            if (!takeStep()) return null
            val match = findBlock(child, depth + 1) ?: continue
            return if (depth == 0) match.inToolStep() else match
        }
        return null
    }

    // Scan original values in place; serializing a large result would duplicate its contents.
    private fun findJson(label: String, value: JsonElement?, depth: Int = 0): Match? {
        checkActive()
        if (depth > MAX_SEARCH_DEPTH) {
            incomplete = true
            return null
        }
        return when (value) {
            null -> null
            is JsonPrimitive -> findText(label, value.content)
            is JsonArray -> value.firstNotNullOfOrNull { findJson(label, it, depth + 1) }
            is JsonObject -> value.entries.firstNotNullOfOrNull { (key, item) ->
                findText(label, key) ?: findJson(label, item, depth + 1)
            }
        }
    }

    // The source string is transient. Only copy an excerpt when a page still has room for that row.
    class Match(
        private val label: String,
        private val text: String,
        private val start: Int,
        private val end: Int,
    ) {
        fun inToolStep() = Match("工具步骤 · $label", text, start, end)

        fun excerpt(id: String): TranscriptHit {
            var left = (start - 24).coerceAtLeast(0)
            var right = (end + 64).coerceAtMost(text.length)
            if (left > 0 && text[left].isLowSurrogate()) left--
            if (right < text.length && text[right].isLowSurrogate()) right++
            return TranscriptHit(
                id, label,
                (if (left > 0) "…" else "") + text.substring(left, start).singleLine(),
                text.substring(start, end).singleLine(),
                text.substring(end, right).singleLine() + if (right < text.length) "…" else "",
            )
        }

        private fun String.singleLine() = replace('\n', ' ').replace('\r', ' ').replace('\t', ' ')
    }
}

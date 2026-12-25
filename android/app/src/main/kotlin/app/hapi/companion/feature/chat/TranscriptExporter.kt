package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.getEventPresentation

internal fun VisibleChatBlock.hasPendingApproval(overrides: Map<String, PermissionRowOverride>): Boolean = when (this) {
    is ToolCallBlock -> tool.permission?.let {
        it.status == "pending" && overrides[it.id] != PermissionRowOverride.AlreadyHandled
    } == true
    is ToolGroupBlock -> tools.any { it.hasPendingApproval(overrides) }
    else -> false
}

/**
 * Pure Kotlin helpers for in-chat search, jump-to-approval, and clean Markdown
 * transcript export (PRD v0.9.0 FR-1.2 & NFR-3.3).
 */
object TranscriptExporter {

    /** Returns indices in [blocks] whose readable content contains [query] (case-insensitive). */
    fun findMatchingBlockIndices(blocks: List<VisibleChatBlock>, query: String): List<Int> {
        val needle = query.trim()
        if (needle.isEmpty()) return emptyList()
        val matches = mutableListOf<Int>()
        blocks.forEachIndexed { index, block ->
            if (searchableTextOf(block).contains(needle, ignoreCase = true)) {
                matches += index
            }
        }
        return matches
    }

    /** Returns the first block index holding a pending tool permission, or null. */
    fun findFirstPendingApprovalIndex(
        blocks: List<VisibleChatBlock>,
        overrides: Map<String, PermissionRowOverride> = emptyMap(),
    ): Int? = blocks.indexOfFirst { it.hasPendingApproval(overrides) }.takeIf { it >= 0 }

    /** Renders [blocks] into a clean, shareable `.md` transcript. */
    fun exportToMarkdown(
        title: String,
        flavor: String?,
        blocks: List<VisibleChatBlock>,
    ): String = buildString {
        append("# ").append(title.ifBlank { "AnyHarness 对话记录" }).append("\n\n")
        if (!flavor.isNullOrBlank()) {
            append("> Agent: `").append(flavor).append("`\n\n")
        }
        for (block in blocks) {
            when (block) {
                is UserTextBlock -> {
                    val text = block.text.trim()
                    if (text.isNotEmpty()) {
                        append("## 用户\n\n").append(text).append("\n\n")
                    }
                }
                is AgentTextBlock -> {
                    val text = block.text.trim()
                    if (text.isNotEmpty()) {
                        append("## 助手\n\n").append(text).append("\n\n")
                    }
                }
                is ToolCallBlock -> {
                    val desc = block.tool.description?.takeIf { it.isNotBlank() } ?: block.tool.name
                    append("- **[工具] ").append(block.tool.name).append("**: ").append(desc).append("\n\n")
                }
                is ToolGroupBlock -> {
                    append("- **[工具组]** 共 ").append(block.summary.totalTools).append(" 项操作\n\n")
                }
                is AgentEventBlock -> {
                    val presentation = getEventPresentation(block.event)
                    if (presentation.text.isNotBlank()) {
                        append("> ").append(presentation.text).append("\n\n")
                    }
                }
                is AgentReasoningBlock -> Unit
                else -> Unit
            }
        }
    }.trimEnd() + "\n"

    private fun searchableTextOf(block: VisibleChatBlock): String = when (block) {
        is UserTextBlock -> block.text
        is AgentTextBlock -> block.text
        is AgentReasoningBlock -> block.text
        is ToolCallBlock -> buildString {
            append(block.tool.name)
            block.tool.description?.let { append(' ').append(it) }
            block.tool.nativeTitle?.let { append(' ').append(it) }
            block.tool.input?.let { append(' ').append(it.toString()) }
            block.tool.result?.let { append(' ').append(it.toString()) }
        }
        is ToolGroupBlock -> block.tools.joinToString(" ") { t ->
            listOfNotNull(t.tool.name, t.tool.description, t.tool.nativeTitle).joinToString(" ")
        }
        is AgentEventBlock -> getEventPresentation(block.event).text
        else -> ""
    }
}

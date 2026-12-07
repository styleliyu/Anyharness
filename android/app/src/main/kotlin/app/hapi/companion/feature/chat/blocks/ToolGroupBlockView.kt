package app.hapi.companion.feature.chat.blocks

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolGroupSummary

/** A group always occupies one transcript row; browsing belongs to the inspector. */
@Composable
fun ToolGroupBlockView(block: ToolGroupBlock, basePath: String?, modifier: Modifier = Modifier) {
    val inspection = app.hapi.companion.feature.chat.LocalChatInspection.current
    val title = if (block.summary.totalTools == 1) stringResource(R.string.chat_group_tools_one)
        else stringResource(R.string.chat_group_tools_many, block.summary.totalTools)
    val summary = remember(block.summary, block.activityTitle) {
        listOfNotNull(block.activityTitle, groupSummaryText(block).takeIf { it.isNotEmpty() }).joinToString(" · ").take(240)
    }
    Surface(
        shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = modifier.fillMaxWidth(),
    ) {
        ToolSummaryRow(
            app.hapi.companion.feature.chat.ToolCardPresentation("◈", title, summary.takeIf { it.isNotEmpty() }),
            when {
                block.summary.errorCount > 0 -> app.hapi.protocol.chat.ToolState.ERROR
                block.summary.runningCount > 0 -> app.hapi.protocol.chat.ToolState.RUNNING
                else -> app.hapi.protocol.chat.ToolState.COMPLETED
            },
            onClick = { inspection?.openGroup(block.id) },
        )
    }
}

/** Deduplicated digest hiding internal temp blob paths and preserving clean command snippets without stripping `\n` backslashes (B23). */
private fun groupSummaryText(block: ToolGroupBlock): String {
    val summary: ToolGroupSummary = block.summary
    val normalized = buildList {
        summary.fileTargets.forEach { target ->
            val label = if (target.contains("hapi-blobs", ignoreCase = true)) {
                "附件图片"
            } else {
                target.substringAfterLast('/').substringAfterLast('\\').ifEmpty { target }
            }
            if (label.isNotBlank()) add(label)
        }
        summary.searchTargets.forEach { target ->
            val clean = cleanInlineTarget(target, maxLen = 28)
            if (clean.isNotBlank()) add(clean)
        }
        summary.commandTargets.forEach { target ->
            val clean = cleanInlineTarget(target, maxLen = 36)
            if (clean.isNotBlank()) add(clean)
        }
        summary.urlTargets.forEach { target ->
            val clean = cleanInlineTarget(target, maxLen = 36)
            if (clean.isNotBlank()) add(clean)
        }
        summary.otherTargets.forEach { target ->
            val clean = cleanInlineTarget(target, maxLen = 32)
            if (clean.isNotBlank()) add(clean)
        }
    }
    if (normalized.isEmpty()) return ""
    val counts = LinkedHashMap<String, Int>()
    for (item in normalized) {
        counts[item] = (counts[item] ?: 0) + 1
    }
    val entries = counts.entries.map { (name, count) -> if (count > 1) "$name ×$count" else name }
    val shown = entries.take(3).joinToString("、")
    val more = entries.size - 3
    return if (more > 0) "$shown 等 ${entries.size} 项" else shown
}

private fun cleanInlineTarget(raw: String, maxLen: Int): String {
    val collapsed = raw
        .replace("\\r\\n", " ")
        .replace("\\n", " ")
        .replace("\\r", " ")
        .replace("\\t", " ")
        .replace(Regex("[\\r\\n\\t]+"), " ")
        .replace(Regex("\\s+"), " ")
        .trim()
    return if (collapsed.length > maxLen) collapsed.take(maxLen - 1).trimEnd() + "…" else collapsed
}

@Preview(showBackground = true)
@Composable
private fun ToolGroupBlockPreview() {
    HapiTheme {
        Surface {
            val tools = listOf(
                previewToolCall("g1", "Read", input = mapOf("file_path" to "web/src/chat/reducer.ts")),
                previewToolCall("g2", "Grep", input = mapOf("pattern" to "tailRevision")),
                previewToolCall("g3", "Bash", input = mapOf("command" to "bun test")),
            )
            ToolGroupBlockView(
                app.hapi.protocol.chat.buildVisibleChatBlocks(
                    tools,
                    app.hapi.protocol.chat.ToolGroupingOptions(hasMoreMessages = false),
                ).filterIsInstance<ToolGroupBlock>().first(),
                basePath = null,
                modifier = Modifier.padding(12.dp),
            )
        }
    }
}

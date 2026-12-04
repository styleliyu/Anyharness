package app.hapi.companion.feature.chat.blocks

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import app.hapi.companion.ui.markdown.Markdown
import app.hapi.protocol.chat.getCompactionPresentation
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.getEventPresentation
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Compact centered status row for the `'event'` family (ready / limits /
 * compaction / switch / errors / turn duration / …). Icon + wording come from
 * the shared protocol presentation (`getEventPresentation`, the web
 * `chat/presentation.ts` port); unknown event types fall back to its generic
 * raw rendering, truncated.
 */
@Composable
fun AgentEventBlockView(block: AgentEventBlock, modifier: Modifier = Modifier) {
    val compact = remember(block) { getCompactionPresentation(block.event) }
    if (compact != null && (compact.hasSummary || compact.tokenDelta != null)) {
        var expanded by rememberSaveable(block.id) { mutableStateOf(false) }
        Surface(
            modifier = modifier.fillMaxWidth().testTag("compaction-card-${block.id}"),
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(Modifier.padding(12.dp)) {
                val toggle = if (compact.hasSummary) Modifier
                    .heightIn(min = 48.dp)
                    .clickable(role = Role.Button) { expanded = !expanded }
                    .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                else Modifier
                Row(
                    modifier = Modifier.fillMaxWidth().then(toggle)
                        .testTag("compaction-header-${block.id}").padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "📦 ${compact.title}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                        modifier = Modifier.weight(1f),
                    )
                    if (compact.hasSummary) Text(
                        text = if (expanded) "⌄" else "›",
                        color = MaterialTheme.hapi.hint,
                        modifier = Modifier.clearAndSetSemantics {},
                    )
                }
                if (compact.hasSummary && expanded) Markdown(
                    text = compact.summary,
                    modifier = Modifier.testTag("compaction-summary-${block.id}").padding(top = 4.dp),
                )
            }
        }
        return
    }
    val presentation = remember(block) { getEventPresentation(block.event) }
    val eventType = block.event.type.lowercase()
    val fullMessage = remember(presentation) { listOfNotNull(presentation.icon, presentation.text).joinToString(" ") }
    val isErrorLike = remember(eventType, presentation.text) {
        eventType in setOf("error", "limit-reached", "rate-limit", "failed") ||
            presentation.text.contains("error", ignoreCase = true) ||
            presentation.text.contains("failed", ignoreCase = true) ||
            presentation.text.contains("异常") ||
            presentation.text.contains("失败") ||
            presentation.text.contains("限流")
    }
    if (isErrorLike) {
        var expanded by rememberSaveable(block.id) { mutableStateOf(false) }
        val context = LocalContext.current
        Surface(
            modifier = modifier.fillMaxWidth().testTag("error-event-card-${block.id}"),
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.65f),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.4f)),
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SelectionContainer {
                    Text(
                        text = fullMessage,
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        maxLines = if (expanded) Int.MAX_VALUE else 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (expanded) "收起详情" else "展开全文",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.clickable { expanded = !expanded }.padding(vertical = 2.dp),
                    )
                    TextButton(
                        onClick = {
                            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                            clipboard?.setPrimaryClip(ClipData.newPlainText("Error", fullMessage))
                            Toast.makeText(context, "已复制错误信息", Toast.LENGTH_SHORT).show()
                        },
                    ) {
                        Text("复制错误", color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
        return
    }
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Text(
            text = fullMessage,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.hapi.hint,
            textAlign = TextAlign.Center,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .widthIn(max = 480.dp)
                .padding(horizontal = 24.dp, vertical = 2.dp),
        )
    }
}

private fun previewEvent(vararg pairs: Pair<String, String>): AgentEvent =
    AgentEvent.of(JsonObject(pairs.associate { (k, v) -> k to JsonPrimitive(v) }))

@Preview(showBackground = true)
@Composable
private fun AgentEventBlockPreview() {
    HapiTheme {
        Surface {
            Column(modifier = Modifier.padding(vertical = 8.dp)) {
                listOf(
                    previewEvent("type" to "switch", "mode" to "remote"),
                    previewEvent("type" to "compact"),
                    previewEvent("type" to "error", "message" to "Agent process exited unexpectedly"),
                    previewEvent("type" to "title-changed", "title" to "Pagination fix"),
                ).forEachIndexed { index, event ->
                    AgentEventBlockView(
                        AgentEventBlock(
                            id = "e$index",
                            createdAt = 0,
                            invokedAt = null,
                            event = event,
                            meta = null,
                        ),
                    )
                }
            }
        }
    }
}

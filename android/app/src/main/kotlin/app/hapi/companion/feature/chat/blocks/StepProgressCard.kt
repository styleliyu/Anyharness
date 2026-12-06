package app.hapi.companion.feature.chat.blocks

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.wire.arrayOrNull
import app.hapi.protocol.wire.objOrNull
import app.hapi.protocol.wire.stringOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

internal enum class StepProgressStatus {
    DONE,
    IN_PROGRESS,
    PENDING,
    FAILED,
    SKIPPED,
}

internal data class StepProgressItem(
    val title: String,
    val status: StepProgressStatus,
)

private val STEP_TOOL_NAMES = setOf("update_steps", "updatesteps", "update-steps")

/**
 * Pure parser extracting AGY `update_steps` / `UPDATE_STEPS` checklist items
 * from tool input (`steps: [{title, status}]`) or JSON result payload.
 */
internal fun parseStepProgressItems(tool: ChatToolCall): List<StepProgressItem>? {
    val normalizedName = tool.name.trim().lowercase().substringAfterLast(':')
    if (normalizedName !in STEP_TOOL_NAMES) return null

    val inputSteps = tool.input.objOrNull?.get("steps")?.arrayOrNull
    val resultSteps = if (inputSteps.isNullOrEmpty()) extractStepsFromResult(tool.result) else null
    val array = inputSteps?.takeIf { it.isNotEmpty() } ?: resultSteps ?: return null

    val items = array.mapNotNull { element ->
        val obj = element.objOrNull ?: return@mapNotNull null
        val title = obj["title"].stringOrNull?.trim()
            ?: obj["step"].stringOrNull?.trim()
            ?: obj["content"].stringOrNull?.trim()
            ?: return@mapNotNull null
        if (title.isEmpty()) return@mapNotNull null
        val rawStatus = obj["status"].stringOrNull?.trim()?.lowercase().orEmpty()
        val status = when (rawStatus) {
            "done", "completed", "complete", "success" -> StepProgressStatus.DONE
            "in_progress", "in-progress", "running", "active" -> StepProgressStatus.IN_PROGRESS
            "failed", "error" -> StepProgressStatus.FAILED
            "skipped", "cancelled", "canceled" -> StepProgressStatus.SKIPPED
            else -> StepProgressStatus.PENDING
        }
        StepProgressItem(title = title, status = status)
    }
    return items.takeIf { it.isNotEmpty() }
}

private fun extractStepsFromResult(result: JsonElement?): JsonArray? {
    if (result == null) return null
    result.objOrNull?.get("steps")?.arrayOrNull?.let { return it }
    val rawText = result.stringOrNull?.trim() ?: return null
    if (!rawText.startsWith('{') && !rawText.startsWith('[')) return null
    val parsed = runCatching { Json.parseToJsonElement(rawText) }.getOrNull() ?: return null
    return parsed.arrayOrNull ?: parsed.objOrNull?.get("steps")?.arrayOrNull
}

/**
 * Dedicated visual progress card for AGY `update_steps` blocks (v0.14.0 Stage 3 · FR-3.3).
 */
@Composable
internal fun StepProgressCard(
    id: String,
    items: List<StepProgressItem>,
    modifier: Modifier = Modifier,
) {
    val doneCount = items.count { it.status == StepProgressStatus.DONE || it.status == StepProgressStatus.SKIPPED }
    val totalCount = items.size
    val allFinished = doneCount == totalCount && items.none { it.status == StepProgressStatus.FAILED }
    var expanded by rememberSaveable(id) { mutableStateOf(!allFinished) }
    val progress = if (totalCount > 0) doneCount.toFloat() / totalCount.toFloat() else 0f

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(if (allFinished) "✓" else "☰", color = if (allFinished) AnyHarnessColors.Sage else MaterialTheme.colorScheme.primary)
                        Text(
                            text = if (allFinished) "任务步骤已完成" else "任务进度",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "$doneCount/$totalCount",
                            style = MaterialTheme.typography.labelMedium,
                            color = if (allFinished) AnyHarnessColors.Sage else MaterialTheme.colorScheme.tertiary,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = if (expanded) "⌄" else "›",
                            color = MaterialTheme.hapi.hint,
                        )
                    }
                }
                LinearProgressIndicator(
                    progress = { progress },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .clip(RoundedCornerShape(999.dp)),
                    color = if (allFinished) AnyHarnessColors.Sage else MaterialTheme.colorScheme.primary,
                    trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                )
            }

            if (expanded) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    items.forEach { step ->
                        val (glyph, glyphColor) = when (step.status) {
                            StepProgressStatus.DONE -> "✓" to AnyHarnessColors.Sage
                            StepProgressStatus.IN_PROGRESS -> "●" to MaterialTheme.colorScheme.primary
                            StepProgressStatus.FAILED -> "✕" to MaterialTheme.colorScheme.error
                            StepProgressStatus.SKIPPED -> "–" to MaterialTheme.hapi.hint
                            StepProgressStatus.PENDING -> "○" to MaterialTheme.hapi.hint
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = glyph,
                                style = MaterialTheme.typography.labelMedium,
                                color = glyphColor,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = step.title,
                                style = MaterialTheme.typography.bodySmall,
                                color = when (step.status) {
                                    StepProgressStatus.IN_PROGRESS -> MaterialTheme.colorScheme.onSurface
                                    StepProgressStatus.FAILED -> MaterialTheme.colorScheme.error
                                    StepProgressStatus.DONE, StepProgressStatus.SKIPPED -> MaterialTheme.colorScheme.onSurfaceVariant
                                    StepProgressStatus.PENDING -> MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                fontWeight = if (step.status == StepProgressStatus.IN_PROGRESS) FontWeight.SemiBold else FontWeight.Normal,
                                textDecoration = if (step.status == StepProgressStatus.SKIPPED) TextDecoration.LineThrough else null,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }
}

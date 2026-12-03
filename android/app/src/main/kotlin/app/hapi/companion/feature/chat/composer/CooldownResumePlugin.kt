package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import app.hapi.companion.feature.chat.QueuedRowUi
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import kotlinx.coroutines.delay

/** Pure-local hit produced when the latest non-user message indicates a rate/quota limit. */
data class CooldownHintHit(
    val blockId: String,
    val snippet: String,
)

/**
 * Zero-network local rate-limit / 5h cooldown detector (`PRD #fr-2`, `DESIGN #arch-android-slim §4.3`).
 */
object CooldownHintDetector {
    private val RATE_LIMIT_PATTERN = Regex(
        pattern = "(?:rate[\\s_-]?limit|usage[\\s_-]?limit|limit[\\s_-]?reached|quota\\s*(?:exceeded|reached|exhausted|limit)|too\\s+many\\s+requests|\\b429\\b|5[\\s-]?(?:hour|hr|h|小时)\\s*(?:limit|window|cap|限流|额度)?|限流|额度(?:已用完|不足|达到上限|耗尽)|达到(?:使用|频率|对话)?上限|冷却中|请.{0,12}(?:小时|分钟|后)再试)",
        option = RegexOption.IGNORE_CASE,
    )

    fun matchesRateLimit(text: String?): Boolean {
        val clean = text?.trim().orEmpty()
        if (clean.isEmpty()) return false
        return RATE_LIMIT_PATTERN.containsMatchIn(clean)
    }

    /**
     * Checks the trailing visible block of a session.
     * - If the user already sent a newer message at the tail, returns null (don't nag).
     * - Otherwise inspects the latest assistant text / CLI output / agent error/limit event.
     */
    fun detectLatestHit(blocks: List<VisibleChatBlock>): CooldownHintHit? {
        val last = blocks.lastOrNull() ?: return null
        if (last is UserTextBlock) return null
        return when (last) {
            is AgentEventBlock -> {
                val type = last.event.type
                val msg = when (val ev = last.event) {
                    is AgentEvent.ErrorEvent -> ev.message
                    is AgentEvent.Message -> ev.message
                    else -> ev.raw["message"]?.toString()?.trim('"')
                }
                if (type.equals("limit-reached", ignoreCase = true) || matchesRateLimit(msg)) {
                    CooldownHintHit(last.id, msg?.take(80).orEmpty())
                } else {
                    null
                }
            }
            is AgentTextBlock -> {
                if (matchesRateLimit(last.text)) CooldownHintHit(last.id, last.text.take(80)) else null
            }
            is CliOutputBlock -> {
                if (last.source != "user" && matchesRateLimit(last.text)) {
                    CooldownHintHit(last.id, last.text.take(80))
                } else {
                    null
                }
            }
            else -> null
        }
    }
}

internal fun formatCooldownRemaining(remainingMs: Long): String {
    if (remainingMs <= 0L) return "即将发送"
    val totalMinutes = ((remainingMs + 59_999L) / 60_000L).coerceAtLeast(1L)
    val hours = totalMinutes / 60L
    val minutes = totalMinutes % 60L
    return when {
        hours > 0 && minutes > 0 -> "${hours}h ${minutes}m"
        hours > 0 -> "${hours}h"
        else -> "${minutes}m"
    }
}

/**
 * One-time auto-floating micro-pill above the composer when a rate-limit error lands.
 */
@Composable
internal fun CooldownAutoHintPill(
    onOpenPlugin: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.72f),
        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.45f)),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onOpenPlugin)
                .padding(start = 12.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                imageVector = CooldownTimerGlyph,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.tertiary,
                modifier = Modifier.size(16.dp),
            )
            Text(
                text = "遇到限流？点此预约自动续跑",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            IconButton(
                onClick = onDismiss,
                modifier = Modifier.size(28.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.Close,
                    contentDescription = "忽略提示",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(15.dp),
                )
            }
        }
    }
}

/**
 * Ultra-slim Claude Editorial countdown capsule above the composer while a Hub-hosted
 * cooldown auto-continue message is armed, with 1-tap cancel.
 */
@Composable
internal fun CooldownCountdownBar(
    rows: List<QueuedRowUi>,
    onCancel: (messageId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (rows.isEmpty()) return
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(rows) {
        while (true) {
            nowMs = System.currentTimeMillis()
            delay(1_000L)
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 3.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        rows.forEach { row ->
            val targetAt = row.scheduledAt ?: return@forEach
            val remainingText = formatCooldownRemaining(targetAt - nowMs)
            val promptPreview = row.text.trim().ifEmpty { "继续" }.take(24)
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Icon(
                        imageVector = CooldownTimerGlyph,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.size(15.dp),
                    )
                    Text(
                        text = "$remainingText 后自动发送「$promptPreview」",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(
                        enabled = row.canAct,
                        onClick = { onCancel(row.id) },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = if (row.canAct) "✕ 取消" else "预约中…",
                            fontSize = 12.sp,
                            color = if (row.canAct) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

private enum class CooldownPreset(val label: String, val minutes: Long?) {
    ONE_HOUR("1h 后", 60L),
    THREE_HOURS("3h 后", 180L),
    FIVE_HOURS("5h 后", 300L),
    CUSTOM("自定义", null),
}

/**
 * Zero-typing compact rounded card for arming a Hub-hosted cooldown auto-continue message.
 * Explicitly compact (never a half-screen calendar/schedule modal per RL-5).
 */
@Composable
internal fun CooldownResumeDialog(
    onDismiss: () -> Unit,
    onConfirm: (delayMs: Long, prompt: String) -> Unit,
) {
    var selectedPreset by remember { mutableStateOf(CooldownPreset.FIVE_HOURS) }
    var customMinutesText by remember { mutableStateOf("300") }
    var promptText by remember { mutableStateOf("继续") }

    val resolvedMinutes = selectedPreset.minutes ?: customMinutesText.trim().toLongOrNull()
    val canConfirm = resolvedMinutes != null && resolvedMinutes in 1L..1440L

    Dialog(onDismissRequest = onDismiss) {
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
            tonalElevation = 0.dp,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = CooldownTimerGlyph,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.size(19.dp),
                    )
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = "限流自动续跑",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "由电脑端 Hub 到点自动发送，手机锁屏或离线照常触发",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                // 4 preset pills: 1h / 3h / 5h / custom
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    CooldownPreset.entries.forEach { preset ->
                        val active = preset == selectedPreset
                        Surface(
                            onClick = { selectedPreset = preset },
                            shape = RoundedCornerShape(10.dp),
                            color = if (active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                            border = BorderStroke(
                                width = if (active) 1.dp else 0.75.dp,
                                color = if (active) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.outlineVariant,
                            ),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(
                                text = preset.label,
                                fontSize = 12.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (active) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 8.dp),
                            )
                        }
                    }
                }

                if (selectedPreset == CooldownPreset.CUSTOM) {
                    OutlinedTextField(
                        value = customMinutesText,
                        onValueChange = { input -> customMinutesText = input.filter { it.isDigit() }.take(4) },
                        singleLine = true,
                        label = { Text("等待分钟数（1–1440）") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        shape = RoundedCornerShape(12.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = MaterialTheme.colorScheme.tertiary,
                            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                OutlinedTextField(
                    value = promptText,
                    onValueChange = { promptText = it },
                    singleLine = true,
                    label = { Text("到点发送口令（默认无需修改）") },
                    shape = RoundedCornerShape(12.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = MaterialTheme.colorScheme.tertiary,
                        unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = onDismiss) {
                        Text("取消")
                    }
                    Spacer(Modifier.width(6.dp))
                    Button(
                        enabled = canConfirm,
                        onClick = {
                            val minutes = resolvedMinutes ?: return@Button
                            onConfirm(minutes * 60_000L, promptText.trim().ifEmpty { "继续" })
                        },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary,
                        ),
                    ) {
                        Text("设定自动续跑")
                    }
                }
            }
        }
    }
}

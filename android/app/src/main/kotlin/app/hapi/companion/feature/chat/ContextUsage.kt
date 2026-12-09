package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.LatestUsage
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

/** Warning band for the context indicator; rises as the session context fills. */
enum class ContextUsageWarning {
    NORMAL,
    ELEVATED,
    CRITICAL,
}

/** Context numbers for the composer status strip, pre-formatted for display. */
data class ContextUsageIndicator(
    val used: String,
    val budget: String?,
    val usedPercent: Int?,
    val remainingPercent: Int?,
    val warning: ContextUsageWarning = ContextUsageWarning.NORMAL,
)

/** Full context readout, including the pieces only detail surfaces use. */
data class ContextUsageDetails(
    val cacheRead: String?,
    val used: String,
    val usedPercent: Int?,
    val remaining: String?,
    val remainingPercent: Int?,
)

/**
 * Context-remaining math for the composer status strip.
 */
object ContextUsage {
    const val WARNING_THRESHOLD_PERCENT = 70.0
    const val DANGER_THRESHOLD_PERCENT = 90.0

    private const val HEADROOM_TOKENS = 10_000.0
    private const val DEFAULT_CODEX_CONTEXT_WINDOW_TOKENS = 258_400.0
    private const val DEFAULT_AGY_CONTEXT_WINDOW_TOKENS = 1_000_000.0
    private const val DEFAULT_DSH_CONTEXT_WINDOW_TOKENS = 131_072.0

    fun formatTokenCount(value: Double): String = when {
        value >= 1_000_000 -> String.format(Locale.US, "%.1fM", value / 1_000_000.0)
        value >= 1_000 -> Math.round(value / 1_000.0).toString() + "k"
        value % 1.0 == 0.0 -> value.toLong().toString()
        else -> value.toString()
    }

    fun contextPercentages(contextSize: Double, maxContextSize: Double): Pair<Int, Int> {
        val usedPercent = ((contextSize / maxContextSize) * 100).roundToInt().coerceIn(0, 100)
        return usedPercent to 100 - usedPercent
    }

    fun warning(contextSize: Double, maxContextSize: Double): ContextUsageWarning {
        val percentUsed = (contextSize / maxContextSize) * 100
        return when {
            percentUsed >= DANGER_THRESHOLD_PERCENT -> ContextUsageWarning.CRITICAL
            percentUsed >= WARNING_THRESHOLD_PERCENT -> ContextUsageWarning.ELEVATED
            else -> ContextUsageWarning.NORMAL
        }
    }

    fun details(
        contextSize: Double,
        maxContextSize: Double?,
        contextCacheRead: Double?,
    ): ContextUsageDetails {
        val cacheRead = contextCacheRead?.takeIf { it > 0 }?.let(::formatTokenCount)
        val window = if (maxContextSize.isKnownWindow()) maxContextSize else null
        if (window == null) {
            return ContextUsageDetails(
                cacheRead = cacheRead,
                used = formatTokenCount(contextSize),
                usedPercent = null,
                remaining = null,
                remainingPercent = null,
            )
        }
        val (usedPercent, remainingPercent) = contextPercentages(contextSize, window)
        return ContextUsageDetails(
            cacheRead = cacheRead,
            used = formatTokenCount(contextSize),
            usedPercent = usedPercent,
            remaining = formatTokenCount(max(0.0, window - contextSize)),
            remainingPercent = remainingPercent,
        )
    }

    fun contextBudgetTokens(model: String?, flavor: String?): Double? = when (flavor) {
        "codex" -> usableWindow(DEFAULT_CODEX_CONTEXT_WINDOW_TOKENS)
        "agy" -> usableWindow(DEFAULT_AGY_CONTEXT_WINDOW_TOKENS)
        "dsh" -> usableWindow(DEFAULT_DSH_CONTEXT_WINDOW_TOKENS)
        else -> null
    }

    fun indicator(
        usage: LatestUsage?,
        sessionModel: String?,
        flavor: String?,
    ): ContextUsageIndicator? {
        if (usage == null) return null
        val window = usage.contextWindow
            ?: contextBudgetTokens(usage.model ?: sessionModel, flavor)
        return indicator(
            contextSize = usage.contextSize,
            maxContextSize = window,
            contextCacheRead = usage.cacheRead,
        )
    }

    fun indicator(
        contextSize: Double,
        maxContextSize: Double?,
        contextCacheRead: Double? = null,
    ): ContextUsageIndicator {
        val readout = details(contextSize, maxContextSize, contextCacheRead)
        val window = if (maxContextSize.isKnownWindow()) maxContextSize else null
        return ContextUsageIndicator(
            used = readout.used,
            budget = window?.let(::formatTokenCount),
            usedPercent = readout.usedPercent,
            remainingPercent = readout.remainingPercent,
            warning = window?.let { warning(contextSize, it) } ?: ContextUsageWarning.NORMAL,
        )
    }

    private fun Double?.isKnownWindow(): Boolean {
        val value = this ?: return false
        return !value.isNaN() && value != 0.0
    }

    private fun usableWindow(windowTokens: Double): Double = max(1.0, windowTokens - HEADROOM_TOKENS)
}

package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.CodexReviewBlock
import app.hapi.protocol.chat.CodexUsageSource
import app.hapi.protocol.chat.GeneratedImageBlock
import app.hapi.protocol.chat.RoundModelUsage
import app.hapi.protocol.chat.RoundSummary
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.UsageData
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.messageMetadataForBlock
import app.hapi.protocol.chat.visibleBlockRole
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

internal data class ReportedUsage(
    val model: String?,
    val serviceTier: String?,
    val input: Long?,
    val output: Long?,
    val cacheRead: Long?,
    val cacheWrite: Long?,
) {
    val hasData: Boolean get() = model != null || serviceTier != null || input != null ||
        output != null || cacheRead != null || cacheWrite != null
}

internal enum class ReportScope { MESSAGE, ASSOCIATED, ROUND, CODEX_LAST, CODEX_TOTAL, CODEX }

internal data class UsageReport(
    val scope: ReportScope,
    val totals: ReportedUsage?,
    val byModel: List<ReportedUsage> = emptyList(),
    val omittedModels: Int = 0,
)

private const val MAX_MODELS = 16
private val tiers = setOf("standard", "priority", "fast", "default", "auto", "flex", "batch", "scale")
private val modelPlaceholders = setOf("default", "auto", "unknown", "null", "none", "undefined")
private val modelId = Regex("""(?:[A-Za-z0-9][A-Za-z0-9_.-]{0,39}/)?[A-Za-z0-9][A-Za-z0-9_.-]{0,79}""")
private val modelName = Regex(
    """(?:Claude|GPT|Gemini|DeepSeek|Codex|Opus|Sonnet|Haiku)(?: [A-Za-z0-9.-]+){1,6}(?: \([A-Za-z0-9.-]+\))?""",
    RegexOption.IGNORE_CASE,
)
private val sensitive = Regex(
    """(?:^|[-_. /])(?:sk[-_]|pk[-_]|gh[opusr]_|github_pat_|xox[a-z]-|eyJ|ah[dp]\.|AKIA|bearer|basic |api[-_]?key|token|password|secret)|[A-Za-z0-9]{32,}""",
    RegexOption.IGNORE_CASE,
)

// Some DSH models are [provider, model] tuples. Never fall back to rendering a JSON payload.
internal fun reportedModel(raw: String?): String? {
    if (raw == null || raw.length !in 1..256) return null
    val trimmed = raw.trim()
    val name = if (trimmed.startsWith('[')) {
        val tuple = runCatching { Json.parseToJsonElement(trimmed) }.getOrNull() as? JsonArray ?: return null
        if (tuple.size != 2 || tuple.any { it !is JsonPrimitive || !it.isString }) return null
        (tuple[1] as JsonPrimitive).content
    } else trimmed
    if (name.length !in 1..96 || (!modelId.matches(name) && !modelName.matches(name))) return null
    if (sensitive.containsMatchIn(name) || ".." in name) return null
    return name.takeUnless { it.substringAfterLast('/').lowercase() in modelPlaceholders }
}

private fun Double?.counter(): Long? =
    this?.takeIf { it in 0.0..9_007_199_254_740_991.0 && it % 1.0 == 0.0 }?.toLong()

private fun UsageData?.reported(model: String?) = ReportedUsage(
    model = reportedModel(model),
    serviceTier = this?.serviceTier?.takeIf { it.length <= 16 && it.lowercase() in tiers },
    input = this?.inputTokens.counter(),
    output = this?.outputTokens.counter(),
    cacheRead = this?.cacheReadInputTokens.counter(),
    cacheWrite = this?.cacheCreationInputTokens.counter(),
).takeIf { it.hasData }

private fun RoundModelUsage.reported(model: String) = ReportedUsage(
    model = reportedModel(model),
    serviceTier = null,
    input = inputTokens.counter(),
    output = outputTokens.counter(),
    cacheRead = cacheReadInputTokens.counter(),
    cacheWrite = cacheCreationInputTokens.counter(),
)

private fun UsageData?.isChildOrUnknownScope(): Boolean = when (this?.scopeRole?.lowercase()) {
    null, "main", "root", "parent" -> false
    else -> true
}

private fun RoundSummary.report(): UsageReport? {
    if (usage.isChildOrUnknownScope()) return null
    val scope = when {
        !provider.equals("codex", ignoreCase = true) -> ReportScope.ROUND
        usage?.codexSource == CodexUsageSource.LAST -> ReportScope.CODEX_LAST
        usage?.codexSource == CodexUsageSource.TOTAL -> ReportScope.CODEX_TOTAL
        else -> ReportScope.CODEX
    }
    val totals = usage.reported(null)
    val models = modelUsage.entries.take(MAX_MODELS).mapNotNull { (model, usage) ->
        usage.reported(model).takeIf { it.hasData }
    }
    if (totals == null && models.isEmpty()) return null
    // Codex echoes the same counters per model, without the top-level cache fields.
    val only = models.singleOrNull()?.takeIf { modelUsage.size == 1 }
    if (only != null) {
        if (totals == null) return UsageReport(scope, only)
        if (only.input == totals.input && only.output == totals.output &&
            (only.cacheRead == null || only.cacheRead == totals.cacheRead) &&
            (only.cacheWrite == null || only.cacheWrite == totals.cacheWrite)
        ) {
            return UsageReport(scope, totals.copy(model = only.model))
        }
    }
    return UsageReport(scope, totals, models, (modelUsage.size - MAX_MODELS).coerceAtLeast(0))
}

/**
 * The response aggregate can span multiple messages and inherits the first service tier.
 * Keep individual fields and the provider's report separate, even on the group's first row.
 */
internal fun messageUsageReports(
    block: VisibleChatBlock,
    aggregate: AggregatedAssistantMeta?,
): List<UsageReport> {
    if (visibleBlockRole(block) != "assistant") return emptyList()
    if (block is CliOutputBlock && block.source != "assistant") return emptyList()
    val ownSummary = when (block) {
        is AgentTextBlock -> block.roundSummary
        is AgentReasoningBlock -> block.roundSummary
        is CodexReviewBlock -> block.roundSummary
        is CliOutputBlock -> block.roundSummary
        is GeneratedImageBlock -> block.roundSummary
        // Projected tools may be retained after the underlying metadata changes.
        else -> null
    }
    val summary = (aggregate?.roundSummary ?: ownSummary)?.report()
    val message = when (block) {
        is AgentTextBlock, is AgentReasoningBlock, is CodexReviewBlock, is CliOutputBlock ->
            messageMetadataForBlock(block)
        else -> null
    }
    return buildList {
        if (message != null && (message.model != null || message.usage != null) && !message.usage.isChildOrUnknownScope()) {
            message.usage.reported(message.model)?.let { add(UsageReport(ReportScope.MESSAGE, it)) }
        }
        // A collapsed tool group has no member metadata in the transcript projection.
        if (block is ToolGroupBlock && summary == null && aggregate?.turnCount == 1 &&
            !aggregate.usage.isChildOrUnknownScope()
        ) {
            aggregate.usage.reported(aggregate.model)?.let { add(UsageReport(ReportScope.ASSOCIATED, it)) }
        }
        summary?.let(::add)
    }
}

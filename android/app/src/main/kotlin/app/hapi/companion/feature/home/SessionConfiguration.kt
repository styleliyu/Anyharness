package app.hapi.companion.feature.home

import app.hapi.companion.feature.settings.AppDiagnosticsLog
import app.hapi.protocol.wire.SessionSummary
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

private val effortNames = mapOf(
    "off" to "关闭", "none" to "关闭", "minimal" to "极低", "low" to "低",
    "medium" to "中", "high" to "高", "xhigh" to "极高", "max" to "最高",
)
private val tierNames = mapOf("fast" to "Fast", "standard" to "标准")
private val words = Regex("\\s+")
private val configurationCharacters = Regex("[\\p{L}\\p{N}\\p{M}._+() /:-]+")
private val sensitivePrefix = Regex(
    "(?:^|[ /:(_+.-])(?:[sp]k[-_]|gh[pousr]_|github_pat_|xox[a-z]-|ah[dp]\\.|AKIA[A-Z0-9]{12}|bearer |basic |" +
        "(?:token|password|api[-_]?key|secret|authorization)[: ])",
    RegexOption.IGNORE_CASE,
)

// DeepSeek may report [provider, model]. Keep only the explicit model name.
// A model slug's suffix is not evidence of a separate reasoning or tier setting.
private fun modelIdentifier(raw: String): String? {
    if (!raw.startsWith('[')) return raw
    val tuple = try {
        Json.parseToJsonElement(raw) as? JsonArray
    } catch (_: IllegalArgumentException) {
        null
    } ?: return null
    if (tuple.size != 2 || tuple.any { it !is JsonPrimitive || !it.isString }) return null
    return (tuple[1] as JsonPrimitive).content.trim()
}

internal enum class ConfigurationField(val title: String, val names: Map<String, String> = emptyMap()) {
    MODEL("模型"), EFFORT("推理", effortNames), TIER("服务", tierNames),
}

internal data class ConfigurationOption(val field: ConfigurationField, val value: String?) {
    val label: String = when {
        value == null -> "未上报"
        value == "未上报" || value in field.names.values -> "「$value」"
        field == ConfigurationField.EFFORT && (value == "off" || value == "none") -> "关闭（$value）"
        else -> field.names[value] ?: value
    }
}

// A missing field has a selectable option. Redacted or shortened values never do.
internal data class ConfigurationSetting(val text: String?, val option: ConfigurationOption?) {
    val display get() = when {
        text == null -> null
        option?.field == ConfigurationField.EFFORT && (option.value == "off" || option.value == "none") -> "关闭"
        else -> option?.label ?: text
    }
}

private val excludedSetting = ConfigurationSetting(null, null)

private fun safeSetting(raw: String?, field: ConfigurationField): ConfigurationSetting {
    if (raw != null && raw.length > 512) return excludedSetting
    if (raw.isNullOrBlank()) return ConfigurationSetting(null, ConfigurationOption(field, null))
    val model = field == ConfigurationField.MODEL
    val trimmed = raw.trim()
    val value = (if (model) modelIdentifier(trimmed) else trimmed) ?: return excludedSetting
    if (value.isEmpty() || !configurationCharacters.matches(value) || value.startsWith('/') ||
        value.contains(":/") || value.contains("../") || sensitivePrefix.containsMatchIn(value) ||
        AppDiagnosticsLog.redactSecrets(value) != value
    ) return excludedSetting
    val limit = if (model) 72 else 32
    if (value.length > limit) {
        return ConfigurationSetting(value.take(limit - 1).dropLastWhile { it.isHighSurrogate() } + "…", null)
    }
    val key = value.lowercase().takeIf { it in field.names } ?: value
    return ConfigurationSetting(value, ConfigurationOption(field, key))
}

internal data class SessionConfiguration(
    private val modelSetting: ConfigurationSetting,
    private val effortSetting: ConfigurationSetting,
    private val tierSetting: ConfigurationSetting,
) {
    val model get() = modelSetting.text
    private val effort get() = effortSetting.text
    private val tier get() = tierSetting.text
    val reasoningLabel = effort?.let { effortNames[it.lowercase()] ?: it }
    val tierLabel = tier?.let { tierNames[it.lowercase()] ?: it }
    val description = listOfNotNull(
        modelSetting.display?.let { "模型 $it" },
        effortSetting.display?.let { "推理 $it" },
        tierSetting.display?.let { "服务 $it" },
    ).joinToString(" · ").ifEmpty { "暂无可显示的设置" }

    fun option(field: ConfigurationField) = when (field) {
        ConfigurationField.MODEL -> modelSetting.option
        ConfigurationField.EFFORT -> effortSetting.option
        ConfigurationField.TIER -> tierSetting.option
    }

    fun matchesTerm(term: String): Boolean = when {
        term in tierNames || term in tierNames.values -> tierLabel == (tierNames[term] ?: term)
        term in effortNames || term in effortNames.values -> reasoningLabel == (effortNames[term] ?: term)
        else -> model?.contains(term, true) == true || effort?.contains(term, true) == true ||
            tier?.contains(term, true) == true
    }
}

private fun SessionSummary.reportedReasoning(): String? =
    if (metadata?.flavor.equals("codex", ignoreCase = true)) {
        modelReasoningEffort?.takeIf { it.isNotBlank() } ?: effort
    } else {
        effort?.takeIf { it.isNotBlank() } ?: modelReasoningEffort
    }

internal fun SessionSummary.sessionConfiguration() = SessionConfiguration(
    safeSetting(model, ConfigurationField.MODEL),
    safeSetting(reportedReasoning(), ConfigurationField.EFFORT),
    safeSetting(serviceTier, ConfigurationField.TIER),
)

// Keep only the current sheet's inputs. Message timestamps, titles and row order change
// independently of settings and must not force another round of JSON parsing and redaction.
internal class SessionConfigurationIndex {
    private data class Input(val model: String?, val effort: String?, val tier: String?) {
        fun matches(row: SessionSummary) =
            model == row.model && effort == row.reportedReasoning() && tier == row.serviceTier
    }

    private var inputs = emptyMap<String, Input>()
    private var settings = emptyMap<String, SessionConfiguration>()

    fun update(sessions: List<SessionSummary>): Map<String, SessionConfiguration> {
        if (inputs.size == sessions.size && sessions.all { inputs[it.id]?.matches(it) == true }) return settings
        val next = HashMap<String, Input>(sessions.size)
        val parsed = HashMap<Input, SessionConfiguration>()
        val result = HashMap<String, SessionConfiguration>(sessions.size)
        for (row in sessions) {
            val previous = inputs[row.id]?.takeIf { it.matches(row) }
            val input = previous ?: Input(row.model, row.reportedReasoning(), row.serviceTier)
            next[row.id] = input
            result[row.id] = parsed.getOrPut(input) {
                if (previous == null) row.sessionConfiguration() else settings.getValue(row.id)
            }
        }
        inputs = next
        settings = result
        return result
    }
}

internal class ConfigurationChoices(
    val counts: Map<ConfigurationOption, Int>,
    val excluded: Int,
    current: ConfigurationOption?,
) {
    private val ordered = counts.keys.sortedWith(
        compareByDescending<ConfigurationOption> { it == current }.thenByDescending { it.value == null }.thenBy { it.label },
    )

    fun options(query: String): List<ConfigurationOption> {
        val text = query.trim()
        if (text.isEmpty()) return ordered
        return ordered.filter { it.label.contains(text, true) || it.value?.contains(text, true) == true }
    }
}

internal class SessionConfigurationSearch(
    query: String,
    private val exact: Map<ConfigurationField, ConfigurationOption> = emptyMap(),
) {
    private val terms = query.trim().lowercase().split(words).filter { it.isNotEmpty() }

    fun matches(configuration: SessionConfiguration): Boolean = matchesExcept(configuration, null)

    private fun matchesExcept(configuration: SessionConfiguration, skip: ConfigurationField?): Boolean =
        exact.all { (field, option) -> field == skip || configuration.option(field) == option } &&
            terms.all(configuration::matchesTerm)

    // Ignore the field being changed so users can switch values without resetting other conditions.
    fun choices(field: ConfigurationField, configurations: Sequence<SessionConfiguration>): ConfigurationChoices {
        val counts = mutableMapOf<ConfigurationOption, Int>()
        exact[field]?.let { counts[it] = 0 }
        var excluded = 0
        for (configuration in configurations) {
            if (!matchesExcept(configuration, field)) continue
            val option = configuration.option(field)
            if (option == null) excluded++ else counts[option] = (counts[option] ?: 0) + 1
        }
        return ConfigurationChoices(counts, excluded, exact[field])
    }
}

internal fun WorkbenchRows.configurationWindows(searching: Boolean): List<SessionSummary> =
    if (searching) search.map { it.session }.filter(::isSubstantiveSession)
    else scheduled + pending + running + history

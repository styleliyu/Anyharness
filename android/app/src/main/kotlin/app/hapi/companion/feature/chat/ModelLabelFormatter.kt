package app.hapi.companion.feature.chat

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Formats raw model identifiers into concise, human-readable labels for the
 * chat composer model capsule and model picker (v0.14.0 Stage 3).
 *
 * Handles:
 * - DSH JSON tuple IDs such as `["deepseek-official","deepseek-v4-pro"]` -> `DeepSeek-V4-Pro`
 * - `provider/model-id` strings -> concise model display name
 * - Clean human labels (e.g. `Claude Opus 4.6 (Thinking)`) preserved verbatim
 */
internal object ModelLabelFormatter {
    private val KNOWN_EXACT: Map<String, String> = mapOf(
        "deepseek-v4-pro" to "DeepSeek-V4-Pro",
        "deepseek-v4.1-flash" to "DeepSeek-V4.1-Flash",
        "deepseek-v4-flash" to "DeepSeek-V4-Flash",
        "deepseek-flash" to "DeepSeek-V4.1-Flash",
        "deepseek-chat" to "DeepSeek-Chat",
        "deepseek-reasoner" to "DeepSeek-Reasoner",
        "deepseek-r1" to "DeepSeek-R1",
        "deepseek-v3" to "DeepSeek-V3",
    )

    fun formatModelLabel(raw: String?, flavor: String? = null): String? {
        val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        // Extract model id from JSON array tuple e.g. ["deepseek-official","deepseek-v4-pro"]
        val extracted = extractTupleModelId(trimmed) ?: trimmed
        // Already human-readable label (e.g. "Claude Opus 4.6 (Thinking)", "Gemini 3.1 Pro (High)")
        if (extracted.contains(' ') && !extracted.startsWith('[')) {
            return extracted
        }
        val bare = extracted.substringAfterLast('/').trim().trim('"', '\'')
        if (bare.isEmpty()) return null
        val lower = bare.lowercase()
        KNOWN_EXACT[lower]?.let { return it }

        return when {
            lower.startsWith("deepseek-") -> {
                val suffix = bare.removePrefix(bare.substring(0, "deepseek-".length))
                "DeepSeek-" + suffix.split('-').filter { it.isNotEmpty() }.joinToString("-") { beautifyToken(it) }
            }
            flavor == "dsh" && bare.contains('-') -> {
                bare.split('-').filter { it.isNotEmpty() }.joinToString("-") { beautifyToken(it) }
            }
            else -> bare
        }
    }

    private fun extractTupleModelId(raw: String): String? {
        if (!raw.startsWith('[') || !raw.endsWith(']')) return null
        val parsed = runCatching { Json.parseToJsonElement(raw) }.getOrNull() as? JsonArray ?: return null
        val strings = parsed.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
        return strings.lastOrNull()
    }

    private fun beautifyToken(token: String): String {
        val lower = token.lowercase()
        return when {
            lower == "pro" -> "Pro"
            lower == "flash" -> "Flash"
            lower == "mini" -> "Mini"
            lower == "max" -> "Max"
            lower == "chat" -> "Chat"
            lower == "coder" -> "Coder"
            lower == "reasoner" -> "Reasoner"
            lower == "official" -> "Official"
            lower.startsWith("v") && lower.length >= 2 && lower[1].isDigit() -> "V" + lower.substring(1)
            lower.startsWith("r") && lower.length >= 2 && lower[1].isDigit() -> "R" + lower.substring(1)
            else -> token.replaceFirstChar { it.uppercaseChar() }
        }
    }
}

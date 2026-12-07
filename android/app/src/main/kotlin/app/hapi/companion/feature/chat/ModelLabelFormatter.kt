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

    private val AGY_COMPOSITE_RE = Regex(
        "^(gemini-.+|claude-.+|gpt-oss-.+)-(low|medium|high|xhigh|max)$",
        RegexOption.IGNORE_CASE,
    )

    private val EFFORT_ZH: Map<String, String> = mapOf(
        "low" to "低",
        "medium" to "中",
        "high" to "高",
        "xhigh" to "极高",
        "max" to "最高",
    )

    /** Split AGY composite slug such as `gemini-4-neon-high` into (`gemini-4-neon`, `high`). */
    fun splitAgyCompositeModel(raw: String?): Pair<String?, String?> {
        val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null to null
        if (trimmed.equals("auto", ignoreCase = true) || trimmed.equals("default", ignoreCase = true)) {
            return null to null
        }
        val match = AGY_COMPOSITE_RE.matchEntire(trimmed)
        return if (match != null) {
            match.groupValues[1] to match.groupValues[2].lowercase()
        } else {
            trimmed to null
        }
    }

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

        // Split effort suffix for AGY/Gemini/Claude/GPT-OSS slugs so pill never shows raw `gemini-4-neon-me...` (B10).
        val (baseSlug, embeddedEffort) = splitAgyCompositeModel(bare)
        val effectiveSlug = baseSlug ?: bare
        val effectiveLower = effectiveSlug.lowercase()

        val formattedBase = when {
            effectiveLower.startsWith("deepseek-") -> {
                val suffix = effectiveSlug.removePrefix(effectiveSlug.substring(0, "deepseek-".length))
                "DeepSeek-" + suffix.split('-').filter { it.isNotEmpty() }.joinToString("-") { beautifyToken(it) }
            }
            effectiveLower.startsWith("gemini-") -> {
                val parts = effectiveSlug.removePrefix(effectiveSlug.substring(0, "gemini-".length))
                    .split('-').filter { it.isNotEmpty() }
                "Gemini " + parts.joinToString(" ") { beautifyToken(it) }
            }
            effectiveLower.startsWith("claude-") -> {
                val parts = effectiveSlug.removePrefix(effectiveSlug.substring(0, "claude-".length))
                    .split('-').filter { it.isNotEmpty() }
                // Merge adjacent numeric major-minor tokens like `4`, `6` -> `4.6`
                val merged = ArrayList<String>()
                var idx = 0
                while (idx < parts.size) {
                    val cur = parts[idx]
                    val next = parts.getOrNull(idx + 1)
                    if (cur.all(Char::isDigit) && next != null && next.all(Char::isDigit) && next.length <= 2) {
                        merged.add("$cur.$next")
                        idx += 2
                    } else if (cur.equals("thinking", ignoreCase = true)) {
                        merged.add("(Thinking)")
                        idx += 1
                    } else {
                        merged.add(beautifyToken(cur))
                        idx += 1
                    }
                }
                "Claude " + merged.joinToString(" ")
            }
            effectiveLower.startsWith("gpt-oss-") -> {
                val rest = effectiveSlug.removePrefix(effectiveSlug.substring(0, "gpt-oss-".length))
                    .split('-').filter { it.isNotEmpty() }
                    .joinToString(" ") { it.uppercase() }
                "GPT-OSS $rest"
            }
            effectiveLower.startsWith("gpt-") -> {
                val rest = effectiveSlug.removePrefix(effectiveSlug.substring(0, "gpt-".length))
                    .split('-').filter { it.isNotEmpty() }
                    .joinToString("-") { beautifyToken(it) }
                "GPT-$rest"
            }
            flavor == "dsh" && effectiveSlug.contains('-') -> {
                effectiveSlug.split('-').filter { it.isNotEmpty() }.joinToString("-") { beautifyToken(it) }
            }
            else -> effectiveSlug
        }

        val effortLabel = embeddedEffort?.let(EFFORT_ZH::get)
        return if (effortLabel != null) "$formattedBase · $effortLabel" else formattedBase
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
            lower == "lite" -> "Lite"
            lower == "mini" -> "Mini"
            lower == "max" -> "Max"
            lower == "chat" -> "Chat"
            lower == "coder" -> "Coder"
            lower == "codex" -> "Codex"
            lower == "neon" -> "Neon"
            lower == "argon" -> "Argon"
            lower == "opus" -> "Opus"
            lower == "sonnet" -> "Sonnet"
            lower == "haiku" -> "Haiku"
            lower == "reasoner" -> "Reasoner"
            lower == "official" -> "Official"
            lower == "preview" -> "Preview"
            lower.startsWith("v") && lower.length >= 2 && lower[1].isDigit() -> "V" + lower.substring(1)
            lower.startsWith("r") && lower.length >= 2 && lower[1].isDigit() -> "R" + lower.substring(1)
            else -> token.replaceFirstChar { it.uppercaseChar() }
        }
    }
}

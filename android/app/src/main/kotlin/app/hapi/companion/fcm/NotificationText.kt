package app.hapi.companion.fcm

import app.hapi.companion.feature.settings.AppDiagnosticsLog

private val addressOrDiagnostic = Regex(
    """(?i)://|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost:\d+|\bHTTP(?:/[\d.]+)?\s+[45]\d\d\b|\b(?:token|api[_-]?key|password)\s*[:=]|\b\w+(?:Exception|Error):""",
)
private val absolutePath = Regex("""^(?:[a-zA-Z]:[/\\]|[/\\]|~/)""")
private val embeddedPath = Regex("""(?:[a-zA-Z]:[/\\]|\\\\|(?:\s|[：:])(?:~/|/)[^/\s])""")
private val controlCharacters = Regex("""[\p{Cc}\u202a-\u202e\u2066-\u2069]""")

/** Display only. Routing and permission checks always use the original identifiers. */
internal fun notificationTitle(sessionId: String?, vararg candidates: String?): String =
    candidates.firstNotNullOfOrNull { raw ->
        if (raw.isNullOrBlank()) return@firstNotNullOfOrNull null
        val line = raw.take(512).lineSequence().first().trim()
        if (line.isBlank() || addressOrDiagnostic.containsMatchIn(line)) return@firstNotNullOfOrNull null
        val label = if (absolutePath.containsMatchIn(line)) {
            if (raw.length > 512) return@firstNotNullOfOrNull null
            line.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        } else line
        val text = controlCharacters.replace(label, " ").trim()
        if (text.isBlank() || embeddedPath.containsMatchIn(text) || text.endsWith(':') ||
            text.containsSessionId(sessionId) || AppDiagnosticsLog.redactSecrets(text) != text
        ) return@firstNotNullOfOrNull null
        if (text.length <= 72) text else text.take(if (text[71].isHighSurrogate()) 71 else 72).trimEnd() + "…"
    } ?: "AnyHarness"

private fun String.containsSessionId(id: String?): Boolean {
    if (id.isNullOrBlank()) return false
    if (equals(id, true) || (id.length >= 6 && contains(id, true))) return true
    val suffix = removePrefix("Session ").removePrefix("会话 ").removePrefix("窗口 ").trimEnd('…')
    return suffix == id || (suffix.length >= 6 && id.startsWith(suffix, ignoreCase = true))
}

internal fun notificationPreview(body: String, sessionId: String): String? =
    body.trim().takeIf { text ->
        text.isNotEmpty() && !text.containsSessionId(sessionId) &&
            !addressOrDiagnostic.containsMatchIn(text) && !absolutePath.containsMatchIn(text) &&
            !embeddedPath.containsMatchIn(text) && AppDiagnosticsLog.redactSecrets(text) == text
    }

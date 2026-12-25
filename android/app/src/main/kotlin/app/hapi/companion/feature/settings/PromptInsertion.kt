package app.hapi.companion.feature.settings

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary

internal fun promptScope(hubUrl: String, namespace: String?, machineId: String?, path: String?): PromptScope? {
    if (hubUrl.isBlank() || namespace.isNullOrBlank() || machineId.isNullOrBlank() || path.isNullOrBlank()) return null
    return PromptScope(hubUrl, namespace, machineId, path)
}

internal fun Session.promptScope(hubUrl: String, account: String?, latest: SessionSummary?): PromptScope? {
    val meta = metadata ?: return null
    if (namespace != account || latest?.id != id || latest.metadataVersion != metadataVersion ||
        latest.metadata?.machineId != meta.machineId || latest.metadata?.path != meta.path) return null
    return promptScope(hubUrl, namespace, meta.machineId, meta.path)
}

/** Insert at the active end of a selection without deleting any selected text. */
internal fun insertPrompt(text: String, caret: Int, body: String): TextFieldValue {
    var at = if (caret < 0) text.length else caret.coerceAtMost(text.length)
    if (at in 1 until text.length && text[at - 1].isHighSurrogate() && text[at].isLowSurrogate()) at++
    if (body.isBlank()) return TextFieldValue(text, TextRange(at))
    val before = if (at > 0 && text[at - 1] != '\n' && !body.startsWith('\n')) "\n" else ""
    val after = if (at < text.length && text[at] != '\n' && !body.endsWith('\n')) "\n" else ""
    val result = text.substring(0, at) + before + body + after + text.substring(at)
    return TextFieldValue(result, TextRange(at + before.length + body.length))
}

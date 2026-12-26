package app.hapi.companion.feature.home

import app.hapi.companion.ui.components.CLIPBOARD_TEXT_LIMIT
import app.hapi.protocol.wire.SessionSummary
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal class ActivityHandoff(val sections: List<String>) {
    val text = sections.joinToString("\n\n")
}

private val handoffTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss xxx", Locale.ROOT)
private val latestTime = DateTimeFormatter.ofPattern("MM-dd HH:mm:ss", Locale.ROOT)

// A mirrored session's summary can contain its last user message. Only use a
// title corroborated by the session name, never a directory or ID fallback.
private fun ComputerWindow.handoffTitle(session: SessionSummary?): String? {
    val name = suppliedTitle ?: return null
    val metadata = session?.metadata ?: return null
    if (metadata.name?.trim() != name || (machineId != null && metadata.machineId != machineId)) return null
    if (name.mentionsActivityId(id) || name.mentionsActivityId(metadata.machineId) || name.mentionsActivityId(machine) ||
        name.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }) return null
    val directory = path ?: metadata.path
    if (directory.isNotBlank() && (name == displayNameForPath(directory) ||
            name.replace('\\', '/').contains(normalizeDirectoryPath(directory), ignoreCase = true))) return null
    return name
}

internal fun ComputerActivity.handoff(
    sessions: List<SessionSummary>,
    hideTitles: Boolean,
    zone: ZoneId = ZoneId.systemDefault(),
): ActivityHandoff? {
    val rows = windows
    if (rows.isEmpty()) return null
    val known = if (hideTitles) emptyMap() else sessions.associateBy { it.id }
    fun timestamp(ms: Long) = Instant.ofEpochMilli(ms).atZone(zone)
    val heading = buildString {
        appendLine(if (filtered) "任务回顾 · 筛选结果" else "任务回顾")
        appendLine("${timestamp(since).format(handoffTime)} 至 ${timestamp(until).format(handoffTime)}")
        appendLine("${rows.size} 个窗口 · ${rows.sumOf { it.turns.size }} 轮")
        appendLine("累计执行 ${activityDuration(rows.sumOf { it.executionMs })} · 等待 ${activityDuration(rows.sumOf { it.waitingMs })}")
        append("按窗口累计，执行时长已扣除有记录的等待。")
    }
    val sections = mutableListOf(heading)
    var length = heading.length
    for ((index, window) in rows.withIndex()) {
        val title = if (hideTitles) null else window.handoffTitle(known[window.id])
        if (title != null && title.length > CLIPBOARD_TEXT_LIMIT) return null
        val block = buildString {
            appendLine(if (title == null) "窗口 ${index + 1}" else "${index + 1}. $title")
            appendLine("${window.turns.size} 轮 · 执行 ${activityDuration(window.executionMs)} · 等待 ${activityDuration(window.waitingMs)}")
            append("末次 ${timestamp(window.latestAt).format(latestTime)} · ${window.turns.first().ending}")
        }
        length += 2 + block.length
        if (length > CLIPBOARD_TEXT_LIMIT) return null
        sections.add(block)
    }
    return ActivityHandoff(sections)
}

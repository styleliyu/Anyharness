package app.hapi.companion.feature.home

import app.hapi.protocol.wire.AgentActivityResponse
import app.hapi.protocol.wire.AgentActivitySession
import app.hapi.protocol.wire.AgentActivityTurn
import app.hapi.protocol.wire.SessionSummary

internal enum class ActivityOrder(val label: String) {
    RECENT("最近活动"),
    EXECUTION("执行最长"),
    WAITING("等待最长"),
}

internal data class ComputerActivity(
    val since: Long,
    val until: Long,
    val windows: List<ComputerWindow>,
    val filtered: Boolean = false,
) {
    fun select(
        query: String,
        order: ActivityOrder = ActivityOrder.RECENT,
        waitingOnly: Boolean = false,
        directory: ActivityDirectory? = null,
    ): ComputerActivity {
        val restricted = directory != null || waitingOnly || query.isNotBlank()
        if (!restricted && order == ActivityOrder.RECENT) return this
        val matches = if (!restricted) windows else windows.filter { row ->
            (directory == null || directory.includes(row)) && (!waitingOnly || row.waitingMs > 0L) && row.matches(query)
        }
        val sorted = when (order) {
            ActivityOrder.RECENT -> matches
            ActivityOrder.EXECUTION -> matches.sortedByDescending { it.executionMs }
            ActivityOrder.WAITING -> matches.sortedByDescending { it.waitingMs }
        }
        return copy(windows = sorted, filtered = filtered || restricted)
    }
}

private val activityDrivePath = Regex("^[a-zA-Z]:/")
private val activityPathInLabel = Regex("""[a-zA-Z]:/|(?:^|[\s(（])/\S""")

private fun activityPath(raw: String): String? {
    val path = raw.trim().replace('\\', '/')
    return path.takeIf { activityDrivePath.containsMatchIn(it) || (it.startsWith('/') && !it.startsWith("//")) }
}

internal fun String.mentionsActivityId(raw: String?): Boolean {
    val id = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return false
    if (equals(id, true) || equals("窗口 ${id.take(8)}", true)) return true
    // Short identifiers can also be ordinary words in a title, e.g. "Build UI".
    val distinct = id.length >= 8 || (id.length >= 3 && id.any { it in "._:-" })
    return distinct && contains(id, ignoreCase = true)
}

private fun AgentActivitySession.label(value: String?): String? {
    val text = value?.trim()?.takeIf { it.isNotBlank() } ?: return null
    if (text.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }) return null
    if (text.mentionsActivityId(id) || text.mentionsActivityId(agentSessionId) || text.mentionsActivityId(machineId)) return null
    val normalized = text.replace('\\', '/')
    val location = path?.trim()?.replace('\\', '/')
    if (activityPathInLabel.containsMatchIn(normalized) ||
        (location != null && location.length > 1 && normalized.contains(location, ignoreCase = true))) return null
    return text
}

internal data class ActivityDirectory(val machineId: String, val path: String, val machine: String?, val name: String?) {
    private val pathKey = directoryKey("", path)

    fun includes(row: ComputerWindow): Boolean =
        machineId == row.machineId && row.path?.let(::activityPath)?.let { directoryKey("", it) } == pathKey
}

internal data class ComputerWindow(
    val id: String,
    val suppliedTitle: String?,
    val flavor: String?,
    val machineId: String?,
    val machine: String?,
    val path: String?,
    val directoryName: String?,
    val turns: List<ComputerTurn>,
    val executionMs: Long,
    val waitingMs: Long,
    val ordinal: Int = 0,
) {
    val title = suppliedTitle ?: directoryName ?: "窗口 $ordinal"
    val latestAt get() = turns.first().end
    val directory: ActivityDirectory? get() {
        if (machineId.isNullOrBlank()) return null
        val knownPath = path?.let(::activityPath) ?: return null
        return ActivityDirectory(machineId, knownPath, machine, directoryName)
    }

    fun matches(query: String): Boolean {
        val term = query.trim()
        if (term.isEmpty()) return true
        val agent = when (flavor?.lowercase()) {
            "agy" -> "AGY Antigravity"
            "dsh" -> "DSH DeepSeek Harness"
            else -> agentDisplayName(flavor)
        }
        return title.contains(term, true) || path?.replace('\\', '/')?.contains(term.replace('\\', '/'), true) == true ||
            machine?.contains(term, true) == true || agent.contains(term, true)
    }

    fun canOpen(session: SessionSummary?): Boolean {
        if (session == null || session.id != id || !isSubstantiveSession(session)) return false
        if (path != null && directoryKey("", path) != directoryKey("", session.metadata?.path ?: return false)) return false
        return machineId == null || session.metadata?.machineId == machineId
    }
}

internal data class ComputerTurn(
    val start: Long,
    val end: Long,
    val source: String,
    val ending: String,
    val waitingMs: Long,
    val waitKinds: List<String>,
) {
    val executionMs get() = end - start - waitingMs
}

private data class Span(val start: Long, val end: Long) {
    val length get() = end - start
}

// Merging two sessions can leave overlapping turns. Keep individual rows for
// inspection but measure the union. Prefix sums also avoid a turns × waits scan.
private class Coverage(spans: List<Span>) {
    val merged = buildList<Span> {
        for (span in spans.sortedBy { it.start }) {
            val last = lastOrNull()
            if (last == null || span.start > last.end) add(span)
            else if (span.end > last.end) set(lastIndex, last.copy(end = span.end))
        }
    }
    private val prefix = merged.runningFold(0L) { sum, span -> sum + span.length }

    private fun before(at: Long): Long {
        val index = merged.binarySearchBy(at) { it.start }
        if (index >= 0) return prefix[index]
        val previous = -index - 2
        if (previous < 0) return 0L
        val span = merged[previous]
        return prefix[previous] + (minOf(at, span.end) - span.start)
    }

    fun within(span: Span) = before(span.end) - before(span.start)
}

internal fun AgentActivityResponse.computerActivity(): ComputerActivity {
    val from = since.coerceAtLeast(0L)
    val to = minOf(until, generatedAt)
    val windows = sessions.mapNotNull { it.review(from, to) }.sortedWith(
        compareByDescending<ComputerWindow> { it.latestAt }
            .thenByDescending { it.turns.first().start }.thenBy { it.id },
    )
    // Assign anonymous labels before filtering, so sort and search cannot renumber them.
    return ComputerActivity(from, to, windows.mapIndexed { index, row ->
        if (row.suppliedTitle == null && row.directoryName == null) row.copy(ordinal = index + 1) else row
    })
}

private fun AgentActivitySession.review(from: Long, to: Long): ComputerWindow? {
    fun clip(start: Long, end: Long?): Span? {
        val left = maxOf(start, from)
        val right = minOf(end ?: to, to)
        return if (left < right) Span(left, right) else null
    }
    if (id.isBlank()) return null
    val rounds = turns.mapNotNull { turn -> clip(turn.start, turn.end)?.let { it to turn } }
    if (rounds.isEmpty()) return null
    val work = Coverage(rounds.map { it.first }).merged
    val byKind = waits.mapNotNull { wait ->
        val span = clip(wait.start, wait.end) ?: return@mapNotNull null
        val label = when (wait.kind) {
            "permission" -> "审批"
            "input" -> "回答"
            else -> "其他"
        }
        label to span
    }.groupBy({ it.first }, { it.second }).mapValues { Coverage(it.value) }
    val waiting = byKind.values.singleOrNull() ?: Coverage(byKind.values.flatMap { it.merged })
    val waitingMs = work.sumOf(waiting::within)
    val details = rounds.map { (span, turn) ->
        ComputerTurn(
            start = span.start,
            end = span.end,
            source = when {
                turn.start < from -> "从区间前延续"
                turn.startedBy == "hub_prompt" -> "电脑收到指令"
                turn.startedBy == "agent" -> "Agent 开始执行"
                turn.startedBy == "patch" -> "状态更新"
                else -> "开始执行"
            },
            ending = turn.endingAt(to),
            waitingMs = waiting.within(span),
            waitKinds = byKind.filterValues { it.within(span) > 0L }.keys.toList(),
        )
    }.sortedWith(compareByDescending<ComputerTurn> { it.end }.thenByDescending { it.start })
    return ComputerWindow(
        id = id,
        suppliedTitle = label(title),
        flavor = flavor,
        machineId = machineId,
        machine = label(machineName) ?: label(host),
        path = path?.takeIf { it.isNotBlank() },
        directoryName = path?.let(::activityPath)?.let(::displayNameForPath)?.takeUnless { '/' in it }?.let { label(it) },
        turns = details,
        executionMs = work.sumOf { it.length } - waitingMs,
        waitingMs = waitingMs,
    )
}

private fun AgentActivityTurn.endingAt(until: Long): String = when {
    (end ?: Long.MAX_VALUE) > until -> "当时未结束"
    endReason == "idle" -> "转为空闲"
    endReason == "session_end" -> "会话结束"
    endReason == "expired" -> "心跳超时"
    endReason == "hub_restart" -> "服务重启"
    else -> "本轮结束"
}

internal fun activityDuration(milliseconds: Long): String {
    val seconds = milliseconds / 1_000
    val minutes = seconds / 60
    val hours = minutes / 60
    return when {
        milliseconds <= 0 -> "0 秒"
        seconds < 1 -> "不足 1 秒"
        minutes < 1 -> "$seconds 秒"
        hours < 1 -> "$minutes 分" + if (seconds % 60 == 0L) "" else " ${seconds % 60} 秒"
        else -> "$hours 小时" + if (minutes % 60 == 0L) "" else " ${minutes % 60} 分"
    }
}

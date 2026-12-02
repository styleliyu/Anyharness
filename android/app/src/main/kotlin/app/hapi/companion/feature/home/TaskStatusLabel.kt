package app.hapi.companion.feature.home

import androidx.compose.ui.graphics.Color
import app.hapi.protocol.wire.HarnessTaskStatus
import app.hapi.protocol.wire.SessionSummary

/** Unified visual tokens matching DESIGN.md §4.1 and docs/anyharness/design/. */
internal object AnyHarnessColors {
    val Amber = Color(0xFFF59E0B)
    val AmberTint = Color(0x28F59E0B)
    val IceBlue = Color(0xFF60A5FA)
    val IceBlueTint = Color(0x2860A5FA)
    val Emerald = Color(0xFF34D399)
    val EmeraldTint = Color(0x2434D399)
    val CoralRed = Color(0xFFF87171)
    val CoralRedTint = Color(0x38993238)
    val MutedSlate = Color(0xFF94A3B8)
    val OfflineGray = Color(0xFF6B7280)

    // Agent identity micro-badge colors
    val AgyTint = Color(0xFF818CF8)
    val CodexTint = Color(0xFF2DD4BF)
    val DshTint = Color(0xFF38BDF8)
    val OtherAgentTint = Color(0xFF94A3B8)

    // Frosted dark glass palette for the 5-state Dynamic Island
    val GlassSurface = Color(0xD614171C)
    val GlassSurfaceFallback = Color(0xEB14171C)
    val GlassCard = Color(0x22FFFFFF)
    val GlassSelectedCard = Color(0x2660A5FA)
    val GlassBorder = Color(0x24FFFFFF)
    val GlassInputBg = Color(0x1EFFFFFF)
    val GlassCodeBg = Color(0x660B0E13)
    val GlassDenyBg = Color(0x6B7F2B30)
    val GlassDenyBorder = Color(0x4DF87171)
    val GlassAllowBg = Color(0x7A1D4ED8)
    val GlassAllowBorder = Color(0x5960A5FA)
    val GlassSendBlue = Color(0xFF2563EB)
}

internal fun agentDisplayName(flavor: String?): String = when (flavor?.lowercase()) {
    "agy" -> "AGY"
    "codex" -> "Codex"
    "dsh" -> "DSH"
    "claude" -> "Claude"
    "cursor" -> "Cursor"
    "opencode" -> "OpenCode"
    "kimi" -> "Kimi"
    "copilot" -> "Copilot"
    "grok" -> "Grok"
    "pi" -> "Pi"
    null, "" -> "Agent"
    else -> flavor.replaceFirstChar { it.uppercase() }
}

internal fun agentBadgeColor(flavor: String?): Color = when (flavor?.lowercase()) {
    "agy" -> AnyHarnessColors.AgyTint
    "codex" -> AnyHarnessColors.CodexTint
    "dsh" -> AnyHarnessColors.DshTint
    else -> AnyHarnessColors.OtherAgentTint
}

internal data class SessionDisplayStatus(
    val label: String,
    val color: Color,
    val priority: Int,
)

internal fun sessionDisplayStatus(session: SessionSummary, offline: Boolean = false): SessionDisplayStatus = when {
    offline -> SessionDisplayStatus("电脑离线", AnyHarnessColors.OfflineGray, 4)
    session.active && "input" in session.pendingRequestKinds -> SessionDisplayStatus("等待输入", AnyHarnessColors.Amber, 0)
    session.active && session.pendingRequestsCount > 0 -> SessionDisplayStatus("等待审批", AnyHarnessColors.Amber, 0)
    session.active && session.thinking -> SessionDisplayStatus("执行中", AnyHarnessColors.IceBlue, 1)
    session.active -> SessionDisplayStatus("本轮结束", AnyHarnessColors.Emerald, 2)
    else -> SessionDisplayStatus("已停止", AnyHarnessColors.MutedSlate, 3)
}

internal fun sessionShortTitle(session: SessionSummary): String =
    session.metadata?.name?.takeIf { it.isNotBlank() }
        ?: session.metadata?.summary?.text?.takeIf { it.isNotBlank() }
        ?: sessionDirectoryName(session)
        ?: session.id.take(8)

internal fun sessionDirectoryPath(session: SessionSummary): String? =
    session.metadata?.worktree?.basePath?.takeIf { it.isNotBlank() }
        ?: session.metadata?.path?.takeIf { it.isNotBlank() }

internal fun sessionDirectoryName(session: SessionSummary): String? =
    sessionDirectoryPath(session)
        ?.trimEnd('/', '\\')
        ?.substringAfterLast('/')
        ?.substringAfterLast('\\')
        ?.takeIf { it.isNotBlank() }

internal fun isPathWithinDirectory(candidatePath: String, rootPath: String): Boolean {
    val normCandidate = candidatePath.replace('\\', '/').trimEnd('/')
    val normRoot = rootPath.replace('\\', '/').trimEnd('/')
    if (normRoot.isEmpty() || normCandidate.isEmpty()) return false
    val windows = normRoot.length >= 2 && normRoot[1] == ':' || normCandidate.length >= 2 && normCandidate[1] == ':'
    val left = if (windows) normCandidate.lowercase() else normCandidate
    val right = if (windows) normRoot.lowercase() else normRoot
    return left == right || left.startsWith("$right/")
}

/** Human-readable status labels with zero internal transaction jargon (FR-3.2). */
internal fun taskStatusLabel(status: HarnessTaskStatus?, offline: Boolean = false): String = when {
    offline || status?.phase == "offline" -> "电脑离线"
    status?.phase == "waiting" -> "等待审批"
    status?.phase == "collaborating" || status?.phase == "running" -> "执行中"
    status?.phase == "stopping" -> "已停止"
    status?.phase == "resuming" -> "执行中"
    status?.phase == "stopped" -> "已停止"
    status?.phase == "failed" -> "运行异常"
    status?.phase == "turn_finished" -> "本轮结束"
    status?.phase == "idle" -> "等待输入"
    else -> "等待输入"
}

package app.hapi.companion.feature.home

import androidx.compose.ui.graphics.Color
import app.hapi.protocol.wire.HarnessTaskStatus
import app.hapi.protocol.wire.SessionSummary

/** Claude Editorial unified visual tokens matching DESIGN.md #ds-claude. */
internal object AnyHarnessColors {
    val Terracotta = Color(0xFFB85C3D)
    val TerracottaDark = Color(0xFFD67A59)
    val TerracottaSoft = Color(0xFFE59A7C)
    val TerracottaTint = Color(0x22B85C3D)
    val Sage = Color(0xFF5E7763)
    val SageDark = Color(0xFF86AB8C)
    val SageTint = Color(0x225E7763)

    // Semantic aliases preserved for smooth cross-screen adoption
    val Amber = Color(0xFFB85C3D)
    val AmberTint = Color(0x22B85C3D)
    val IceBlue = Color(0xFF5E7763)
    val IceBlueTint = Color(0x225E7763)
    val Emerald = Color(0xFF5E7763)
    val EmeraldTint = Color(0x245E7763)
    val CoralRed = Color(0xFFA63D2F)
    val CoralRedTint = Color(0x28A63D2F)
    val MutedSlate = Color(0xFF8D877C)
    val OfflineGray = Color(0xFF787267)

    // Agent identity micro-badge colors (warm editorial palette, zero purple)
    val AgyTint = Color(0xFFB85C3D)
    val CodexTint = Color(0xFF4F6F5B)
    val DshTint = Color(0xFF8A653A)
    val OtherAgentTint = Color(0xFF6E6A61)

    // Warm Smoked Charcoal Frosted Glass palette for Dynamic Island (DESIGN.md #ds-claude)
    val GlassSurface = Color(0xEB1A1816)
    val GlassSurfaceFallback = Color(0xF51A1816)
    val GlassCard = Color(0x16FFFFFF)
    val GlassSelectedCard = Color(0x28D67A59)
    val GlassBorder = Color(0x29F5EFE6)
    val GlassInputBg = Color(0x17F5EFE6)
    val GlassCodeBg = Color(0x7012100E)
    val GlassDenyBg = Color(0x528E362B)
    val GlassDenyBorder = Color(0x59DF7467)
    val GlassAllowBg = Color(0x523E5C45)
    val GlassAllowBorder = Color(0x5986AB8C)
    val GlassSendBlue = Color(0xFFD67A59)
    val GlassInk = Color(0xFFF5EFE6)
    val GlassProse = Color(0xFFEFE9DD)
    val GlassMuted = Color(0xFFA8A095)
}

internal fun agentDisplayName(flavor: String?): String = when (flavor?.lowercase()) {
    "agy" -> "Antigravity"
    "codex" -> "Codex"
    "dsh" -> "DeepSeek"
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
    session.metadata?.lifecycleState == "archived" -> SessionDisplayStatus("已归档", AnyHarnessColors.MutedSlate, 5)
    (offline || !session.active) && session.pendingRequestsCount > 0 -> SessionDisplayStatus("待核对", AnyHarnessColors.Amber, 0)
    offline -> SessionDisplayStatus("电脑未连接", AnyHarnessColors.OfflineGray, 4)
    session.pendingRequestsCount > 0 && session.pendingRequestKinds.size > 1 -> SessionDisplayStatus("待处理", AnyHarnessColors.Amber, 0)
    session.pendingRequestsCount > 0 && "input" in session.pendingRequestKinds -> SessionDisplayStatus("等待回答", AnyHarnessColors.Amber, 0)
    session.active && session.pendingRequestsCount > 0 -> SessionDisplayStatus("等待审批", AnyHarnessColors.Amber, 0)
    session.active && session.thinking -> SessionDisplayStatus("运行中", AnyHarnessColors.IceBlue, 1)
    session.active -> SessionDisplayStatus("本轮结束", AnyHarnessColors.MutedSlate, 2)
    else -> SessionDisplayStatus("已停止", AnyHarnessColors.MutedSlate, 3)
}

private fun recordedTitle(session: SessionSummary): String? =
    session.metadata?.name?.takeIf { it.isNotBlank() }
        ?: session.metadata?.summary?.text?.takeIf { it.isNotBlank() }
        ?: sessionDirectoryName(session)

internal fun sessionShortTitle(session: SessionSummary): String = recordedTitle(session) ?: "未命名窗口"

// Keep the same identifying information in explicit destructive confirmations.
internal fun confirmationTitle(session: SessionSummary): String =
    recordedTitle(session) ?: "未命名窗口（编号 ${session.id.take(8)}）"

internal fun matchesSessionTitle(session: SessionSummary, query: String): Boolean {
    val title = recordedTitle(session)
    return title?.contains(query, true)
        ?: ("未命名窗口".contains(query, true) || session.id.take(8).contains(query, true))
}

internal fun matchesAgentName(flavor: String?, query: String): Boolean =
    agentDisplayName(flavor).contains(query, true) || flavor?.contains(query, true) == true

internal fun sessionDirectoryPath(session: SessionSummary): String? {
    val raw = session.metadata?.worktree?.basePath?.trim()?.takeIf { it.isNotEmpty() }
        ?: session.metadata?.path?.trim()?.takeIf { it.isNotEmpty() }
        ?: return null
    return raw
}

internal fun sessionDirectoryName(session: SessionSummary): String? {
    if (session.metadata?.workspaceKind.equals("scratch", ignoreCase = true)) {
        return SCRATCH_DIRECTORY_TITLE
    }
    val raw = sessionDirectoryPath(session) ?: return null
    val norm = normalizeDirectoryPath(raw)
    if (norm.isEmpty()) return null
    if (norm == "/" || (norm.length == 3 && norm[1] == ':' && norm[2] == '/')) return norm
    return norm.substringAfterLast('/').takeIf { it.isNotBlank() }
}

internal fun isPathWithinDirectory(candidatePath: String, rootPath: String): Boolean {
    val normCandidate = normalizeDirectoryPath(candidatePath)
    val normRoot = normalizeDirectoryPath(rootPath)
    if (normRoot.isEmpty() || normCandidate.isEmpty()) return false
    val windows = (normRoot.length >= 2 && normRoot[1] == ':') || (normCandidate.length >= 2 && normCandidate[1] == ':')
    val left = if (windows) normCandidate.lowercase() else normCandidate
    val right = if (windows) normRoot.lowercase() else normRoot
    if (left == right) return true
    val prefix = if (right.endsWith("/")) right else "$right/"
    return left.startsWith(prefix)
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

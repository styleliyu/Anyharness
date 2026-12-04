package app.hapi.companion.feature.taskwatch

import app.hapi.companion.feature.settings.KeepAliveMode
import app.hapi.protocol.wire.SessionSummary

enum class KeepAlivePhase {
    STOPPED,
    ACTIVE,
    IDLE_GRACE,
}

data class KeepAliveDecision(
    val phase: KeepAlivePhase,
    val shouldRunForegroundService: Boolean,
    val idleDeadlineMs: Long? = null,
    val remainingGraceMs: Long? = null,
    val activeWorkCount: Int = 0,
    val pendingApprovalCount: Int = 0,
)

/**
 * Pure Kotlin state machine for smart on-demand keep-alive (DESIGN v0.9.0 #arch-stage0).
 *
 * - [KeepAliveMode.ALWAYS_ON]: runs foreground service whenever a hub is paired.
 * - [KeepAliveMode.SMART_ON_DEMAND]: activates when any non-archived active session is
 *   thinking or has pending approvals (or an explicit overlay target is pinned). Once all
 *   work finishes, transitions to [KeepAlivePhase.IDLE_GRACE] for [idleGraceMs] (default
 *   15 minutes) before releasing the foreground service. Any new work during the grace
 *   window immediately cancels the countdown and returns to [KeepAlivePhase.ACTIVE].
 */
class KeepAlivePolicyController(
    val idleGraceMs: Long = DEFAULT_IDLE_GRACE_MS,
) {
    private var phase: KeepAlivePhase = KeepAlivePhase.STOPPED
    private var idleSinceMs: Long? = null

    fun evaluate(
        mode: KeepAliveMode,
        hasPairedHub: Boolean,
        sessions: List<SessionSummary>,
        hasExplicitOverlay: Boolean,
        nowMs: Long,
    ): KeepAliveDecision {
        val activeSessions = sessions.filter { it.active && it.metadata?.lifecycleState != "archived" }
        val activeWorkCount = activeSessions.count { it.thinking || it.pendingRequestsCount > 0 }
        val pendingApprovalCount = activeSessions.sumOf { it.pendingRequestsCount }
        return evaluateCounts(
            mode = mode,
            hasPairedHub = hasPairedHub,
            activeWorkCount = activeWorkCount,
            pendingApprovalCount = pendingApprovalCount,
            hasExplicitOverlay = hasExplicitOverlay,
            nowMs = nowMs,
        )
    }

    fun evaluateCounts(
        mode: KeepAliveMode,
        hasPairedHub: Boolean,
        activeWorkCount: Int,
        pendingApprovalCount: Int,
        hasExplicitOverlay: Boolean,
        nowMs: Long,
    ): KeepAliveDecision {
        if (!hasPairedHub) {
            phase = KeepAlivePhase.STOPPED
            idleSinceMs = null
            return KeepAliveDecision(
                phase = KeepAlivePhase.STOPPED,
                shouldRunForegroundService = false,
                activeWorkCount = 0,
                pendingApprovalCount = 0,
            )
        }

        if (mode == KeepAliveMode.ALWAYS_ON) {
            phase = KeepAlivePhase.ACTIVE
            idleSinceMs = null
            return KeepAliveDecision(
                phase = KeepAlivePhase.ACTIVE,
                shouldRunForegroundService = true,
                activeWorkCount = activeWorkCount,
                pendingApprovalCount = pendingApprovalCount,
            )
        }

        val hasWork = activeWorkCount > 0 || pendingApprovalCount > 0 || hasExplicitOverlay
        if (hasWork) {
            phase = KeepAlivePhase.ACTIVE
            idleSinceMs = null
            return KeepAliveDecision(
                phase = KeepAlivePhase.ACTIVE,
                shouldRunForegroundService = true,
                activeWorkCount = activeWorkCount,
                pendingApprovalCount = pendingApprovalCount,
            )
        }

        return when (phase) {
            KeepAlivePhase.STOPPED -> KeepAliveDecision(
                phase = KeepAlivePhase.STOPPED,
                shouldRunForegroundService = false,
                activeWorkCount = 0,
                pendingApprovalCount = 0,
            )
            KeepAlivePhase.ACTIVE, KeepAlivePhase.IDLE_GRACE -> {
                val startedIdleAt = idleSinceMs ?: nowMs.also { idleSinceMs = it }
                val elapsed = (nowMs - startedIdleAt).coerceAtLeast(0L)
                if (elapsed >= idleGraceMs) {
                    phase = KeepAlivePhase.STOPPED
                    idleSinceMs = null
                    KeepAliveDecision(
                        phase = KeepAlivePhase.STOPPED,
                        shouldRunForegroundService = false,
                        activeWorkCount = 0,
                        pendingApprovalCount = 0,
                    )
                } else {
                    phase = KeepAlivePhase.IDLE_GRACE
                    val remaining = idleGraceMs - elapsed
                    KeepAliveDecision(
                        phase = KeepAlivePhase.IDLE_GRACE,
                        shouldRunForegroundService = true,
                        idleDeadlineMs = startedIdleAt + idleGraceMs,
                        remainingGraceMs = remaining,
                        activeWorkCount = 0,
                        pendingApprovalCount = 0,
                    )
                }
            }
        }
    }

    fun reset() {
        phase = KeepAlivePhase.STOPPED
        idleSinceMs = null
    }

    companion object {
        const val DEFAULT_IDLE_GRACE_MS: Long = 15L * 60L * 1000L
    }
}

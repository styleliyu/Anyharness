package app.hapi.companion.feature.taskwatch

import app.hapi.companion.feature.settings.AlertCategory
import app.hapi.companion.feature.settings.AlertStyle
import app.hapi.companion.feature.settings.NotificationSettings
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SyncEvent

data class LocalAlertEvent(
    val eventKey: String,
    val category: AlertCategory,
    val style: AlertStyle,
    val hubUrl: String,
    val sessionId: String,
    val title: String,
    val body: String,
    val requestId: String? = null,
    val isInputRequest: Boolean = false,
    val includeQuickApprovalActions: Boolean = false,
) {
    val notificationTag: String
        get() = when (category) {
            AlertCategory.APPROVAL -> "local-approval-$sessionId-${requestId ?: "req"}"
            AlertCategory.COMPLETED -> "local-completed-$sessionId"
            AlertCategory.ERROR -> "local-error-$sessionId"
        }
}

/**
 * Pure Kotlin local SSE alert detector with foreground suppression (RL-5),
 * bounded 256-entry LRU deduplication across reconnect resyncs, and
 * per-category user style gating (RL-4).
 */
class LocalAlertEngine(
    private val maxSeenKeys: Int = 256,
) {
    private data class SessionBaseline(
        val thinking: Boolean,
        val active: Boolean,
        val requestIds: Set<String>,
        val title: String,
    )

    private val seenEventKeys = object : LinkedHashMap<String, Unit>(maxSeenKeys, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Unit>?): Boolean =
            size > maxSeenKeys
    }

    private var seeded = false
    private val baselines = mutableMapOf<String, SessionBaseline>()

    fun reset() {
        seeded = false
        baselines.clear()
        seenEventKeys.clear()
    }

    /**
     * Evaluates a new [sessions] snapshot from `SessionStore`.
     * The first call establishes a silent baseline (marking already-pending requests as
     * seen so app launch or reconnect never floods historical notifications).
     */
    fun onSessionsSnapshot(
        hubUrl: String,
        sessions: List<SessionSummary>,
        settings: NotificationSettings,
        isAppForeground: Boolean,
        openChatSessionId: String?,
    ): List<LocalAlertEvent> {
        val visibleSessions = sessions.filter { it.metadata?.lifecycleState != "archived" }
        if (!seeded) {
            seeded = true
            visibleSessions.forEach { session ->
                baselines[session.id] = baselineOf(session)
                session.pendingRequests.forEach { req ->
                    recordSeen("approval:${session.id}:${req.id}")
                }
            }
            return emptyList()
        }

        val emitted = mutableListOf<LocalAlertEvent>()
        val nextBaselines = mutableMapOf<String, SessionBaseline>()

        for (session in visibleSessions) {
            val title = displayTitle(session)
            val prev = baselines[session.id]
            val currentReqIds = session.pendingRequests.mapTo(mutableSetOf()) { it.id }

            if (session.active) {
                // 1. Newly raised approval / input requests
                for (req in session.pendingRequests) {
                    val eventKey = "approval:${session.id}:${req.id}"
                    if (prev == null || req.id !in prev.requestIds) {
                        val isInput = req.kind == "input"
                        val body = if (isInput) {
                            "需要你的回复 · ${req.tool}"
                        } else {
                            "请求执行 ${req.tool}，点击直接审批"
                        }
                        maybeBuildAlert(
                            eventKey = eventKey,
                            category = AlertCategory.APPROVAL,
                            hubUrl = hubUrl,
                            sessionId = session.id,
                            title = title,
                            body = body,
                            requestId = req.id,
                            isInputRequest = isInput,
                            settings = settings,
                            isAppForeground = isAppForeground,
                            openChatSessionId = openChatSessionId,
                        )?.let(emitted::add)
                    }
                }

                // 2. Task completed: transitioned from thinking -> idle with no pending approvals
                if (prev != null && prev.thinking && !session.thinking && session.pendingRequestsCount == 0) {
                    val stamp = session.contentRevision ?: session.updatedAt
                    val eventKey = "completed:${session.id}:$stamp"
                    maybeBuildAlert(
                        eventKey = eventKey,
                        category = AlertCategory.COMPLETED,
                        hubUrl = hubUrl,
                        sessionId = session.id,
                        title = title,
                        body = "任务已完成，等待你的下一步指令",
                        settings = settings,
                        isAppForeground = isAppForeground,
                        openChatSessionId = openChatSessionId,
                    )?.let(emitted::add)
                }
            }

            nextBaselines[session.id] = SessionBaseline(
                thinking = session.thinking,
                active = session.active,
                requestIds = currentReqIds,
                title = title,
            )
        }

        baselines.clear()
        baselines.putAll(nextBaselines)
        return emitted
    }

    /** Evaluates error / cooldown interrupt events delivered via SSE (`SessionEnded`, `Toast`). */
    fun onSyncErrorEvent(
        hubUrl: String,
        event: SyncEvent,
        settings: NotificationSettings,
        isAppForeground: Boolean,
        openChatSessionId: String?,
    ): LocalAlertEvent? {
        return when (event) {
            is SyncEvent.SessionEnded -> {
                if (event.reason != "error") return null
                val title = baselines[event.sessionId]?.title ?: "AnyHarness 会话"
                maybeBuildAlert(
                    eventKey = "error:ended:${event.sessionId}:${event.reason}",
                    category = AlertCategory.ERROR,
                    hubUrl = hubUrl,
                    sessionId = event.sessionId,
                    title = title,
                    body = "会话异常中断，请查看详情",
                    settings = settings,
                    isAppForeground = isAppForeground,
                    openChatSessionId = openChatSessionId,
                )
            }
            is SyncEvent.Toast -> {
                val combined = "${event.data.title} ${event.data.body}"
                if (!looksLikeErrorOrCooldown(combined)) return null
                val title = event.data.title.ifBlank { baselines[event.data.sessionId]?.title ?: "AnyHarness 提醒" }
                val body = event.data.body.ifBlank { "触发异常或限流冷却" }
                maybeBuildAlert(
                    eventKey = "error:toast:${event.data.sessionId}:${body.hashCode()}",
                    category = AlertCategory.ERROR,
                    hubUrl = hubUrl,
                    sessionId = event.data.sessionId,
                    title = title,
                    body = body,
                    settings = settings,
                    isAppForeground = isAppForeground,
                    openChatSessionId = openChatSessionId,
                )
            }
            else -> null
        }
    }

    private fun maybeBuildAlert(
        eventKey: String,
        category: AlertCategory,
        hubUrl: String,
        sessionId: String,
        title: String,
        body: String,
        requestId: String? = null,
        isInputRequest: Boolean = false,
        settings: NotificationSettings,
        isAppForeground: Boolean,
        openChatSessionId: String?,
    ): LocalAlertEvent? {
        if (!recordSeen(eventKey)) return null
        if (isAppForeground && openChatSessionId == sessionId) return null
        val style = settings.styleFor(category)
        if (style == AlertStyle.OFF) return null
        return LocalAlertEvent(
            eventKey = eventKey,
            category = category,
            style = style,
            hubUrl = hubUrl,
            sessionId = sessionId,
            title = title,
            body = body,
            requestId = requestId,
            isInputRequest = isInputRequest,
            includeQuickApprovalActions = category == AlertCategory.APPROVAL &&
                !isInputRequest &&
                requestId != null &&
                settings.quickApprovalActionsEnabled,
        )
    }

    private fun recordSeen(eventKey: String): Boolean {
        if (seenEventKeys.containsKey(eventKey)) return false
        seenEventKeys[eventKey] = Unit
        return true
    }

    private fun baselineOf(session: SessionSummary): SessionBaseline = SessionBaseline(
        thinking = session.thinking,
        active = session.active,
        requestIds = session.pendingRequests.mapTo(mutableSetOf()) { it.id },
        title = displayTitle(session),
    )

    private fun displayTitle(session: SessionSummary): String {
        val dirName = (session.metadata?.worktree?.basePath ?: session.metadata?.path)
            ?.trimEnd('/', '\\')
            ?.substringAfterLast('/')
            ?.substringAfterLast('\\')
            ?.takeIf { it.isNotBlank() }
        return session.metadata?.name?.takeIf { it.isNotBlank() }
            ?: session.metadata?.summary?.text?.takeIf { it.isNotBlank() }
            ?: dirName
            ?: "AnyHarness"
    }

    private fun looksLikeErrorOrCooldown(text: String): Boolean {
        val lower = text.lowercase()
        return ERROR_KEYWORDS.any { lower.contains(it) }
    }

    companion object {
        private val ERROR_KEYWORDS = listOf(
            "error", "failed", "failure", "rate limit", "cooldown", "429", "quota",
            "异常", "失败", "限流", "冷却", "中断",
        )
    }
}

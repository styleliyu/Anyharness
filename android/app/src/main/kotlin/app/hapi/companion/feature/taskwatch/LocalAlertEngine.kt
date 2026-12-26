package app.hapi.companion.feature.taskwatch

import app.hapi.companion.fcm.notificationTitle
import app.hapi.companion.feature.settings.AlertCategory
import app.hapi.companion.feature.settings.AlertStyle
import app.hapi.companion.feature.settings.NotificationSettings
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SyncEvent
import java.util.UUID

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
    // PendingIntent ignores extras for identity. Never reuse a slot across paired computers.
    val notificationTag: String by lazy {
        val request = requestId.takeIf { category == AlertCategory.APPROVAL }
        val key = "${hubUrl.length}:$hubUrl${sessionId.length}:$sessionId${request.orEmpty()}"
        "local-${category.name.lowercase()}-${UUID.nameUUIDFromBytes(key.toByteArray())}"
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
        val requestIds: Set<String>,
        val metadata: SessionSummaryMetadata?,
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
            val prev = baselines[session.id]
            val currentReqIds = session.pendingRequests.mapTo(mutableSetOf()) { it.id }

            if (session.active) {
                // 1. Newly raised approval / input requests
                for (req in session.pendingRequests) {
                    val eventKey = "approval:${session.id}:${req.id}"
                    if (prev == null || req.id !in prev.requestIds) {
                        val isInput = req.kind == "input"
                        val permissionTool = req.tool.takeIf { req.kind == "permission" && TOOL_NAME.matches(it) }
                        val body = when {
                            isInput -> "需要你的回复，请打开窗口查看问题。"
                            permissionTool != null -> "请求使用 $permissionTool，请核对操作后再决定。"
                            else -> "有新的请求，请打开窗口核对。"
                        }
                        maybeBuildAlert(
                            eventKey = eventKey,
                            category = AlertCategory.APPROVAL,
                            hubUrl = hubUrl,
                            sessionId = session.id,
                            title = displayTitle(session.id, session.metadata),
                            body = body,
                            requestId = req.id,
                            isInputRequest = isInput,
                            allowQuickApproval = permissionTool != null && req.id.isNotBlank(),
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
                        title = displayTitle(session.id, session.metadata),
                        body = "本轮已结束，请打开窗口查看结果。",
                        settings = settings,
                        isAppForeground = isAppForeground,
                        openChatSessionId = openChatSessionId,
                    )?.let(emitted::add)
                }
            }

            nextBaselines[session.id] = SessionBaseline(
                thinking = session.thinking,
                requestIds = currentReqIds,
                metadata = session.metadata,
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
                val title = displayTitle(event.sessionId, baselines[event.sessionId]?.metadata)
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
                val title = displayTitle(event.data.sessionId, baselines[event.data.sessionId]?.metadata)
                val body = if (LIMIT_KEYWORDS.any { combined.contains(it, ignoreCase = true) }) {
                    "请求暂时受限，请打开窗口查看恢复时间或用量。"
                } else {
                    "任务遇到问题，请打开窗口查看详情。"
                }
                maybeBuildAlert(
                    eventKey = "error:toast:${event.data.sessionId}:${event.data.body.hashCode()}",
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
        allowQuickApproval: Boolean = false,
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
                allowQuickApproval && !isInputRequest &&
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
        requestIds = session.pendingRequests.mapTo(mutableSetOf()) { it.id },
        metadata = session.metadata,
    )

    private fun displayTitle(sessionId: String, metadata: SessionSummaryMetadata?) = notificationTitle(
        sessionId,
        metadata?.name,
        metadata?.summary?.text,
        metadata?.worktree?.basePath,
        metadata?.path,
    )

    private fun looksLikeErrorOrCooldown(text: String): Boolean {
        val lower = text.lowercase()
        return ERROR_KEYWORDS.any { lower.contains(it) }
    }

    companion object {
        private val TOOL_NAME = Regex("[A-Za-z][A-Za-z0-9_.:-]{0,47}")
        private val LIMIT_KEYWORDS = listOf("rate limit", "cooldown", "429", "quota", "限流", "冷却")
        private val ERROR_KEYWORDS = LIMIT_KEYWORDS + listOf("error", "failed", "failure", "异常", "失败", "中断")
    }
}

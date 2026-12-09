package app.hapi.data.push

/** Local notification categories used by TaskWatch and notification actions. */
enum class PushType(val wire: String) {
    READY("ready"),
    PERMISSION_REQUEST("permission-request"),
    INPUT_REQUEST("input-request"),
    TASK_NOTIFICATION("task-notification");

    companion object {
        fun fromWire(value: String): PushType? = entries.firstOrNull { it.wire == value }
    }
}

/** Visual urgency accent for local notifications. */
enum class PushSeverity(val wire: String) {
    INFO("info"),
    SUCCESS("success"),
    WARNING("warning"),
    ERROR("error");

    companion object {
        fun fromWire(value: String?): PushSeverity? =
            value?.let { wire -> entries.firstOrNull { it.wire == wire } }
    }
}

/**
 * Local notification payload rendered by `PushNotifications` and built by
 * `TaskWatchService` / `LocalAlertEngine`.
 */
data class PushPayload(
    val type: PushType?,
    val rawType: String,
    val sessionId: String,
    val sessionName: String?,
    val url: String?,
    val title: String?,
    val body: String?,
    val requestId: String?,
    val severity: PushSeverity?,
    val contractVersion: String?,
    val sourceHubUrl: String? = null,
) {

    val isKnownContractVersion: Boolean
        get() = contractVersion == null || contractVersion == CONTRACT_VERSION

    val supportsActions: Boolean
        get() = isKnownContractVersion && when (type) {
            PushType.PERMISSION_REQUEST -> requestId != null
            PushType.INPUT_REQUEST -> false
            PushType.READY, PushType.TASK_NOTIFICATION -> true
            null -> false
        }

    val channelId: String
        get() = when {
            !isKnownContractVersion -> CHANNEL_TASK_NOTIFICATIONS
            type == PushType.PERMISSION_REQUEST -> CHANNEL_PERMISSION_REQUESTS
            type == PushType.INPUT_REQUEST -> CHANNEL_INPUT_REQUESTS
            type == PushType.READY -> CHANNEL_READY
            else -> CHANNEL_TASK_NOTIFICATIONS
        }

    val notificationTag: String
        get() = "${rawType.ifBlank { "unknown" }}-$sessionId" + (sourceHubUrl?.let { ":$it" } ?: "")

    val displayTitle: String
        get() = title?.takeIf { it.isNotBlank() }
            ?: sessionName?.takeIf { it.isNotBlank() }
            ?: DEFAULT_TITLE

    val displayBody: String
        get() = body.orEmpty()

    companion object {
        const val CONTRACT_VERSION = "1"

        const val CHANNEL_PERMISSION_REQUESTS = "permission_requests"
        const val CHANNEL_INPUT_REQUESTS = "input_requests"
        const val CHANNEL_READY = "ready"
        const val CHANNEL_TASK_NOTIFICATIONS = "task_notifications"

        private const val DEFAULT_TITLE = "AnyHarness"
    }
}

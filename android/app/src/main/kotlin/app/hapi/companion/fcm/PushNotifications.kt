package app.hapi.companion.fcm

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import app.hapi.companion.feature.settings.AlertCategory
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.feature.taskwatch.LocalAlertEvent
import app.hapi.protocol.wire.QueueControl
import app.hapi.protocol.wire.QueueControlRequest
import app.hapi.protocol.wire.HapiJson
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import app.hapi.companion.MainActivity
import app.hapi.companion.R
import app.hapi.data.push.PushPayload
import app.hapi.data.push.PushSeverity
import app.hapi.data.push.PushType

/**
 * Builds and updates the OS notifications behind FCM pushes (B-M4a).
 *
 * Identity: every notification for a session+type pair shares the tag
 * `type-<sessionId>` ([PushPayload.notificationTag]) and one fixed id — a
 * newer push *coalesces* (replaces) the previous one, and the action workers
 * update the same slot through pending → done/failed states.
 *
 * Actions (contract v1, known types only):
 *  - `permission-request` → Allow / Deny → [NotificationActionReceiver] →
 *    expedited [PermissionActionWorker].
 *  - `ready` / `task-notification` → inline Reply (RemoteInput) →
 *    [SendMessageWorker]; plus a mark-as-read style Dismiss.
 *
 * Unknown types / contract versions render title+body with tap-to-open only.
 */
object PushNotifications {

    /** Single id; per-notification identity comes from the tag. */
    private const val NOTIFICATION_ID = 0x4150 // 'HP'

    /** Internal intent route for notification taps (no public URI on purpose). */
    const val ACTION_OPEN_SESSION = "app.hapi.companion.action.OPEN_SESSION"
    const val EXTRA_SESSION_ID = "app.hapi.companion.extra.SESSION_ID"

    const val KEY_REMOTE_INPUT = "hapi_reply"

    /** Severity accents per `hub/src/fcm/fcmService.ts` (blue/green/amber/red). */
    private fun severityColor(severity: PushSeverity?): Int? = when (severity) {
        PushSeverity.INFO -> 0xFF3B82F6.toInt()
        PushSeverity.SUCCESS -> 0xFF22C55E.toInt()
        PushSeverity.WARNING -> 0xFFF59E0B.toInt()
        PushSeverity.ERROR -> 0xFFEF4444.toInt()
        null -> null
    }

    /** Renders [payload] (already past the suppress-when-open check). */
    fun show(context: Context, payload: PushPayload) {
        context.getSharedPreferences("notification_sources", Context.MODE_PRIVATE).edit()
            .putString(payload.notificationTag, payload.sourceHubUrl).apply()
        val issue = payload.severity == PushSeverity.ERROR
        val sessionName = notificationTitle(payload.sessionId, payload.sessionName)
        val title = if (issue) sessionName else notificationTitle(payload.sessionId, payload.displayTitle, sessionName)
        val preview = notificationPreview(payload.displayBody, payload.sessionId)
        val body = when {
            issue -> "任务遇到问题，请打开窗口查看详情。"
            else -> preview ?: "请打开窗口查看详情。"
        }
        val builder = baseBuilder(context, payload.channelId, payload.sessionId, payload.sourceHubUrl)
            .setContentTitle(title)
            .setContentText(firstLine(body))
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSubText(sessionName.takeIf { it != title && it != "AnyHarness" })
            .setAutoCancel(true)

        severityColor(payload.severity)?.let(builder::setColor)

        if (!issue && (payload.type != PushType.PERMISSION_REQUEST || preview != null)) {
            addConfiguredActions(context, builder, payload.copy(title = title))
        }

        notify(context, payload.notificationTag, builder.build())
    }

    /**
     * Renders a pure-local SSE alert using the user's configured [LocalAlertEvent.style]
     * semantic notification channel (RL-4: default zero vibration, optional quick approval).
     */
    fun showLocalAlert(context: Context, alert: LocalAlertEvent) {
        val notification = buildLocalNotification(context, alert) ?: return
        context.getSharedPreferences("notification_sources", Context.MODE_PRIVATE).edit()
            .putString(alert.notificationTag, alert.hubUrl).apply()
        notify(context, alert.notificationTag, notification)
    }

    internal fun buildLocalNotification(context: Context, alert: LocalAlertEvent): Notification? {
        val channelId = NotificationChannels.channelIdFor(alert.style) ?: return null
        val builder = baseBuilder(context, channelId, alert.sessionId, alert.hubUrl)
            .setContentTitle(notificationTitle(alert.sessionId, alert.title))
            .setContentText(firstLine(alert.body))
            .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
            .setAutoCancel(true)
            .setSilent(!alert.style.playsSound && !alert.style.vibrates && !alert.style.showsBanner)

        val accent = when (alert.category) {
            AlertCategory.APPROVAL -> 0xFFF59E0B.toInt()
            AlertCategory.COMPLETED -> 0xFF22C55E.toInt()
            AlertCategory.ERROR -> 0xFFEF4444.toInt()
        }
        builder.setColor(accent)

        if (alert.category == AlertCategory.APPROVAL && alert.includeQuickApprovalActions &&
            !alert.isInputRequest && !alert.requestId.isNullOrBlank()
        ) {
            // Use the actual alert tag and channel so PermissionActionWorker updates/cancels this exact slot.
            addLocalPermissionActions(context, builder, alert, channelId)
        }

        return builder.build()
    }

    private fun addLocalPermissionActions(
        context: Context,
        builder: NotificationCompat.Builder,
        alert: LocalAlertEvent,
        channelId: String,
    ) {
        val requestId = alert.requestId ?: return
        fun localActionIntent(action: String, slot: Int): PendingIntent {
            val intent = Intent(context, NotificationActionReceiver::class.java)
                .setAction(action)
                .setData(android.net.Uri.parse("hapi-internal://local-action/${android.net.Uri.encode(alert.notificationTag)}/${android.net.Uri.encode(requestId)}/$slot"))
                .putExtra(NotificationActionReceiver.EXTRA_SESSION_ID, alert.sessionId)
                .putExtra(NotificationActionReceiver.EXTRA_HUB_URL, alert.hubUrl)
                .putExtra(NotificationActionReceiver.EXTRA_TAG, alert.notificationTag)
                .putExtra(NotificationActionReceiver.EXTRA_CHANNEL_ID, channelId)
                .putExtra(NotificationActionReceiver.EXTRA_TITLE, notificationTitle(alert.sessionId, alert.title))
                .putExtra(NotificationActionReceiver.EXTRA_REQUEST_ID, requestId)
            return PendingIntent.getBroadcast(
                context,
                requestCode(alert.notificationTag, slot),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        builder.addAction(
            NotificationCompat.Action.Builder(
                0,
                context.getString(R.string.notif_action_allow),
                localActionIntent(NotificationActionReceiver.ACTION_APPROVE, slot = 1),
            ).requireUnlock().build(),
        )
        builder.addAction(
            NotificationCompat.Action.Builder(
                0,
                context.getString(R.string.notif_action_deny),
                localActionIntent(NotificationActionReceiver.ACTION_DENY, slot = 2),
            ).requireUnlock().build(),
        )
    }

    internal fun addConfiguredActions(context: Context, builder: NotificationCompat.Builder, payload: PushPayload,
        control: QueueControl? = null, limit: Int = 3) {
        if (!payload.supportsActions || payload.sourceHubUrl == null) return
        context.getSharedPreferences("notification_sources", Context.MODE_PRIVATE).edit().putString(payload.notificationTag, payload.sourceHubUrl).apply()
        var used = 0
        for (choice in HarnessPrefs(context).list("notification", HarnessPrefs.NOTIFICATION_ACTIONS)) {
            if (used >= limit) break
            when {
                choice == "open" -> { builder.addAction(0, context.getString(R.string.watch_open), openSessionIntent(context, payload.sessionId, payload.sourceHubUrl)); used++ }
                choice == "reply" && control?.settled != false && payload.type in listOf(PushType.READY, PushType.TASK_NOTIFICATION) -> { addReplyActions(context, builder, payload); used++ }
                choice == "approval" && control?.settled != false && payload.type == PushType.PERMISSION_REQUEST && used + 2 <= limit -> { addPermissionActions(context, builder, payload); used += 2 }
                choice in listOf("stop", "resume") && control != null &&
                    ((!control.settled && control.action == choice) || (control.settled && ((choice == "stop" && control.turnId != null) || (choice == "resume" && control.policy == "held")))) -> {
                    val request = QueueControlRequest(if (!control.settled) control.action ?: choice else choice,
                        if (!control.settled) control.operationId ?: return else java.util.UUID.nameUUIDFromBytes("${payload.sourceHubUrl}:${payload.sessionId}:$choice:${control.revision}".toByteArray()).toString(),
                        control.revision, control.runtimeId, control.turnId)
                    val intent = Intent(context, NotificationActionReceiver::class.java)
                        .setAction(NotificationActionReceiver.ACTION_QUEUE)
                        .setData(android.net.Uri.Builder().scheme("hapi-internal").authority("queue")
                            .appendPath(payload.notificationTag).appendPath(request.operationId).build())
                        .putExtra(NotificationActionReceiver.EXTRA_HUB_URL, payload.sourceHubUrl)
                        .putExtra(NotificationActionReceiver.EXTRA_SESSION_ID, payload.sessionId)
                        .putExtra(NotificationActionReceiver.EXTRA_QUEUE_REQUEST, HapiJson.encodeToString(QueueControlRequest.serializer(), request))
                    val label = when {
                        !control.settled -> R.string.harness_control_check
                        choice == "stop" -> R.string.harness_stop_hold
                        else -> R.string.harness_queue_resume
                    }
                    val action = PendingIntent.getBroadcast(
                        context, request.operationId.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    )
                    builder.addAction(NotificationCompat.Action.Builder(0, context.getString(label), action).requireUnlock().build())
                    used++
                }
            }
        }
    }

    // ------------------------------------------------------ action updates --

    /** Replaces the notification with an in-progress state (actions removed). */
    fun showActionProgress(
        context: Context,
        tag: String,
        sessionId: String?,
        channelId: String,
        title: String,
        text: String,
    ) {
        val builder = baseBuilder(context, channelId, sessionId, context.getSharedPreferences("notification_sources", Context.MODE_PRIVATE).getString(tag, null))
            .setContentTitle(notificationTitle(sessionId, title))
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setProgress(0, 0, true)
        notify(context, tag, builder.build())
    }

    /**
     * Terminal state after a worker finished. Success-ish results self-expire
     * ([Notification.Builder.setTimeoutAfter]); failures stay until dismissed.
     */
    fun showActionResult(
        context: Context,
        tag: String,
        sessionId: String?,
        channelId: String,
        title: String,
        text: String,
        autoExpire: Boolean,
    ) {
        val builder = baseBuilder(context, channelId, sessionId, context.getSharedPreferences("notification_sources", Context.MODE_PRIVATE).getString(tag, null))
            .setContentTitle(notificationTitle(sessionId, title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
        if (autoExpire) builder.setTimeoutAfter(RESULT_TIMEOUT_MS)
        notify(context, tag, builder.build())
    }

    fun cancel(context: Context, tag: String) {
        NotificationManagerCompat.from(context).cancel(tag, NOTIFICATION_ID)
    }

    // ------------------------------------------------------------- helpers --

    internal fun publicNotification(context: Context, channelId: String): Notification =
        NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle("AnyHarness")
            .setContentText(context.getString(R.string.watch_public_body))
            .build()

    private fun baseBuilder(context: Context, channelId: String, sessionId: String?, hubUrl: String? = null) =
        NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setPublicVersion(publicNotification(context, channelId))
            .apply {
                sessionId?.let { setContentIntent(openSessionIntent(context, it, hubUrl)) }
                setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            }

    private fun notify(context: Context, tag: String, notification: Notification) {
        val manager = NotificationManagerCompat.from(context)
        // POST_NOTIFICATIONS may be ungranted (API 33+) — notify() would be
        // silently dropped anyway; skipping keeps lint honest and explicit.
        if (!manager.areNotificationsEnabled()) return
        try {
            manager.notify(tag, NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
            // Permission revoked between check and post: nothing to show.
        }
    }

    /**
     * Tap-through: an explicit intent into [MainActivity] carrying the
     * session id — MainActivity feeds it to the existing navigation flow
     * (`AppGraph.pendingOpenSession`). Deliberately *not* a URI deep link:
     * this route is internal, nothing external should be able to speak it.
     */
    private fun openSessionIntent(context: Context, sessionId: String, hubUrl: String? = null): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .setAction(ACTION_OPEN_SESSION)
            .setData(android.net.Uri.parse("hapi-internal://open/${android.net.Uri.encode(hubUrl.orEmpty())}/${android.net.Uri.encode(sessionId)}"))
            .putExtra(EXTRA_SESSION_ID, sessionId)
            .putExtra(NotificationActionReceiver.EXTRA_HUB_URL, hubUrl)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(
            context,
            requestCode(sessionId, slot = 0),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun addPermissionActions(
        context: Context,
        builder: NotificationCompat.Builder,
        payload: PushPayload,
    ) {
        val requestId = payload.requestId ?: return
        builder.addAction(
            NotificationCompat.Action.Builder(
                /* icon = */ 0,
                context.getString(R.string.notif_action_allow),
                actionIntent(context, NotificationActionReceiver.ACTION_APPROVE, payload, requestId, slot = 1),
            ).requireUnlock().build()
        )
        builder.addAction(
            NotificationCompat.Action.Builder(
                /* icon = */ 0,
                context.getString(R.string.notif_action_deny),
                actionIntent(context, NotificationActionReceiver.ACTION_DENY, payload, requestId, slot = 2),
            ).requireUnlock().build()
        )
    }

    private fun addReplyActions(
        context: Context,
        builder: NotificationCompat.Builder,
        payload: PushPayload,
    ) {
        val remoteInput = RemoteInput.Builder(KEY_REMOTE_INPUT)
            .setLabel(context.getString(R.string.notif_reply_hint))
            .build()
        builder.addAction(
            NotificationCompat.Action.Builder(
                /* icon = */ 0,
                context.getString(R.string.notif_action_reply),
                actionIntent(
                    context,
                    NotificationActionReceiver.ACTION_REPLY,
                    payload,
                    requestId = null,
                    slot = 3,
                    // RemoteInput results must be attachable → mutable.
                    mutable = true,
                ),
            ).addRemoteInput(remoteInput).setAllowGeneratedReplies(false).requireUnlock().build()
        )

    }

    private fun NotificationCompat.Action.Builder.requireUnlock() = apply {
        if (android.os.Build.VERSION.SDK_INT >= 31) setAuthenticationRequired(true)
    }

    private fun actionIntent(
        context: Context,
        action: String,
        payload: PushPayload,
        requestId: String?,
        slot: Int,
        mutable: Boolean = false,
    ): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java)
            .setAction(action)
            .setData(android.net.Uri.parse("hapi-internal://action/${android.net.Uri.encode(payload.notificationTag)}/${android.net.Uri.encode(requestId.orEmpty())}/$slot"))
            .putExtra(NotificationActionReceiver.EXTRA_SESSION_ID, payload.sessionId)
            .putExtra(NotificationActionReceiver.EXTRA_HUB_URL, payload.sourceHubUrl)
            .putExtra(NotificationActionReceiver.EXTRA_TAG, payload.notificationTag)
            .putExtra(NotificationActionReceiver.EXTRA_CHANNEL_ID, payload.channelId)
            .putExtra(NotificationActionReceiver.EXTRA_TITLE, notificationTitle(payload.sessionId, payload.displayTitle))
            .apply { requestId?.let { putExtra(NotificationActionReceiver.EXTRA_REQUEST_ID, it) } }
        val mutability = if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(
            context,
            requestCode(payload.notificationTag, slot),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or mutability,
        )
    }

    /** Distinct PendingIntents per (tag, action-slot) so extras never collide. */
    private fun requestCode(key: String, slot: Int): Int = key.hashCode() * 31 + slot

    private fun firstLine(text: String): String = text.lineSequence().firstOrNull().orEmpty()

    private const val RESULT_TIMEOUT_MS = 5_000L
}

package app.hapi.companion.fcm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.RemoteInput
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.workDataOf
import app.hapi.companion.R
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Handles notification action taps (Allow / Deny / Reply / Dismiss).
 */
class NotificationActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val sessionId = intent.getStringExtra(EXTRA_SESSION_ID) ?: return
        val hubUrl = intent.getStringExtra(EXTRA_HUB_URL) ?: return
        if (intent.action != ACTION_DISMISS && context.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked) {
            android.widget.Toast.makeText(context, R.string.notif_unlock_required, android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        if (intent.action == ACTION_QUEUE) {
            val request = intent.getStringExtra(EXTRA_QUEUE_REQUEST) ?: return
            val parsed = runCatching { app.hapi.protocol.wire.HapiJson.decodeFromString(app.hapi.protocol.wire.QueueControlRequest.serializer(), request) }.getOrNull() ?: return
            enqueueExpedited(context, "queue-$hubUrl-$sessionId-${parsed.operationId}", OneTimeWorkRequestBuilder<QueueControlWorker>()
                .setInputData(workDataOf(EXTRA_HUB_URL to hubUrl, EXTRA_SESSION_ID to sessionId, EXTRA_QUEUE_REQUEST to request)))
            return
        }
        val tag = intent.getStringExtra(EXTRA_TAG) ?: return
        val channelId = intent.getStringExtra(EXTRA_CHANNEL_ID) ?: return
        val title = intent.getStringExtra(EXTRA_TITLE) ?: ""

        when (intent.action) {
            ACTION_APPROVE, ACTION_DENY -> {
                val requestId = intent.getStringExtra(EXTRA_REQUEST_ID)?.takeIf { it.isNotBlank() } ?: return
                val approve = intent.action == ACTION_APPROVE
                PushNotifications.showActionProgress(
                    context, tag, sessionId, channelId, title,
                    context.getString(if (approve) R.string.notif_allowing else R.string.notif_denying),
                )
                enqueueExpedited(
                    context,
                    uniqueName = "push-permission-$hubUrl-$sessionId-$requestId",
                    request = OneTimeWorkRequestBuilder<PermissionActionWorker>()
                        .setInputData(
                            workDataOf(
                                PermissionActionWorker.KEY_SESSION_ID to sessionId,
                                PermissionActionWorker.KEY_REQUEST_ID to requestId,
                                PermissionActionWorker.KEY_APPROVE to approve,
                                PermissionActionWorker.KEY_TAG to tag,
                                PermissionActionWorker.KEY_CHANNEL_ID to channelId,
                                PermissionActionWorker.KEY_TITLE to title,
                                EXTRA_HUB_URL to hubUrl,
                            )
                        ),
                )
            }

            ACTION_REPLY -> {
                val text = RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(PushNotifications.KEY_REMOTE_INPUT)
                    ?.toString()?.trim()
                if (text.isNullOrEmpty()) {
                    PushNotifications.cancel(context, tag)
                    return
                }
                PushNotifications.showActionProgress(
                    context, tag, sessionId, channelId, title,
                    context.getString(R.string.notif_sending),
                )
                val localId = UUID.randomUUID().toString()
                enqueueExpedited(
                    context,
                    uniqueName = "push-reply-$localId",
                    request = OneTimeWorkRequestBuilder<SendMessageWorker>()
                        .setInputData(
                            workDataOf(
                                SendMessageWorker.KEY_SESSION_ID to sessionId,
                                SendMessageWorker.KEY_TEXT to text,
                                SendMessageWorker.KEY_LOCAL_ID to localId,
                                SendMessageWorker.KEY_TAG to tag,
                                SendMessageWorker.KEY_CHANNEL_ID to channelId,
                                SendMessageWorker.KEY_TITLE to title,
                                EXTRA_HUB_URL to hubUrl,
                            )
                        ),
                )
            }

            ACTION_DISMISS -> PushNotifications.cancel(context, tag)
        }
    }

    private fun enqueueExpedited(
        context: Context,
        uniqueName: String,
        request: OneTimeWorkRequest.Builder,
    ) {
        val work = request
            .apply {
                if (Build.VERSION.SDK_INT >= 31) {
                    setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                }
            }
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_SECONDS, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(uniqueName, ExistingWorkPolicy.KEEP, work)
    }

    companion object {
        const val ACTION_APPROVE = "app.hapi.companion.action.PERMISSION_APPROVE"
        const val ACTION_DENY = "app.hapi.companion.action.PERMISSION_DENY"
        const val ACTION_REPLY = "app.hapi.companion.action.NOTIFICATION_REPLY"
        const val ACTION_DISMISS = "app.hapi.companion.action.NOTIFICATION_DISMISS"
        const val ACTION_QUEUE = "app.hapi.companion.action.QUEUE_CONTROL"
        const val EXTRA_QUEUE_REQUEST = "queueRequest"

        const val EXTRA_SESSION_ID = "app.hapi.companion.extra.SESSION_ID"
        const val EXTRA_HUB_URL = "app.hapi.companion.extra.HUB_URL"
        const val EXTRA_REQUEST_ID = "app.hapi.companion.extra.REQUEST_ID"
        const val EXTRA_TAG = "app.hapi.companion.extra.TAG"
        const val EXTRA_CHANNEL_ID = "app.hapi.companion.extra.CHANNEL_ID"
        const val EXTRA_TITLE = "app.hapi.companion.extra.TITLE"

        private const val BACKOFF_SECONDS = 10L
    }
}

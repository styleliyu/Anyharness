package app.hapi.companion.fcm

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import app.hapi.companion.R
import app.hapi.companion.di.localizedForAppLanguage
import app.hapi.companion.di.AppGraph
import app.hapi.companion.di.DataStoreChatDrafts
import app.hapi.companion.di.chatDraftsDataStore
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.QueueControlRequest
import kotlinx.coroutines.CancellationException

class QueueControlWorker(context: Context, params: WorkerParameters, private val graph: AppGraph) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val hub = inputData.getString(NotificationActionReceiver.EXTRA_HUB_URL) ?: return Result.failure()
        val session = inputData.getString(NotificationActionReceiver.EXTRA_SESSION_ID) ?: return Result.failure()
        val body = inputData.getString(NotificationActionReceiver.EXTRA_QUEUE_REQUEST) ?: return Result.failure()
        val request = runCatching { HapiJson.decodeFromString(QueueControlRequest.serializer(), body) }.getOrNull() ?: return Result.failure()
        graph.awaitReady()
        if (hub !in graph.hubRegistry.state.value.hubs) return Result.failure()
        val strings = applicationContext.localizedForAppLanguage(graph.appLanguage.value)
        val drafts = DataStoreChatDrafts(applicationContext.chatDraftsDataStore, hub)
        drafts.saveState(session, "queue-control", body)
        val tag = "queue:$hub:$session"
        applicationContext.getSharedPreferences("notification_sources", Context.MODE_PRIVATE).edit().putString(tag, hub).apply()
        try {
            val state = graph.pushHubAccess.withApi(hub) { it.controlQueue(session, request).queueControl }
            if (state.settled) drafts.saveState(session, "queue-control", "")
            PushNotifications.showActionResult(applicationContext, tag, session, "task_watch", strings.getString(R.string.harness_control_title),
                if (!state.settled) strings.getString(R.string.harness_control_pending) else if (state.operationId != request.operationId) strings.getString(R.string.harness_control_changed) else strings.getString(R.string.harness_control_confirmed), false)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) {
            PushNotifications.showActionResult(applicationContext, tag, session, "task_watch", strings.getString(R.string.harness_control_title), strings.getString(R.string.harness_control_unknown), false)
        }
        return Result.success()
    }
}

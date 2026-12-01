package app.hapi.companion.feature.taskwatch

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import app.hapi.companion.HapiApp
import app.hapi.companion.MainActivity
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import app.hapi.companion.di.localizedForAppLanguage
import app.hapi.companion.fcm.PushNotifications
import app.hapi.companion.feature.home.taskStatusLabel
import app.hapi.data.api.ApiError
import app.hapi.data.sse.ConnectionState
import app.hapi.data.sse.EngineEvent
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.SyncEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/** The watch scope outlives the chat screen and resolves current task bindings independently. */
class TaskWatchService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val graph get() = (application as HapiApp).appGraph
    private val strings get() = localizedForAppLanguage(graph.appLanguage.value)
    private var watchJob: Job? = null
    private var capsule: TaskCapsule? = null
    private var current = TaskWatchState()
    private var generation = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, strings.getString(R.string.watch_channel), NotificationManager.IMPORTANCE_LOW),
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_SHOW && capsule != null) { capsule?.show(); return START_NOT_STICKY }
        if (intent?.action == ACTION_STOP) {
            HarnessPrefs(this).clearTarget()
            stopSelf()
            return START_NOT_STICKY
        }
        val hub = intent?.getStringExtra(EXTRA_HUB)
        val session = intent?.getStringExtra(EXTRA_SESSION)
        if (hub == null || session == null || !NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            stopSelf()
            return START_NOT_STICKY
        }
        val target = WatchTarget(hub, session, intent.getBooleanExtra(EXTRA_OVERLAY, false), intent.getStringExtra(EXTRA_TASK))
        HarnessPrefs(this).saveTarget(target)
        generation++
        val ticket = generation
        watchJob?.cancel()
        capsule?.close()
        capsule = null
        TaskWatchRuntime.mutableTarget.value = target
        current = TaskWatchState()
        val notification = notification(target, current)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(ID, notification)
        }
        watchJob = scope.launch {
            graph.awaitReady()
            if (hub !in graph.hubRegistry.state.value.hubs) {
                stopSelf()
                return@launch
            }
            // Signing out the watched hub ends monitoring; switching the UI hub does not.
            launch {
                graph.hubRegistry.state.collect { if (hub !in it.hubs && ticket == generation) stopSelf() }
            }
            try {
                monitor(target) { state ->
                    if (ticket == generation) render(target, state)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (ticket == generation) render(target, current.copy(stage = WatchStage.Unavailable, startedAt = null))
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun monitor(target: WatchTarget, render: (TaskWatchState) -> Unit) = coroutineScope {
        val owned = HubGraph(target.hubUrl, graph.credentialStore, graph.authEvents, applicationContext)
        val engine = owned.sseEngine
        val store = owned.sessionStore
        var ownedCapsule: TaskCapsule? = null
        var capsuleSession: String? = null
        fun updateCapsule(currentTarget: WatchTarget) {
            if (!currentTarget.overlay || !Settings.canDrawOverlays(this@TaskWatchService) || capsuleSession == currentTarget.sessionId) return
            ownedCapsule?.close()
            capsuleSession = currentTarget.sessionId
            ownedCapsule = TaskCapsule(strings, owned, currentTarget,
                onOpen = { open(currentTarget) }, onStop = { HarnessPrefs(this@TaskWatchService).clearTarget(); stopSelf() },
                onSelect = { next -> start(this@TaskWatchService, target.hubUrl, next, true) },
                onError = { Toast.makeText(strings, R.string.watch_overlay_unavailable, Toast.LENGTH_LONG).show() })
            capsule = ownedCapsule
        }
        var taskId = target.taskId
        try {
            if (taskId == null) taskId = try { owned.session.api.findHarnessTask(target.sessionId).task.taskId }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { null }
            val watchedId = taskId
            if (watchedId != null) {
                var last = TaskWatchState()
                while (isActive) {
                    try {
                        val task = owned.session.api.getHarnessTask(watchedId).task
                        last = taskWatchState(task)
                        last.mainSessionId?.let { id ->
                            val currentTarget = target.copy(sessionId = id, taskId = watchedId)
                            if (TaskWatchRuntime.target.value != currentTarget) {
                                TaskWatchRuntime.mutableTarget.value = currentTarget
                                HarnessPrefs(this@TaskWatchService).saveTarget(currentTarget)
                            }
                            updateCapsule(currentTarget)
                        }
                        render(last)
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (failure: Exception) {
                        render(last.copy(aggregate = null,
                            stage = if (failure is ApiError && failure.status == 404) WatchStage.Unavailable else WatchStage.Disconnected,
                            startedAt = null, queueControl = null, requestId = null, requestSessionId = null, pending = 0))
                    }
                    delay(4000)
                }
                return@coroutineScope
            }
        } finally {
            if (taskId != null) {
                ownedCapsule?.close()
                owned.close()
            }
        }
        updateCapsule(target)
        val key = SseSubscriptionKey.Session(target.sessionId)
        val fresh = kotlinx.coroutines.flow.MutableStateFlow(false)
        val synced = kotlinx.coroutines.flow.MutableStateFlow<Long?>(null)
        val ended = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)
        var refreshJob: Job? = null
        var connectionEpoch = 0
        fun refresh() {
            refreshJob?.cancel()
            val epoch = connectionEpoch
            refreshJob = launch {
                fresh.value = false
                try {
                    store.loadSessionDetail(target.sessionId)
                    if (epoch == connectionEpoch && engine.connectionState(key).value.phase == ConnectionState.Phase.Connected) {
                        synced.value = System.currentTimeMillis()
                        fresh.value = true
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    fresh.value = false
                }
            }
        }
        try {
            launch {
                engine.connectionState(key).collect { connection ->
                    if (connection.phase != ConnectionState.Phase.Connected) {
                        connectionEpoch++
                        fresh.value = false
                    }
                }
            }
            launch {
                engine.events(key).onSubscription { engine.subscribe(key) }.collect { event ->
                    when (event) {
                        is EngineEvent.Handshake -> refresh()
                        is EngineEvent.Sync -> {
                            when (val update = event.event) {
                                is SyncEvent.SessionUpdated, is SyncEvent.SessionAdded -> {
                                    store.applySessionEvent(key, update)
                                    synced.value = System.currentTimeMillis()
                                    if (store.currentDetail(target.sessionId)?.thinking == true) ended.value = null
                                }
                                is SyncEvent.SessionEnded -> {
                                    ended.value = update.reason
                                    store.applySessionEvent(key, update)
                                    synced.value = System.currentTimeMillis()
                                }
                                is SyncEvent.SessionRemoved -> {
                                    store.applySessionEvent(key, update)
                                    fresh.value = true
                                    synced.value = System.currentTimeMillis()
                                }
                                else -> Unit
                            }
                        }
                    }
                }
            }
            combine(store.sessionDetail(target.sessionId), engine.connectionState(key), fresh, synced, ended) {
                    session, connection, isFresh, lastSync, reason ->
                taskWatchState(session, connection.phase == ConnectionState.Phase.Connected, isFresh, lastSync, reason)
            }.collect(render)
        } finally {
            refreshJob?.cancel()
            engine.unsubscribe(key)
            ownedCapsule?.close()
            owned.close()
        }
    }

    private fun render(target: WatchTarget, state: TaskWatchState) {
        current = state
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            stopSelf()
            return
        }
        getSystemService(NotificationManager::class.java).notify(ID, notification(target, state))
        capsule?.render(state, statusText(state), syncText(state))
    }

    private fun notification(target: WatchTarget, state: TaskWatchState): Notification {
        val public = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle(strings.getString(R.string.watch_public_title))
            .setContentText(strings.getString(R.string.watch_public_body)).build()
        val builder = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle(state.title)
            .setContentText(statusText(state))
            .setStyle(NotificationCompat.BigTextStyle().bigText("${statusText(state)}\n${syncText(state)}"))
            .setContentIntent(if (target.overlay) PendingIntent.getService(this, 3,
                Intent(this, TaskWatchService::class.java).setAction(ACTION_SHOW)
                    .putExtra(EXTRA_HUB, target.hubUrl).putExtra(EXTRA_SESSION, state.mainSessionId ?: target.sessionId)
                    .putExtra(EXTRA_TASK, TaskWatchRuntime.target.value?.taskId ?: target.taskId).putExtra(EXTRA_OVERLAY, true),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) else openIntent(target))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
        if (state.stage !in listOf(WatchStage.Syncing, WatchStage.Disconnected, WatchStage.Unavailable) || state.queueControl?.operationId != null) {
            val type = when { state.question -> app.hapi.data.push.PushType.INPUT_REQUEST
                state.requestId != null -> app.hapi.data.push.PushType.PERMISSION_REQUEST
                else -> app.hapi.data.push.PushType.TASK_NOTIFICATION }
            val actionSession = state.requestSessionId ?: state.mainSessionId ?: target.sessionId
            PushNotifications.addConfiguredActions(this, builder, app.hapi.data.push.PushPayload(type, "task-watch", actionSession,
                state.title, null, state.title, statusText(state), state.requestId, null, "1", null,
                sourceHubUrl = target.hubUrl), state.queueControl, limit = 2)
        }
        builder.addAction(0, strings.getString(R.string.watch_stop), PendingIntent.getService(
            this, 1, Intent(this, TaskWatchService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        state.startedAt?.takeIf { it <= System.currentTimeMillis() }?.let {
            builder.setWhen(it).setUsesChronometer(true)
        }
        return builder.build()
    }

    private fun statusText(state: TaskWatchState): String = state.aggregate?.let { taskStatusLabel(it) } ?: strings.getString(when (state.stage) {
        WatchStage.Syncing -> R.string.watch_syncing
        WatchStage.Disconnected -> R.string.watch_disconnected
        WatchStage.Running -> R.string.watch_running
        WatchStage.Approval -> R.string.watch_approval
        WatchStage.Input -> R.string.watch_input
        WatchStage.Idle -> R.string.watch_idle
        WatchStage.Stopped -> R.string.watch_stopped
        WatchStage.Error -> R.string.watch_error
        WatchStage.Unavailable -> R.string.watch_unavailable
    })

    private fun syncText(state: TaskWatchState): String = state.syncedAt?.let {
        strings.getString(R.string.watch_last_sync, DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(it)))
    } ?: strings.getString(R.string.watch_no_sync)

    private fun openIntent(target: WatchTarget): PendingIntent = PendingIntent.getActivity(
        this, 2, Intent(this, MainActivity::class.java)
            .setAction(PushNotifications.ACTION_OPEN_SESSION)
            .putExtra(PushNotifications.EXTRA_SESSION_ID, current.mainSessionId ?: target.sessionId)
            .putExtra(EXTRA_TASK, TaskWatchRuntime.target.value?.taskId ?: target.taskId)
            .putExtra(EXTRA_HUB, target.hubUrl)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun open(target: WatchTarget) { openIntent(target).send() }

    override fun onDestroy() {
        generation++
        watchJob?.cancel()
        scope.cancel()
        capsule?.close()
        TaskWatchRuntime.mutableTarget.value = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_HUB = "app.hapi.companion.watch.HUB"
        const val EXTRA_TASK = "app.hapi.companion.watch.TASK"
        private const val EXTRA_SESSION = "session"
        private const val EXTRA_OVERLAY = "overlay"
        private const val ACTION_STOP = "app.hapi.companion.watch.STOP"
        private const val ACTION_SHOW = "app.hapi.companion.watch.SHOW"
        private const val CHANNEL = "task_watch"
        private const val ID = 0x5741

        fun start(context: Context, hubUrl: String, sessionId: String, overlay: Boolean, taskId: String? = null) {
            ContextCompat.startForegroundService(context, Intent(context, TaskWatchService::class.java)
                .putExtra(EXTRA_HUB, hubUrl).putExtra(EXTRA_SESSION, sessionId).putExtra(EXTRA_OVERLAY, overlay).putExtra(EXTRA_TASK, taskId))
        }

        fun stop(context: Context) { HarnessPrefs(context).clearTarget(); context.stopService(Intent(context, TaskWatchService::class.java)) }
    }
}

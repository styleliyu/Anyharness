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
import app.hapi.data.sse.ConnectionState
import app.hapi.data.sse.EngineEvent
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SyncEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/**
 * Unified foreground keep-alive & Dynamic Island watch service (v0.9.0 Stage 0).
 *
 * Shares the process-wide active [HubGraph] from `AppGraph` instead of opening
 * an isolated secondary `HubGraph`, so it automatically rides `EndpointRouter`
 * dual-channel racing, `AndroidNetworkMonitor` seamless failover, and the single
 * shared global SSE pipe (`SseSubscriptionKey.Global` / `all=true`) with zero
 * HTTP polling (RL-3).
 */
class TaskWatchService : Service() {
    private val serviceExceptionHandler = CoroutineExceptionHandler { _, throwable ->
        app.hapi.companion.feature.settings.AppDiagnosticsLog.record(
            "ERROR",
            "TaskWatchService",
            throwable.message ?: throwable.javaClass.simpleName,
        )
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + serviceExceptionHandler)
    private val graph get() = (application as HapiApp).appGraph
    private val strings get() = localizedForAppLanguage(graph.appLanguage.value)
    private var monitorJob: Job? = null
    private var capsule: TaskCapsule? = null
    private var current = TaskWatchState()
    private var activeHubForKeepAlive: HubGraph? = null
    private var isForegroundStarted = false
    private val overlayTargetFlow = MutableStateFlow<WatchTarget?>(null)
    private var keepAliveRequested = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, strings.getString(R.string.watch_channel), NotificationManager.IMPORTANCE_LOW).apply {
                setSound(null, null)
                enableVibration(false)
            },
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val startedAsForeground = intent?.getBooleanExtra(EXTRA_FOREGROUND_START, false) == true
        when (intent?.action) {
            ACTION_SHOW -> {
                if (startedAsForeground && !isForegroundStarted) {
                    if (!ensureForeground(overlayTargetFlow.value, current)) return START_NOT_STICKY
                }
                capsule?.show()
                return START_NOT_STICKY
            }
            ACTION_STOP -> {
                if (startedAsForeground && !isForegroundStarted) {
                    ensureForeground(null, current)
                }
                keepAliveRequested = false
                overlayTargetFlow.value = null
                TaskWatchRuntime.mutableTarget.value = null
                HarnessPrefs(this).clearTarget()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_RELEASE_KEEP_ALIVE -> {
                if (startedAsForeground && !isForegroundStarted) {
                    ensureForeground(null, current)
                }
                keepAliveRequested = false
                if (overlayTargetFlow.value == null) {
                    stopSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_KEEP_ALIVE -> {
                // Always satisfy startForegroundService contract before any early stopSelf (RL-3).
                if (!ensureForeground(overlayTargetFlow.value, current)) {
                    return START_NOT_STICKY
                }
                if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                keepAliveRequested = true
                ensureMonitorLoop()
                return START_STICKY
            }
        }

        // Explicit Dynamic Island / session watch gesture
        if (startedAsForeground && !isForegroundStarted) {
            if (!ensureForeground(overlayTargetFlow.value, current)) return START_NOT_STICKY
        }
        if (!HarnessPrefs(this).islandEnabled()) {
            HarnessPrefs(this).clearTarget()
            overlayTargetFlow.value = null
            TaskWatchRuntime.mutableTarget.value = null
            if (!keepAliveRequested) stopSelf()
            return START_NOT_STICKY
        }
        val hub = intent?.getStringExtra(EXTRA_HUB)
        val session = intent?.getStringExtra(EXTRA_SESSION)
        if (hub == null || session == null || !NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            if (!keepAliveRequested) stopSelf()
            return START_NOT_STICKY
        }

        val target = WatchTarget(
            hubUrl = hub,
            sessionId = session,
            overlay = intent.getBooleanExtra(EXTRA_OVERLAY, false),
            taskId = intent.getStringExtra(EXTRA_TASK),
            expandImmediately = intent.getBooleanExtra(EXTRA_EXPAND, false),
        )
        HarnessPrefs(this).saveTarget(target)
        TaskWatchRuntime.mutableTarget.value = target
        overlayTargetFlow.value = target
        current = TaskWatchState()
        if (!ensureForeground(target, current)) {
            return START_NOT_STICKY
        }
        ensureMonitorLoop()
        return START_NOT_STICKY
    }

    private fun ensureForeground(target: WatchTarget?, state: TaskWatchState): Boolean {
        val notif = runCatching {
            if (target != null) notification(target, state) else keepAliveNotification(state)
        }.getOrElse { error ->
            app.hapi.companion.feature.settings.AppDiagnosticsLog.record(
                "ERROR",
                "TaskWatchService",
                "Notification build failed: ${error.message ?: error.javaClass.simpleName}",
            )
            stopSelf()
            return false
        }
        if (!isForegroundStarted) {
            return try {
                if (Build.VERSION.SDK_INT >= 34) {
                    startForeground(ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
                } else {
                    startForeground(ID, notif)
                }
                isForegroundStarted = true
                true
            } catch (error: Throwable) {
                app.hapi.companion.feature.settings.AppDiagnosticsLog.record(
                    "ERROR",
                    "TaskWatchService",
                    "startForeground rejected: ${error.javaClass.simpleName}: ${error.message}",
                )
                stopSelf()
                false
            }
        }
        runCatching { getSystemService(NotificationManager::class.java).notify(ID, notif) }
        return true
    }

    private fun ensureMonitorLoop() {
        if (monitorJob?.isActive == true) return
        monitorJob = scope.launch {
            runCatching { graph.awaitReady() }.onFailure {
                stopSelf()
                return@launch
            }
            combine(graph.activeHubGraph, overlayTargetFlow) { hub, target -> hub to target }
                .collectLatest { (hub, target) ->
                    activeHubForKeepAlive?.takeIf { it !== hub }?.setBackgroundKeepAlive(false)
                    activeHubForKeepAlive = hub
                    if (hub == null) {
                        capsule?.close()
                        capsule = null
                        stopSelf()
                        return@collectLatest
                    }
                    hub.setBackgroundKeepAlive(true)
                    try {
                        if (target != null && target.hubUrl == hub.hubUrl) {
                            monitorFocusedSession(hub, target) { state -> renderFocused(target, state) }
                        } else {
                            capsule?.close()
                            capsule = null
                            monitorGlobalKeepAlive(hub)
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        if (target != null) {
                            renderFocused(target, current.copy(stage = WatchStage.Unavailable, startedAt = null))
                        }
                    }
                }
        }
    }

    /**
     * Global background keep-alive mode: rides [HubGraph]'s existing `GlobalSsePipe`
     * (`SseSubscriptionKey.Global`) with zero duplicate sockets or HTTP polling.
     */
    private suspend fun monitorGlobalKeepAlive(hub: HubGraph) {
        combine(
            hub.sessionStore.sessions,
            hub.sseEngine.connectionState(SseSubscriptionKey.Global),
            graph.keepAliveDecision,
        ) { sessions, conn, decision ->
            Triple(sessions, conn, decision)
        }.collect { (sessions, conn, decision) ->
            if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
                stopSelf()
                return@collect
            }
            val active = sessions.filter { it.active && it.metadata?.lifecycleState != "archived" }
            val runningCount = active.count { it.thinking }
            val pendingCount = active.sumOf { it.pendingRequestsCount }
            val title = when {
                pendingCount > 0 -> "AnyHarness · $pendingCount 项待审批"
                runningCount > 0 -> "AnyHarness · $runningCount 个任务运行中"
                decision.phase == KeepAlivePhase.IDLE_GRACE -> "AnyHarness · 后台待机（闲置后自动省电）"
                else -> "AnyHarness · 全局实时保活中"
            }
            val stage = when {
                conn.phase != ConnectionState.Phase.Connected -> WatchStage.Disconnected
                pendingCount > 0 -> WatchStage.Approval
                runningCount > 0 -> WatchStage.Running
                else -> WatchStage.Idle
            }
            val state = TaskWatchState(
                title = title,
                stage = stage,
                pending = pendingCount,
                syncedAt = System.currentTimeMillis().takeIf { conn.phase == ConnectionState.Phase.Connected },
            )
            current = state
            getSystemService(NotificationManager::class.java).notify(ID, keepAliveNotification(state))
        }
    }

    /**
     * Focused Dynamic Island monitor sharing [hub] (`EndpointRouter`, `SessionStore`,
     * `SseEngine` & `GlobalSsePipe`) — zero duplicate `HubGraph` instances.
     */
    private suspend fun monitorFocusedSession(
        hub: HubGraph,
        target: WatchTarget,
        render: (TaskWatchState) -> Unit,
    ) = coroutineScope {
        val engine = hub.sseEngine
        val store = hub.sessionStore
        var ownedCapsule: TaskCapsule? = null
        var capsuleSession: String? = null
        fun updateCapsule(currentTarget: WatchTarget) {
            if (!currentTarget.overlay || !Settings.canDrawOverlays(this@TaskWatchService) || capsuleSession == currentTarget.sessionId) return
            ownedCapsule?.close()
            capsuleSession = currentTarget.sessionId
            ownedCapsule = TaskCapsule(
                context = strings,
                hub = hub,
                target = currentTarget,
                onOpen = { open(currentTarget) },
                onStop = {
                    HarnessPrefs(this@TaskWatchService).clearTarget()
                    TaskWatchRuntime.mutableTarget.value = null
                    overlayTargetFlow.value = null
                    if (!keepAliveRequested) stopSelf()
                },
                onSelect = { next, expand ->
                    start(this@TaskWatchService, target.hubUrl, next, true, expandImmediately = expand)
                },
                onError = { Toast.makeText(strings, R.string.watch_overlay_unavailable, Toast.LENGTH_LONG).show() },
            )
            capsule = ownedCapsule
        }
        updateCapsule(target)
        val key = SseSubscriptionKey.Session(target.sessionId)
        val fresh = MutableStateFlow(store.currentDetail(target.sessionId) != null)
        val synced = MutableStateFlow<Long?>(null)
        val ended = MutableStateFlow<String?>(null)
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
                        is EngineEvent.Handshake -> {
                            if (event.resume == EngineEvent.Resume.Gap || store.currentDetail(target.sessionId) == null) {
                                refresh()
                            } else {
                                fresh.value = true
                                synced.value = System.currentTimeMillis()
                            }
                        }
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
            combine(
                store.sessionDetail(target.sessionId),
                store.sessions,
                engine.connectionState(key),
                fresh,
                synced,
                ended,
            ) { values ->
                val session = values[0] as Session?
                @Suppress("UNCHECKED_CAST")
                val allSessions = values[1] as List<SessionSummary>
                val connection = values[2] as ConnectionState
                val isFresh = values[3] as Boolean
                val lastSync = values[4] as Long?
                val reason = values[5] as String?
                taskWatchState(session, connection.phase == ConnectionState.Phase.Connected, isFresh, lastSync, reason, allSessions)
            }.collect(render)
        } finally {
            refreshJob?.cancel()
            engine.unsubscribe(key)
            ownedCapsule?.close()
            if (capsule === ownedCapsule) capsule = null
        }
    }

    private fun renderFocused(target: WatchTarget, state: TaskWatchState) {
        current = state
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            stopSelf()
            return
        }
        getSystemService(NotificationManager::class.java).notify(ID, notification(target, state))
        capsule?.render(state, statusText(state), syncText(state))
    }

    private fun keepAliveNotification(state: TaskWatchState): Notification {
        val openHome = PendingIntent.getActivity(
            this,
            10,
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val subtitle = when (state.stage) {
            WatchStage.Disconnected -> "网络切换或重连中，恢复后自动续传事件"
            WatchStage.Approval -> "有待审批操作，点开直接处理"
            WatchStage.Running -> "正在实时监听所有会话审批与完成事件"
            else -> "已连入全局事件流，锁屏也可及时收到提醒"
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle(state.title)
            .setContentText(subtitle)
            .setContentIntent(openHome)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setOngoing(true)
            .addAction(
                0,
                strings.getString(R.string.watch_stop),
                PendingIntent.getService(
                    this,
                    1,
                    Intent(this, TaskWatchService::class.java).setAction(ACTION_STOP),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
            .build()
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
            .setContentIntent(
                if (target.overlay) {
                    PendingIntent.getService(
                        this,
                        3,
                        Intent(this, TaskWatchService::class.java).setAction(ACTION_SHOW)
                            .putExtra(EXTRA_HUB, target.hubUrl)
                            .putExtra(EXTRA_SESSION, state.mainSessionId ?: target.sessionId)
                            .putExtra(EXTRA_TASK, TaskWatchRuntime.target.value?.taskId ?: target.taskId)
                            .putExtra(EXTRA_OVERLAY, true),
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    )
                } else {
                    openIntent(target)
                },
            )
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setOngoing(true)
        if (state.stage !in listOf(WatchStage.Syncing, WatchStage.Disconnected, WatchStage.Unavailable) || state.queueControl?.operationId != null) {
            val type = when {
                state.question -> app.hapi.data.push.PushType.INPUT_REQUEST
                state.requestId != null -> app.hapi.data.push.PushType.PERMISSION_REQUEST
                else -> app.hapi.data.push.PushType.TASK_NOTIFICATION
            }
            val actionSession = state.requestSessionId ?: state.mainSessionId ?: target.sessionId
            PushNotifications.addConfiguredActions(
                this,
                builder,
                app.hapi.data.push.PushPayload(
                    type, "task-watch", actionSession,
                    state.title, null, state.title, statusText(state), state.requestId, null, "1", null,
                    sourceHubUrl = target.hubUrl,
                ),
                state.queueControl,
                limit = 2,
            )
        }
        builder.addAction(
            0,
            strings.getString(R.string.watch_stop),
            PendingIntent.getService(
                this,
                1,
                Intent(this, TaskWatchService::class.java).setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )
        state.startedAt?.takeIf { it <= System.currentTimeMillis() }?.let {
            builder.setWhen(it).setUsesChronometer(true)
        }
        return builder.build()
    }

    private fun statusText(state: TaskWatchState): String = state.aggregate?.let { taskStatusLabel(it) } ?: strings.getString(
        when (state.stage) {
            WatchStage.Syncing -> R.string.watch_syncing
            WatchStage.Disconnected -> R.string.watch_disconnected
            WatchStage.Running -> R.string.watch_running
            WatchStage.Approval -> R.string.watch_approval
            WatchStage.Input -> R.string.watch_input
            WatchStage.Idle -> R.string.watch_idle
            WatchStage.Stopped -> R.string.watch_stopped
            WatchStage.Error -> R.string.watch_error
            WatchStage.Unavailable -> R.string.watch_unavailable
        },
    )

    private fun syncText(state: TaskWatchState): String = state.syncedAt?.let {
        strings.getString(R.string.watch_last_sync, DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(it)))
    } ?: strings.getString(R.string.watch_no_sync)

    private fun openIntent(target: WatchTarget): PendingIntent = PendingIntent.getActivity(
        this,
        2,
        Intent(this, MainActivity::class.java)
            .setAction(PushNotifications.ACTION_OPEN_SESSION)
            .putExtra(PushNotifications.EXTRA_SESSION_ID, current.mainSessionId ?: target.sessionId)
            .putExtra(EXTRA_TASK, TaskWatchRuntime.target.value?.taskId ?: target.taskId)
            .putExtra(EXTRA_HUB, target.hubUrl)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun open(target: WatchTarget) {
        openIntent(target).send()
    }

    override fun onDestroy() {
        activeHubForKeepAlive?.setBackgroundKeepAlive(false)
        activeHubForKeepAlive = null
        monitorJob?.cancel()
        scope.cancel()
        capsule?.close()
        capsule = null
        TaskWatchRuntime.mutableTarget.value = null
        overlayTargetFlow.value = null
        isForegroundStarted = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_HUB = "app.hapi.companion.watch.HUB"
        const val EXTRA_TASK = "app.hapi.companion.watch.TASK"
        private const val EXTRA_SESSION = "session"
        private const val EXTRA_OVERLAY = "overlay"
        private const val EXTRA_EXPAND = "expand"
        private const val EXTRA_FOREGROUND_START = "foreground_start"
        private const val ACTION_STOP = "app.hapi.companion.watch.STOP"
        private const val ACTION_SHOW = "app.hapi.companion.watch.SHOW"
        private const val ACTION_KEEP_ALIVE = "app.hapi.companion.watch.KEEP_ALIVE"
        private const val ACTION_RELEASE_KEEP_ALIVE = "app.hapi.companion.watch.RELEASE_KEEP_ALIVE"
        private const val CHANNEL = "task_watch"
        private const val ID = 0x5741

        fun ensureKeepAlive(context: Context, hubUrl: String) {
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
            runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, TaskWatchService::class.java)
                        .setAction(ACTION_KEEP_ALIVE)
                        .putExtra(EXTRA_HUB, hubUrl)
                        .putExtra(EXTRA_FOREGROUND_START, true),
                )
            }
        }

        fun releaseKeepAlive(context: Context) {
            runCatching {
                context.startService(
                    Intent(context, TaskWatchService::class.java).setAction(ACTION_RELEASE_KEEP_ALIVE),
                )
            }
        }

        fun start(
            context: Context,
            hubUrl: String,
            sessionId: String,
            overlay: Boolean,
            taskId: String? = null,
            expandImmediately: Boolean = false,
        ) {
            if (!HarnessPrefs(context).islandEnabled() || !NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                return
            }
            runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, TaskWatchService::class.java)
                        .putExtra(EXTRA_HUB, hubUrl)
                        .putExtra(EXTRA_SESSION, sessionId)
                        .putExtra(EXTRA_OVERLAY, overlay)
                        .putExtra(EXTRA_TASK, taskId)
                        .putExtra(EXTRA_EXPAND, expandImmediately)
                        .putExtra(EXTRA_FOREGROUND_START, true),
                )
            }
        }

        fun stop(context: Context) {
            HarnessPrefs(context).clearTarget()
            TaskWatchRuntime.mutableTarget.value = null
            context.stopService(Intent(context, TaskWatchService::class.java))
        }
    }
}

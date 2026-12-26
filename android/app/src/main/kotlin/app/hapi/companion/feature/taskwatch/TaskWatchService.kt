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
    private val strings get() = this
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
        isRunning = true
        ensureNotificationChannel()
    }

    private fun ensureNotificationChannel() {
        runCatching {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, getString(R.string.watch_channel), NotificationManager.IMPORTANCE_LOW).apply {
                    description = "显示后台连接和正在关注的任务。"
                    setSound(null, null)
                    enableVibration(false)
                },
            )
        }
    }

    /**
     * Zero-dependency bootstrap notification guaranteed never to throw so `startForeground()`
     * always satisfies Android 12+/15 foreground service contract immediately inside `onStartCommand`.
     */
    private fun minimalBootstrapNotification(): Notification {
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle("AnyHarness")
            .setContentText("正在连接电脑…")
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setOngoing(true)
            .build()
    }

    private fun promoteToForegroundImmediate(): Boolean {
        val bootstrap = minimalBootstrapNotification()
        return try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(ID, bootstrap, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(ID, bootstrap)
            }
            isForegroundStarted = true
            true
        } catch (error: Throwable) {
            app.hapi.companion.feature.settings.AppDiagnosticsLog.record(
                "ERROR",
                "TaskWatchService",
                "startForeground immediate rejected: ${error.javaClass.simpleName}: ${error.message}",
            )
            false
        }
    }

    private fun stopSafely(startId: Int? = null) {
        if (isForegroundStarted) {
            runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
            isForegroundStarted = false
        }
        if (startId != null) {
            stopSelf(startId)
        } else {
            stopSelf()
        }
    }

    private fun stopAfterFailure(message: Int? = null, startId: Int? = null) {
        val watching = overlayTargetFlow.value != null
        if (watching) HarnessPrefs(this).clearTarget()
        monitorJob?.cancel()
        keepAliveRequested = false
        overlayTargetFlow.value = null
        TaskWatchRuntime.mutableTarget.value = null
        if (message != null || watching) {
            Toast.makeText(this, message ?: R.string.notif_tracking_stopped, Toast.LENGTH_LONG).show()
        }
        stopSafely(startId)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        app.hapi.companion.feature.settings.AppDiagnosticsLog.record(
            "WARN",
            "TaskWatchService",
            "FGS timeout (type=$fgsType, startId=$startId); gracefully releasing keep-alive.",
        )
        stopAfterFailure(startId = startId)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            if (!isForegroundStarted) stopSafely(startId)
            return START_NOT_STICKY
        }
        val startedAsForeground = intent.getBooleanExtra(EXTRA_FOREGROUND_START, false)
        // Only promote immediately when started via startForegroundService(); never promote ACTION_STOP or release intents.
        if (startedAsForeground && !isForegroundStarted) {
            if (!promoteToForegroundImmediate()) {
                stopAfterFailure(R.string.notif_tracking_failed.takeIf { intent.hasExtra(EXTRA_SESSION) }, startId)
                return START_NOT_STICKY
            }
        }

        when (intent.action) {
            ACTION_SHOW -> {
                val target = overlayTargetFlow.value
                if (target == null) {
                    if (!keepAliveRequested) stopSafely(startId)
                } else if (target.sessionId == intent.getStringExtra(EXTRA_SESSION) &&
                    target.hubUrl == intent.getStringExtra(EXTRA_HUB) && target.taskId == intent.getStringExtra(EXTRA_TASK)
                ) {
                    if (capsule == null || !Settings.canDrawOverlays(this)) open(target) else capsule?.show()
                }
                return START_NOT_STICKY
            }
            ACTION_STOP -> {
                keepAliveRequested = false
                overlayTargetFlow.value = null
                TaskWatchRuntime.mutableTarget.value = null
                HarnessPrefs(this).clearTarget()
                stopSafely(startId)
                return START_NOT_STICKY
            }
            ACTION_RELEASE_OVERLAY -> {
                HarnessPrefs(this).clearTarget()
                TaskWatchRuntime.mutableTarget.value = null
                overlayTargetFlow.value = null
                capsule?.close()
                capsule = null
                if (!keepAliveRequested) {
                    stopSafely(startId)
                } else if (isForegroundStarted) {
                    ensureForeground(null, TaskWatchState())
                }
                return START_NOT_STICKY
            }
            ACTION_RELEASE_KEEP_ALIVE -> {
                keepAliveRequested = false
                if (overlayTargetFlow.value == null) {
                    stopSafely(startId)
                }
                return START_NOT_STICKY
            }
            ACTION_KEEP_ALIVE -> {
                keepAliveRequested = graph.automaticKeepAlive.acceptStart(notificationsEnabled(this))
                if (!keepAliveRequested) {
                    if (overlayTargetFlow.value == null) stopSafely(startId)
                    return START_NOT_STICKY
                }
                ensureMonitorLoop()
                return START_NOT_STICKY
            }
        }

        // Explicit Dynamic Island / session watch gesture
        val hub = intent.getStringExtra(EXTRA_HUB)
        val session = intent.getStringExtra(EXTRA_SESSION)
        if (hub.isNullOrBlank() || session.isNullOrBlank()) {
            if (!keepAliveRequested) stopSafely(startId)
            return START_NOT_STICKY
        }
        startProblem(this)?.let { problem ->
            stopAfterFailure(problem, startId)
            return START_NOT_STICKY
        }

        val wantsOverlay = intent.getBooleanExtra(EXTRA_OVERLAY, false)
        val target = WatchTarget(
            hubUrl = hub,
            sessionId = session,
            overlay = wantsOverlay && Settings.canDrawOverlays(this),
            taskId = intent.getStringExtra(EXTRA_TASK),
            expandImmediately = intent.getBooleanExtra(EXTRA_EXPAND, false),
            autoFollow = intent.getBooleanExtra(EXTRA_AUTO_FOLLOW, true),
        )
        val changed = overlayTargetFlow.value != target
        if (!changed && current.stage == WatchStage.Unavailable) {
            monitorJob?.cancel()
            monitorJob = null
            current = TaskWatchState()
        } else if (changed) {
            current = TaskWatchState()
        }
        if (!ensureForeground(target, current)) return START_NOT_STICKY
        HarnessPrefs(this).saveTarget(target)
        TaskWatchRuntime.mutableTarget.value = target
        overlayTargetFlow.value = target
        ensureMonitorLoop()
        if (changed && overlayTargetFlow.value == target && current.stage != WatchStage.Unavailable) {
            val message = if (wantsOverlay && !target.overlay) R.string.watch_overlay_unavailable else R.string.notif_tracking_started
            Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
        }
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
            stopAfterFailure(R.string.notif_tracking_failed.takeIf { target != null })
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
                stopAfterFailure(R.string.notif_tracking_failed.takeIf { target != null })
                false
            }
        }
        return try {
            getSystemService(NotificationManager::class.java).notify(ID, notif)
            true
        } catch (_: RuntimeException) {
            stopAfterFailure(R.string.notif_tracking_failed.takeIf { target != null })
            false
        }
    }

    private fun ensureMonitorLoop() {
        if (monitorJob?.isActive == true) return
        monitorJob = scope.launch {
            runCatching { graph.awaitReady() }.onFailure {
                if (it !is CancellationException) stopAfterFailure()
                return@launch
            }
            combine(graph.activeHubGraph, overlayTargetFlow) { hub, target -> hub to target }
                .collectLatest { (hub, target) ->
                    activeHubForKeepAlive?.takeIf { it !== hub }?.setBackgroundKeepAlive(false)
                    activeHubForKeepAlive = hub
                    if (hub == null || (target != null && target.hubUrl != hub.hubUrl)) {
                        capsule?.close()
                        capsule = null
                        if (hub != null && keepAliveRequested) {
                            HarnessPrefs(this@TaskWatchService).clearTarget()
                            TaskWatchRuntime.mutableTarget.value = null
                            overlayTargetFlow.value = null
                        } else {
                            stopAfterFailure()
                        }
                        return@collectLatest
                    }
                    hub.setBackgroundKeepAlive(true)
                    try {
                        if (target != null) {
                            monitorFocusedSession(hub, target) { state -> renderFocused(target, state) }
                        } else {
                            capsule?.close()
                            capsule = null
                            monitorGlobalKeepAlive(hub)
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        if (target == null) stopAfterFailure()
                        else renderFocused(target, TaskWatchState(
                            title = current.title,
                            stage = WatchStage.Unavailable,
                            syncedAt = current.syncedAt,
                        ))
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
            if (!notificationsEnabled(this)) {
                stopAfterFailure()
                return@collect
            }
            val active = sessions.filter { it.active && it.metadata?.lifecycleState != "archived" }
            val runningCount = active.count { it.thinking }
            val pendingCount = active.sumOf { it.pendingRequestsCount }
            val title = when {
                conn.phase != ConnectionState.Phase.Connected -> "AnyHarness · 正在连接电脑"
                pendingCount > 0 -> "AnyHarness · $pendingCount 项待处理"
                runningCount > 0 -> "AnyHarness · $runningCount 个任务运行中"
                decision.phase == KeepAlivePhase.IDLE_GRACE -> "AnyHarness · 暂时待机"
                else -> "AnyHarness · 已连接电脑"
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
            ensureForeground(null, state)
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
                    if (!keepAliveRequested) stopSafely()
                },
                onSelect = { next, expand ->
                    // Explicit user pick pins the capsule to the selected session (autoFollow = false).
                    try {
                        start(
                            this@TaskWatchService,
                            target.hubUrl,
                            next,
                            true,
                            expandImmediately = expand,
                            autoFollow = false,
                        )
                    } catch (_: IllegalStateException) {
                        Toast.makeText(strings, startProblem(strings) ?: R.string.notif_tracking_failed, Toast.LENGTH_LONG).show()
                    }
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
                engine.events(key).onSubscription { engine.subscribe(key, owner = this@TaskWatchService) }.collect { event ->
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
                graph.notificationSettings,
            ) { values ->
                val session = values[0] as Session?
                @Suppress("UNCHECKED_CAST")
                val allSessions = values[1] as List<SessionSummary>
                val connection = values[2] as ConnectionState
                val isFresh = values[3] as Boolean
                val lastSync = values[4] as Long?
                val reason = values[5] as String?
                Triple(session, allSessions, taskWatchState(session, connection.phase == ConnectionState.Phase.Connected, isFresh, lastSync, reason, allSessions))
            }.collect { (session, allSessions, state) ->
                // Auto-follow (B11): when not expanded and current focused session is idle/stopped,
                // smoothly follow any higher-priority active session (Pending Approval > Running).
                if (target.autoFollow && ownedCapsule?.isExpanded != true) {
                    val currentBusy = session?.active == true &&
                        (session.thinking || !session.agentState?.requests.isNullOrEmpty())
                    if (!currentBusy) {
                        val activeCandidates = allSessions.filter {
                            it.id != target.sessionId && it.active && it.metadata?.lifecycleState != "archived"
                        }
                        val nextTargetSession = activeCandidates
                            .filter { it.pendingRequestsCount > 0 }
                            .minByOrNull { it.pendingRequests.firstOrNull()?.since ?: it.updatedAt }
                            ?: activeCandidates
                                .filter { it.thinking }
                                .maxByOrNull { it.updatedAt }
                        if (nextTargetSession != null) {
                            val nextTarget = target.followSession(nextTargetSession.id)
                            HarnessPrefs(this@TaskWatchService).saveTarget(nextTarget)
                            TaskWatchRuntime.mutableTarget.value = nextTarget
                            overlayTargetFlow.value = nextTarget
                            return@collect
                        }
                    }
                }
                render(state)
            }
        } finally {
            refreshJob?.cancel()
            engine.unsubscribe(key, owner = this@TaskWatchService)
            ownedCapsule?.close()
            if (capsule === ownedCapsule) capsule = null
        }
    }

    private fun renderFocused(target: WatchTarget, state: TaskWatchState) {
        if (overlayTargetFlow.value != target) return
        current = state
        startProblem(this)?.let { problem ->
            stopAfterFailure(problem)
            return
        }
        if (!ensureForeground(target, state)) return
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
            WatchStage.Disconnected -> "连接恢复后再更新任务状态。"
            WatchStage.Syncing -> "正在同步任务状态…"
            WatchStage.Approval -> "打开工作台核对待处理的请求。"
            WatchStage.Running -> "打开工作台查看进度。"
            else -> "正在接收任务提醒。"
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle(state.title)
            .setContentText(subtitle)
            .setContentIntent(openHome)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(PushNotifications.publicNotification(this, CHANNEL))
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
        val builder = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_hapi)
            .setContentTitle(state.title)
            .setContentText(statusText(state))
            .setStyle(NotificationCompat.BigTextStyle().bigText("${statusText(state)}\n${syncText(state)}"))
            .setContentIntent(
                if (target.overlay && capsule != null && Settings.canDrawOverlays(this)) {
                    PendingIntent.getService(
                        this,
                        3,
                        Intent(this, TaskWatchService::class.java).setAction(ACTION_SHOW)
                            .setData(watchUri(target))
                            .putExtra(EXTRA_HUB, target.hubUrl)
                            .putExtra(EXTRA_SESSION, state.mainSessionId ?: target.sessionId)
                            .putExtra(EXTRA_TASK, target.taskId)
                            .putExtra(EXTRA_OVERLAY, true),
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    )
                } else {
                    openIntent(target)
                },
            )
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(PushNotifications.publicNotification(this, CHANNEL))
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setOngoing(true)
        if (state.canShowNotificationActions(graph.notificationSettings.value.quickApprovalActionsEnabled)) {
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
                    state.title, null, state.title, statusText(state), state.requestId, null, "1",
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

    private fun statusText(state: TaskWatchState): String = state.aggregate
        ?.takeUnless { state.stage in listOf(WatchStage.Disconnected, WatchStage.Syncing, WatchStage.Unavailable, WatchStage.Input) }
        ?.let { taskStatusLabel(it) } ?: strings.getString(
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

    private fun watchUri(target: WatchTarget): android.net.Uri = android.net.Uri.Builder()
        .scheme("hapi-internal").authority("watch")
        .appendPath(target.hubUrl).appendPath(target.sessionId).appendPath(target.taskId.orEmpty()).build()

    private fun openIntent(target: WatchTarget): PendingIntent = PendingIntent.getActivity(
        this,
        2,
        Intent(this, MainActivity::class.java)
            .setAction(PushNotifications.ACTION_OPEN_SESSION)
            .setData(watchUri(target))
            .putExtra(PushNotifications.EXTRA_SESSION_ID, target.sessionId)
            .putExtra(EXTRA_TASK, target.taskId)
            .putExtra(EXTRA_HUB, target.hubUrl)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun open(target: WatchTarget) {
        openIntent(target).send()
    }

    override fun onDestroy() {
        isRunning = false
        graph.automaticKeepAlive.serviceStopped()
        activeHubForKeepAlive?.setBackgroundKeepAlive(false)
        activeHubForKeepAlive = null
        monitorJob?.cancel()
        scope.cancel()
        capsule?.close()
        capsule = null
        TaskWatchRuntime.mutableTarget.value = null
        overlayTargetFlow.value = null
        isForegroundStarted = false
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        super.onDestroy()
    }

    companion object {
        @Volatile
        var isRunning: Boolean = false
            private set

        const val EXTRA_HUB = "app.hapi.companion.watch.HUB"
        const val EXTRA_TASK = "app.hapi.companion.watch.TASK"
        private const val EXTRA_SESSION = "session"
        private const val EXTRA_OVERLAY = "overlay"
        private const val EXTRA_EXPAND = "expand"
        private const val EXTRA_AUTO_FOLLOW = "auto_follow"
        private const val EXTRA_FOREGROUND_START = "foreground_start"
        private const val ACTION_STOP = "app.hapi.companion.watch.STOP"
        private const val ACTION_SHOW = "app.hapi.companion.watch.SHOW"
        private const val ACTION_KEEP_ALIVE = "app.hapi.companion.watch.KEEP_ALIVE"
        private const val ACTION_RELEASE_KEEP_ALIVE = "app.hapi.companion.watch.RELEASE_KEEP_ALIVE"
        internal const val ACTION_RELEASE_OVERLAY = "app.hapi.companion.watch.RELEASE_OVERLAY"
        private const val CHANNEL = "task_watch"
        private const val ID = 0x5741

        private fun notificationsEnabled(context: Context): Boolean = runCatching {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }.getOrDefault(false)

        internal fun startProblem(context: Context): Int? = runCatching {
            when {
                !HarnessPrefs(context).islandEnabled() -> R.string.notif_tracking_disabled
                !notificationsEnabled(context) -> R.string.watch_notification_required
                context.getSystemService(NotificationManager::class.java)
                    .getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE ->
                    R.string.notif_tracking_channel_blocked
                else -> null
            }
        }.getOrDefault(R.string.notif_tracking_failed)

        fun ensureKeepAlive(context: Context): Boolean {
            if (!notificationsEnabled(context)) return false
            return runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, TaskWatchService::class.java)
                        .setAction(ACTION_KEEP_ALIVE)
                        .putExtra(EXTRA_FOREGROUND_START, true),
                )
            }.isSuccess
        }

        fun releaseOverlay(context: Context) {
            HarnessPrefs(context).clearTarget()
            TaskWatchRuntime.mutableTarget.value = null
            if (!isRunning) return
            runCatching {
                context.startService(
                    Intent(context, TaskWatchService::class.java).setAction(ACTION_RELEASE_OVERLAY),
                )
            }
        }

        fun releaseKeepAlive(context: Context) {
            if (!isRunning) return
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
            autoFollow: Boolean = true,
        ) {
            check(hubUrl.isNotBlank() && sessionId.isNotBlank() && startProblem(context) == null)
            val requested = runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, TaskWatchService::class.java)
                        .putExtra(EXTRA_HUB, hubUrl)
                        .putExtra(EXTRA_SESSION, sessionId)
                        .putExtra(EXTRA_OVERLAY, overlay)
                        .putExtra(EXTRA_TASK, taskId)
                        .putExtra(EXTRA_EXPAND, expandImmediately)
                        .putExtra(EXTRA_AUTO_FOLLOW, autoFollow)
                        .putExtra(EXTRA_FOREGROUND_START, true),
                )
            }.isSuccess
            check(requested)
        }

        fun stop(context: Context) {
            HarnessPrefs(context).clearTarget()
            TaskWatchRuntime.mutableTarget.value = null
            if (!isRunning) return
            runCatching {
                context.startService(
                    Intent(context, TaskWatchService::class.java).setAction(ACTION_STOP),
                )
            }
        }
    }
}

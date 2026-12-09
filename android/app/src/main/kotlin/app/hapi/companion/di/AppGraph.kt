package app.hapi.companion.di

import android.content.Context
import androidx.datastore.preferences.preferencesDataStore
import androidx.core.app.NotificationManagerCompat
import app.hapi.companion.fcm.PushNotifications
import app.hapi.companion.feature.newsession.DataStoreNewSessionPrefs
import app.hapi.companion.feature.newsession.NewSessionPrefs
import app.hapi.companion.feature.pairing.PairingClient
import app.hapi.companion.feature.pairing.PairingClientFactory
import app.hapi.companion.feature.settings.AppLanguage
import app.hapi.companion.feature.settings.LanguagePrefs
import app.hapi.companion.feature.settings.NotificationPreferences
import app.hapi.companion.feature.settings.NotificationSettings
import app.hapi.companion.feature.settings.QuickPromptPrefs
import app.hapi.companion.feature.settings.ThemePrefs
import app.hapi.companion.feature.share.ContentResolverShareReader
import app.hapi.companion.feature.share.ShareInbox
import app.hapi.companion.feature.share.SharedInput
import app.hapi.companion.feature.taskwatch.KeepAliveDecision
import app.hapi.companion.feature.taskwatch.KeepAlivePhase
import app.hapi.companion.feature.taskwatch.KeepAlivePolicyController
import app.hapi.companion.feature.taskwatch.LocalAlertEngine
import app.hapi.companion.feature.taskwatch.TaskWatchRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchService
import java.io.File
import app.hapi.data.api.HapiApi
import app.hapi.data.auth.AuthEvents
import app.hapi.data.auth.AuthTerminalReason
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.EncryptedPrefsCredentialStore
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.HubRegistryStorage
import app.hapi.data.push.PushActionRunner
import app.hapi.data.push.PushHubAccess
import app.hapi.protocol.pairing.BindLink
import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HubHealthResponse
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient

/** One terminal auth failure, re-emitted off OkHttp threads as a flow. */
data class AuthTerminal(
    val hubUrl: String,
    val reason: AuthTerminalReason,
)

/** Process-wide Preferences DataStore (hub roster + future app settings). */
private val Context.hapiDataStore by preferencesDataStore(name = "hapi_prefs")

/**
 * Process-singleton graph, hand-rolled (no Hilt by design — see plan track B).
 * Constructed once in [app.hapi.companion.HapiApp]; Compose reads it via
 * [LocalAppGraph]; per-active-hub types live in [HubGraph], swapped by this
 * class whenever `HubRegistry.state`'s active hub changes.
 *
 * Call [start] right after construction: it loads the persisted roster
 * ([ready] flips true) and then keeps [activeHubGraph] in sync with the
 * registry.
 */
class AppGraph(context: Context) {

    private val appContext = context.applicationContext

    /** App-lifetime scope; nothing here is ever torn down before the process. */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** The protocol-configured Json (lenient, ignores unknown keys). */
    val json: Json = HapiJson

    val shareIntakeFailed = MutableStateFlow(false)
    val shareInbox = ShareInbox(File(appContext.noBackupFilesDir, "share-inbox"),
        ContentResolverShareReader(appContext.contentResolver), scope,
        onFailure = { shareIntakeFailed.value = true })

    fun receiveShare(input: SharedInput) {
        if (input.isEmpty) {
            shareIntakeFailed.value = true
            return
        }
        scope.launch {
            try {
                shareInbox.receive(input)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                shareIntakeFailed.value = true
            }
        }
    }

    val hubRegistryStorage: HubRegistryStorage =
        DataStoreHubRegistryStorage(appContext.hapiDataStore)

    val credentialStore: CredentialStore = EncryptedPrefsCredentialStore(appContext)

    val hubRegistry: HubRegistry = HubRegistry(hubRegistryStorage)

    /**
     * Create-form persistence (last machine / recent paths / draft), app-wide
     * like the web's localStorage twin — machine ids are globally unique, so
     * hub scoping is unnecessary.
     */
    val newSessionPrefs: NewSessionPrefs = DataStoreNewSessionPrefs(appContext.hapiDataStore)

    /** Appearance choice (B-M4e); MainActivity reads it at setContent. */
    val themePrefs: ThemePrefs = ThemePrefs(appContext.hapiDataStore)

    /** Language choice (B-M5a: applied via per-app locales; Settings writes it). */
    val languagePrefs: LanguagePrefs = LanguagePrefs(appContext.hapiDataStore)

    /** Keep-alive mode & per-category gentle notification settings (v0.9.0 Stage 0). */
    val notificationPreferences: NotificationPreferences = NotificationPreferences(appContext.hapiDataStore)

    val notificationSettings: StateFlow<NotificationSettings> = notificationPreferences.settings
        .stateIn(scope, SharingStarted.Eagerly, NotificationSettings())

    /** Editable one-handed quick reply phrases (v0.9.0 Stage 1 · FR-1.2). */
    val quickPromptPrefs: QuickPromptPrefs = QuickPromptPrefs(appContext.hapiDataStore)

    val quickPrompts: StateFlow<List<String>> = quickPromptPrefs.prompts
        .stateIn(scope, SharingStarted.Eagerly, QuickPromptPrefs.DEFAULT_PROMPTS)

    private val keepAliveController = KeepAlivePolicyController()
    private val localAlertEngine = LocalAlertEngine()

    private val mutableKeepAliveDecision = MutableStateFlow(
        KeepAliveDecision(phase = KeepAlivePhase.STOPPED, shouldRunForegroundService = false),
    )

    /** Live smart on-demand keep-alive status (rendered in Settings & foreground notification). */
    val keepAliveDecision: StateFlow<KeepAliveDecision> = mutableKeepAliveDecision.asStateFlow()

    /**
     * Eagerly-cached language for non-composable surfaces (B-M5a): FCM
     * notifications and WorkManager updates resolve strings from the
     * application context, which appcompat's per-app locales do not retarget
     * on API < 33 — they wrap it via `localizedForAppLanguage` instead. May
     * briefly read [AppLanguage.SYSTEM] on a cold process before the first
     * DataStore emission (a system-locale notification once — benign).
     */
    val appLanguage: StateFlow<AppLanguage> = languagePrefs.language
        .stateIn(scope, SharingStarted.Eagerly, AppLanguage.SYSTEM)

    private val mutableAuthTerminals = MutableSharedFlow<AuthTerminal>(extraBufferCapacity = 16)

    /**
     * Terminal auth failures for any hub (re-pair required). Fired by OkHttp
     * worker threads via [authEvents]; navigation collects and routes to the
     * pairing screen with an explanatory banner.
     */
    val authTerminals: SharedFlow<AuthTerminal> = mutableAuthTerminals.asSharedFlow()

    /** The [AuthEvents] sink every [HubSession][app.hapi.data.HubSession] gets. */
    val authEvents: AuthEvents = AuthEvents { hubUrl, reason ->
        mutableAuthTerminals.tryEmit(AuthTerminal(hubUrl, reason))
    }

    /**
     * The most recent unconsumed `hapicompanion://bind` deep link.
     * MainActivity posts (cold start + onNewIntent); the pairing screen
     * consumes and clears.
     */
    val pendingBindLink = MutableStateFlow<BindLink?>(null)

    /**
     * Bound hub and session from a notification, waiting for navigation
     * (the internal intent route — no public URI). MainActivity posts;
     * `HapiNavigation` consumes, clears, and opens the chat.
     */
    data class OpenSessionTarget(val hubUrl: String, val sessionId: String, val taskId: String? = null)
    val pendingOpenSession = MutableStateFlow<OpenSessionTarget?>(null)

    /**
     * The session id of the currently composed chat screen, or null. Feeds
     * the FCM suppress-when-open rule (`shouldSuppressPush`): while that
     * exact session is on screen in the foreground, the in-app SSE stream
     * already shows the event, so no OS notification is posted for it.
     */
    val openChatSessionId = MutableStateFlow<String?>(null)

    /** One-line banner for the pairing screen ("signed out because …"). */
    val pairingNotice = MutableStateFlow<String?>(null)

    /**
     * Bare client for the two pre-pairing endpoints (`GET /health`,
     * `POST /api/auth`) — no interceptors: there are no credentials yet.
     */
    private val pairingHttpClient: OkHttpClient = OkHttpClient.Builder()
        .addInterceptor { chain ->
            val req = chain.request().newBuilder()
                .header("User-Agent", DeviceIdentity.userAgent())
                .header("X-Device-Model", DeviceIdentity.deviceModel())
                .build()
            chain.proceed(req)
        }
        .addInterceptor(app.hapi.data.net.CleartextLanOnlyInterceptor())
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    /** Builds the pairing probe for a candidate hub URL (normalized upstream). */
    val pairingClientFactory: PairingClientFactory = PairingClientFactory { hubUrl ->
        val api = HapiApi(hubUrl = hubUrl, client = pairingHttpClient)
        object : PairingClient {
            override suspend fun health(): HubHealthResponse = api.health()
            override suspend fun authenticate(accessToken: String): AuthResponse =
                api.authenticate(accessToken)
        }
    }

    // ------------------------------------------------------------ push (B-M4a) --

    /**
     * Authed per-hub API access for notification actions. Prefers the live
     * active [HubGraph] API (sharing its dual-channel `EndpointRouter` and pool)
     * and falls back to an on-demand client when invoked from a cold worker.
     */
    val pushHubAccess: PushHubAccess = PushHubAccess(
        registry = hubRegistry,
        credentialStore = credentialStore,
        authEvents = authEvents,
        activeApiProvider = { hubUrl ->
            mutableActiveHubGraph.value?.takeIf { it.hubUrl == hubUrl }?.session?.api
        },
    )

    /** Executes local notification quick-actions with active-hub-first resolution. */
    fun pushActionRunner(hubUrl: String): PushActionRunner = PushActionRunner(pushHubAccess, hubUrl)

    /** Suspends until the persisted hub roster is loaded (workers, notification actions). */
    suspend fun awaitReady() {
        ready.first { it }
    }

    // --------------------------------------------------------------------------

    private val mutableActiveHubGraph = MutableStateFlow<HubGraph?>(null)

    /** Per-active-hub graph; null while unpaired. Recreated on hub switch. */
    val activeHubGraph: StateFlow<HubGraph?> = mutableActiveHubGraph.asStateFlow()

    private val mutableReady = MutableStateFlow(false)

    /** False until the persisted hub roster is loaded (gate the first frame). */
    val ready: StateFlow<Boolean> = mutableReady.asStateFlow()

    private var keepAliveAlertsJob: Job? = null
    @Volatile private var pendingKeepAliveHubUrl: String? = null

    fun resumeFromSafeMode() {
        app.hapi.companion.feature.settings.AppDiagnosticsLog.exitSafeMode(appContext)
        if (keepAliveAlertsJob == null || keepAliveAlertsJob?.isActive != true) {
            startKeepAliveAndLocalAlerts()
        }
    }

    /** Idempotent-enough for the single Application.onCreate call site. */
    fun start() {
        scope.launch {
            val safeMode = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                val safe = app.hapi.companion.feature.settings.AppDiagnosticsLog.evaluateSafeModeOnLaunch(appContext)
                try {
                    shareInbox.load()
                } catch (_: Exception) {
                    shareIntakeFailed.value = true
                }
                hubRegistry.load()
                safe
            }
            mutableReady.value = true
            if (safeMode) {
                runCatching { TaskWatchService.stop(appContext) }
            } else {
                startKeepAliveAndLocalAlerts()
            }
            hubRegistry.state
                .map { it.activeHubUrl }
                .distinctUntilChanged()
                .collect { activeHubUrl -> swapActiveHub(activeHubUrl) }
        }
    }

    /**
     * Pure-local global SSE keep-alive & gentle notification coordinator
     * (v0.9.0 Stage 0 · RL-3 / RL-4 / RL-5). Observes the active [HubGraph]'s
     * shared `GlobalSsePipe`-backed stores with zero HTTP polling.
     */
    private fun startKeepAliveAndLocalAlerts() {
        keepAliveAlertsJob?.cancel()
        keepAliveAlertsJob = scope.launch(
            kotlinx.coroutines.CoroutineExceptionHandler { _, throwable ->
                app.hapi.companion.feature.settings.AppDiagnosticsLog.record(
                    "ERROR",
                    "KeepAliveLoop",
                    throwable.message ?: throwable.javaClass.simpleName,
                )
            },
        ) {
            val graceTimerJob = java.util.concurrent.atomic.AtomicReference<Job?>(null)
            var hadHub = false
            var lastKeepAliveEdge: Pair<String, Boolean>? = null
            activeHubGraph.collectLatest { hub ->
                graceTimerJob.getAndSet(null)?.cancel()
                localAlertEngine.reset()
                if (hub == null) {
                    keepAliveController.reset()
                    mutableKeepAliveDecision.value = KeepAliveDecision(
                        phase = KeepAlivePhase.STOPPED,
                        shouldRunForegroundService = false,
                    )
                    pendingKeepAliveHubUrl = null
                    lastKeepAliveEdge = null
                    if (hadHub) {
                        TaskWatchService.releaseKeepAlive(appContext)
                    }
                    return@collectLatest
                }
                hadHub = true

                // Error & rate-limit interrupt local alerts
                launch {
                    hub.sessionEndedEvents.collect { ended ->
                        val alert = localAlertEngine.onSyncErrorEvent(
                            hubUrl = hub.hubUrl,
                            event = ended,
                            settings = notificationSettings.value,
                            isAppForeground = foreground,
                            openChatSessionId = openChatSessionId.value,
                        )
                        if (alert != null) {
                            PushNotifications.showLocalAlert(
                                appContext.localizedForAppLanguage(appLanguage.value),
                                alert,
                            )
                        }
                    }
                }
                launch {
                    hub.toasts.collect { toast ->
                        val alert = localAlertEngine.onSyncErrorEvent(
                            hubUrl = hub.hubUrl,
                            event = toast,
                            settings = notificationSettings.value,
                            isAppForeground = foreground,
                            openChatSessionId = openChatSessionId.value,
                        )
                        if (alert != null) {
                            PushNotifications.showLocalAlert(
                                appContext.localizedForAppLanguage(appLanguage.value),
                                alert,
                            )
                        }
                    }
                }

                // Local approval/completion alerts + smart on-demand keep-alive evaluation
                combine(
                    hub.sessionStore.sessions,
                    notificationSettings,
                    TaskWatchRuntime.target,
                ) { sessions, settings, overlayTarget ->
                    Triple(sessions, settings, overlayTarget)
                }.collect { (sessions, settings, overlayTarget) ->
                    val alerts = runCatching {
                        localAlertEngine.onSessionsSnapshot(
                            hubUrl = hub.hubUrl,
                            sessions = sessions,
                            settings = settings,
                            isAppForeground = foreground,
                            openChatSessionId = openChatSessionId.value,
                        )
                    }.getOrDefault(emptyList())
                    if (alerts.isNotEmpty()) {
                        val localized = appContext.localizedForAppLanguage(appLanguage.value)
                        alerts.forEach { alert ->
                            runCatching { PushNotifications.showLocalAlert(localized, alert) }
                        }
                    }

                    fun applyDecision(nowMs: Long) {
                        if (app.hapi.companion.feature.settings.AppDiagnosticsLog.safeModeActive.value) return
                        runCatching {
                            val decision = keepAliveController.evaluate(
                                mode = settings.keepAliveMode,
                                hasPairedHub = true,
                                sessions = sessions,
                                hasExplicitOverlay = overlayTarget != null,
                                nowMs = nowMs,
                            )
                            mutableKeepAliveDecision.value = decision
                            hub.setBackgroundKeepAlive(decision.shouldRunForegroundService)
                            graceTimerJob.getAndSet(null)?.cancel()
                            val edge = hub.hubUrl to decision.shouldRunForegroundService
                            val edgeChanged = lastKeepAliveEdge != edge
                            if (decision.shouldRunForegroundService) {
                                if (NotificationManagerCompat.from(appContext).areNotificationsEnabled()) {
                                    if (foreground || TaskWatchService.isRunning) {
                                        pendingKeepAliveHubUrl = null
                                        if (edgeChanged || !TaskWatchService.isRunning) {
                                            if (TaskWatchService.ensureKeepAlive(appContext, hub.hubUrl)) {
                                                lastKeepAliveEdge = edge
                                            } else {
                                                pendingKeepAliveHubUrl = hub.hubUrl
                                                lastKeepAliveEdge = null
                                            }
                                        }
                                    } else {
                                        // Avoid blind background FGS launch on Android 12+/15; flush when returning foreground.
                                        pendingKeepAliveHubUrl = hub.hubUrl
                                        lastKeepAliveEdge = null
                                    }
                                }
                                decision.remainingGraceMs?.takeIf { it > 0L }?.let { waitMs ->
                                    val nextTimer = launch {
                                        delay(waitMs)
                                        applyDecision(System.currentTimeMillis())
                                    }
                                    graceTimerJob.getAndSet(nextTimer)?.cancel()
                                }
                            } else if (overlayTarget == null) {
                                pendingKeepAliveHubUrl = null
                                if (edgeChanged || TaskWatchService.isRunning) {
                                    lastKeepAliveEdge = edge
                                    TaskWatchService.releaseKeepAlive(appContext)
                                }
                            }
                        }
                    }

                    applyDecision(System.currentTimeMillis())
                }
            }
        }
    }

    /**
     * Removes [hubUrl]'s pairing: FCM registration deleted best-effort (must
     * happen first, while this hub's JWT still works — afterwards nothing
     * could ever authenticate the DELETE), then credentials wiped and the
     * roster entry dropped (the registry auto-activates the next hub, or
     * none). The active [HubGraph] swap follows via the registry observer.
     */
    suspend fun signOut(hubUrl: String) {
        withContext(Dispatchers.IO) { credentialStore.delete(hubUrl) }
        hubRegistry.removeHub(hubUrl)
    }

    /** Sequential by construction: only the [start] collector calls this. */
    private suspend fun swapActiveHub(activeHubUrl: String?) {
        val previous = mutableActiveHubGraph.value
        previous?.lastSeenStore?.flushPersistence()
        previous?.close()
        mutableActiveHubGraph.value = activeHubUrl?.let { hubUrl ->
            HubGraph(
                hubUrl = hubUrl,
                credentialStore = credentialStore,
                authEvents = authEvents,
                context = appContext,
            ).also { graph ->
                // A hub activated while backgrounded must not burn retries.
                if (!isForeground) graph.setLifecycleForeground(false)
            }
        }
    }

    @Volatile private var isForeground = true

    /** Current process foreground state (FCM suppress-when-open check). */
    val foreground: Boolean get() = isForeground

    /**
     * Process lifecycle input (`ProcessLifecycleOwner` via `HapiApp`):
     * forwarded to the active hub's SSE engine (retry deferral / stale-socket
     * rebuild) and visibility reporter (`POST /api/visibility`).
     */
    fun setForeground(foreground: Boolean) {
        isForeground = foreground
        mutableActiveHubGraph.value?.setLifecycleForeground(foreground)
        if (foreground) {
            val pendingHub = pendingKeepAliveHubUrl
            if (pendingHub != null && mutableKeepAliveDecision.value.shouldRunForegroundService) {
                pendingKeepAliveHubUrl = null
                if (NotificationManagerCompat.from(appContext).areNotificationsEnabled()) {
                    TaskWatchService.ensureKeepAlive(appContext, pendingHub)
                }
            }
        }
    }

    private companion object {
        /**
         * Sign-out unregister is best-effort: bounded so a dead hub cannot
         * hang the sign-out UX. A leaked registration self-heals hub-side
         * (FCM reports the token dead after uninstall / token rotation).
         */
        const val UNREGISTER_TIMEOUT_MS = 5_000L
    }
}

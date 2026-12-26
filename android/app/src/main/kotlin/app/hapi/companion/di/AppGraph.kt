package app.hapi.companion.di

import android.content.Context
import androidx.datastore.preferences.preferencesDataStore
import app.hapi.companion.fcm.PushNotifications
import app.hapi.companion.feature.newsession.DataStoreNewSessionPrefs
import app.hapi.companion.feature.newsession.LaunchAccount
import app.hapi.companion.feature.newsession.isCurrentLaunchAccount
import app.hapi.companion.feature.newsession.NewSessionPrefs
import app.hapi.companion.feature.pairing.PairingClient
import app.hapi.companion.feature.pairing.PairingClientFactory
import app.hapi.companion.feature.settings.AppDiagnosticsLog
import app.hapi.companion.feature.settings.NotificationPreferences
import app.hapi.companion.feature.settings.NotificationSettings
import app.hapi.companion.feature.settings.QuickPromptPrefs
import app.hapi.companion.feature.settings.ThemePrefs
import app.hapi.companion.feature.share.ContentResolverShareReader
import app.hapi.companion.feature.share.ShareInbox
import app.hapi.companion.feature.share.SharedInput
import app.hapi.companion.feature.taskwatch.AutomaticKeepAlive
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
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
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
import kotlinx.coroutines.isActive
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
internal val Context.hapiDataStore by preferencesDataStore(name = "hapi_prefs")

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

    /** Creation preferences belong to the authorization that supplied the machine roster. */
    internal fun newSessionPrefs(hub: HubGraph, account: LaunchAccount): NewSessionPrefs =
        DataStoreNewSessionPrefs(appContext.hapiDataStore, account) { isCurrentLaunchAccount(this, hub, account) }

    /** Appearance choice (B-M4e); MainActivity reads it at setContent. */
    val themePrefs: ThemePrefs = ThemePrefs(appContext.hapiDataStore)

    /** Keep-alive mode & per-category gentle notification settings (v0.9.0 Stage 0). */
    val notificationPreferences: NotificationPreferences = NotificationPreferences(appContext.hapiDataStore)

    val notificationSettings: StateFlow<NotificationSettings> = notificationPreferences.settings
        .stateIn(scope, SharingStarted.Eagerly, NotificationSettings())

    /** Editable one-handed quick reply phrases (v0.9.0 Stage 1 · FR-1.2). */
    val quickPromptPrefs: QuickPromptPrefs = QuickPromptPrefs(appContext.hapiDataStore)

    internal val quickPrompts = quickPromptPrefs.library(null)

    private val keepAliveController = KeepAlivePolicyController()
    private val localAlertEngine = LocalAlertEngine()

    private val mutableKeepAliveDecision = MutableStateFlow(
        KeepAliveDecision(phase = KeepAlivePhase.STOPPED, shouldRunForegroundService = false),
    )

    /** Live smart on-demand keep-alive status (rendered in Settings & foreground notification). */
    val keepAliveDecision: StateFlow<KeepAliveDecision> = mutableKeepAliveDecision.asStateFlow()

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
    private val keepAliveChanges = Channel<Unit>(Channel.CONFLATED)
    @Volatile private var requestedKeepAliveHub: HubGraph? = null
    internal val automaticKeepAlive = AutomaticKeepAlive(
        isRequested = { requestedKeepAliveHub?.let(::isCurrentHub) == true && !AppDiagnosticsLog.safeModeActive.value },
        serviceRunning = { TaskWatchService.isRunning },
        start = { TaskWatchService.ensureKeepAlive(appContext) },
        release = { TaskWatchService.releaseKeepAlive(appContext) },
    )

    internal fun isCurrentHub(hub: HubGraph): Boolean {
        val pairing = hubRegistry.state.value
        return hub === activeHubGraph.value && hub.scope.isActive &&
            hub.hubUrl == pairing.activeHubUrl && hub.pairingRevision == pairing.pairingRevision
    }

    fun resumeFromSafeMode() {
        AppDiagnosticsLog.exitSafeMode(appContext)
        if (keepAliveAlertsJob == null || keepAliveAlertsJob?.isActive != true) {
            startKeepAliveAndLocalAlerts()
        }
    }

    /** Idempotent-enough for the single Application.onCreate call site. */
    fun start() {
        scope.launch {
            val safeMode = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                val safe = AppDiagnosticsLog.evaluateSafeModeOnLaunch(appContext)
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
                .map { it.activeHubUrl to it.pairingRevision }
                .distinctUntilChanged()
                .collect { (activeHubUrl, revision) -> swapActiveHub(activeHubUrl, revision) }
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
                AppDiagnosticsLog.record(
                    "ERROR",
                    "KeepAliveLoop",
                    throwable.message ?: throwable.javaClass.simpleName,
                )
            },
        ) {
            launch(Dispatchers.Main) {
                for (event in keepAliveChanges) automaticKeepAlive.reconcile()
            }
            activeHubGraph.collectLatest { hub ->
                localAlertEngine.reset()
                keepAliveController.reset()
                if (hub == null) {
                    publishKeepAlive(null, KeepAliveDecision(KeepAlivePhase.STOPPED, false))
                } else {
                    observeHubAlerts(hub)
                }
            }
        }
    }

    private fun publishKeepAlive(hub: HubGraph?, decision: KeepAliveDecision) {
        mutableKeepAliveDecision.value = decision
        hub?.setBackgroundKeepAlive(decision.shouldRunForegroundService)
        requestedKeepAliveHub = hub?.takeIf { decision.shouldRunForegroundService }
        keepAliveChanges.trySend(Unit)
    }

    private suspend fun observeHubAlerts(hub: HubGraph) = coroutineScope {
        listOf(hub.sessionEndedEvents, hub.toasts).forEach { events ->
            launch {
                events.collect { event ->
                    val alert = localAlertEngine.onSyncErrorEvent(
                        hubUrl = hub.hubUrl,
                        event = event,
                        settings = notificationSettings.value,
                        isAppForeground = foreground,
                        openChatSessionId = openChatSessionId.value,
                    )
                    if (alert != null) PushNotifications.showLocalAlert(appContext, alert)
                }
            }
        }
        combine(
            hub.sessionStore.sessions,
            notificationSettings,
            TaskWatchRuntime.target,
        ) { sessions, settings, overlayTarget ->
            Triple(sessions, settings, overlayTarget)
        }.collectLatest { (sessions, settings, overlayTarget) ->
            val alerts = runCatching {
                localAlertEngine.onSessionsSnapshot(
                    hubUrl = hub.hubUrl,
                    sessions = sessions,
                    settings = settings,
                    isAppForeground = foreground,
                    openChatSessionId = openChatSessionId.value,
                )
            }.getOrDefault(emptyList())
            alerts.forEach { alert ->
                runCatching { PushNotifications.showLocalAlert(appContext, alert) }
            }

            // A newer snapshot or a hub switch cancels the previous grace timer.
            while (isCurrentHub(hub) && !AppDiagnosticsLog.safeModeActive.value) {
                val decision = keepAliveController.evaluate(
                    mode = settings.keepAliveMode,
                    hasPairedHub = true,
                    sessions = sessions,
                    hasExplicitOverlay = overlayTarget != null,
                    nowMs = System.currentTimeMillis(),
                )
                publishKeepAlive(hub, decision)
                val waitMs = decision.remainingGraceMs?.takeIf { it > 0L } ?: break
                delay(waitMs)
            }
        }
    }

    /** Removes this phone's pairing. Device authorization is managed on the desktop. */
    suspend fun signOut(hubUrl: String): Boolean = withContext(Dispatchers.IO) {
        hubRegistry.removeHub(hubUrl, credentialStore)
    }

    /** Sequential by construction: only the [start] collector calls this. */
    private suspend fun swapActiveHub(activeHubUrl: String?, revision: Long) {
        mutableActiveHubGraph.value?.flushAndClose()
        mutableActiveHubGraph.value = activeHubUrl?.let { hubUrl ->
            HubGraph(
                hubUrl = hubUrl,
                pairingRevision = revision,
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

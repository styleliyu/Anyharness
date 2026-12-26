package app.hapi.companion.di

import android.content.Context
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.diff.DiffReviewDrafts
import app.hapi.companion.feature.home.ActivityHistoryStore
import app.hapi.companion.feature.home.ActivityRecorder
import app.hapi.companion.feature.home.ConnectionChrome
import app.hapi.companion.feature.home.FollowUpStore
import app.hapi.companion.feature.home.WorkbenchApprovals
import app.hapi.data.HubSession
import app.hapi.data.auth.AuthEvents
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.JwtPeek
import app.hapi.data.net.EndpointRouter
import app.hapi.data.sse.GlobalSsePipe
import app.hapi.data.sse.AndroidNetworkMonitor
import app.hapi.data.sse.OkHttpSseTransport
import app.hapi.data.sse.SseEngine
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.sse.SseTokenProvider
import app.hapi.data.sse.SyncEventRouter
import app.hapi.data.sse.SyncTargets
import app.hapi.data.sse.VisibilityReporter
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.SessionStore
import app.hapi.data.store.StoreSyncTargets
import app.hapi.data.store.WindowSnapshots
import app.hapi.protocol.wire.SyncEvent
import coil.ImageLoader
import java.io.Closeable
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

/**
 * Everything scoped to the **active** hub. [AppGraph] creates one per
 * active-hub change (observing `HubRegistry.state`) and [close]s the previous
 * one — nothing here survives a hub switch.
 *
 * Wiring: [HubSession] (REST + silent re-auth, from `:core:data`) → its
 * `ensureFreshToken` adapts to the [SseEngine]'s token provider (SSE
 * authenticates only at connect time) → [SyncEventRouter] fans engine events
 * out to [StoreSyncTargets], which feeds the per-hub stores below. Screens
 * own the actual SSE subscriptions (session list = global pipe, open chat =
 * its session pipe), all against this one engine.
 */
class HubGraph(
    hubUrl: String,
    val pairingRevision: Long,
    credentialStore: CredentialStore,
    authEvents: AuthEvents,
    /** Application context: Coil loader + cache/files roots derive from it. */
    context: Context,
) : Closeable {

    /** Child of nothing on purpose: cancelled explicitly in [close]. */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val storedCredentials = credentialStore.get(hubUrl)
    internal val localPairingId = storedCredentials?.localPairingId
    private val readNamespace = storedCredentials?.jwt?.let { JwtPeek.peek(it)?.ns }?.takeIf(String::isNotBlank)
    private val accountCache = HubAccountCache(context.filesDir, context.cacheDir, hubUrl, readNamespace)

    @Volatile
    private var lastRouteIsWifi: Boolean = false

    @Volatile
    private var sseEngineRef: SseEngine? = null

    /**
     * Dual-endpoint router (LAN direct vs Public relay/tunnel). Switching endpoints
     * never alters [hubUrl] or [accountCache], preserving all window caches seamlessly.
     */
    val endpointRouter: EndpointRouter = EndpointRouter(
        primaryUrl = hubUrl,
        lanUrl = storedCredentials?.lanUrl,
        onRouteSwitched = { sseEngineRef?.switchEndpoint() },
    )

    val session: HubSession = HubSession(
        hubUrl = hubUrl,
        credentialStore = credentialStore,
        authEvents = authEvents,
        imageCacheDir = accountCache.images,
        endpointRouter = endpointRouter,
        userAgent = DeviceIdentity.userAgent(),
        deviceModel = DeviceIdentity.deviceModel(),
    )

    /** Normalized canonical origin (via [HubSession]'s own normalization). */
    val hubUrl: String get() = session.hubUrl

    private val sseTransport: OkHttpSseTransport = OkHttpSseTransport(baseClient = session.baseClient)

    val sseEngine: SseEngine = SseEngine(
        baseUrl = session.hubUrl,
        transport = sseTransport,
        tokenProvider = SessionTokenProvider(session, credentialStore, localPairingId),
        scope = scope,
        baseUrlProvider = endpointRouter::currentBaseUrl,
    ).also { sseEngineRef = it }

    private val networkMonitor = AndroidNetworkMonitor(context) { route ->
        lastRouteIsWifi = route.isWifi
        sseEngine.networkChanged(route)
        scope.launch { endpointRouter.reprobeNow(isWifi = route.isWifi) }
    }

    val sessionStore: SessionStore = SessionStore(session.api, scope, accountCache.snapshots)
    val machineStore: MachineStore = MachineStore(session.api, scope, accountCache.snapshots)

    // Projects and read state already partition their own files by namespace.
    private val hubDir = File(File(context.filesDir, "hubs"), session.hubUrl.replace(Regex("[^A-Za-z0-9._-]"), "_"))
    private val currentNamespace = MutableStateFlow(readNamespace)
    internal val namespace = currentNamespace.asStateFlow()
    val projectStore = app.hapi.data.store.ProjectStore(session.api, scope, hubDir, readNamespace)
    val lastSeenStore: LastSeenStore = LastSeenStore(scope, hubDir, namespace = readNamespace)
    internal val workbenchApprovals = WorkbenchApprovals(this)
    internal val diffReviews = DiffReviewDrafts()
    internal val followUps = FollowUpStore(
        dataStore = context.hapiDataStore,
        hubUrl = session.hubUrl,
        scope = scope,
        namespace = namespace,
        connection = sseEngine.connectionState(SseSubscriptionKey.Global),
        sessions = sessionStore.sessions,
        authenticatedNamespace = { session.authenticator.currentJwt()?.let { JwtPeek.peek(it)?.ns } },
    )
    internal val activityRecorder = ActivityRecorder(
        scope = scope,
        namespace = namespace,
        connection = sseEngine.connectionState(SseSubscriptionKey.Global),
        sessions = sessionStore.sessions,
        authenticatedNamespace = { session.authenticator.currentJwt()?.let { JwtPeek.peek(it)?.ns } },
        confirmedSessions = sessionStore::confirmedSessions,
        storeFor = { account -> ActivityHistoryStore(context.hapiDataStore, session.hubUrl, account) },
    )

    private fun configureReadState() {
        scope.launch {
            val namespace = readNamespace ?: runCatching { session.ensureFreshToken()?.let { JwtPeek.peek(it)?.ns } }.getOrNull()
                ?: return@launch
            currentNamespace.value = namespace
            projectStore.configure(namespace)
            lastSeenStore.configure(namespace) { id, state ->
                check(session.ensureFreshToken()?.let { JwtPeek.peek(it)?.ns } == namespace) { "Read state identity changed" }
                session.api.updateSessionReadState(id, state).readState
            }
        }
    }

    init {
        configureReadState()
        networkMonitor.start()
        endpointRouter.startLanUpgradeLoop(scope = scope, isWifiProvider = { lastRouteIsWifi })
    }

    val messageWindows: MessageWindowStores = MessageWindowStores(
        api = session.api,
        scope = scope,
        snapshots = accountCache.snapshots?.let { WindowSnapshots(File(it, "windows"), maxSessions = 64) },
        historyRetentionLimit = app.hapi.protocol.window.OLDER_LOAD_WINDOW_SIZE,
    )

    private val mutableToasts = MutableSharedFlow<SyncEvent.Toast>(extraBufferCapacity = 16)

    /** Hub-pushed in-app banners (never replayed); UI consumption lands in M4/M5. */
    val toasts: SharedFlow<SyncEvent.Toast> = mutableToasts.asSharedFlow()

    private val mutableSessionEndedEvents = MutableSharedFlow<SyncEvent.SessionEnded>(extraBufferCapacity = 16)

    /** Global SSE session-ended notifications (feeds local error alerts). */
    val sessionEndedEvents: SharedFlow<SyncEvent.SessionEnded> = mutableSessionEndedEvents.asSharedFlow()

    /** `POST /api/visibility` reporting, fed subscription ids by the handshake hook. */
    val visibilityReporter: VisibilityReporter =
        VisibilityReporter(session.api::setVisibility, scope)

    /**
     * Global connection banner state (slice C-①): reconnecting/syncing notice
     * from the global pipe + the resync lifecycle. Lives before
     * [syncTargets] so its synchronous `onResyncEvent` hook can feed it.
     */
    val connectionChrome: ConnectionChrome =
        ConnectionChrome(
            globalOutageNotice = sseEngine.connectionOutageNotice(SseSubscriptionKey.Global),
            scope = scope,
        )

    val syncTargets: SyncTargets = StoreSyncTargets(
        sessions = sessionStore,
        machines = machineStore,
        scope = scope,
        messageWindows = messageWindows,
        onToastEvent = { mutableToasts.tryEmit(it) },
        onHandshakeEvent = visibilityReporter::onHandshake,
        onResyncEvent = connectionChrome::onResyncEvent,
        onHarnessInvalidation = projectStore::invalidate,
        onSessionEndedEvent = { mutableSessionEndedEvents.tryEmit(it) },
    )

    val syncEventRouter: SyncEventRouter = SyncEventRouter(syncTargets)

    /**
     * Hub-lifetime owner of the global SSE subscription (dual-subscription
     * model): queued/consumed bookkeeping and list badges stay fresh no
     * matter which screen is open. Torn down with [scope] on [close].
     */
    val globalPipe: GlobalSsePipe = GlobalSsePipe(sseEngine, syncTargets, scope).also { it.start() }

    /**
     * Process foreground/background: defer/release SSE retries and report
     * visibility to the hub (push suppression). Driven by `AppGraph` from
     * `ProcessLifecycleOwner`.
     */
    fun setBackgroundKeepAlive(active: Boolean) {
        sseEngine.setBackgroundKeepAlive(active)
    }

    /** Manually triggers endpoint reprobe + immediate global SSE reconnect (e.g. tap offline banner). */
    fun reprobeNetworkAndReconnect() {
        scope.launch {
            endpointRouter.reprobeNow(isWifi = lastRouteIsWifi)
            sseEngine.requestReconnect(SseSubscriptionKey.Global)
        }
    }

    fun setLifecycleForeground(foreground: Boolean) {
        endpointRouter.setForeground(foreground)
        sseEngine.setLifecycleForeground(foreground)
        visibilityReporter.setForeground(foreground)
        lastSeenStore.setForeground(foreground)
        if (foreground) {
            configureReadState()
            scope.launch { endpointRouter.selectBestEndpoint(isWifi = lastRouteIsWifi) }
        } else {
            scope.launch { sessionStore.flushPersistence() }
        }
    }

    /**
     * Loads `/api/sessions/:id/generated-images/:imageId` (and any other hub
     * URL) through the authed image client: JWT interceptor + silent 401
     * re-auth + the per-hub 256 MB disk cache (images are immutable + ETagged).
     */
    val imageLoader: ImageLoader = ImageLoader.Builder(context)
        .okHttpClient(session.imageClient)
        .build()

    /** Absolute URL of a generated image, for [imageLoader]. */
    fun generatedImageUrl(sessionId: String, imageId: String): String =
        "${session.hubUrl}/api/sessions/$sessionId/generated-images/$imageId"

    /** Per-session composer drafts, keyed under this hub (process-wide DataStore). */
    val chatDrafts: ChatDrafts = DataStoreChatDrafts(context.chatDraftsDataStore, hubKey = session.hubUrl)
    internal val questionDrafts = app.hapi.companion.feature.chat.composer.QuestionDraftStorage(chatDrafts, scope)

    internal suspend fun flushAndClose() {
        lastSeenStore.flushPersistence()
        if (!questionDrafts.flushForClose()) {
            app.hapi.companion.feature.settings.AppDiagnosticsLog.record("WARN", "QuestionDrafts", "切换电脑时部分回答草稿未能保存。")
        }
        close()
    }

    override fun close() {
        networkMonitor.close()
        lastSeenStore.shutdown()
        scope.cancel()
        sseTransport.close()
        imageLoader.shutdown()
        session.close()
    }
}

/**
 * Adapts [HubSession.ensureFreshToken] to the engine's [SseTokenProvider].
 *
 * `forceRefresh` (the hub just 401'd the previous token) drops both JWT
 * caches — the persisted copy and the authenticator's in-memory one — so
 * `ensureFreshToken` has to do a genuine `POST /api/auth` exchange instead of
 * returning a token the hub already rejected (rotated jwt-secret, clock skew).
 */
class SessionTokenProvider(
    private val session: HubSession,
    private val credentialStore: CredentialStore,
    private val localPairingId: String?,
) : SseTokenProvider {

    override suspend fun freshToken(forceRefresh: Boolean): String? {
        if (forceRefresh) {
            val cleared = withContext(Dispatchers.IO) {
                synchronized(credentialStore) {
                    val credentials = credentialStore.get(session.hubUrl)
                    if (credentials == null || credentials.localPairingId != localPairingId) return@synchronized false
                    credentialStore.set(credentials.copy(jwt = null, jwtObtainedAtMs = null))
                    true
                }
            }
            if (!cleared) return null
            session.authenticator.clearCachedJwt()
        }
        return session.ensureFreshToken()
    }
}

package app.hapi.data.sse

import app.hapi.protocol.wire.SyncEvent
import app.hapi.protocol.wire.SyncEvents
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.coroutineContext
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Supplies the JWT for the SSE URL. Deliberately minimal so `sse/` stays
 * decoupled from the auth layer — `:app` adapts the real auth manager to it.
 */
fun interface SseTokenProvider {
    /**
     * Returns a token expected to be valid now, or null when none is
     * obtainable (not paired / hub unreachable for the auth exchange).
     *
     * @param forceRefresh true when the hub just rejected the previous token
     *   with 401 — the implementation must re-exchange instead of returning
     *   its cache.
     */
    suspend fun freshToken(forceRefresh: Boolean): String?
}

/** What [SseEngine] emits downstream, per subscription key. */
sealed interface EngineEvent {
    /** The hub's resume verdict (`sse.md#handshake-and-resume`). */
    enum class Resume {
        /** The replay that follows contains every missed event — skip the REST resync. */
        Ok,

        /** Continuity unproven (or field absent — older hubs): full REST resync. */
        Gap,
    }

    /**
     * The `connection-changed {status:connected}` handshake was received.
     * [subscriptionId] feeds `POST /api/visibility` reporting (it changes on
     * every reconnect).
     */
    data class Handshake(
        val subscriptionId: String?,
        val resume: Resume,
    ) : EngineEvent

    /**
     * A post-handshake protocol event. Never `heartbeat`/`connection-changed`
     * (consumed by the engine) and never `Unknown` (dropped, mirroring web).
     */
    data class Sync(val event: SyncEvent) : EngineEvent
}

/**
 * The SSE connection manager: at most one connection per subscription key
 * (`global` / `session:<id>`), each driven by its own retry loop implementing
 * the normative reconnect policy (`docs/api/client-contract/sse.md`,
 * reference `web/src/hooks/useSSE.ts`):
 *
 * - token fetch → connect → handshake gate (`connection-changed
 *   {status:connected}`) with a 10 s connect deadline → live streaming;
 * - resume cursor = last accepted data event id, kept **per key** (a cursor
 *   replayed under a different filter set would verify against the wrong
 *   filter), advanced only **after** the downstream emit returns — i.e. after
 *   every collector has accepted the event into its collect loop. A busy
 *   collector therefore holds back acknowledgement of every later event
 *   (at-least-once; per the contract, handlers must be idempotent);
 * - 90 s staleness watchdog ticking every 10 s (any frame counts, heartbeats
 *   included; checks skipped while backgrounded);
 * - exponential backoff 1 s → 30 s (300 s after 8 attempts) + jitter, first
 *   retry immediate, attempt counter reset on every successful handshake;
 * - one silent token refresh per cycle on 401, costing no backoff attempt;
 * - [setLifecycleForeground]: backgrounding defers retries but keeps a live
 *   connection open (OS-imposed teardown grace is the caller's concern);
 *   foregrounding releases deferred retries immediately and force-reconnects
 *   a connection whose last activity is older than 45 s.
 *
 * All waiting uses `kotlinx.coroutines` [delay] on the provided [scope], so
 * `runTest` virtual time drives the whole state machine ([nowMs] must then be
 * the test scheduler's clock).
 *
 * Usage: collect [events] **before** [subscribe] — emissions with no
 * collector are dropped (zero-replay [SharedFlow]).
 */
class SseEngine(
    private val baseUrl: String,
    private val transport: SseTransport,
    private val tokenProvider: SseTokenProvider,
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
    private val random: Random = Random.Default,
    private val baseUrlProvider: () -> String = { baseUrl },
) {
    private val lock = Any()
    private val subscriptions = mutableMapOf<String, Subscription>()

    /**
     * Resume cursors, keyed by subscription key. Deliberately retained across
     * [unsubscribe]/[subscribe] cycles: a cursor stays valid for its own
     * filter set and turns the next handshake into `resume: ok`.
     */
    private val cursors = mutableMapOf<String, String>()
    private val foreground = MutableStateFlow(true)
    private val backgroundKeepAlive = MutableStateFlow(false)
    private val networkRoute = MutableStateFlow<NetworkRoute?>(null)

    private fun isStreamActive(): Boolean = foreground.value || backgroundKeepAlive.value

    private class Subscription {
        /**
         * Zero replay, zero buffer: `emit` resumes only once every collector
         * has taken the value into its collect loop (no buffering), which is
         * what lets the engine order the cursor update after the downstream
         * hand-off — an event still queued behind a busy collector is never
         * acknowledged.
         */
        val events = MutableSharedFlow<EngineEvent>()
        val state = MutableStateFlow(ConnectionState())
        val reconnectRevision = MutableStateFlow(0L)
        val streamLock = Mutex()
        @Volatile var lastActivityAtMs = 0L
        var phase = ConnectionState.Phase.Idle
        var lastFailure: ConnectionFailure? = null
        var job: Job? = null
        val owners = LinkedHashSet<Any>()
        var lastIdleAtMs: Long = 0L
    }

    /** The per-key event stream. Stable across subscribe/unsubscribe cycles. */
    fun events(key: SseSubscriptionKey): SharedFlow<EngineEvent> = subscription(key).events

    fun connectionState(key: SseSubscriptionKey): StateFlow<ConnectionState> = subscription(key).state.asStateFlow()

    fun reconnecting(key: SseSubscriptionKey) = connectionState(key).reconnectNotice(nowMs)

    /**
     * [reconnectOutageNotice] on this engine's own clock (the grace compares
     * against `outageStartedAtMs`, which this engine stamped) — banner
     * visibility/reason labeling must not mix clocks. An auth-side outage
     * (token refresh keeps failing before any transport attempt) surfaces as
     * [OutageNotice] with a null failure: visible, reason unknown.
     */
    fun connectionOutageNotice(key: SseSubscriptionKey): Flow<OutageNotice?> =
        connectionState(key).reconnectOutageNotice(nowMs)

    private fun reconnectLocked(sub: Subscription, reason: DisconnectReason? = null) {
        if (sub.job?.isActive != true) return
        if (reason != null) sub.lastFailure = ConnectionFailure(reason)
        publishState(sub, ConnectionState.Phase.Backoff)
        sub.reconnectRevision.value++
    }

    fun requestReconnect(key: SseSubscriptionKey) {
        synchronized(lock) {
            subscriptions[key.key]?.let { reconnectLocked(it) }
        }
    }

    fun networkChanged(route: NetworkRoute) {
        synchronized(lock) {
            val previous = networkRoute.value
            if (previous == route) return
            networkRoute.value = route
            // The first online callback establishes the baseline. Coming back
            // online already releases attempts parked in awaitForeground().
            if (previous?.networkId == null && route.networkId != null) return
            subscriptions.values.forEach { reconnectLocked(it) }
        }
    }

    /** Seamlessly reconnects all active SSE streams while preserving per-key resume cursors. */
    fun requestReconnectAll() {
        synchronized(lock) {
            subscriptions.values.forEach { reconnectLocked(it) }
        }
    }

    /** Seamlessly reconnects active SSE streams onto the updated preferred endpoint, preserving cursors. */
    fun switchEndpoint() = requestReconnectAll()

    /** Starts the connection loop for [key] (idempotent per [owner], reference-counted across distinct owners). */
    @OptIn(ExperimentalCoroutinesApi::class)
    fun subscribe(key: SseSubscriptionKey, owner: Any = DEFAULT_OWNER) {
        synchronized(lock) {
            val sub = subscription(key)
            sub.owners.add(owner)
            if (sub.job?.isActive == true) {
                return
            }
            val route = networkRoute.value
            if (route != null && route.networkId == null) {
                publishState(sub, ConnectionState.Phase.Backoff)
            }
            sub.job = scope.launch {
                // Rapid close/open/close must also wait for the original
                // transport's finally block, even if the middle job never ran.
                sub.streamLock.withLock {
                    sub.reconnectRevision.collectLatest { revision ->
                        awaitForeground()
                        runSubscriptionLoop(key, sub, revision)
                    }
                }
            }
        }
    }

    /** Releases [owner] from [key]; tears down only when no active owners remain. */
    fun unsubscribe(key: SseSubscriptionKey, owner: Any = DEFAULT_OWNER) {
        synchronized(lock) {
            val sub = subscriptions[key.key] ?: return
            if (!sub.owners.remove(owner) || sub.owners.isNotEmpty()) {
                return
            }
            sub.lastIdleAtMs = nowMs()
            sub.job?.cancel()
            sub.job = null
            sub.reconnectRevision.value++
            sub.lastFailure = null
            publishState(sub, ConnectionState.Phase.Idle)
            pruneIdleSubscriptionsLocked()
        }
    }

    private fun pruneIdleSubscriptionsLocked() {
        if (subscriptions.size <= MAX_IDLE_SUBSCRIPTIONS) return
        val removable = subscriptions.entries
            .filter { (k, sub) ->
                k != SseSubscriptionKey.Global.key &&
                    sub.owners.isEmpty() &&
                    !sub.streamLock.isLocked &&
                    sub.state.subscriptionCount.value == 0 &&
                    sub.events.subscriptionCount.value == 0
            }
            .sortedBy { it.value.lastIdleAtMs }
        var excess = subscriptions.size - MAX_IDLE_SUBSCRIPTIONS
        for ((k, _) in removable) {
            if (excess <= 0) break
            subscriptions.remove(k)
            cursors.remove(k)
            excess -= 1
        }
    }

    /**
     * Lifecycle input. Background: in-flight retries and new failures wait
     * (no retry is scheduled at all — mirroring web's hidden-tab deferral),
     * but an already-live connection stays open. Foreground: deferred retries
     * run immediately, and a live-but-stale connection (no activity for 45 s)
     * is torn down and rebuilt — an OS suspend can kill the socket without
     * any error surfacing.
     */
    fun setLifecycleForeground(foreground: Boolean) {
        synchronized(lock) {
            if (this.foreground.value == foreground) return
            this.foreground.value = foreground
            updateLifecycleLocked(resuming = foreground)
        }
    }

    /**
     * Foreground-service keep-alive input (v0.9.0 Stage 0): while active, SSE
     * streams remain eligible for immediate reconnects, network-change failover,
     * and staleness watchdogs even when no UI Activity is foregrounded.
     * `visibility` query parameter still reflects the true UI [foreground] state.
     */
    fun setBackgroundKeepAlive(active: Boolean) {
        synchronized(lock) {
            val wasActive = isStreamActive()
            if (backgroundKeepAlive.value == active) return
            backgroundKeepAlive.value = active
            updateLifecycleLocked(resuming = !wasActive && isStreamActive())
        }
    }

    private fun updateLifecycleLocked(resuming: Boolean) {
        subscriptions.values.forEach { sub ->
            when {
                resuming && sub.phase == ConnectionState.Phase.Connected &&
                    nowMs() - sub.lastActivityAtMs >= ReconnectPolicy.RESUME_STALE_MS ->
                    reconnectLocked(sub, DisconnectReason.VisibilityRecovery)
                resuming && sub.phase == ConnectionState.Phase.Backoff -> reconnectLocked(sub)
                else -> publishState(sub, sub.phase)
            }
        }
    }

    private fun publishState(
        sub: Subscription,
        phase: ConnectionState.Phase,
        revision: Long? = null,
        failure: ConnectionFailure? = null,
    ): Boolean = synchronized(lock) {
        if (revision != null && revision != sub.reconnectRevision.value) return false
        if (failure != null) sub.lastFailure = failure
        sub.phase = phase
        val visiblePhase = if (!isStreamActive() && phase != ConnectionState.Phase.Idle) ConnectionState.Phase.Suspended else phase
        val start = when (visiblePhase) {
            ConnectionState.Phase.Backoff -> sub.state.value.outageStartedAtMs ?: nowMs()
            ConnectionState.Phase.Connecting -> sub.state.value.outageStartedAtMs
            else -> null
        }
        if (visiblePhase == ConnectionState.Phase.Connected) sub.lastFailure = null
        val previous = sub.state.value
        val resumed = visiblePhase == ConnectionState.Phase.Connected && previous.phase != visiblePhase
        sub.state.value = ConnectionState(visiblePhase, start, sub.lastFailure, if (resumed) previous.epoch + 1 else previous.epoch)
        true
    }

    private fun subscription(key: SseSubscriptionKey): Subscription = synchronized(lock) {
        subscriptions.getOrPut(key.key) { Subscription() }
    }

    private fun cursorFor(key: SseSubscriptionKey): String? = synchronized(lock) { cursors[key.key] }

    private suspend fun runSubscriptionLoop(key: SseSubscriptionKey, sub: Subscription, revision: Long) {
        var attempt = 0
        var authRetriedThisCycle = false
        var forceTokenRefresh = false
        while (coroutineContext.isActive) {
            if (!publishState(sub, ConnectionState.Phase.Connecting, revision)) return
            val token = try {
                tokenProvider.freshToken(forceTokenRefresh)
            } catch (_: IOException) {
                null
            }
            forceTokenRefresh = false
            if (revision != sub.reconnectRevision.value) return
            if (token == null) {
                if (!publishState(sub, ConnectionState.Phase.Backoff, revision)) return
                attempt = backoffThenAwaitForeground(attempt)
                continue
            }

            val outcome = runAttempt(key, sub, token, revision)
            val failure = ConnectionFailure(
                reason = outcome.endReason ?: DisconnectReason.Closed,
                httpCode = outcome.failureCode.takeIf { outcome.endReason == DisconnectReason.TransportError },
            )
            if (!publishState(sub, ConnectionState.Phase.Backoff, revision, failure)) return

            if (outcome.handshakeReached) {
                // "Reset the attempt counter to 0 on every successful open."
                attempt = 0
                authRetriedThisCycle = false
            }
            if (outcome.failureCode == 401 && !authRetriedThisCycle) {
                // One silent re-auth per cycle: reconnect immediately with a
                // forced token refresh, consuming no backoff attempt. A second
                // 401 in the same cycle falls through to normal backoff.
                authRetriedThisCycle = true
                forceTokenRefresh = true
                awaitForeground()
                continue
            }
            attempt = backoffThenAwaitForeground(attempt)
        }
    }

    /**
     * The post-failure wait. Visible: consume one backoff attempt and delay.
     * Backgrounded (at failure time or mid-delay): park until foreground and
     * retry immediately then — a retry that fell due while backgrounded costs
     * no attempt, exactly like the web reference's hidden-tab deferral.
     */
    private suspend fun backoffThenAwaitForeground(attempt: Int): Int {
        if (!isStreamActive()) {
            awaitForeground()
            return attempt
        }
        val next = attempt + 1
        delay(ReconnectPolicy.delayForAttempt(attempt, random))
        awaitForeground()
        return next
    }

    private suspend fun awaitForeground() {
        combine(foreground, backgroundKeepAlive, networkRoute) { visible, keepAlive, route ->
            (visible || keepAlive) && (route == null || route.networkId != null)
        }.first { it }
    }

    private class AttemptState(val revision: Long) {
        @Volatile var handshakeReached = false
        @Volatile var failureCode: Int? = null

        /**
         * Any transport failure was seen this attempt — with or without an
         * HTTP code. Codeless failures (DNS/TLS/socket errors, the dominant
         * mobile outage shape) must still attribute as a transport error like
         * the web's unconditional onerror → transport-error, not as Closed.
         */
        @Volatile var sawFailure = false

        /** The watchdog supplies a reason before cancellation, otherwise [runAttempt] resolves it. */
        @Volatile var endReason: DisconnectReason? = null
    }

    private suspend fun runAttempt(
        key: SseSubscriptionKey,
        sub: Subscription,
        token: String,
        revision: Long,
    ): AttemptState = coroutineScope {
        val state = AttemptState(revision)
        sub.lastActivityAtMs = nowMs()
        val cursor = cursorFor(key)
        val url = buildEventsUrl(
            baseUrl = baseUrlProvider(),
            token = token,
            subscription = key,
            visibility = if (foreground.value) "visible" else "hidden",
            lastEventId = cursor,
        )

        val collector = launch {
            try {
                transport.open(url, cursor).collect { transportEvent ->
                    if (revision != sub.reconnectRevision.value) return@collect
                    when (transportEvent) {
                        TransportEvent.Connected -> sub.lastActivityAtMs = nowMs()
                        is TransportEvent.Event -> handleRawEvent(key, sub, transportEvent.event, state)
                        is TransportEvent.Failure -> {
                            state.sawFailure = true
                            state.failureCode = transportEvent.code
                        }
                    }
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                // SseTransport's contract is to materialize errors as Failure
                // events; a throwing transport degrades to a codeless failure.
                state.sawFailure = true
            }
        }
        val watchdog = launch { runWatchdog(sub, state, collector) }

        collector.join()
        watchdog.cancel()
        if (state.endReason == null) {
            state.endReason = when {
                // Any transport failure — coded or codeless — is a transport
                // error; only a clean EOF with no failure attributes Closed.
                state.sawFailure -> DisconnectReason.TransportError
                else -> DisconnectReason.Closed
            }
        }
        state
    }

    /**
     * Phase 1: the handshake must arrive within [ReconnectPolicy.CONNECT_TIMEOUT_MS]
     * of the attempt starting (an attempt hung on a dead pooled socket never
     * errors on its own). Phase 2: staleness — no frame of any kind for
     * [ReconnectPolicy.STALE_MS] kills the connection; checked every
     * [ReconnectPolicy.WATCHDOG_TICK_MS], skipped while backgrounded.
     */
    private suspend fun runWatchdog(sub: Subscription, state: AttemptState, collector: Job) {
        val connectDeadline = nowMs() + ReconnectPolicy.CONNECT_TIMEOUT_MS
        while (!state.handshakeReached) {
            val remaining = connectDeadline - nowMs()
            if (remaining <= 0) {
                state.endReason = DisconnectReason.ConnectTimeout
                collector.cancel()
                return
            }
            delay(remaining)
        }
        while (true) {
            delay(ReconnectPolicy.WATCHDOG_TICK_MS)
            if (!isStreamActive()) {
                continue
            }
            if (nowMs() - sub.lastActivityAtMs >= ReconnectPolicy.STALE_MS) {
                state.endReason = DisconnectReason.HeartbeatTimeout
                collector.cancel()
                return
            }
        }
    }

    private suspend fun handleRawEvent(
        key: SseSubscriptionKey,
        sub: Subscription,
        raw: SseRawEvent,
        state: AttemptState,
    ) {
        sub.lastActivityAtMs = nowMs()
        val parsed = SyncEvents.parse(raw.data)
        if (state.revision != sub.reconnectRevision.value) return

        if (!state.handshakeReached) {
            // The hub guarantees connection-changed{status:connected} first.
            // Nothing is processed before the handshake (the web reference
            // never observes pre-handshake frames); dropped frames do NOT
            // advance the cursor, so a misbehaving hub would redeliver them.
            val handshake = parsed as? SyncEvent.ConnectionChanged ?: return
            val data = handshake.data
            if (data?.status != "connected") {
                return
            }
            state.handshakeReached = true
            if (!publishState(sub, ConnectionState.Phase.Connected, state.revision)) return
            sub.events.emit(EngineEvent.Handshake(data.subscriptionId, resumeVerdict(data.resume)))
            return
        }

        when (parsed) {
            // OkHttp repeats the previous (possibly undecodable) frame's id.
            // Heartbeats and repeated handshakes have no cursor of their own.
            is SyncEvent.Heartbeat -> return
            is SyncEvent.ConnectionChanged -> {
                // One handshake per connection normally; surface a repeat the
                // way web re-fires onConnect on every connection-changed.
                val data = parsed.data
                if (data?.status == "connected") {
                    sub.events.emit(EngineEvent.Handshake(data.subscriptionId, resumeVerdict(data.resume)))
                }
                return
            }
            is SyncEvent.Unknown -> {
                if (parsed.raw == null) {
                    // Undecodable frame: web bails out before its cursor
                    // update — don't advance past it.
                    return
                }
                // Unknown-but-well-formed type: skipped without emission
                // (redelivery cannot help), cursor advances below.
            }
            else -> {
                sub.events.emit(EngineEvent.Sync(parsed))
                if (parsed is SyncEvent.Toast) return // Visibility-only notices also have no replay id.
            }
        }

        // At-least-once: the cursor moves past an event only after the
        // downstream emit returned (every collector accepted it; with the
        // zero-buffer flow a busy collector suspends the emit, keeping later
        // events unacknowledged). A route switch during hand-off keeps the
        // previous cursor so the replacement can replay this event.
        if (raw.id != null) synchronized(lock) {
            if (state.revision == sub.reconnectRevision.value) cursors[key.key] = raw.id
        }
    }

    private fun resumeVerdict(resume: String?): EngineEvent.Resume =
        if (resume == "ok") EngineEvent.Resume.Ok else EngineEvent.Resume.Gap

    private companion object {
        const val MAX_IDLE_SUBSCRIPTIONS = 64
        val DEFAULT_OWNER = Any()
    }
}

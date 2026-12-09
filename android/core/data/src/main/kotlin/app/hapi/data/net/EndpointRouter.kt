package app.hapi.data.net

import app.hapi.data.auth.HubUrls
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

enum class EndpointChannel { LAN, PUBLIC }

data class EndpointProbeResult(
    val ok: Boolean,
    val rttMs: Long? = null,
)

data class EndpointRouteState(
    val canonicalHubUrl: String,
    val activeUrl: String,
    val channel: EndpointChannel,
    val rttMs: Long? = null,
)

/**
 * RL-7 runtime guard: blocks any cleartext HTTP request unless its host is an
 * RFC1918 private LAN IPv4 address (or loopback in local unit tests).
 */
class CleartextLanOnlyInterceptor(
    private val allowLoopbackForTests: Boolean = false,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request()
        if (req.url.scheme == "http") {
            val host = req.url.host
            val allowed = HubUrls.isPrivateIpv4(host) ||
                (allowLoopbackForTests && (host == "127.0.0.1" || host == "localhost" || host == "::1"))
            if (!allowed) {
                throw IOException("Cleartext HTTP is blocked for non-private host: $host (RL-7)")
            }
        }
        return chain.proceed(req)
    }
}

/**
 * Dual-endpoint automatic racer & seamless Wi-Fi/5G failover router for one paired hub.
 *
 * Canonical identity (`canonicalHubUrl`) NEVER changes when switching between [lanUrl]
 * and [primaryUrl], so local snapshot directories, caches, credentials, and SSE cursors
 * stay 100% intact across network transitions.
 */
class EndpointRouter(
    primaryUrl: String,
    lanUrl: String? = null,
    private val probe: suspend (origin: String, timeoutMs: Long) -> EndpointProbeResult = defaultProbe(),
    private val onRouteSwitched: ((EndpointRouteState) -> Unit)? = null,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    val primaryUrl: String = HubUrls.normalizeAllowedHubUrl(primaryUrl)
        ?: throw IllegalArgumentException("Invalid primary hub URL: $primaryUrl")

    val lanUrl: String? = lanUrl
        ?.let(HubUrls::normalizeLanUrl)
        ?.takeIf { it != this.primaryUrl }

    private val primaryHttpUrl: HttpUrl = this.primaryUrl.toHttpUrl()
    private val lanHttpUrl: HttpUrl? = this.lanUrl?.toHttpUrl()
    private val initialChannel: EndpointChannel =
        if (this.primaryUrl.startsWith("http://")) EndpointChannel.LAN else EndpointChannel.PUBLIC

    private val activeHttpUrl = AtomicReference(primaryHttpUrl)
    private val lastRouteChangeAtMs = AtomicLong(nowMs())
    private val lanUpgradeJob = AtomicReference<Job?>(null)
    private val foreground = MutableStateFlow(true)

    fun setForeground(isForeground: Boolean) {
        foreground.value = isForeground
    }
    private val mutableState = MutableStateFlow(
        EndpointRouteState(
            canonicalHubUrl = this.primaryUrl,
            activeUrl = this.primaryUrl,
            channel = initialChannel,
            rttMs = null,
        ),
    )

    val state: StateFlow<EndpointRouteState> = mutableState.asStateFlow()

    fun currentBaseUrl(): String = activeHttpUrl.get().toString().removeSuffix("/")

    /**
     * OkHttp interceptor that transparently rewrites requests targeting [primaryUrl]
     * onto the currently preferred active endpoint (LAN or Public) while preserving
     * path, query, headers, and JWT auth.
     */
    fun createRewriteInterceptor(): Interceptor = Interceptor { chain ->
        val req = chain.request()
        val target = activeHttpUrl.get()
        val sameHost = req.url.scheme == target.scheme &&
            req.url.host == target.host &&
            req.url.port == target.port
        if (sameHost) {
            chain.proceed(req)
        } else {
            val rewritten = req.url.newBuilder()
                .scheme(target.scheme)
                .host(target.host)
                .port(target.port)
                .build()
            chain.proceed(req.newBuilder().url(rewritten).build())
        }
    }

    /** Immediate network-change reprobe alias (DESIGN v0.9.0 Stage 0). */
    suspend fun reprobeNow(isWifi: Boolean): EndpointRouteState = selectBestEndpoint(isWifi)

    /**
     * Evaluates and switches to the fastest reachable endpoint:
     * - On cellular (`!isWifi`) or when no LAN address exists: immediately pins [primaryUrl].
     * - On Wi-Fi with a valid [lanUrl]: races `lanUrl/health` (600ms timeout) and
     *   `primaryUrl/health` in parallel; chooses LAN whenever reachable, otherwise falls
     *   back cleanly to [primaryUrl].
     */
    suspend fun selectBestEndpoint(isWifi: Boolean): EndpointRouteState {
        val candidateLan = lanUrl
        val candidateLanHttp = lanHttpUrl
        if (!isWifi || candidateLan == null || candidateLanHttp == null) {
            return applyRoute(primaryHttpUrl, primaryUrl, initialChannel, rttMs = null)
        }

        val (lanResult, publicResult) = coroutineScope {
            val lanDeferred = async { runCatching { probe(candidateLan, LAN_PROBE_TIMEOUT_MS) }.getOrElse { EndpointProbeResult(false) } }
            val pubDeferred = async { runCatching { probe(primaryUrl, PUBLIC_PROBE_TIMEOUT_MS) }.getOrElse { EndpointProbeResult(false) } }
            lanDeferred.await() to pubDeferred.await()
        }

        return if (lanResult.ok) {
            applyRoute(candidateLanHttp, candidateLan, EndpointChannel.LAN, lanResult.rttMs)
        } else {
            applyRoute(primaryHttpUrl, primaryUrl, initialChannel, publicResult.rttMs)
        }
    }

    /**
     * Runs a concurrent diagnostic speed-test against both [lanUrl] (if configured)
     * and [primaryUrl] without mutating the active route.
     */
    suspend fun probeBoth(): Pair<EndpointProbeResult?, EndpointProbeResult> = coroutineScope {
        val lanDeferred = lanUrl?.let { url ->
            async { runCatching { probe(url, LAN_PROBE_TIMEOUT_MS) }.getOrElse { EndpointProbeResult(false) } }
        }
        val pubDeferred = async {
            runCatching { probe(primaryUrl, PUBLIC_PROBE_TIMEOUT_MS) }.getOrElse { EndpointProbeResult(false) }
        }
        lanDeferred?.await() to pubDeferred.await()
    }

    /**
     * Background low-frequency backoff loop that silently probes [lanUrl] when
     * the device is on Wi-Fi but currently stuck on [EndpointChannel.PUBLIC].
     *
     * Backoff steps: 30s -> 60s -> 120s. Once LAN recovers, requires [confirmHits]
     * consecutive successful probes and at least [minDwellMs] since the last route
     * switch to prevent edge Wi-Fi ping-pong before promoting back to LAN.
     */
    fun startLanUpgradeLoop(
        scope: CoroutineScope,
        isWifiProvider: () -> Boolean,
        backoffScheduleMs: List<Long> = LAN_UPGRADE_BACKOFF_MS,
        confirmHits: Int = LAN_UPGRADE_CONFIRM_HITS,
        confirmDelayMs: Long = LAN_UPGRADE_CONFIRM_DELAY_MS,
        minDwellMs: Long = LAN_UPGRADE_MIN_DWELL_MS,
    ): Job {
        val candidateLan = lanUrl
        val candidateLanHttp = lanHttpUrl
        val schedule = backoffScheduleMs.ifEmpty { LAN_UPGRADE_BACKOFF_MS }
        val requiredHits = confirmHits.coerceAtLeast(1)
        val job = scope.launch {
            if (candidateLan == null || candidateLanHttp == null) return@launch
            var missCount = 0
            while (isActive) {
                if (!foreground.value) {
                    missCount = 0
                    foreground.first { it }
                    continue
                }
                if (mutableState.value.channel != EndpointChannel.PUBLIC) {
                    missCount = 0
                    mutableState.first { it.channel == EndpointChannel.PUBLIC }
                    continue
                }
                val waitMs = schedule[missCount.coerceAtMost(schedule.lastIndex)]
                delay(waitMs)
                if (!foreground.value || mutableState.value.channel != EndpointChannel.PUBLIC) {
                    missCount = 0
                    continue
                }
                if (!isWifiProvider()) {
                    missCount = 0
                    continue
                }
                val sinceSwitch = nowMs() - lastRouteChangeAtMs.get()
                if (sinceSwitch < minDwellMs) {
                    delay(minDwellMs - sinceSwitch)
                    if (mutableState.value.channel != EndpointChannel.PUBLIC || !isWifiProvider()) {
                        missCount = 0
                        continue
                    }
                }

                var confirmed: EndpointProbeResult? = null
                var allOk = true
                for (attempt in 0 until requiredHits) {
                    if (attempt > 0 && confirmDelayMs > 0) {
                        delay(confirmDelayMs)
                    }
                    if (mutableState.value.channel != EndpointChannel.PUBLIC || !isWifiProvider()) {
                        allOk = false
                        break
                    }
                    val result = runCatching { probe(candidateLan, LAN_PROBE_TIMEOUT_MS) }
                        .getOrElse { EndpointProbeResult(false) }
                    if (!result.ok) {
                        allOk = false
                        break
                    }
                    confirmed = result
                }

                if (
                    allOk &&
                    confirmed != null &&
                    isWifiProvider() &&
                    mutableState.value.channel == EndpointChannel.PUBLIC &&
                    nowMs() - lastRouteChangeAtMs.get() >= minDwellMs
                ) {
                    missCount = 0
                    applyRoute(candidateLanHttp, candidateLan, EndpointChannel.LAN, confirmed.rttMs)
                } else if (mutableState.value.channel == EndpointChannel.PUBLIC && isWifiProvider()) {
                    missCount = (missCount + 1).coerceAtMost(schedule.lastIndex)
                } else {
                    missCount = 0
                }
            }
        }
        lanUpgradeJob.getAndSet(job)?.cancel()
        return job
    }

    private fun applyRoute(
        httpUrl: HttpUrl,
        origin: String,
        channel: EndpointChannel,
        rttMs: Long?,
    ): EndpointRouteState {
        val previous = activeHttpUrl.getAndSet(httpUrl)
        val nextState = EndpointRouteState(
            canonicalHubUrl = primaryUrl,
            activeUrl = origin,
            channel = channel,
            rttMs = rttMs,
        )
        val switched = previous.scheme != httpUrl.scheme || previous.host != httpUrl.host || previous.port != httpUrl.port
        if (switched) {
            lastRouteChangeAtMs.set(nowMs())
        }
        mutableState.value = nextState
        if (switched) {
            onRouteSwitched?.invoke(nextState)
        }
        return nextState
    }

    companion object {
        const val LAN_PROBE_TIMEOUT_MS: Long = 600L
        const val PUBLIC_PROBE_TIMEOUT_MS: Long = 5_000L
        const val LAN_UPGRADE_MIN_DWELL_MS: Long = 15_000L
        const val LAN_UPGRADE_CONFIRM_HITS: Int = 2
        const val LAN_UPGRADE_CONFIRM_DELAY_MS: Long = 250L
        val LAN_UPGRADE_BACKOFF_MS: List<Long> = listOf(30_000L, 60_000L, 120_000L)

        internal val sharedProbeClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .addInterceptor(CleartextLanOnlyInterceptor())
                .build()
        }

        internal fun probeClientForTimeout(timeoutMs: Long): OkHttpClient =
            sharedProbeClient.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .build()

        fun defaultProbe(): suspend (String, Long) -> EndpointProbeResult = { origin, timeoutMs ->
            withContext(Dispatchers.IO) {
                val client = probeClientForTimeout(timeoutMs)
                val started = System.nanoTime()
                try {
                    val req = Request.Builder()
                        .url("$origin/health")
                        .header("Accept", "application/json")
                        .get()
                        .build()
                    client.newCall(req).execute().use { resp ->
                        val rtt = (System.nanoTime() - started) / 1_000_000L
                        val bodyOk = resp.isSuccessful && (resp.header("Content-Type")?.contains("json", ignoreCase = true) == true)
                        EndpointProbeResult(ok = bodyOk, rttMs = if (bodyOk) rtt else null)
                    }
                } catch (_: Exception) {
                    EndpointProbeResult(ok = false, rttMs = null)
                }
            }
        }
    }
}

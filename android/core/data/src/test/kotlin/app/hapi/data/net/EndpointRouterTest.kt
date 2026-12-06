package app.hapi.data.net

import app.hapi.data.auth.HubUrls
import app.hapi.protocol.pairing.BindLink
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertSame
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EndpointRouterTest {

    @Test
    fun `BindLink parses dual-endpoint QR and rejects public cleartext HTTP (RL-7)`() {
        val dual = BindLink.parse(
            "hapicompanion://bind?hub=https%3A%2F%2Frelay.example.com&lan=http%3A%2F%2F192.168.31.88%3A62546&code=tok123",
        )
        assertNotNull(dual)
        assertEquals("https://relay.example.com", dual?.hubUrl)
        assertEquals("http://192.168.31.88:62546", dual?.lanUrl)
        assertEquals("tok123", dual?.accessToken)

        // LAN-only fallback is allowed when RFC1918 private IPv4
        val lanOnly = BindLink.parse(
            "hapicompanion://bind?hub=http%3A%2F%2F10.0.0.12%3A62546&code=tok456",
        )
        assertNotNull(lanOnly)
        assertEquals("http://10.0.0.12:62546", lanOnly?.hubUrl)
        assertNull(lanOnly?.lanUrl)

        // Public cleartext HTTP in either hub or lan MUST be rejected (RL-7)
        assertNull(BindLink.parse("hapicompanion://bind?hub=http%3A%2F%2Fexample.com&code=tok"))
        assertNull(BindLink.parse("hapicompanion://bind?hub=http%3A%2F%2F8.8.8.8%3A3006&code=tok"))
        assertNull(
            BindLink.parse(
                "hapicompanion://bind?hub=https%3A%2F%2Frelay.example.com&lan=http%3A%2F%2Fexample.com%3A3006&code=tok",
            ),
        )
    }

    @Test
    fun `HubUrls strictly enforces RFC1918 private LAN HTTP vs public HTTPS (RL-7)`() {
        assertEquals("http://192.168.1.5:62546", HubUrls.normalizeLanUrl("http://192.168.1.5:62546/"))
        assertEquals("http://10.2.3.4:3006", HubUrls.normalizeLanUrl("http://10.2.3.4:3006"))
        assertEquals("http://172.16.0.9:3006", HubUrls.normalizeLanUrl("http://172.16.0.9:3006"))
        assertNull(HubUrls.normalizeLanUrl("http://172.32.0.1:3006"))
        assertNull(HubUrls.normalizeLanUrl("http://8.8.8.8:3006"))
        assertNull(HubUrls.normalizeLanUrl("http://hub.example.com"))
        assertNull(HubUrls.normalizeAllowedHubUrl("http://hub.example.com"))
        assertEquals("https://hub.example.com", HubUrls.normalizeAllowedHubUrl("https://Hub.Example.Com/"))
    }

    @Test
    fun `EndpointRouter prefers LAN on Wi-Fi and seamlessly fails back to Public on LAN outage or cellular`() = runTest {
        var lanReachable = true
        val switches = mutableListOf<EndpointRouteState>()
        val router = EndpointRouter(
            primaryUrl = "https://relay.example.com",
            lanUrl = "http://192.168.31.88:62546",
            probe = { origin, _ ->
                if (origin.startsWith("http://192.168.")) {
                    EndpointProbeResult(ok = lanReachable, rttMs = if (lanReachable) 4L else null)
                } else {
                    EndpointProbeResult(ok = true, rttMs = 68L)
                }
            },
            onRouteSwitched = { switches += it },
        )

        // 1. On Wi-Fi with reachable LAN -> chooses LAN direct, keeps canonical hubUrl intact
        val wifiState = router.selectBestEndpoint(isWifi = true)
        assertEquals(EndpointChannel.LAN, wifiState.channel)
        assertEquals("http://192.168.31.88:62546", wifiState.activeUrl)
        assertEquals("https://relay.example.com", wifiState.canonicalHubUrl)
        assertEquals(4L, wifiState.rttMs)
        assertEquals("http://192.168.31.88:62546", router.currentBaseUrl())

        // 2. Switch to cellular (5G) -> immediately falls back to Public without probing LAN
        val cellState = router.selectBestEndpoint(isWifi = false)
        assertEquals(EndpointChannel.PUBLIC, cellState.channel)
        assertEquals("https://relay.example.com", cellState.activeUrl)
        assertEquals("https://relay.example.com", router.currentBaseUrl())

        // 3. Back on different Wi-Fi where LAN IP is unreachable -> falls back to Public
        lanReachable = false
        val foreignWifi = router.selectBestEndpoint(isWifi = true)
        assertEquals(EndpointChannel.PUBLIC, foreignWifi.channel)
        assertEquals("https://relay.example.com", foreignWifi.activeUrl)
        assertEquals(68L, foreignWifi.rttMs)

        // Two real route switches happened (PUBLIC->LAN, LAN->PUBLIC)
        assertEquals(2, switches.size)
    }

    @Test
    fun `OkHttp rewrite interceptor routes transparently while CleartextLanOnlyInterceptor blocks public HTTP`() = runTest {
        val router = EndpointRouter(
            primaryUrl = "https://relay.example.com",
            lanUrl = "http://192.168.31.88:62546",
            probe = { _, _ -> EndpointProbeResult(ok = true, rttMs = 3L) },
        )
        router.selectBestEndpoint(isWifi = true)

        var capturedUrl: String? = null
        val client = OkHttpClient.Builder()
            .addInterceptor(router.createRewriteInterceptor())
            .addInterceptor(CleartextLanOnlyInterceptor())
            .addInterceptor { chain ->
                capturedUrl = chain.request().url.toString()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("{}".toResponseBody())
                    .build()
            }
            .build()

        client.newCall(Request.Builder().url("https://relay.example.com/api/sessions").build()).execute().use {
            assertEquals(200, it.code)
        }
        assertEquals("http://192.168.31.88:62546/api/sessions", capturedUrl)

        // Direct public HTTP call MUST be blocked by CleartextLanOnlyInterceptor (RL-7)
        val bareGuarded = OkHttpClient.Builder()
            .addInterceptor(CleartextLanOnlyInterceptor())
            .build()
        var blocked = false
        try {
            bareGuarded.newCall(Request.Builder().url("http://example.com/health").build()).execute()
        } catch (err: IOException) {
            blocked = err.message?.contains("RL-7") == true
        }
        assertTrue("Expected CleartextLanOnlyInterceptor to reject public HTTP", blocked)
    }

    @Test
    fun `probeBoth concurrently measures LAN and Public without mutating active route`() = runTest {
        val router = EndpointRouter(
            primaryUrl = "https://relay.example.com",
            lanUrl = "http://192.168.31.88:62546",
            probe = { origin, _ ->
                if (origin.startsWith("http://192.168.")) {
                    EndpointProbeResult(ok = true, rttMs = 5L)
                } else {
                    EndpointProbeResult(ok = true, rttMs = 92L)
                }
            },
        )
        assertEquals(EndpointChannel.PUBLIC, router.state.value.channel)

        val (lan, pub) = router.probeBoth()
        assertEquals(EndpointProbeResult(ok = true, rttMs = 5L), lan)
        assertEquals(EndpointProbeResult(ok = true, rttMs = 92L), pub)
        // Active route remains unchanged until selectBestEndpoint is called
        assertEquals(EndpointChannel.PUBLIC, router.state.value.channel)
    }

    @Test
    fun `defaultProbe clients reuse shared OkHttp ConnectionPool and Dispatcher`() {
        val lanClient = EndpointRouter.probeClientForTimeout(EndpointRouter.LAN_PROBE_TIMEOUT_MS)
        val pubClient = EndpointRouter.probeClientForTimeout(EndpointRouter.PUBLIC_PROBE_TIMEOUT_MS)
        assertSame(EndpointRouter.sharedProbeClient.connectionPool, lanClient.connectionPool)
        assertSame(EndpointRouter.sharedProbeClient.connectionPool, pubClient.connectionPool)
        assertSame(EndpointRouter.sharedProbeClient.dispatcher, lanClient.dispatcher)
        assertSame(EndpointRouter.sharedProbeClient.dispatcher, pubClient.dispatcher)
        assertEquals(EndpointRouter.LAN_PROBE_TIMEOUT_MS.toInt(), lanClient.connectTimeoutMillis)
        assertEquals(EndpointRouter.PUBLIC_PROBE_TIMEOUT_MS.toInt(), pubClient.connectTimeoutMillis)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `startLanUpgradeLoop backs off on misses and requires 2 consecutive hits before promoting PUBLIC to LAN`() = runTest {
        val probeOutcomes = ArrayDeque(listOf(false, true, false, true, true))
        var probeCount = 0
        val switches = mutableListOf<EndpointRouteState>()
        val isWifi = true
        val router = EndpointRouter(
            primaryUrl = "https://relay.example.com",
            lanUrl = "http://192.168.31.88:62546",
            probe = { _, _ ->
                probeCount += 1
                val ok = probeOutcomes.removeFirstOrNull() ?: true
                EndpointProbeResult(ok = ok, rttMs = if (ok) 5L else null)
            },
            onRouteSwitched = { switches += it },
            nowMs = { testScheduler.currentTime },
        )
        val job = router.startLanUpgradeLoop(
            scope = this,
            isWifiProvider = { isWifi },
            backoffScheduleMs = listOf(30_000L, 60_000L, 120_000L),
            confirmHits = 2,
            confirmDelayMs = 200L,
            minDwellMs = 15_000L,
        )

        // First probe at 30s -> miss (1) -> backs off to 60s
        advanceTimeBy(30_000L)
        runCurrent()
        assertEquals(1, probeCount)
        assertEquals(EndpointChannel.PUBLIC, router.state.value.channel)

        // Still idle before 30s + 60s
        advanceTimeBy(30_000L)
        runCurrent()
        assertEquals(1, probeCount)

        // At 90s -> first hit succeeds, second confirm hit fails -> stays PUBLIC (no ping-pong)
        advanceTimeBy(30_200L)
        runCurrent()
        assertEquals(3, probeCount)
        assertEquals(EndpointChannel.PUBLIC, router.state.value.channel)
        assertEquals(0, switches.size)

        // Next probe after 120s backoff -> two consecutive hits -> promotes to LAN
        advanceTimeBy(120_200L)
        runCurrent()
        assertEquals(5, probeCount)
        assertEquals(EndpointChannel.LAN, router.state.value.channel)
        assertEquals(1, switches.size)
        assertEquals("http://192.168.31.88:62546", switches.single().activeUrl)
        job.cancel()
    }
}

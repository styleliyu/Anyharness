package app.hapi.data.sse

import app.hapi.data.HubSession
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.auth.InMemoryHubRegistryStorage
import app.hapi.data.fakeJwt
import app.hapi.data.push.PushActionOutcome
import app.hapi.data.push.PushActionRunner
import app.hapi.data.push.PushHubAccess
import app.hapi.data.push.permissionSession
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class BackgroundKeepAliveAndRoutingTest {

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `sseEngine keeps reconnecting in background when keepAlive is active`() = runTest {
        val transport = FakeSseTransport()
        val engine = SseEngine(
            baseUrl = "https://hub.example",
            transport = transport,
            tokenProvider = SseTokenProvider { "jwt-1" },
            scope = backgroundScope,
            nowMs = { testScheduler.currentTime },
        )
        val key = SseSubscriptionKey.Global
        val collector = backgroundScope.launch { engine.events(key).collect {} }

        engine.setLifecycleForeground(false)
        engine.setBackgroundKeepAlive(true)
        engine.subscribe(key)
        runCurrent()

        // Must connect even while UI is backgrounded because keepAlive is active
        val first = transport.opened.receive()
        assertTrue(first.url.contains("visibility=hidden"))
        first.handshake(resume = "ok")
        runCurrent()
        assertEquals(ConnectionState.Phase.Connected, engine.connectionState(key).value.phase)

        // Simulate Wi-Fi -> 5G route switch while locked: reconnects immediately
        engine.networkChanged(NetworkRoute(networkId = 1L, isWifi = true))
        runCurrent()
        engine.networkChanged(NetworkRoute(networkId = 2L, isWifi = false))
        advanceTimeBy(200)
        runCurrent()
        val second = transport.opened.receive()
        assertTrue(second.url.contains("all=true"))
        collector.cancel()
    }

    @Test
    fun `pushHubAccess routes quick approval through live active API when available`() = runBlocking {
        val liveServer = MockWebServer().also { it.start() }
        val fallbackServer = MockWebServer().also { it.start() }
        try {
            val hubUrl = "https://hub.example"
            val jwt = fakeJwt(expSeconds = 4_000_000_000)
            val creds = InMemoryCredentialStore().apply {
                set(HubCredentials(hubUrl = liveServer.url("/").toString().removeSuffix("/"), accessToken = "tok", jwt = jwt))
                set(HubCredentials(hubUrl = fallbackServer.url("/").toString().removeSuffix("/"), accessToken = "tok", jwt = jwt))
            }
            val registry = HubRegistry(InMemoryHubRegistryStorage()).also {
                it.load()
                it.addHub(hubUrl)
            }
            val liveSession = HubSession(liveServer.url("/"), creds)
            try {
                liveServer.enqueue(permissionSession())
                liveServer.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody("""{"ok":true}"""))
                val access = PushHubAccess(
                    registry = registry,
                    activeApiProvider = { target -> if (target == hubUrl) liveSession.api else null },
                    sessionFactory = { HubSession(fallbackServer.url("/"), creds) },
                )
                val outcome = PushActionRunner(access, hubUrl).approve("s1", "r1")
                assertEquals(PushActionOutcome.Success(hubUrl), outcome)
                assertEquals(2, liveServer.requestCount)
                assertEquals("/api/sessions/s1", liveServer.takeRequest().path)
                assertEquals("/api/sessions/s1/permissions/r1/approve", liveServer.takeRequest().path)
                assertEquals(0, fallbackServer.requestCount)
            } finally {
                liveSession.close()
            }
        } finally {
            liveServer.shutdown()
            fallbackServer.shutdown()
        }
    }
}

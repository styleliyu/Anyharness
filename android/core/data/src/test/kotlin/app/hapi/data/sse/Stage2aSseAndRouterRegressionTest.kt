@file:OptIn(ExperimentalCoroutinesApi::class)

package app.hapi.data.sse

import app.hapi.data.net.EndpointChannel
import app.hapi.data.net.EndpointProbeResult
import app.hapi.data.net.EndpointRouter
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

private object Stage2aZeroRandom : Random() {
    override fun nextBits(bitCount: Int): Int = 0
}

class Stage2aSseAndRouterRegressionTest {

    @Test
    fun `SseEngine reference counts overlapping subscriptions to the same session key`() = runTest {
        val transport = FakeSseTransport()
        val engine = SseEngine(
            baseUrl = "https://hub.test",
            transport = transport,
            tokenProvider = { "jwt-1" },
            scope = backgroundScope,
            nowMs = { testScheduler.currentTime },
            random = Stage2aZeroRandom,
        )
        val key = SseSubscriptionKey.Session("sess-shared")

        val chatOwner = Any()
        val capsuleOwner = Any()
        engine.subscribe(key, owner = chatOwner)
        val conn = transport.opened.receive()
        conn.handshake()
        runCurrent()
        assertEquals(ConnectionState.Phase.Connected, engine.connectionState(key).value.phase)

        engine.subscribe(key, owner = capsuleOwner)
        runCurrent()
        assertTrue(transport.opened.tryReceive().isFailure, "second subscriber must reuse active stream")

        // First subscriber closes -> stream must stay alive for the second subscriber
        engine.unsubscribe(key, owner = capsuleOwner)
        runCurrent()
        assertFalse(conn.closed, "unsubscribing one of two subscribers must not close the active SSE stream")
        assertEquals(ConnectionState.Phase.Connected, engine.connectionState(key).value.phase)

        // Second subscriber closes -> refCount reaches 0, stream disconnects
        engine.unsubscribe(key, owner = chatOwner)
        runCurrent()
        assertTrue(conn.closed, "stream must close once reference count reaches zero")
        assertEquals(ConnectionState.Phase.Idle, engine.connectionState(key).value.phase)
    }

    @Test
    fun `EndpointRouter pauses LAN upgrade probes while backgrounded`() = runTest {
        val probes = AtomicInteger(0)
        val router = EndpointRouter(
            primaryUrl = "https://hub.example.com",
            lanUrl = "http://192.168.1.10:3006",
            probe = { _, _ ->
                probes.incrementAndGet()
                EndpointProbeResult(ok = true, rttMs = 5L)
            },
            nowMs = { testScheduler.currentTime },
        )
        assertEquals(EndpointChannel.PUBLIC, router.state.value.channel)

        router.setForeground(false)
        val job = router.startLanUpgradeLoop(
            scope = backgroundScope,
            isWifiProvider = { true },
            backoffScheduleMs = listOf(1_000L),
            confirmHits = 1,
            confirmDelayMs = 0L,
            minDwellMs = 0L,
        )

        advanceTimeBy(5_000L)
        runCurrent()
        assertEquals(0, probes.get(), "LAN upgrade loop must not probe while app is backgrounded")

        router.setForeground(true)
        advanceTimeBy(1_500L)
        runCurrent()
        assertTrue(probes.get() >= 1, "LAN upgrade loop should resume probing after returning to foreground")
        assertEquals(EndpointChannel.LAN, router.state.value.channel)
        job.cancel()
    }
}

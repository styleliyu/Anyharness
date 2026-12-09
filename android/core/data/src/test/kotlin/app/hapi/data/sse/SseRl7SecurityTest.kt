package app.hapi.data.sse

import app.hapi.data.HubSession
import app.hapi.data.auth.AuthEvents
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.InMemoryCredentialStore
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

/**
 * v0.16.0 Stage 1 · FR-1.6: Android SSE transport inherits HubSession.baseClient
 * (CleartextLanOnlyInterceptor RL-7 + device headers) and releases its own
 * Dispatcher & ConnectionPool cleanly on close().
 */
class SseRl7SecurityTest {

    @Test
    fun `SSE transport built from HubSession baseClient rejects non-private cleartext HTTP with RL-7 IOException`() {
        val creds = InMemoryCredentialStore()
        creds.set(HubCredentials(hubUrl = "https://hub.example.com", accessToken = "tok-1"))
        val session = HubSession(
            hubUrl = "https://hub.example.com",
            credentialStore = creds,
            authEvents = null,
            userAgent = "AnyHarness-Android/0.16.0 (Pixel 9)",
            deviceModel = "Pixel 9",
        )
        val transport = OkHttpSseTransport(baseClient = session.baseClient)
        try {
            val directEx = assertFailsWith<IOException> {
                transport.client.newCall(
                    Request.Builder().url("http://8.8.8.8/api/events").build()
                ).execute()
            }
            assertTrue(directEx.message?.contains("RL-7") == true, "Expected RL-7 message, got: ${directEx.message}")

            val events = runBlocking {
                withTimeout(5_000) { transport.open("http://8.8.8.8/api/events", null).toList() }
            }
            assertEquals(1, events.size)
            val failure = assertIs<TransportEvent.Failure>(events.single())
            assertIs<IOException>(failure.cause)
            assertTrue(failure.cause?.message?.contains("RL-7") == true)
        } finally {
            transport.close()
            session.close()
        }
    }

    @Test
    fun `SSE transport built from HubSession baseClient forwards device headers and shuts down its own dispatcher on close`() {
        val server = MockWebServer()
        server.start()
        val creds = InMemoryCredentialStore()
        val baseUrl = server.url("/").toString().trimEnd('/')
        creds.set(HubCredentials(hubUrl = baseUrl, accessToken = "tok-1"))
        val session = HubSession(
            baseUrl = server.url("/"),
            credentialStore = creds,
            authEvents = null,
            enforceCleartextLanOnly = false,
            userAgent = "AnyHarness-Android/0.16.0 (Pixel 9)",
            deviceModel = "Pixel 9",
        )
        val transport = OkHttpSseTransport(baseClient = session.baseClient)
        try {
            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "text/event-stream")
                    .setBody("data: {\"type\":\"heartbeat\"}\n\n"),
            )
            runBlocking {
                withTimeout(5_000) {
                    transport.open(server.url("/api/events").toString(), null).toList()
                }
            }
            val recorded = server.takeRequest()
            assertEquals("AnyHarness-Android/0.16.0 (Pixel 9)", recorded.getHeader("User-Agent"))
            assertEquals("Pixel 9", recorded.getHeader("X-Device-Model"))

            transport.close()
            assertTrue(transport.client.dispatcher.executorService.isShutdown)
            assertTrue(!session.baseClient.dispatcher.executorService.isShutdown)
        } finally {
            transport.close()
            session.close()
            server.shutdown()
        }
    }
}

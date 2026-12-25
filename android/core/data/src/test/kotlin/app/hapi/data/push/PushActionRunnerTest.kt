package app.hapi.data.push

import app.hapi.data.HubSession
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.auth.InMemoryHubRegistryStorage
import app.hapi.data.fakeJwt
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

internal fun permissionSession(
    id: String = "s1",
    requestId: String = "r1",
    flavor: String = "dsh",
    active: Boolean = true,
    lifecycleState: String = "active",
) = MockResponse().setHeader("Content-Type", "application/json").setBody(
    """
    {"session":{
        "id":"$id","namespace":"default","seq":1,"createdAt":1,"updatedAt":1,
        "active":$active,"metadataVersion":1,"agentStateVersion":1,"thinking":false,"thinkingAt":0,
        "metadata":{"path":"/repo","host":"host","flavor":"$flavor","lifecycleState":"$lifecycleState"},
        "agentState":{"requests":{"$requestId":{"tool":"Bash","arguments":{"command":"git status"}}}}
    }}
    """.trimIndent()
)

/**
 * Notification-action delivery through a **real** `HubSession` (constructed
 * on demand from stored credentials, as the workers do) against two
 * MockWebServer "hubs": wire bodies, auth header, and the multi-hub
 * source binding (a miss or outage never redirects a write).
 */
class PushActionRunnerTest {

    private lateinit var serverA: MockWebServer
    private lateinit var serverB: MockWebServer
    private lateinit var hubA: String
    private lateinit var hubB: String
    private lateinit var registry: HubRegistry
    private lateinit var runner: PushActionRunner
    private lateinit var access: PushHubAccess

    private val jwt = fakeJwt(expSeconds = 4_000_000_000)

    @BeforeTest
    fun setUp() {
        serverA = MockWebServer().also { it.start() }
        serverB = MockWebServer().also { it.start() }
        hubA = "https://hub-a.example"
        hubB = "https://hub-b.example"

        val credentials = InMemoryCredentialStore().apply {
            set(
                HubCredentials(
                    hubUrl = serverA.url("/").toString().removeSuffix("/"),
                    accessToken = "token-a",
                    jwt = jwt,
                )
            )
            set(
                HubCredentials(
                    hubUrl = serverB.url("/").toString().removeSuffix("/"),
                    accessToken = "token-b",
                    jwt = jwt,
                )
            )
        }
        registry = HubRegistry(InMemoryHubRegistryStorage())
        runBlocking {
            registry.load()
            registry.addHub(hubA) // active
            registry.addHub(hubB, makeActive = false)
        }
        val serverUrls = mapOf(hubA to serverA.url("/"), hubB to serverB.url("/"))
        access = PushHubAccess(registry) { hubUrl ->
                HubSession(checkNotNull(serverUrls[hubUrl]), credentials)
            }
        runner = PushActionRunner(access, hubA)
    }

    @AfterTest
    fun tearDown() {
        serverA.shutdown()
        serverB.shutdown()
    }

    private fun ok() = MockResponse()
        .setHeader("Content-Type", "application/json")
        .setBody("""{"ok":true}""")

    private fun sessionNotFound() = MockResponse().setResponseCode(404)
        .setBody("""{"error":"Session not found"}""")

    private fun assertSessionRead(expectedCalls: Int) {
        assertEquals(expectedCalls, serverA.requestCount)
        val read = serverA.takeRequest()
        assertEquals("GET", read.method)
        assertEquals("/api/sessions/s1", read.path)
        assertEquals("Bearer $jwt", read.getHeader("Authorization"))
        assertEquals(0, serverB.requestCount)
    }

    @Test fun `source discovery is read only and refuses duplicate session ids`() = runBlocking {
        serverA.enqueue(permissionSession()); serverB.enqueue(permissionSession())
        assertEquals(null, access.resolveSessionSource("s1"))
        assertEquals("GET", serverA.takeRequest().method)
        assertEquals("GET", serverB.takeRequest().method)
    }

    @Test fun `source discovery binds the sole matching hub without changing active hub`() = runBlocking {
        serverA.enqueue(sessionNotFound()); serverB.enqueue(permissionSession())
        assertEquals(hubB, access.resolveSessionSource("s1"))
        assertEquals(hubA, registry.state.value.activeHubUrl)
        assertEquals("GET", serverA.takeRequest().method)
        assertEquals("GET", serverB.takeRequest().method)
    }

    // ------------------------------------------------------------ wire shape --

    @Test
    fun `approve posts an empty JSON object body with the JWT attached`() {
        serverA.enqueue(permissionSession())
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.Success(hubA), outcome)
        assertSessionRead(expectedCalls = 2)
        val request = serverA.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/s1/permissions/r1/approve", request.path)
        assertEquals("{}", request.body.readUtf8())
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
    }

    @Test
    fun `non Codex deny preserves the empty JSON object body`() {
        serverA.enqueue(permissionSession(flavor = "agy"))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.deny("s1", "r1") }

        assertEquals(PushActionOutcome.Success(hubA), outcome)
        assertSessionRead(expectedCalls = 2)
        val request = serverA.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/s1/permissions/r1/deny", request.path)
        assertEquals("{}", request.body.readUtf8())
    }

    @Test
    fun `Codex deny explicitly declines the request on the original hub even after switching hubs`() {
        runBlocking { registry.setActiveHub(hubB) }
        serverA.enqueue(permissionSession(flavor = "codex"))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.deny("s1", "r1") }

        assertEquals(PushActionOutcome.Success(hubA), outcome)
        assertSessionRead(expectedCalls = 2)
        val request = serverA.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/s1/permissions/r1/deny", request.path)
        assertEquals("""{"decision":"denied"}""", request.body.readUtf8())
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
        assertEquals(hubB, registry.state.value.activeHubUrl)
    }

    @Test
    fun `reply posts text and localId only`() {
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.sendMessage("s1", "looks good, ship it", "local-42") }

        assertEquals(PushActionOutcome.Success(hubA), outcome)
        val request = serverA.takeRequest()
        assertEquals("/api/sessions/s1/messages", request.path)
        assertEquals("""{"text":"looks good, ship it","localId":"local-42"}""", request.body.readUtf8())
    }

    // ------------------------------------------------------ hub resolution --

    @Test
    fun `session-miss on the bound hub never sends to another paired hub`() {
        serverA.enqueue(sessionNotFound())
        serverB.enqueue(ok())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.SessionNotFound, outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `changing the active hub never redirects a bound action`() {
        runBlocking { registry.setActiveHub(hubB) }
        serverA.enqueue(permissionSession())
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.Success(hubA), outcome)
        assertSessionRead(expectedCalls = 2)
        assertEquals("/api/sessions/s1/permissions/r1/approve", serverA.takeRequest().path)
    }

    @Test
    fun `a different session returned by the original hub cannot receive the action`() {
        serverA.enqueue(permissionSession(id = "replacement"))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.deny("s1", "r1") }

        assertEquals(PushActionOutcome.SessionNotFound, outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `unpairing the source during lookup prevents the write and fallback`() {
        serverA.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                runBlocking { registry.removeHub(hubA) }
                return permissionSession()
            }
        }

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.SessionNotFound, outcome)
        assertSessionRead(expectedCalls = 1)
        assertEquals(hubB, registry.state.value.activeHubUrl)
    }

    @Test
    fun `inactive session cannot be approved`() {
        serverA.enqueue(permissionSession(active = false))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.SessionInactive(hubA), outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `stopped session cannot be approved even if marked active`() {
        serverA.enqueue(permissionSession(lifecycleState = "stopped"))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.SessionInactive(hubA), outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `archived session cannot be denied even if marked active`() {
        serverA.enqueue(permissionSession(lifecycleState = "archived"))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.deny("s1", "r1") }

        assertEquals(PushActionOutcome.SessionInactive(hubA), outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `a newer pending request cannot replace the notification request`() {
        serverA.enqueue(permissionSession(requestId = "r2"))
        serverA.enqueue(ok())

        val outcome = runBlocking { runner.deny("s1", "r1") }

        assertEquals(PushActionOutcome.AlreadyHandled(hubA), outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `request withdrawn between lookup and write remains already handled`() {
        serverA.enqueue(permissionSession())
        serverA.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Request not found"}"""))

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.AlreadyHandled(hubA), outcome)
        assertSessionRead(expectedCalls = 2)
        assertEquals("/api/sessions/s1/permissions/r1/approve", serverA.takeRequest().path)
    }

    @Test
    fun `inactive session on the owning hub stops resolution`() {
        serverA.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"error":"Session is inactive","code":"session_inactive"}""")
        )

        val outcome = runBlocking { runner.sendMessage("s1", "hi", "l1") }

        assertEquals(PushActionOutcome.SessionInactive(hubA), outcome)
        assertEquals(0, serverB.requestCount)
    }

    @Test
    fun `session unknown everywhere is a permanent miss`() {
        serverA.enqueue(sessionNotFound())
        serverB.enqueue(sessionNotFound())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.SessionNotFound, outcome)
    }

    @Test
    fun `a transiently failing hub keeps the outcome retryable`() {
        serverA.enqueue(MockResponse().setResponseCode(503).setBody("""{"error":"Not connected"}"""))
        serverB.enqueue(sessionNotFound())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        // Hub A might own the session and answer after its CLI reconnects —
        // the worker must retry, not conclude "session not found".
        assertEquals(PushActionOutcome.Transient, outcome)
        assertSessionRead(expectedCalls = 1)
    }

    @Test
    fun `an unreachable bound hub stays retryable without trying another hub`() {
        val deadPort = serverA.port
        serverA.shutdown() // connection refused from now on
        serverB.enqueue(ok())

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.Transient, outcome)
        assertEquals(0, serverB.requestCount)
        assertTrue(deadPort > 0)
    }

    @Test
    fun `no paired hubs is a permanent miss`() {
        runBlocking {
            registry.removeHub(hubA)
            registry.removeHub(hubB)
        }

        val outcome = runBlocking { runner.approve("s1", "r1") }

        assertEquals(PushActionOutcome.SessionNotFound, outcome)
    }
}

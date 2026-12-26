package app.hapi.data.api

import app.hapi.data.HubSession
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.fakeJwt
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CleanupSessionRequest
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SpawnSessionRequest
import java.io.File
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer

/** Request/response shapes of [HapiApi] against MockWebServer. */
class HapiApiTest {

    @Test fun `queue control preserves operation and runtime while 202 remains unconfirmed`() = runBlocking {
        server.enqueue(ok("""{"queueControl":{"revision":8,"policy":"held","phase":"unknown","runtimeId":"runtime-1","turnId":"turn-1","operationId":"op-1","action":"stop"}}""").setResponseCode(202))
        val response = session.api.controlQueue("s1", app.hapi.protocol.wire.QueueControlRequest("stop", "op-1", 7, "runtime-1", "turn-1"))
        assertEquals(false, response.queueControl.settled)
        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/queue-control", request.path)
        assertEquals("POST", request.method)
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("op-1", body["operationId"]?.jsonPrimitive?.content)
        assertEquals("runtime-1", body["expectedRuntimeId"]?.jsonPrimitive?.content)
        assertEquals("7", body["expectedRevision"]?.jsonPrimitive?.content)
        assertEquals("turn-1", body["expectedTurnId"]?.jsonPrimitive?.content)
    }

    @Test fun `DSH machine catalog includes directory and session catalog uses its session`() = runBlocking {
        val body = """{"success":true,"availableModels":[{"modelId":"real-model","name":"Real model"}],"currentModelId":"real-model"}"""
        server.enqueue(ok(body)); server.enqueue(ok(body))
        assertEquals("real-model", session.api.getMachineDshModels("m1", "D:/My repo").availableModels?.single()?.modelId)
        val request = server.takeRequest()
        assertEquals("/api/machines/m1/dsh-models", request.requestUrl?.encodedPath)
        assertEquals("D:/My repo", request.requestUrl?.queryParameter("cwd"))
        assertEquals("real-model", session.api.getDshModels("s1").currentModelId)
        assertEquals("/api/sessions/s1/dsh-models", server.takeRequest().path)
    }

    private lateinit var server: MockWebServer
    private lateinit var session: HubSession
    private val jwt = fakeJwt(expSeconds = 4_000_000_000)

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        val hubUrl = server.url("/").toString().removeSuffix("/")
        val store = InMemoryCredentialStore()
        store.set(HubCredentials(hubUrl = hubUrl, accessToken = "token", jwt = jwt))
        session = HubSession(server.url("/"), store)
    }

    @AfterTest
    fun tearDown() {
        session.close()
        server.shutdown()
    }

    private fun ok(body: String) = MockResponse()
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    private fun lastRequestBody() = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject

    @Test
    fun `cleanup sends only the five shared preconditions with the selected hub credentials`() = runBlocking {
        val fixtures = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val fixture = Json.parseToJsonElement(fixtures.resolve("sessions/cleanup.json").readText()).jsonObject
        val id = fixture.getValue("sessionId").jsonPrimitive.content
        val input = fixture.getValue("request").jsonObject
        val expected = HapiJson.decodeFromJsonElement(CleanupSessionRequest.serializer(), input)
        server.enqueue(ok(fixture.getValue("response").toString()))

        session.api.cleanupSession(id, expected)

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/$id/cleanup", request.path)
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
        assertTrue(request.bodySize in 1L..2048L)
        assertEquals(input, Json.parseToJsonElement(request.body.readUtf8()))
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `cleanup never retries redirects exchanges credentials or falls back to DELETE`() = runBlocking {
        val codes = listOf(404, 409, 405, 501, 401, 302, 503, 408, 201, 204)
        for (status in codes) {
            val body = when (status) {
                409 -> """{"error":"session_changed"}"""
                204 -> ""
                else -> """{"ok":true}"""
            }
            server.enqueue(ok(body).setResponseCode(status)
                .setHeader("Location", server.url("/api/sessions/s1"))
                .setHeader("Retry-After", "0"))
        }
        server.enqueue(ok("""{"ok":true}"""))
        codes.forEachIndexed { index, status ->
            val error = assertFailsWith<ApiError> {
                session.api.cleanupSession("s1", CleanupSessionRequest(0, 0, 0, 0, 0))
            }
            assertEquals(status, error.status)
            if (status == 409) assertEquals("session_changed", error.code)
            assertEquals(index + 1, server.requestCount, "Unexpected follow-up after HTTP $status")
            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/sessions/s1/cleanup", request.path)
            assertEquals(5, Json.parseToJsonElement(request.body.readUtf8()).jsonObject.size)
        }
    }

    @Test
    fun `cleanup binds the original credentials and rejects a reply after a pairing change`() = runBlocking {
        val hub = server.url("/").toString().removeSuffix("/")
        val credentials = InMemoryCredentialStore()
        credentials.set(HubCredentials(hubUrl = hub, accessToken = "old", jwt = jwt))
        HubSession(server.url("/"), credentials).use { paired ->
            val pending = async(start = CoroutineStart.UNDISPATCHED) {
                assertFailsWith<IllegalStateException> {
                    paired.api.cleanupSession("s1", CleanupSessionRequest(1, 2, 3, 4, 5))
                }
            }
            credentials.set(HubCredentials(hubUrl = hub, accessToken = "new", jwt = fakeJwt(ns = "other")))
            paired.authenticator.clearCachedJwt()
            server.enqueue(ok("""{"ok":true}"""))
            pending.await()
            assertEquals("Bearer $jwt", server.takeRequest().getHeader("Authorization"))
            assertEquals(1, server.requestCount)
        }
    }

    @Test
    fun `cleanup requires the literal positive acknowledgement and a nonempty session id`() = runBlocking {
        val input = CleanupSessionRequest(1, 2, 3, 4, 5)
        for (id in listOf("", "  ", ".", "..")) {
            assertFailsWith<IllegalArgumentException> { session.api.cleanupSession(id, input) }
        }
        assertEquals(0, server.requestCount)
        val invalid = listOf("", "{}", "null", "true", "<html>", """{"ok":false}""", """{"ok":"true"}""",
            """{"ok":1}""", """{"ok":true,"error":"session_changed"}""")
        for (body in invalid) {
            server.enqueue(ok(body))
            assertFailsWith<Exception> { session.api.cleanupSession("s1", input) }
        }
        assertEquals(invalid.size, server.requestCount)
    }

    @Test
    fun `production clients reject cleartext hub urls`() {
        assertFailsWith<IllegalArgumentException> {
            HapiApi("http://hub.example", OkHttpClient())
        }
        assertFailsWith<IllegalArgumentException> {
            HubSession("http://hub.example", InMemoryCredentialStore())
        }
    }

    // ------------------------------------------------------------ ApiError --

    @Test
    fun `409 session_inactive maps to ApiError with code`() {
        server.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"error":"Session is inactive","code":"session_inactive"}""")
        )

        val error = assertFailsWith<ApiError> { runBlocking { session.api.abortSession("s1") } }
        assertEquals(409, error.status)
        assertEquals("session_inactive", error.code)
        assertEquals("""{"error":"Session is inactive","code":"session_inactive"}""", error.body)
    }

    @Test
    fun `503 rpc_target_missing maps to ApiError with code`() {
        server.enqueue(
            MockResponse().setResponseCode(503)
                .setBody("""{"error":"RPC handler unregistered","code":"rpc_target_missing"}""")
        )

        val error = assertFailsWith<ApiError> { runBlocking { session.api.getSlashCommands("s1") } }
        assertEquals(503, error.status)
        assertEquals("rpc_target_missing", error.code)
    }

    @Test
    fun `code falls back to the error string when absent`() {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Session not found"}"""))

        val error = assertFailsWith<ApiError> { runBlocking { session.api.getSession("gone") } }
        assertEquals(404, error.status)
        assertEquals("Session not found", error.code)
    }

    @Test
    fun `non-json error bodies keep a null code`() {
        server.enqueue(MockResponse().setResponseCode(500).setBody("boom"))

        val error = assertFailsWith<ApiError> { runBlocking { session.api.getMachines() } }
        assertEquals(500, error.status)
        assertNull(error.code)
        assertEquals("boom", error.body)
    }

    // ------------------------------------------------------ request shapes --

    @Test fun `Codex implementation uses a dedicated endpoint and exact plan id`() = runBlocking {
        server.enqueue(ok("""{"ok":true}"""))
        session.api.implementCodexPlan("session/1", "plan:thread:turn:item")
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/session%2F1/codex/plan/implement", request.path)
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
        assertEquals("""{"planId":"plan:thread:turn:item"}""", request.body.readUtf8())
    }

    @Test fun `uncertain plan implementation reports its error without automatic resubmission`() = runBlocking {
        for ((status, code) in listOf(409 to "stale_plan", 409 to "unavailable", 502 to "failed", 503 to "indeterminate")) {
            server.enqueue(MockResponse().setResponseCode(status).setBody("""{"ok":false,"code":"$code","error":"Not confirmed"}"""))
            val error = assertFailsWith<ApiError> { session.api.implementCodexPlan("session", "proposal") }
            assertEquals(status, error.status)
            assertEquals(code, error.code)
        }
        assertEquals(4, server.requestCount)
    }

    @Test
    fun `messages page sends compound cursor and epoch as query params`() {
        server.enqueue(
            ok("""{"messages":[],"page":{"direction":"before","limit":200,"epoch":3,"reset":false,"hasMore":false}}""")
        )

        val response = runBlocking {
            session.api.getMessages("s1", limit = 200, beforeSeq = 120, beforeAt = 1_755_000_000_000, epoch = 3)
        }

        val request = server.takeRequest()
        val url = requireNotNull(request.requestUrl)
        assertEquals("/api/sessions/s1/messages", url.encodedPath)
        assertEquals("1755000000000", url.queryParameter("beforeAt"))
        assertEquals("120", url.queryParameter("beforeSeq"))
        assertEquals("3", url.queryParameter("epoch"))
        assertEquals("200", url.queryParameter("limit"))
        assertNull(url.queryParameter("afterSeq"))
        assertNull(url.queryParameter("untilSeq"))
        assertEquals(3L, response.page.epoch)
        assertEquals(false, response.page.reset)
    }

    @Test
    fun `path params are percent-encoded`() {
        server.enqueue(
            ok("""{"session":{"id":"a/b","namespace":"default","seq":1,"createdAt":1,"updatedAt":1,"active":true,"metadataVersion":0,"agentStateVersion":0,"thinking":false,"thinkingAt":0}}""")
        )

        runBlocking { session.api.getSession("a/b") }
        assertEquals("/api/sessions/a%2Fb", server.takeRequest().path)
    }

    @Test
    fun `send message body carries deliveryMode steer and omits absent fields`() {
        server.enqueue(ok("""{"ok":true}"""))

        runBlocking {
            session.api.sendMessage(
                "s1",
                SendMessageRequest(text = "fix it", localId = "local-1", deliveryMode = "steer"),
            )
        }

        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/messages", request.path)
        assertEquals("POST", request.method)
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(
            buildJsonObject {
                put("text", "fix it")
                put("localId", "local-1")
                put("deliveryMode", "steer")
            },
            body,
            "null fields (attachments/scheduledAt) must be omitted, not sent as null",
        )
    }

    @Test
    fun `send message body carries scheduledAt as epoch millis`() {
        server.enqueue(ok("""{"ok":true}"""))

        runBlocking {
            session.api.sendMessage(
                "s1",
                SendMessageRequest(
                    text = "later",
                    localId = "local-2",
                    deliveryMode = "queue",
                    scheduledAt = 1_761_400_200_000L,
                ),
            )
        }

        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/messages", request.path)
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(
            buildJsonObject {
                put("text", "later")
                put("localId", "local-2")
                put("deliveryMode", "queue")
                put("scheduledAt", 1_761_400_200_000L)
            },
            body,
            "a scheduled send rides the wire as an epoch-millis number",
        )
    }

    @Test
    fun `upload posts json base64 (not multipart) and yields the hub path`() {
        server.enqueue(ok("""{"success":true,"path":"/tmp/uploads/shot.jpg"}"""))

        val response = runBlocking {
            session.api.uploadFile("s1", "shot.jpg", "QUJDRA==", "image/jpeg")
        }

        assertTrue(response.success)
        assertEquals("/tmp/uploads/shot.jpg", response.path)
        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/upload", request.path)
        assertEquals("POST", request.method)
        assertTrue(request.getHeader("Content-Type")!!.startsWith("application/json"))
        assertEquals(
            buildJsonObject {
                put("filename", "shot.jpg")
                put("content", "QUJDRA==")
                put("mimeType", "image/jpeg")
            },
            Json.parseToJsonElement(request.body.readUtf8()).jsonObject,
        )
    }

    @Test
    fun `delete upload posts the path`() {
        server.enqueue(ok("""{"success":true}"""))

        val response = runBlocking { session.api.deleteUpload("s1", "/tmp/uploads/shot.jpg") }

        assertTrue(response.success)
        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/upload/delete", request.path)
        assertEquals(
            buildJsonObject { put("path", "/tmp/uploads/shot.jpg") },
            Json.parseToJsonElement(request.body.readUtf8()).jsonObject,
        )
    }

    @Test
    fun `approve body supports nested answers`() {
        server.enqueue(ok("""{"ok":true}"""))

        val answers = buildJsonObject {
            put("q1", buildJsonObject { putJsonArray("answers") { add("yes") } })
        }
        runBlocking {
            session.api.approvePermission(
                "s1",
                "req-9",
                ApprovePermissionRequest(decision = "approved", answers = answers),
            )
        }

        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/permissions/req-9/approve", request.path)
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("approved", body.getValue("decision").jsonPrimitive.content)
        val nested = body.getValue("answers").jsonObject.getValue("q1").jsonObject
        assertEquals("yes", nested.getValue("answers").jsonArray.single().jsonPrimitive.content)
        assertNull(body["mode"])
        assertNull(body["allowTools"])
    }

    @Test
    fun `deny without a decision sends an empty object`() {
        server.enqueue(ok("""{"ok":true}"""))

        runBlocking { session.api.denyPermission("s1", "req-9") }

        val request = server.takeRequest()
        assertEquals("/api/sessions/s1/permissions/req-9/deny", request.path)
        assertEquals("{}", request.body.readUtf8())
    }

    @Test
    fun `clearing the model sends an explicit json null`() {
        server.enqueue(ok("""{"ok":true}"""))

        runBlocking { session.api.setModel("s1", model = null) }

        assertEquals(JsonNull, lastRequestBody().getValue("model"))
    }

    @Test
    fun `provider model variant sends the object form`() {
        server.enqueue(ok("""{"ok":true}"""))

        runBlocking { session.api.setModel("s1", provider = "anthropic", modelId = "claude-4") }

        val model = lastRequestBody().getValue("model").jsonObject
        assertEquals("anthropic", model.getValue("provider").jsonPrimitive.content)
        assertEquals("claude-4", model.getValue("modelId").jsonPrimitive.content)
    }

    @Test
    fun `spawn posts to the machine and decodes type-discriminated errors`() {
        server.enqueue(ok("""{"type":"error","message":"No such directory"}"""))

        val response = runBlocking {
            session.api.spawnSession("m1", SpawnSessionRequest(directory = "/work", agent = "claude", yolo = false))
        }

        val request = server.takeRequest()
        assertEquals("/api/machines/m1/spawn", request.path)
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("/work", body.getValue("directory").jsonPrimitive.content)
        assertEquals("claude", body.getValue("agent").jsonPrimitive.content)
        assertEquals("error", response.type)
        assertEquals("No such directory", response.message)
    }

    @Test
    fun `machine codex models decode and rpc_target_missing surfaces as coded ApiError`() {
        server.enqueue(
            ok(
                """{"success":true,"models":[{"id":"gpt-5.2-codex","displayName":"GPT-5.2 Codex","isDefault":true,"supportedReasoningEfforts":["low","high"],"serviceTiers":["standard","fast"]}]}"""
            )
        )

        val response = runBlocking { session.api.getMachineCodexModels("m1") }
        assertEquals("/api/machines/m1/codex-models", server.takeRequest().path)
        assertTrue(response.success)
        val model = response.models!!.single()
        assertEquals("gpt-5.2-codex", model.id)
        assertTrue(model.isDefault)
        assertContentEquals(listOf("standard", "fast"), model.serviceTiers)

        // Runner without the machine RPC: 503 + code (the create form hides the picker).
        server.enqueue(
            MockResponse()
                .setResponseCode(503)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"success":false,"error":"no rpc","code":"rpc_target_missing"}""")
        )
        val error = assertFailsWith<ApiError> {
            runBlocking { session.api.getMachineCodexModels("m1") }
        }
        assertEquals(503, error.status)
        assertEquals("rpc_target_missing", error.code)
    }


    @Test
    fun `Git rename fixture sends both paths and preserves the raw diff`() = runBlocking {
        val fixtures = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val fixture = Json.parseToJsonElement(fixtures.resolve("git/rename.json").readText()).jsonObject
        val input = fixture.getValue("request").jsonObject
        val path = input.getValue("path").jsonPrimitive.content
        val originalPath = input.getValue("originalPath").jsonPrimitive.content
        val staged = input.getValue("staged").jsonPrimitive.content.toBooleanStrict()
        val expected = fixture.getValue("response").jsonObject
        server.enqueue(ok(expected.toString()))

        val diff = session.api.getGitDiffFile("s1", path, staged, originalPath)

        val request = server.takeRequest()
        val url = requireNotNull(request.requestUrl)
        assertEquals("GET", request.method)
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
        assertEquals("/api/sessions/s1/git-diff-file", url.encodedPath)
        assertEquals(path, url.queryParameter("path"))
        assertEquals(originalPath, url.queryParameter("originalPath"))
        assertEquals(staged.toString(), url.queryParameter("staged"))
        assertTrue(diff.success)
        assertEquals(expected.getValue("stdout").jsonPrimitive.content, diff.stdout)
        assertEquals(expected.getValue("stderr").jsonPrimitive.content, diff.stderr)
        assertEquals(expected.getValue("exitCode").jsonPrimitive.content.toInt(), diff.exitCode)
    }

    @Test
    fun `Git diff treats reserved characters in both names as literal path data`() = runBlocking {
        val path = "src/新 +%2F&staged=true#1.ts"
        val originalPath = "src/旧 +%2F&path=x#2.ts"
        server.enqueue(ok("""{"success":true,"stdout":""}"""))

        session.api.getGitDiffFile("s1", path, originalPath = originalPath)

        val url = requireNotNull(server.takeRequest().requestUrl)
        assertEquals(path, url.queryParameter("path"))
        assertEquals(originalPath, url.queryParameter("originalPath"))
        assertNull(url.queryParameter("staged"))
    }

    @Test
    fun `ordinary Git diff omits absent and empty source names and preserves false staged`() = runBlocking {
        repeat(2) { server.enqueue(ok("""{"success":true,"stdout":""}""")) }

        session.api.getGitDiffFile("s1", "plain.txt")
        assertEquals("/api/sessions/s1/git-diff-file?path=plain.txt", server.takeRequest().path)

        session.api.getGitDiffFile("s1", "plain.txt", staged = false, originalPath = "")
        assertEquals("/api/sessions/s1/git-diff-file?path=plain.txt&staged=false", server.takeRequest().path)
    }

    // --------------------------------------------------- health & binaries --

    @Test
    fun `activity uses the authenticated Hub client and preserves the requested time window`() = runBlocking {
        val fixtures = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val fixture = Json.parseToJsonElement(fixtures.resolve("activity/turns-and-waits.json").readText()).jsonObject
        server.enqueue(ok(fixture.getValue("response").toString()))
        val since = 1_790_000_000_000L
        val until = since + 7 * 86_400_000L
        val activity = session.api.getAgentActivity(since, until)

        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/activity?since=$since&until=$until", request.path)
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
        assertEquals(since, activity.since)
        assertEquals(until, activity.until)
        assertEquals(until + 1_000, activity.generatedAt)
        val review = activity.sessions.first()
        assertEquals("工作电脑", review.machineName)
        assertEquals(since - 2_000, review.turns.first().start)
        assertNull(review.turns.last().end)
        assertNull(review.waits.last().end)
        assertNull(activity.sessions.last().path)
    }

    @Test
    fun `activity delegates the default day to the Hub and propagates rejected ranges`() = runBlocking {
        server.enqueue(ok("""{"since":0,"until":86400000,"generatedAt":86400000,"sessions":[]}"""))
        assertTrue(session.api.getAgentActivity().sessions.isEmpty())
        assertEquals("/api/activity", server.takeRequest().path)

        server.enqueue(ok("""{"error":"The window can be at most 31 days"}""").setResponseCode(400))
        val error = assertFailsWith<ApiError> {
            session.api.getAgentActivity(since = 0, until = 32 * 86_400_000L)
        }
        assertEquals(400, error.status)
        assertEquals("/api/activity?since=0&until=2764800000", server.takeRequest().path)
    }

    @Test
    fun `usage summary sends range and timeZone and decodes with auth`() {
        server.enqueue(
            ok(
                """
                {"range":{"from":null,"to":1755600000000},
                 "totals":{"inputTokens":10,"outputTokens":2,"cacheReadTokens":4,"cacheCreationTokens":1,
                           "totalTokens":12,"uncachedTokens":6,"requests":3,"sessions":2},
                 "daily":[],"byAgent":[],"byModel":[],"updatedAt":1755600000000}
                """.trimIndent()
            )
        )

        val summary = runBlocking { session.api.getUsageSummary(range = "all", timeZone = "Asia/Shanghai") }

        val request = server.takeRequest()
        val url = requireNotNull(request.requestUrl)
        assertEquals("/api/usage/summary", url.encodedPath)
        assertEquals("all", url.queryParameter("range"))
        assertEquals("Asia/Shanghai", url.queryParameter("timeZone"))
        assertEquals("Bearer $jwt", request.getHeader("Authorization"))
        assertNull(summary.range.from)
        assertEquals(12L, summary.totals.totalTokens)
    }

    @Test
    fun `sqlite storage usage decodes and a 403 surfaces as coded ApiError`() {
        server.enqueue(
            ok("""{"path":"/x/hapi.db","databaseBytes":100,"walBytes":20,"shmBytes":4,"totalBytes":124}""")
        )
        val storage = runBlocking { session.api.getSqliteStorageUsage() }
        assertEquals("/api/storage/sqlite", server.takeRequest().path)
        assertEquals(124L, storage.totalBytes)

        server.enqueue(
            MockResponse().setResponseCode(403)
                .setBody("""{"error":"Storage usage is only available to the hub owner"}""")
        )
        val error = assertFailsWith<ApiError> { runBlocking { session.api.getSqliteStorageUsage() } }
        assertEquals(403, error.status)
    }

    @Test
    fun `health is fetched without an authorization header`() {
        server.enqueue(ok("""{"status":"ok","protocolVersion":1,"capabilities":{"titleSuggestion":true,"brandNew":true}}"""))

        val health = runBlocking { session.api.health() }

        val request = server.takeRequest()
        assertEquals("/health", request.path)
        assertNull(request.getHeader("Authorization"))
        assertEquals(1, health.protocolVersion)
        assertEquals(true, health.capabilities?.titleSuggestion)
    }

    @Test
    fun `generated images return raw bytes and mime type`() {
        val bytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A)
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "image/png")
                .setHeader("ETag", "\"img-1\"")
                .setBody(Buffer().write(bytes))
        )

        val image = runBlocking { session.api.getGeneratedImage("s1", "img-1") }

        assertEquals("/api/sessions/s1/generated-images/img-1", server.takeRequest().path)
        assertContentEquals(bytes, image.bytes)
        assertEquals("image/png", image.mimeType)
    }
}

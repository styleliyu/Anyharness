package app.hapi.data.store

import app.hapi.data.api.ApiError
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.CleanupSessionRequest
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.SessionReadState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SyncEvent
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

class SessionStoreTest {

    private val globalScope = SseSubscriptionKey.Global

    private fun runStoreTest(
        snapshotDir: File? = null,
        block: suspend kotlinx.coroutines.test.TestScope.(SessionStore, MockWebServer) -> Unit,
    ) = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val store = SessionStore(apiFor(server), backgroundScope, snapshotDir)
            block(store, server)
        } finally {
            server.shutdown()
        }
    }

    // ------------------------------------------------------------ refresh --

    @Test
    fun `refresh replaces the list with the sorted server response`() = runStoreTest { store, server ->
        server.enqueueJson(
            sessionsResponseJson(
                summary("old-inactive", updatedAt = 1_000),
                summary("pinned", updatedAt = 500, pinned = true),
                summary("active", active = true, updatedAt = 100),
            )
        )
        store.refresh()
        assertEquals(listOf("pinned", "active", "old-inactive"), store.sessions.value.map { it.id })
    }

    @Test
    fun `stale refresh cannot undo newer user input`() = runStoreTest { store, server ->
        val snapshot = sessionsResponseJson(summary("a", lastUserMessageAt = 100), summary("b", lastUserMessageAt = 200))
        server.enqueueJson(snapshot)
        store.refresh()
        store.applySessionEvent(globalScope, sessionUpdatedEvent("a", """{"lastUserMessageAt":300}"""))
        server.enqueueJson(snapshot)
        store.refresh()
        assertEquals(listOf("a", "b"), store.sessions.value.map { it.id })
        assertEquals(300L, store.sessions.value.first().lastUserMessageAt)
    }

    @Test
    fun `in-flight list refresh keeps only newer SSE config fields and forgets them on the next GET`() =
        runStoreTest { store, server ->
            val initial = summary("a").copy(model = "old", effort = "high")
            val other = summary("b").copy(model = "other")
            server.enqueueJson(sessionsResponseJson(initial, other))
            store.refresh()

            val refresh = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
            store.applySessionEvent(globalScope, sessionUpdatedEvent("a", """{"model":"first","effort":null}"""))
            store.applySessionEvent(globalScope, sessionUpdatedEvent("a", """{"model":"last","serviceTier":null}"""))
            val stale = initial.copy(modelReasoningEffort = "medium", serviceTier = "fast")
            val second = other.copy(serviceTier = "standard")
            server.enqueueJson(sessionsResponseJson(stale, second))
            refresh.await()

            val byId = store.sessions.value.associateBy { it.id }
            assertEquals(stale.copy(model = "last", effort = null, serviceTier = null), byId["a"])
            assertEquals(second, byId["b"])
            assertNull(store.currentDetail("a"))

            server.enqueueJson(sessionsResponseJson(stale))
            store.refresh()
            assertEquals(stale, store.sessions.value.single())
        }

    @Test
    fun `full session during refresh replaces all four config values before a later partial patch`() =
        runStoreTest { store, server ->
            val refresh = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
            val full = session("s1").copy(model = "new", modelReasoningEffort = "high", serviceTier = "fast")
            store.applySessionEvent(globalScope, sessionAddedEvent("s1", fullSessionJson(full)))
            store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", """{"modelReasoningEffort":null}"""))
            val old = summary("s1").copy(model = "old", effort = "low", modelReasoningEffort = "medium")
            server.enqueueJson(sessionsResponseJson(old))
            refresh.await()

            assertEquals(
                old.copy(model = "new", modelReasoningEffort = null, effort = null, serviceTier = "fast"),
                store.sessions.value.single(),
            )
            assertEquals(full.copy(modelReasoningEffort = null), store.currentDetail("s1"))
        }

    @Test
    fun `refresh failure throws and keeps previous state`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1")))
        store.refresh()
        server.enqueueJson("""{"error":"boom"}""", code = 500)
        assertFailsWith<Exception> { store.refresh() }
        assertEquals(listOf("s1"), store.sessions.value.map { it.id })
    }

    @Test
    fun `confirmation ignores disk and never writes rows or read state back`() {
        val dir = Files.createTempDirectory("confirmed-sessions").toFile()
        try {
            runStoreTest(dir) { store, server ->
                val cached = summary("session").copy(readState = SessionReadState(8, true, 3))
                server.enqueueJson(sessionsResponseJson(cached))
                store.refresh()
                store.flushPersistence()
                val cold = SessionStore(apiFor(server), backgroundScope, dir)
                assertEquals(cached, cold.sessions.value.single())

                val current = cached.copy(thinking = true, readState = SessionReadState(9, false, 4))
                server.enqueueJson(sessionsResponseJson(current))
                assertEquals(listOf(current), cold.confirmedSessions())
                assertEquals(listOf(cached), cold.sessions.value)
                cold.flushPersistence()
                val reloaded = SessionStore(apiFor(server), backgroundScope, dir)
                assertEquals(listOf(cached), reloaded.sessions.value)
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `concurrent confirmations share a single query`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("shared")))
        server.enqueueJson("{}", code = 500)
        val first = async(start = CoroutineStart.UNDISPATCHED) { store.confirmedSessions() }
        val second = async(start = CoroutineStart.UNDISPATCHED) { store.confirmedSessions() }
        val rows = first.await()
        assertEquals(listOf(summary("shared")), rows)
        assertEquals(rows, second.await())
        assertEquals(1, server.requestCount)
        assertTrue(store.sessions.value.isEmpty())
    }

    @Test
    fun `confirmation reuses a later refresh before optimistic merges and sorting`() = runStoreTest { store, server ->
        val cached = summary("s1", lastUserMessageAt = 300).copy(readState = SessionReadState(9, true, 3))
        server.enqueueJson(sessionsResponseJson(cached))
        store.refresh()
        val raw = summary("s1", lastUserMessageAt = 100).copy(readState = SessionReadState(5, false, 1))
        val pinned = summary("s2", pinned = true)
        server.enqueueJson(sessionsResponseJson(raw, pinned))
        server.enqueueJson("{}", code = 500)
        val confirmation = async(start = CoroutineStart.UNDISPATCHED) { store.confirmedSessions() }
        store.refresh()
        assertEquals(listOf(raw, pinned), confirmation.await())
        assertEquals(listOf(pinned, cached), store.sessions.value)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `confirmation skips an in-flight refresh that started before the signal`() = runStoreTest { store, server ->
        val older = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
        val confirmation = async(start = CoroutineStart.UNDISPATCHED) { store.confirmedSessions() }
        server.enqueueJson(sessionsResponseJson(summary("before")))
        server.enqueueJson(sessionsResponseJson(summary("after")))
        older.await()
        assertEquals(listOf(summary("after")), confirmation.await())
        assertEquals(listOf(summary("before")), store.sessions.value)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `failed refresh cannot satisfy confirmation and failed confirmation has no cached fallback`() =
        runStoreTest { store, server ->
            server.enqueueJson("{}", code = 500)
            server.enqueueJson(sessionsResponseJson(summary("observed")))
            server.enqueueJson("{}", code = 500)
            val confirmation = async(start = CoroutineStart.UNDISPATCHED) { store.confirmedSessions() }
            assertFailsWith<Exception> { store.refresh() }
            assertEquals(listOf(summary("observed")), confirmation.await())
            assertFailsWith<Exception> { store.confirmedSessions() }
            assertEquals(3, server.requestCount)
            assertTrue(store.sessions.value.isEmpty())
        }

    // ----------------------------------------------------- event: full session --

    @Test
    fun `full-session event replaces the detail and upserts the summary`() = runStoreTest { store, server ->
        server.enqueueJson(
            sessionsResponseJson(
                summary("s1", updatedAt = 100, futureScheduledMessageCount = 2, nextScheduledAt = 999)
            )
        )
        store.refresh()

        val full = session("s1", updatedAt = 5_000, agentStateVersion = 9)
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(full)))

        assertEquals(full, store.currentDetail("s1"))
        val row = store.sessions.value.single()
        assertEquals(5_000, row.updatedAt)
        assertEquals(9, row.agentStateVersion)
        // Hub-computed fields the projection cannot derive are preserved.
        assertEquals(2, row.futureScheduledMessageCount)
        assertEquals(999L, row.nextScheduledAt)
    }

    @Test
    fun `full-session event with mismatched id falls back to list refetch`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 100)))
        store.refresh()
        // The refetch triggered by the mismatching payload:
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 100), summary("s2", updatedAt = 50)))

        store.applySessionEvent(
            globalScope,
            sessionUpdatedEvent("s2", fullSessionJson(session("other-id"))),
        )
        assertNull(store.currentDetail("s2"))
        // runTest's real-time timeout guards the await (virtual withTimeout
        // would race the real network round-trip).
        store.sessions.first { list -> list.any { it.id == "s2" } }
    }

    // ----------------------------------------------------------- event: patch --

    @Test
    fun `shared runtime config updates reach cached rows without a detail or refetch`() = runStoreTest { store, server ->
        val root = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val fixture = HapiJson.parseToJsonElement(root.resolve("sessions/service-tier.json").readText()).jsonObject
        val original = HapiJson.decodeFromJsonElement(SessionSummary.serializer(), fixture.getValue("summary"))
        val other = summary("other").copy(serviceTier = "other-tier")
        server.enqueueJson(sessionsResponseJson(original, other))
        store.refresh()
        val cachedOther = store.sessions.value.single { it.id == other.id }
        assertEquals(original, store.sessions.value.single { it.id == original.id })

        for (item in fixture.getValue("updates").jsonArray) {
            val event = sessionUpdatedEvent(original.id, item.jsonObject.getValue("patch").toString())
            val expected = HapiJson.decodeFromJsonElement(
                SessionSummary.serializer(), item.jsonObject.getValue("expectedSummary"),
            )
            store.applySessionEvent(globalScope, event)
            val current = store.sessions.value
            assertEquals(expected, current.single { it.id == original.id })
            assertSame(cachedOther, current.single { it.id == other.id })
            store.applySessionEvent(globalScope, event)
            assertSame(current, store.sessions.value)
        }
        assertNull(store.currentDetail(original.id))
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `config from another session pipe or conflicting namespace is ignored`() = runStoreTest { store, _ ->
        val original = session("s1").copy(serviceTier = "fast")
        store.applySessionEvent(globalScope, sessionAddedEvent("s1", fullSessionJson(original)))
        val before = store.sessions.value
        val update = SyncEvent.SessionUpdated(
            sessionId = "s1", data = HapiJson.parseToJsonElement("""{"serviceTier":null}"""),
        )
        store.applySessionEvent(SseSubscriptionKey.Session("s2"), update)
        store.applySessionEvent(globalScope, update.copy(namespace = "elsewhere"))
        val other = original.copy(namespace = "elsewhere", serviceTier = "unrelated")
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(other)))
        assertSame(before, store.sessions.value)
        assertEquals(original, store.currentDetail("s1"))

        store.applySessionEvent(SseSubscriptionKey.Session("s1"), update.copy(namespace = original.namespace))
        assertNull(store.sessions.value.single().serviceTier)
        assertEquals(original.copy(serviceTier = null), store.currentDetail("s1"))
    }

    @Test
    fun `stale versioned patch leaves detail and summary untouched`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 100, agentStateVersion = 5)))
        store.refresh()
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(session("s1", agentStateVersion = 5))))

        val before = store.sessions.value
        store.applySessionEvent(
            globalScope,
            sessionUpdatedEvent(
                "s1",
                """{"agentState":{"version":4,"value":{"requests":{"r1":{"tool":"Bash"}}}}}""",
            ),
        )
        assertEquals(5, store.currentDetail("s1")?.agentStateVersion)
        assertNull(store.currentDetail("s1")?.agentState)
        assertEquals(0, store.sessions.value.single().pendingRequestsCount)
        assertSame(before, store.sessions.value, "stale patch must keep the list identity")
    }

    @Test
    fun `equal-version patch applies to the summary but not the detail`() = runStoreTest { store, server ->
        // The replicated web divergence: summary path >= vs detail path >.
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 100, agentStateVersion = 5)))
        store.refresh()
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(session("s1", agentStateVersion = 5))))

        store.applySessionEvent(
            globalScope,
            sessionUpdatedEvent(
                "s1",
                """{"agentState":{"version":5,"value":{"requests":{"r1":{"tool":"Bash"}}}}}""",
            ),
        )
        assertNull(store.currentDetail("s1")?.agentState, "detail gates strictly greater")
        val row = store.sessions.value.single()
        assertEquals(1, row.pendingRequestsCount)
        assertEquals(listOf("permission"), row.pendingRequestKinds)
    }

    @Test
    fun `newer versioned patch applies without reordering`() = runStoreTest { store, server ->
        server.enqueueJson(
            sessionsResponseJson(
                summary("s1", active = true, updatedAt = 100, lastUserMessageAt = 100, agentStateVersion = 5),
                summary("s2", active = true, updatedAt = 200, lastUserMessageAt = 200),
            )
        )
        store.refresh()
        assertEquals(listOf("s2", "s1"), store.sessions.value.map { it.id })
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(session("s1", agentStateVersion = 5))))

        store.applySessionEvent(
            globalScope,
            sessionUpdatedEvent(
                "s1",
                """{"updatedAt":300,"agentState":{"version":6,"value":{"requests":{"r1":{"tool":"Bash"}}}}}""",
            ),
        )
        val detail = store.currentDetail("s1")
        assertEquals(6, detail?.agentStateVersion)
        assertEquals("Bash", detail?.agentState?.requests?.get("r1")?.tool)
        // Permissions update badges, not the user-input ordering clock.
        assertEquals(listOf("s2", "s1"), store.sessions.value.map { it.id })
        assertEquals(1, store.sessions.value.last().pendingRequestsCount)
    }

    @Test
    fun `keep-alive activeAt-only patch keeps the list identity`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", active = true, updatedAt = 100, activeAt = 1_000)))
        store.refresh()
        val before = store.sessions.value
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", """{"active":true,"activeAt":11000}"""))
        assertSame(before, store.sessions.value)
    }

    @Test
    fun `patch for an unlisted session falls back to a list refetch`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("brand-new", updatedAt = 10)))
        store.applySessionEvent(globalScope, sessionUpdatedEvent("brand-new", """{"updatedAt":10}"""))
        store.sessions.first { list -> list.any { it.id == "brand-new" } }
    }

    @Test
    fun `unparseable data refetches list and cached detail`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 100)))
        store.refresh()
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(session("s1", updatedAt = 100))))

        // Detail + list refetch run concurrently — route by path, not FIFO.
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = when {
                    request.path!!.startsWith("/api/sessions/s1") ->
                        """{"session":${fullSessionJson(session("s1", updatedAt = 900))}}"""
                    request.path!!.startsWith("/api/sessions") ->
                        sessionsResponseJson(summary("s1", updatedAt = 900))
                    else -> return MockResponse().setResponseCode(404)
                }
                return MockResponse().setResponseCode(200)
                    .setHeader("Content-Type", "application/json")
                    .setBody(body)
            }
        }

        // `data` present but neither a Session nor a strict patch.
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", """{"unknownKey":1}"""))
        store.sessions.first { list -> list.any { it.updatedAt == 900L } }
        store.sessionDetail("s1").first { it?.updatedAt == 900L }
    }

    // ------------------------------------------------------ event: removal --

    @Test
    fun `session-removed drops the row and the detail`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1"), summary("s2")))
        store.refresh()
        store.applySessionEvent(globalScope, sessionUpdatedEvent("s1", fullSessionJson(session("s1"))))

        store.applySessionEvent(globalScope, sessionRemovedEvent("s1"))
        assertEquals(listOf("s2"), store.sessions.value.map { it.id })
        assertNull(store.currentDetail("s1"))
    }

    @Test
    fun `session-added with a full session inserts a new row`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 500)))
        store.refresh()
        store.applySessionEvent(globalScope, sessionAddedEvent("s2", fullSessionJson(session("s2", updatedAt = 900))))
        assertEquals(listOf("s2", "s1"), store.sessions.value.map { it.id })
    }

    // --------------------------------------------------------- pin/archive --

    @Test
    fun `setPinMode flips flags optimistically and re-sorts`() = runStoreTest { store, server ->
        server.enqueueJson(
            sessionsResponseJson(
                summary("s1", updatedAt = 900),
                summary("s2", updatedAt = 100),
            )
        )
        store.refresh()
        server.enqueueJson("""{"ok":true}""") // PUT pin
        store.setPinMode("s2", "project")
        assertEquals(listOf("s2", "s1"), store.sessions.value.map { it.id })
        assertEquals(true, store.sessions.value.first().pinned)
        assertEquals(false, store.sessions.value.first().globalPinned)

        server.enqueueJson("""{"ok":true}""")
        store.setPinMode("s2", "global")
        assertEquals(false, store.sessions.value.first().pinned)
        assertEquals(true, store.sessions.value.first().globalPinned)

        server.enqueueJson("""{"ok":true}""")
        store.setPinMode("s2", "none")
        assertEquals(listOf("s1", "s2"), store.sessions.value.map { it.id })
    }

    @Test
    fun `setPinMode failure rolls forward to server truth`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 900), summary("s2", updatedAt = 100)))
        store.refresh()
        server.enqueueJson("""{"error":"boom"}""", code = 500) // PUT pin fails
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 900), summary("s2", updatedAt = 100)))

        assertFailsWith<Exception> { store.setPinMode("s2", "project") }
        store.sessions.first { list -> list.map { it.id } == listOf("s1", "s2") && list.none { it.pinned == true } }
    }

    @Test
    fun `archive removes optimistically and restores on failure`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(summary("s1", updatedAt = 900), summary("s2", updatedAt = 100)))
        store.refresh()

        server.enqueueJson("""{"ok":true}""")
        store.archiveSession("s2")
        assertEquals(listOf("s1"), store.sessions.value.map { it.id })

        server.enqueueJson("""{"error":"session_inactive"}""", code = 409)
        assertFailsWith<Exception> { store.archiveSession("s1") }
        assertEquals(listOf("s1"), store.sessions.value.map { it.id }, "failed archive restores the row")
    }

    // ------------------------------------------- rename / delete / reopen --

    private fun namedSummary(id: String, name: String? = null, active: Boolean = false) = summary(
        id = id,
        active = active,
        updatedAt = 100,
        metadata = app.hapi.protocol.wire.SessionSummaryMetadata(name = name, path = "/repo/$id"),
    )

    @Test
    fun `rename updates the summary and detail optimistically and PATCHes the hub`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(namedSummary("s1", name = "Old")))
        store.refresh()
        server.enqueueJson("""{"session":${fullSessionJson(session("s1"))}}""")
        store.loadSessionDetail("s1")
        server.enqueueJson("""{"ok":true}""") // PATCH rename

        store.renameSession("s1", "New name")

        assertEquals("New name", store.sessions.value.single().metadata?.name)
        server.takeRequest() // GET /sessions
        server.takeRequest() // GET /sessions/s1
        val patch = server.takeRequest()
        assertEquals("PATCH", patch.method)
        assertEquals("/api/sessions/s1", patch.path)
        assertEquals("""{"name":"New name"}""", patch.body.readUtf8())
        // The fixture detail has no metadata; the store must not invent one.
        assertNull(store.currentDetail("s1")!!.metadata)
    }

    @Test
    fun `rename failure rolls forward to server truth`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(namedSummary("s1", name = "Old")))
        store.refresh()
        server.enqueueJson("""{"error":"boom"}""", code = 500) // PATCH fails
        server.enqueueJson(sessionsResponseJson(namedSummary("s1", name = "Old"))) // scheduled refetch

        assertFailsWith<Exception> { store.renameSession("s1", "New name") }
        // Optimistic name applied first, then the refetch restores the truth.
        store.sessions.first { list -> list.single().metadata?.name == "Old" }
    }

    @Test
    fun `stores without conditional cleanup cannot silently call delete`() = runTest {
        val store = FakeSessionListStore()
        val row = summary("s1").copy(createdAt = 1, contentRevision = 3)
        assertFailsWith<UnsupportedOperationException> { store.cleanupSession(row) }
        assertTrue(store.calls.isEmpty())
    }

    @Test
    fun `cleanup requires a complete safe version tuple and an unchanged inactive row`() = runStoreTest { store, server ->
        val max = 9_007_199_254_740_991L
        val row = summary("s1").copy(createdAt = 0, contentRevision = 0)
        assertEquals(CleanupSessionRequest(0, 0, 0, 0, 0), CleanupSessionRequest.from(row))
        assertEquals(CleanupSessionRequest(max, max, max, max, max), CleanupSessionRequest.from(
            summary("s1", updatedAt = max, metadataVersion = max, agentStateVersion = max)
                .copy(createdAt = max, contentRevision = max),
        ))
        server.enqueueJson(sessionsResponseJson(row))
        store.refresh()
        val invalid = mutableListOf(row.copy(createdAt = null), row.copy(contentRevision = null))
        for (value in listOf(-1L, max + 1)) {
            invalid += row.copy(createdAt = value)
            invalid += row.copy(updatedAt = value)
            invalid += row.copy(metadataVersion = value)
            invalid += row.copy(agentStateVersion = value)
            invalid += row.copy(contentRevision = value)
            assertFailsWith<IllegalArgumentException> { CleanupSessionRequest(0, 0, 0, 0, value) }
        }
        for (bad in invalid) {
            assertNull(CleanupSessionRequest.from(bad))
            assertFailsWith<IllegalArgumentException> { store.cleanupSession(bad) }
        }
        assertFailsWith<IllegalStateException> { store.cleanupSession(row.copy(updatedAt = 1)) }
        assertFailsWith<IllegalStateException> { store.cleanupSession(row.copy(id = "gone")) }
        val active = row.copy(active = true)
        server.enqueueJson(sessionsResponseJson(active))
        store.refresh()
        assertFailsWith<IllegalStateException> { store.cleanupSession(active) }
        assertEquals(2, server.requestCount)
        assertEquals(active, store.sessions.value.single())
    }

    @Test
    fun `cleanup keeps cached summary and detail until explicit success`() = runStoreTest { store, server ->
        val row = summary("s1", updatedAt = 2, metadataVersion = 1, agentStateVersion = 1)
            .copy(createdAt = 1, contentRevision = 3)
        val other = summary("s2")
        server.enqueueJson(sessionsResponseJson(row, other))
        store.refresh()
        val detail = session("s1", updatedAt = 2, active = false).copy(contentRevision = 3)
        server.enqueueJson("""{"session":${fullSessionJson(detail)}}""")
        store.loadSessionDetail("s1")
        val before = store.sessions.value

        for (code in listOf(404, 409, 200)) {
            server.enqueueJson("""{"error":"session_changed"}""", code)
            val error = assertFailsWith<Exception> { store.cleanupSession(row) }
            if (code != 200) assertEquals(code, (error as ApiError).status)
            assertSame(before, store.sessions.value)
            assertEquals(detail, store.currentDetail("s1"))
        }
        val pending = async(start = CoroutineStart.UNDISPATCHED) { store.cleanupSession(row) }
        assertSame(before, store.sessions.value)
        assertEquals(detail, store.currentDetail("s1"))
        server.enqueueJson("""{"ok":true}""")
        pending.await()
        assertEquals(listOf(other), store.sessions.value)
        assertNull(store.currentDetail("s1"))
        assertEquals(6, server.requestCount)
    }

    @Test
    fun `cleanup response after the hub was closed leaves the local row intact`() = runStoreTest { _, server ->
        val owner = CoroutineScope(Job())
        val store = SessionStore(apiFor(server), owner)
        val row = summary("s1").copy(createdAt = 1, contentRevision = 3)
        server.enqueueJson(sessionsResponseJson(row))
        store.refresh()
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            assertFailsWith<kotlin.coroutines.cancellation.CancellationException> { store.cleanupSession(row) }
        }
        owner.cancel()
        server.enqueueJson("""{"ok":true}""")
        pending.await()
        assertFailsWith<kotlin.coroutines.cancellation.CancellationException> { store.cleanupSession(row) }
        assertEquals(row, store.sessions.value.single())
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `cleanup acknowledgement cannot erase a replacement session with the same id`() = runStoreTest { store, server ->
        val row = summary("s1").copy(createdAt = 1, contentRevision = 3)
        server.enqueueJson(sessionsResponseJson(row))
        store.refresh()
        val pending = async(start = CoroutineStart.UNDISPATCHED) { store.cleanupSession(row) }
        store.applySessionEvent(globalScope, sessionRemovedEvent("s1"))
        val replacement = session("s1", updatedAt = 9).copy(createdAt = 9, contentRevision = 0)
        store.applySessionEvent(globalScope, sessionAddedEvent("s1", fullSessionJson(replacement)))
        server.enqueueJson("""{"ok":true}""")
        pending.await()
        assertEquals(9L, store.sessions.value.single().createdAt)
        assertEquals(replacement, store.currentDetail("s1"))
    }

    @Test
    fun `delete removes optimistically and restores on 409`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(namedSummary("s1"), namedSummary("s2")))
        store.refresh()
        server.enqueueJson("""{"session":${fullSessionJson(session("s1"))}}""")
        store.loadSessionDetail("s1")

        server.enqueueJson("""{"ok":true}""")
        store.deleteSession("s2")
        assertEquals(listOf("s1"), store.sessions.value.map { it.id })
        server.takeRequest() // GET /sessions
        server.takeRequest() // GET /sessions/s1
        val delete = server.takeRequest()
        assertEquals("DELETE", delete.method)
        assertEquals("/api/sessions/s2", delete.path)

        server.enqueueJson("""{"error":"session is active","code":"session_active"}""", code = 409)
        assertFailsWith<Exception> { store.deleteSession("s1") }
        assertEquals(listOf("s1"), store.sessions.value.map { it.id }, "failed delete restores the row")
        assertEquals("s1", store.currentDetail("s1")?.id, "failed delete restores the cached detail")
    }

    @Test
    fun `reopen marks the returned session active and refetches`() = runStoreTest { store, server ->
        server.enqueueJson(sessionsResponseJson(namedSummary("s1"), namedSummary("s2")))
        store.refresh()
        server.enqueueJson("""{"ok":true,"sessionId":"s2","resumed":true}""") // POST reopen → superseding id
        // The scheduled refetch fires after the reopen (16 ms batch).
        server.enqueueJson(sessionsResponseJson(namedSummary("s1"), namedSummary("s2", active = true)))

        val response = store.reopenSession("s1")

        assertEquals("s2", response.sessionId)
        assertTrue(response.resumed)
        // Optimistic active flag on the RETURNED id, before the refetch lands.
        assertTrue(store.sessions.value.first { it.id == "s2" }.active)
        store.sessions.first { list -> list.first { it.id == "s2" }.active }
    }

    // ------------------------------------------------------------ snapshot --

    @Test
    fun `summaries round-trip through the snapshot into a cold store`() = runTest {
        val dir = Files.createTempDirectory("session-store").toFile()
        val server = MockWebServer()
        server.start()
        try {
            val store = SessionStore(apiFor(server), backgroundScope, dir)
            server.enqueueJson(
                sessionsResponseJson(
                    summary("pinned", updatedAt = 100, pinned = true).copy(serviceTier = "fast"),
                    summary("recent", updatedAt = 900),
                )
            )
            store.refresh()
            store.flushPersistence()

            val cold = SessionStore(apiFor(server), backgroundScope, dir)
            assertEquals(listOf("pinned", "recent"), cold.sessions.value.map { it.id })
            assertTrue(cold.sessions.value.first().pinned == true)
            assertEquals("fast", cold.sessions.value.first().serviceTier)
            assertNull(cold.sessions.value.last().serviceTier)
            assertTrue(File(dir, "sessions.json").isFile)
        } finally {
            server.shutdown()
        }
    }
}

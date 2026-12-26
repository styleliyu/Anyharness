package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.protocol.chat.ChatBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolGroupSummary
import app.hapi.protocol.chat.ToolState
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.wire.DecryptedMessage
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AgentRunListTest {
    private fun fixture(): List<JsonElement> {
        val fixtures = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val file = Json.parseToJsonElement(fixtures.resolve("sessions/spawn-requests.json").readText()).jsonObject
        assertEquals("1", file.getValue("fixtureVersion").jsonPrimitive.content)
        return file.getValue("events").jsonArray
    }

    private fun reduce(events: List<JsonElement>): List<ChatBlock> {
        val messages = events.mapIndexed { index, data ->
            val envelope = buildJsonObject {
                put("role", "agent")
                put("content", buildJsonObject {
                    put("type", "codex")
                    put("data", data)
                })
            }
            val raw = DecryptedMessage("tool-$index", content = envelope, createdAt = 100L + index)
            assertNotNull(normalizeDecryptedMessage(raw))
        }
        return reduceChatBlocks(messages, agentState = null).blocks
    }

    private fun update(agentId: String, status: String, cardId: String) = buildJsonObject {
        put("type", "agent-run-update")
        put("agentId", agentId)
        put("status", status)
        put("cardId", cardId)
    }

    private fun launch(
        id: String,
        result: JsonElement? = null,
        state: String = ToolState.COMPLETED,
        model: String = "demo",
    ) = previewToolCall(id, "spawn_agent", state, mapOf("model" to model)).apply {
        tool = tool.copy(result = result)
    }

    private fun runCard(id: String, agentId: String, status: String? = null) =
        previewToolCall(id, "CodexAgent", ToolState.RUNNING).apply {
            tool = tool.copy(reportedAgentStatus = status, input = buildJsonObject {
                put("agentId", agentId)
                if (status != null) put("agentStatus", status)
            })
        }

    @Test fun fixtureLaunchesDoNotImplyRunningOrCompleted() {
        val rows = agentRunList(reduce(fixture()))
        assertEquals(listOf("子代理 1", "子代理 2", "子代理 3"), rows.map { it.label })
        assertEquals(listOf("c1", "review", "edit"), rows.map { it.requestToolId })
        assertEquals(3, rows.map { it.id }.distinct().size)
        assertTrue(rows.all { it.status == AgentRunStatus.UNKNOWN && it.runToolId == null })
    }

    @Test fun mixedV1AndV2ResultsJoinTheirOwnCardsRegardlessOfReturnOrder() {
        val events = fixture() + listOf(
            update("edit", "pending", "worker-3"),
            update("a1", "completed", "worker-1"),
            update("review", "running", "worker-2"),
        )
        val rows = agentRunList(reduce(events))
        assertEquals(listOf("worker-1", "worker-2", "worker-3"), rows.map { it.runToolId })
        assertEquals(listOf(AgentRunStatus.COMPLETED, AgentRunStatus.RUNNING, AgentRunStatus.PENDING), rows.map { it.status })
        assertEquals(AgentLaunchRequest("child-demo", "high", null, "不继承"), rows[0].request)
        assertEquals(AgentLaunchRequest("review-model", "low", null, null), rows[1].request)
        assertEquals(AgentLaunchRequest(null, null, null, null), rows[2].request)
        assertEquals(agentRunList(reduce(fixture())).map { it.id }, rows.map { it.id })
    }

    @Test fun runBeforeLaunchAndDuplicateCardsKeepFirstPositionAndTerminalStatus() {
        val rows = agentRunList(reduce(
            listOf(update("review", "pending", "initial")) + fixture() + listOf(
                update("review", "failed", "finish"),
                update("review", "running", "late"),
            )
        ))
        assertEquals(listOf("review", "c1", "edit"), rows.map { it.requestToolId })
        assertEquals(AgentRunStatus.FAILED, rows.first().status)
        assertEquals("finish", rows.first().runToolId)
    }

    @Test fun onlyReportedAgentStatusCarriesRuntimeState() {
        val missingStatus = Json.parseToJsonElement("""
            {"type":"agent-run-update","agentId":"child","cardId":"second",
             "input":{"agentStatus":"running","status":"completed"}}
        """.trimIndent())
        val cards = reduce(listOf(update("child", "running", "first"), missingStatus))
        assertEquals(AgentRunStatus.UNKNOWN, agentRunList(cards).single().status)
        for (state in listOf(ToolState.COMPLETED, ToolState.ERROR, ToolState.PENDING, ToolState.RUNNING)) {
            val missing = runCard("card", "child", "running").apply {
                tool = tool.copy(state = state, reportedAgentStatus = null, result = JsonPrimitive("completed"))
            }
            assertEquals(AgentRunStatus.UNKNOWN, agentRunList(listOf(missing)).single().status)
        }
        for (status in listOf("unknown", "notFound", "working", "Running", "running".repeat(1000))) {
            assertEquals(AgentRunStatus.UNKNOWN, agentRunList(listOf(runCard("task", "child", status))).single().status)
        }
        for (status in listOf("cancelled", "canceled")) {
            val rows = agentRunList(reduce(listOf(update("child", status, "job"))))
            assertEquals(AgentRunStatus.CANCELLED, rows.single().status)
        }
    }

    @Test fun failedOrUnfinishedLaunchCannotClaimAnotherAgentsRun() {
        val result = buildJsonObject { put("agent_id", "child") }
        val rows = agentRunList(listOf(
            launch("child", result, ToolState.ERROR),
            launch("pending", result, ToolState.RUNNING),
            runCard("worker", "child", "running"),
        ))
        assertEquals(listOf(AgentRunStatus.FAILED, AgentRunStatus.UNKNOWN, AgentRunStatus.RUNNING), rows.map { it.status })
        assertNull(rows.last().requestToolId)
        assertNull(rows.first().runToolId)
    }

    @Test fun untrustedOrConflictingResultsStayWithTheirLaunch() {
        val invalid = listOf(
            JsonPrimitive("""{"agent_id":"child","agentId":"other"}"""),
            JsonPrimitive("""{"agent_id":"child","agentId":null}"""),
            JsonPrimitive("""{"agent_id":"other","agent_id":"child"}"""),
            JsonPrimitive("""{"agent_id":"other","\u0061gent_id":"child"}"""),
            JsonPrimitive("""{"nested":{"agentId":"child"}}"""),
            JsonPrimitive("""{"agent_id":"child","detail":"${"a".repeat(5000)}"}"""),
            JsonPrimitive("""{"agent_id":"child","n":${"[".repeat(1200)}0${"]".repeat(1200)}}"""),
            JsonPrimitive("""{"agent_id":"child",}"""),
            JsonPrimitive("agent_id: child"),
            buildJsonObject { put("agentId", "child"); put("agent_id", "other") },
            buildJsonObject { put("agentId", 42) },
        )
        for (result in invalid) {
            val rows = agentRunList(listOf(launch("child", result), runCard("card", "child", "completed")))
            assertEquals(2, rows.size)
            assertNull(rows.first().runToolId)
            assertNull(rows.last().request)
        }
    }

    @Test fun nativeLaunchNeedsOneMatchingTargetAndNeverOverridesAnExplicitRequest() {
        fun native(targets: String) = runCard("native", "child", "running").apply {
            tool = tool.copy(input = Json.parseToJsonElement("""
                {"type":"collabAgentToolCall","tool":"spawnAgent","agentId":"child","agentStatus":"running",
                 "model":"native-model","reasoningEffort":"high","receiverThreadIds":$targets}
            """.trimIndent()))
        }
        val card = native("""["child"]""")
        val row = agentRunList(listOf(card)).single()
        assertEquals(AgentLaunchRequest("native-model", "high", null, null), row.request)
        assertEquals(row.requestToolId, row.runToolId)
        assertNull(agentRunList(listOf(native("""["other"]"""))).single().request)
        assertNull(agentRunList(listOf(native("""["child","other"]"""))).single().request)
        val explicit = launch("launch", JsonPrimitive("""{"agent_id":"child"}"""))
        for (blocks in listOf(listOf(card, explicit), listOf(explicit, card))) {
            val merged = agentRunList(blocks).single()
            assertEquals("launch", merged.requestToolId)
            assertEquals(AgentLaunchRequest("demo", null, null, null), merged.request)
            assertEquals("native", merged.runToolId)
        }
    }

    @Test fun conflictingLaunchesAndIdentityAliasesCannotBorrowSettings() {
        val result = buildJsonObject { put("agentId", "child") }
        val conflict = runCard("other", "child", "running").apply {
            tool = tool.copy(input = Json.parseToJsonElement("""{"agentId":"child","agent_id":"other","agentStatus":"running"}"""))
        }
        val row = agentRunList(listOf(
            launch("first", result), launch("second", result, model = "other"), launch("third", result),
            runCard("card", "child", "completed"), conflict, runCard("codex-agent:other", "child", "failed"),
        )).single()
        assertEquals(AgentRunStatus.COMPLETED, row.status)
        assertEquals("card", row.runToolId)
        assertNull(row.request)
        assertNull(row.requestToolId)
    }

    @Test fun onlyTopLevelAndGroupToolsContributeWithoutExposingRawLabels() {
        val child = "private-agent-id"
        val request = launch("private-launch", JsonPrimitive("""{"agent_id":"$child"}"""), model = "https://example.invalid/file")
        val card = runCard("private-card", child, "running").apply {
            children = listOf(launch("nested"), runCard("nested-card", "nested-agent", "failed"))
        }
        val group = ToolGroupBlock(
            id = "group", createdAt = 0, invokedAt = null, firstToolId = request.id, lastToolId = card.id,
            tools = listOf(request, card), defaultOpen = false, historyState = "complete",
            needsOlderHistory = false, activityTitle = null, presentationMode = "default",
            summary = ToolGroupSummary(2, emptyMap(), emptyList(), emptyList(), emptyList(), emptyList(), emptyList(), 0, 0, 0),
        )
        val rows = agentRunList(listOf(
            group, previewToolCall("wait", "wait_agent"), previewToolCall("fake", "mcp__vendor__spawn_agent"),
            previewToolCall("extra", "CodexAgent"), runCard("url", "https://example.invalid"),
            runCard("path", "C:/private/child"), runCard("long", "a".repeat(256)),
        ))
        val row = rows.single()
        assertEquals("子代理 1", row.label)
        assertEquals("未识别", row.request?.model)
        assertFalse(row.id.contains("private"))
        assertEquals(request.id, row.requestToolId)
        assertEquals(card.id, row.runToolId)
    }

    @Test fun inspectionDoesNotPointAtAnAmbiguousBlockId() {
        val collision = listOf(launch("duplicate"), runCard("duplicate", "other", "completed"))
        assertTrue(agentRunList(collision).isEmpty())
        val same = runCard("same", "child", "completed")
        assertEquals(1, agentRunList(listOf(same, same)).size)
    }
}

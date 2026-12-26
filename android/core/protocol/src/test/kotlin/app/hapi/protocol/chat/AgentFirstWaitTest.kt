package app.hapi.protocol.chat

import app.hapi.protocol.wire.DecryptedMessage
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.Test

class AgentFirstWaitTest {
    private fun fixture(name: String): JsonObject {
        val fixtures = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        return Json.parseToJsonElement(fixtures.resolve("sessions/$name.json").readText()).jsonObject
    }

    private fun cards(events: List<JsonElement>): List<ToolCallBlock> {
        val messages = events.mapIndexed { index, data ->
            val envelope = buildJsonObject {
                put("role", "agent")
                put("content", buildJsonObject {
                    put("type", "codex")
                    put("data", data)
                })
            }
            val raw = DecryptedMessage("row-$index", content = envelope, createdAt = 100L + index)
            assertNotNull(normalizeDecryptedMessage(raw))
        }
        return reduceChatBlocks(messages, null).blocks.filterIsInstance<ToolCallBlock>()
            .filter { it.tool.name == "CodexAgent" }
    }

    private fun spawn(call: String = "launch", name: String = "spawn_agent") = buildJsonObject {
        put("type", "tool-call")
        put("callId", call)
        put("name", name)
        put("input", buildJsonObject { put("model", "demo") })
    }

    private fun result(
        call: String = "launch",
        output: JsonElement = buildJsonObject { put("agent_id", "child") },
        failed: Boolean = false,
    ) = buildJsonObject {
        put("type", "tool-call-result")
        put("callId", call)
        put("output", output)
        put("is_error", failed)
    }

    private fun report(
        id: String = "child",
        kind: String = "wait_agent",
        status: String? = "completed",
    ) = buildJsonObject {
        put("type", "agent-run-update")
        put("activityKind", kind)
        put("agentId", id)
        if (status != null) put("status", status)
    }

    @Test fun croppedProjectionKeepsAReportedWaitWithoutTheFirstRunningCard() {
        val cases = fixture("agent-runs").getValue("cases").jsonArray.map { it.jsonObject }
        for ((name, expected) in listOf(
            "v1-completed-cleanup" to "completed", "v1-pending-running" to "running", "v1-canceled" to "canceled"
        )) {
            val sample = cases.single { it.getValue("name").jsonPrimitive.content == name }
            val events = sample.getValue("events").jsonArray.filterNot {
                it.jsonObject["activityKind"] == JsonPrimitive("spawn_agent")
            }
            val card = cards(events).single()
            assertEquals(sample.getValue("agentId"), card.tool.input?.jsonObject?.get("agentId"))
            assertEquals(expected, card.tool.reportedAgentStatus)
            assertNull(card.tool.input?.jsonObject?.get("tool"))
        }
    }

    @Test fun emptyV1AgentsStatesAndOutOfOrderV2ResultsStillPairByConfirmedIdentity() {
        val events = fixture("spawn-requests").getValue("events").jsonArray
        assertTrue(cards(events).isEmpty())
        val updates = listOf(report("edit"), report("review", status = "failed"), report("a1", status = "pending"))
        val byId = cards(events + updates).associate { it.id to it.tool.reportedAgentStatus }
        assertEquals(mapOf(
            "codex-agent:edit" to "completed", "codex-agent:review" to "failed", "codex-agent:a1" to "pending",
        ), byId)
    }

    @Test fun noCardForMissingPairsErrorsOrOtherAgents() {
        for (prefix in listOf(
            listOf(result()),
            listOf(spawn()),
            listOf(spawn(), result(call = "another")),
            listOf(spawn(name = "wait_agent"), result()),
            listOf(spawn(), result(failed = true)),
            listOf(spawn(), result(output = JsonPrimitive("child"))),
            listOf(spawn(), result(output = JsonPrimitive("""{"agentId":"child","agent_id":"other"}"""))),
            listOf(spawn(), result(output = JsonPrimitive("""{"agentId":"child","status":"failed"}"""))),
            listOf(spawn(), result(output = JsonPrimitive("""{"agentId":"child","agentsStates":{"other":{}}}"""))),
            listOf(spawn(), result(), spawn("again"), result("again")),
            listOf(spawn(), result(), result(failed = true)),
        )) assertTrue(cards(prefix + report()).isEmpty())
        assertTrue(cards(listOf(spawn(), report(), result())).isEmpty())
        assertTrue(cards(listOf(spawn(), result(), report(id = "other"))).isEmpty())
        assertEquals("completed", cards(listOf(spawn(), result(), result(), report())).single().tool.reportedAgentStatus)
    }

    @Test fun firstWaitMustCarryAnExplicitKnownReportAndCannotBypassCleanup() {
        val launch = listOf(spawn(), result())
        for (status in listOf(null, "", "unknown", "futureState", "notFound", "not_found")) {
            assertTrue(cards(launch + report(status = status)).isEmpty())
        }
        for (kind in listOf("close_agent", "send_input", "resume_agent", "not_found")) {
            assertTrue(cards(launch + report(kind = kind)).isEmpty())
        }
        val conflict = JsonObject(report() + ("agent_id" to JsonPrimitive("other")))
        assertTrue(cards(launch + conflict).isEmpty())
        val rawWait = result("waiting", output = JsonPrimitive("""{"status":{"child":{"completed":"done"}}}"""))
        assertTrue(cards(launch + spawn("waiting", "wait_agent") + rawWait).isEmpty())
        val real = cards(launch + report() + report(status = "running") + report(kind = "close_agent", status = "canceled"))
        assertEquals("completed", real.single().tool.reportedAgentStatus)
    }

    @Test fun boundedLaunchIndexDropsOldEvidenceWithoutBorrowingAReusedCall() {
        val events = buildList {
            repeat(801) { index ->
                add(spawn("s$index"))
                add(result("s$index", buildJsonObject { put("agentId", "a$index") }))
            }
            add(report("a0"))
            add(report("a800"))
        }
        assertEquals("codex-agent:a800", cards(events).single().id)
    }
}

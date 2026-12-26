package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.wire.DecryptedMessage
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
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

class AgentRunProjectionTest {
    private val fixture = File(checkNotNull(System.getProperty("hapi.fixtures.dir")), "sessions/agent-runs.json")
    private val cases = Json.parseToJsonElement(fixture.readText()).jsonObject.getValue("cases").jsonArray
        .associate { it.jsonObject.getValue("name").jsonPrimitive.content to it.jsonObject.getValue("events").jsonArray }

    private fun inspect(events: List<JsonElement>): ChatInspectionState {
        val messages = events.mapIndexed { index, data ->
            val envelope = buildJsonObject {
                put("role", "agent")
                put("content", buildJsonObject {
                    put("type", "codex")
                    put("data", data)
                })
            }
            assertNotNull(normalizeDecryptedMessage(DecryptedMessage("run-$index", content = envelope, createdAt = 100L + index)))
        }
        return ChatInspectionState().apply { update(reduceChatBlocks(messages, agentState = null).blocks, epoch = 1) }
    }

    @Test fun nativeAndRawEventsAgreeWithTheCliAndProvideSeparateDrillDowns() {
        val expected = mapOf(
            "v1-completed-cleanup" to AgentRunStatus.COMPLETED,
            "v1-pending-running" to AgentRunStatus.RUNNING,
            "v1-canceled" to AgentRunStatus.CANCELLED,
            "v1-unknown" to AgentRunStatus.UNKNOWN,
            "v2-child-completed" to AgentRunStatus.COMPLETED,
        )
        assertEquals(expected.keys, cases.keys)
        for ((name, status) in expected) {
            val inspection = inspect(cases.getValue(name))
            val tools = inspection.currentAgentTools()
            val row = agentRunList(tools).single()
            assertEquals(status, row.status, name)
            val request = assertNotNull(row.requestToolId, name)
            assertEquals("spawn_agent", inspection.tool(request)?.value?.tool?.name)
            assertTrue(inspection.retainCurrentAgent(request, tools, inspection.reset.value))
            if (status == AgentRunStatus.UNKNOWN) {
                assertNull(row.runToolId)
            } else {
                val run = assertNotNull(row.runToolId, name)
                assertEquals("CodexAgent", inspection.tool(run)?.value?.tool?.name)
                assertTrue(inspection.retainCurrentAgent(run, tools, inspection.reset.value))
            }
        }
    }

    @Test fun partialUpdatesDoNotCallASuccessfulLaunchAnActiveWorker() {
        val input = cases.getValue("v1-pending-running")
        fun status(count: Int) = agentRunList(inspect(input.take(count)).currentAgentTools()).single().status
        assertEquals(AgentRunStatus.UNKNOWN, status(2))
        assertEquals(AgentRunStatus.PENDING, status(3))
        assertEquals(AgentRunStatus.RUNNING, status(input.size))
    }

    @Test fun recycledIdsNestedAgentsAndStaleSnapshotsNeverOpenAnUnrelatedTool() {
        val inspection = ChatInspectionState()
        val launch = previewToolCall("launch", "spawn_agent")
        val nested = previewToolCall("nested", "spawn_agent")
        launch.children = listOf(nested)
        inspection.update(listOf(launch), epoch = 1)
        val source = inspection.currentAgentTools()
        val reset = inspection.reset.value
        assertEquals(listOf(launch), source)
        assertFalse(inspection.retainCurrentAgent("nested", source, reset))
        inspection.update(listOf(previewToolCall("launch", "spawn_agent")), epoch = 1)
        assertFalse(inspection.retainCurrentAgent("launch", source, reset))
        inspection.update(listOf(launch), epoch = 2)
        assertFalse(inspection.retainCurrentAgent("launch", source, reset))
        inspection.invalidate()
        assertTrue(inspection.currentAgentTools().isEmpty())
    }
}

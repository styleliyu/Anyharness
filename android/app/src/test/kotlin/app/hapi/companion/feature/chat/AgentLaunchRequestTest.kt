package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.wire.DecryptedMessage
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class AgentLaunchRequestTest {
    private fun request(input: String, name: String = "spawn_agent") = agentLaunchRequest(
        previewToolCall("call", name).tool.copy(
            input = Json.parseToJsonElement(input),
            result = Json.parseToJsonElement("""{"agent_id":"child","model":"result","serviceTier":"fast"}"""),
        )
    )

    @Test fun cliLaunchesSurviveOutOfOrderToolResultsWithoutSharingFields() {
        val fixtures = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val fixture = Json.parseToJsonElement(fixtures.resolve("sessions/spawn-requests.json").readText()).jsonObject
        assertEquals("1", fixture.getValue("fixtureVersion").jsonPrimitive.content)
        val messages = fixture.getValue("events").jsonArray.mapIndexed { index, data ->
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
        val blocks = reduceChatBlocks(messages, agentState = null).blocks.filterIsInstance<ToolCallBlock>()
        val requests = blocks.associate { it.tool.id to agentLaunchRequest(it.tool) }
        assertEquals(setOf("c1", "review", "edit"), requests.keys)
        assertEquals(AgentLaunchRequest("child-demo", "high", null, "不继承"), requests["c1"])
        assertEquals(AgentLaunchRequest("review-model", "low", null, null), requests["review"])
        assertEquals(AgentLaunchRequest(null, null, null, null), requests["edit"])
        assertEquals("""{"agent_id":"review"}""", blocks.single { it.tool.id == "review" }.tool.result?.jsonPrimitive?.content)
    }

    @Test fun onlyTheSpawnInputContributesToTheRequest() {
        assertEquals(AgentLaunchRequest("gpt-5.5", "low", null, "继承"), request(
            """{"model":"gpt-5.5","reasoning_effort":"low","fork_context":true,"message":"use fast"}"""
        ))
        assertEquals(AgentLaunchRequest(null, null, null, "全部继承"), request("""{"fork_context":"all"}"""))
        assertEquals(AgentLaunchRequest(null, null, null, null), request("{}"))
        assertEquals(AgentLaunchRequest("demo", "persistent", "fast", "不继承"), request(
            """{"model":"demo","reasoning_effort":"persistent","service_tier":"fast","fork_context":"none"}"""
        ))
    }

    @Test fun unrelatedOrUnsafeValuesCannotBeMistakenForSettings() {
        for (tool in listOf("wait_agent", "resume_agent", "mcp__server__spawn_agent", "CodexAgent", "Bash")) {
            assertNull(request("""{"model":"model"}""", tool))
        }
        assertNull(request("""{"type":"collabAgentToolCall","tool":"wait","model":"demo"}""", "CodexAgent"))
        assertNull(request("[]"))
        val invalid = request("""{"model":"sk-synthetic","reasoning_effort":"high","reasoningEffort":"low",
            "serviceTier":{"token":"synthetic"},"fork_context":"true"}""")
        assertEquals(AgentLaunchRequest("未识别", "未识别", "未识别", "未识别"), invalid)
        assertEquals("未识别", request("""{"model":"https://example.invalid/path"}""")?.model)
    }

    @Test fun nativeCollaborationUpdateKeepsTheLaunchFieldsOnItsOwnProcessCard() {
        val envelope = Json.parseToJsonElement("""
            {"role":"agent","content":{"type":"codex","data":{
                "type":"agent-run-update","agentId":"child","cardId":"codex-agent:child","status":"running",
                "input":{"type":"collabAgentToolCall","tool":"spawnAgent","model":"demo","reasoningEffort":"high",
                    "forkContext":false,"agentsStates":{"child":{"status":"running"}}}
            }}}
        """.trimIndent())
        val raw = DecryptedMessage("child-status", content = envelope, createdAt = 100)
        val message = assertNotNull(normalizeDecryptedMessage(raw))
        val block = reduceChatBlocks(listOf(message), agentState = null).blocks.filterIsInstance<ToolCallBlock>().single()
        assertEquals(AgentLaunchRequest("demo", "high", null, "不继承"), agentLaunchRequest(block.tool))
    }
}

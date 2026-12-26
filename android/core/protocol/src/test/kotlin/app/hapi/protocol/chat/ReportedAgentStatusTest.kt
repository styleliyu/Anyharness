package app.hapi.protocol.chat

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import org.junit.Test

class ReportedAgentStatusTest {
    private fun event(
        kind: String,
        status: String? = null,
        agentId: String? = "child",
        cardId: String? = null,
        activityKind: String? = null,
        inputStatus: String? = null,
    ): JsonObject = buildJsonObject {
        put("type", "agent-run-$kind")
        if (agentId != null) put("agentId", agentId)
        if (cardId != null) put("cardId", cardId)
        if (status != null) put("status", status)
        if (activityKind != null) put("activityKind", activityKind)
        if (inputStatus != null) put("input", buildJsonObject { put("agentStatus", inputStatus) })
        if (kind == "trace") {
            put("message", buildJsonObject {
                put("type", "message")
                put("message", "inspection note")
            })
        }
    }

    private fun card(vararg events: JsonObject): ToolCallBlock {
        val messages = events.mapIndexed { index, raw ->
            NormalizedMessage.Event(
                id = "event-$index",
                localId = null,
                createdAt = index + 1L,
                event = AgentEvent.of(raw),
            )
        }
        return assertIs<ToolCallBlock>(reduceChatBlocks(messages, null).blocks.single())
    }

    @Test fun defaultStartDoesNotInventAReportedStatus() {
        val tool = card(event("start")).tool
        assertEquals("CodexAgent", tool.name)
        assertNull(tool.reportedAgentStatus)
    }

    @Test fun traceOnlyKeepsTheMessageWithoutReportingAStatus() {
        val block = card(event("trace", status = "failed", inputStatus = "completed"))
        assertEquals("inspection note", assertIs<AgentTextBlock>(block.children.single()).text)
        assertNull(block.tool.reportedAgentStatus)
    }

    @Test fun toolInputCannotSupplyOrOverrideAnAgentReport() {
        assertNull(card(event("start", inputStatus = "completed")).tool.reportedAgentStatus)
        assertNull(card(event("update", inputStatus = "failed")).tool.reportedAgentStatus)
        val actual = card(event("update", status = "canceled", inputStatus = "completed")).tool
        assertEquals("canceled", actual.reportedAgentStatus)
        assertEquals(ToolState.ERROR, actual.state)
    }

    @Test fun missingStatusPreservesThePreviousReportUntilAnotherExplicitUpdate() {
        val pending = event("start", status = "pending")
        val missing = event("update", inputStatus = "completed")
        assertEquals("pending", card(pending, missing).tool.reportedAgentStatus)
        assertEquals("pending", card(pending, event("start"), event("trace")).tool.reportedAgentStatus)
        val running = event("update", status = "running")
        assertEquals("running", card(pending, missing, running, missing).tool.reportedAgentStatus)
    }

    @Test fun explicitCardIdAdoptsTheFallbackReportWithoutTreatingTraceAsProgress() {
        val block = card(event("start", status = "pending"), event("trace", cardId = "assigned"))
        assertEquals("assigned", block.tool.id)
        assertEquals("pending", block.tool.reportedAgentStatus)
        assertEquals(1, block.children.size)
    }

    @Test fun fallbackTerminalReportWinsOverAnEarlierUnboundCardAndLateCleanup() {
        val block = card(
            event("start", status = "pending", agentId = null, cardId = "assigned"),
            event("update", status = "canceled"),
            event("trace", cardId = "assigned"),
            event("update", status = "running", activityKind = "wait_agent"),
            event("update", status = "completed", activityKind = "close_agent"),
        )
        assertEquals("assigned", block.tool.id)
        assertEquals("canceled", block.tool.reportedAgentStatus)
        assertEquals(ToolState.ERROR, block.tool.state)
        assertEquals(2.0, block.tool.completedAt)
        assertEquals(1, block.children.size)
    }

    @Test fun lateTraceAddsDetailWithoutChangingAnAlreadyCompletedRun() {
        val block = card(
            event("start", status = "running"),
            event("update", status = "completed"),
            event("trace", status = "running", inputStatus = "failed"),
        )
        assertEquals("completed", block.tool.reportedAgentStatus)
        assertEquals(ToolState.COMPLETED, block.tool.state)
        assertEquals(2.0, block.tool.completedAt)
        assertEquals("inspection note", assertIs<AgentTextBlock>(block.children.single()).text)
    }
}

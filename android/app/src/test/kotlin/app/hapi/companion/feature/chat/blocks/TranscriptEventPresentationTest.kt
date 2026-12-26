package app.hapi.companion.feature.chat.blocks

import app.hapi.companion.feature.chat.TranscriptExporter
import app.hapi.companion.feature.chat.searchTranscript
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.UserTextBlock
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

class TranscriptEventPresentationTest {
    private val diagnostic = "java.lang.Exception requestId=internal\nhttps://example.invalid/?token=sample"

    private fun event(type: String, message: String = diagnostic, extra: JsonObject? = null): AgentEventBlock {
        val raw = buildJsonObject {
            put("type", type)
            put("message", message)
            put("requestId", "internal")
            put("error", diagnostic)
            extra?.forEach { (name, value) -> put(name, value) }
        }
        return AgentEventBlock(type, 0, null, event = AgentEvent.of(raw), meta = null)
    }

    @Test fun diagnosticsDoNotAppearInRowsSearchOrExport() {
        val events = listOf(
            event("error"), event("failed"), event("unknown-launcher"),
            event("api-error", extra = buildJsonObject { put("retryAttempt", 1) }),
            event("permission-mode-changed", extra = buildJsonObject { put("mode", diagnostic) }),
            event("limit-reached", extra = buildJsonObject { put("limitType", diagnostic) }),
            event("thread-goal-updated", extra = buildJsonObject {
                put("goal", buildJsonObject { put("status", diagnostic) })
            }),
            event("message", "Message not confirmed: $diagnostic. Inspect the queue before retrying."),
            event("message", "New conversation: /sessions/internal"),
        )
        val markdown = TranscriptExporter.exportToMarkdown("会话", null, events)
        for (fragment in listOf("requestId", "internal", "Exception", "example.invalid", "token=", "unknown-launcher")) {
            assertFalse(markdown.contains(fragment))
            assertTrue(searchTranscript(events, fragment).all.hits.isEmpty())
        }
        assertTrue(markdown.contains("请先核对队列"))
        assertTrue(markdown.contains("正在重试"))
        assertTrue(searchTranscript(events, "会话状态已更新").all.hits.isNotEmpty())
    }

    @Test fun onlyExactFailureNoticesFromTheCliFixtureCanPassThroughErrorEvents() {
        val base = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val fixture = Json.parseToJsonElement(base.resolve("sessions/agent-failures.json").readText()).jsonObject
        val examples = fixture.getValue("cases").jsonArray
        assertTrue(examples.isNotEmpty())
        val fallback = "操作未能完成，请在电脑上检查会话状态。"
        for (example in examples) {
            val message = example.jsonObject.getValue("message").jsonPrimitive.content
            val exact = event("error", message)
            assertEquals(message, transcriptEventPresentation(exact.event).text)
            assertTrue(searchTranscript(listOf(exact), message).all.hits.isNotEmpty())
            assertTrue(TranscriptExporter.exportToMarkdown("会话", null, listOf(exact)).contains(message))
            assertEquals(fallback, transcriptEventPresentation(event("failed", message).event).text)
            val withDetails = listOf(event("error", "$message\n$diagnostic"))
            assertTrue(searchTranscript(withDetails, "requestId").all.hits.isEmpty())
            assertFalse(TranscriptExporter.exportToMarkdown("会话", null, withDetails).contains("requestId"))
            for (changed in listOf(message.dropLast(1) + "！", " $message", "$message\n", "$message$diagnostic")) {
                assertEquals(fallback, transcriptEventPresentation(event("error", changed).event).text)
                assertEquals(changed, transcriptEventPresentation(event("message", changed).event).text)
            }
        }
    }

    @Test fun normalMessagesCodeAndToolOutputKeepDiagnosticLookingText() {
        val content = "请解释这个错误\n$diagnostic\n最后一行"
        val user = UserTextBlock("user", null, 0, null, content, null, null, null, null)
        val reply = AgentTextBlock("reply", null, 0, null, text = content, meta = null)
        val notice = event("message", content)
        val call = previewToolCall("call", "Read").apply {
            tool = tool.copy(result = JsonPrimitive(content))
        }
        val rows = listOf(user, reply, notice, call)
        assertEquals(content, transcriptEventPresentation(notice.event).text)
        assertEquals(listOf(0, 1, 2, 3), TranscriptExporter.findMatchingBlockIndices(rows, "requestId"))
        assertEquals(3, TranscriptExporter.exportToMarkdown("会话", null, rows).split(content).size - 1)
    }

    @Test fun retryCountsAndLimitsPreserveOnlyTheReportedNumbers() {
        val retry = event("api-error", extra = buildJsonObject {
            put("retryAttempt", 2)
            put("maxRetries", 5)
        })
        assertEquals("正在重试（2/5）", transcriptEventPresentation(retry.event).text)
        val warning = event("limit-warning", extra = buildJsonObject {
            put("utilization", 0.8)
            put("limitType", "five_hour")
        })
        assertEquals("5 小时额度已使用 80%", transcriptEventPresentation(warning.event).text)
        assertFalse(transcriptEventPresentation(event("limit-warning").event).text.contains("0%"))
    }

    @Test fun permissionChangesCannotLoseTheHighAccessWarning() {
        for ((mode, warning) in listOf("yolo" to "跳过权限检查", "always-proceed" to "始终放行")) {
            val notice = event("permission-mode-changed", extra = buildJsonObject { put("mode", mode) })
            assertTrue(transcriptEventPresentation(notice.event).text.contains(warning))
        }
    }
}

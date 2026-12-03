package app.hapi.companion.feature.chat.composer

import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.UserTextBlock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CooldownResumePluginTest {

    @Test
    fun `matches common English and Chinese rate-limit and 5h quota messages`() {
        assertTrue(CooldownHintDetector.matchesRateLimit("Error 429: Too Many Requests — usage limit reached"))
        assertTrue(CooldownHintDetector.matchesRateLimit("You have reached your 5-hour limit. Please retry later."))
        assertTrue(CooldownHintDetector.matchesRateLimit("当前账号触发 5 小时限流，请稍后再试"))
        assertTrue(CooldownHintDetector.matchesRateLimit("API quota exceeded for current plan"))
        assertTrue(CooldownHintDetector.matchesRateLimit("本月对话额度已用完，请 2 小时后再试"))

        assertFalse(CooldownHintDetector.matchesRateLimit("Finished refactoring the networking layer and all tests pass."))
        assertFalse(CooldownHintDetector.matchesRateLimit("已修复登录页面样式问题"))
    }

    @Test
    fun `detectLatestHit triggers on trailing limit error and clears once user replies`() {
        val errorEvent = AgentEventBlock(
            id = "evt-limit-1",
            createdAt = 100L,
            invokedAt = null,
            event = AgentEvent.ErrorEvent(
                buildJsonObject {
                    put("type", "error")
                    put("message", "Rate limit reached for 5h window")
                },
            ),
            meta = null,
        )
        val hit = CooldownHintDetector.detectLatestHit(listOf(errorEvent))
        assertNotNull(hit)
        assertEquals("evt-limit-1", hit?.blockId)

        // Explicit limit-reached event always hits even without English keywords
        val limitEvent = AgentEventBlock(
            id = "evt-limit-2",
            createdAt = 150L,
            invokedAt = null,
            event = AgentEvent.Message(
                buildJsonObject {
                    put("type", "limit-reached")
                    put("message", "Paused")
                },
            ),
            meta = null,
        )
        assertEquals("evt-limit-2", CooldownHintDetector.detectLatestHit(listOf(limitEvent))?.blockId)

        // Trailing CLI error output also hits
        val cliErr = CliOutputBlock(
            id = "cli-1",
            localId = null,
            createdAt = 180L,
            invokedAt = null,
            text = "HTTP 429 rate limit exceeded",
            source = "assistant",
            meta = null,
        )
        assertEquals("cli-1", CooldownHintDetector.detectLatestHit(listOf(cliErr))?.blockId)

        // Once the user sends a new message, the hint disappears automatically
        val userFollowUp = UserTextBlock(
            id = "u-2",
            localId = "local-2",
            createdAt = 200L,
            invokedAt = null,
            text = "继续",
            attachments = null,
            status = null,
            originalText = null,
            meta = null,
        )
        assertNull(CooldownHintDetector.detectLatestHit(listOf(errorEvent, userFollowUp)))

        // Regular assistant reply does not trigger
        val normalReply = AgentTextBlock(
            id = "a-1",
            localId = null,
            createdAt = 250L,
            invokedAt = null,
            text = "已完成代码重构，单元测试全部通过。",
            meta = null,
        )
        assertNull(CooldownHintDetector.detectLatestHit(listOf(normalReply)))
    }

    @Test
    fun `formatCooldownRemaining renders compact human countdown labels`() {
        assertEquals("5h", formatCooldownRemaining(5 * 3_600_000L))
        assertEquals("4h 58m", formatCooldownRemaining((4 * 60 + 58) * 60_000L))
        assertEquals("12m", formatCooldownRemaining(12 * 60_000L))
        assertEquals("1m", formatCooldownRemaining(25_000L))
        assertEquals("即将发送", formatCooldownRemaining(0L))
    }
}

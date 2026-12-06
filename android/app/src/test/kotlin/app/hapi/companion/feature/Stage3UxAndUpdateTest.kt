package app.hapi.companion.feature

import app.hapi.companion.feature.chat.ChatQueueController
import app.hapi.companion.feature.chat.ModelLabelFormatter
import app.hapi.companion.feature.chat.blocks.StepProgressStatus
import app.hapi.companion.feature.chat.blocks.parseStepProgressItems
import app.hapi.companion.feature.update.AppUpdatePolicy
import app.hapi.data.api.ApiError
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.chat.ToolState
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Stage3UxAndUpdateTest {

    @Test
    fun `RL-5 update origin allows HTTPS and RFC1918 LAN HTTP only`() {
        assertTrue(AppUpdatePolicy.isAllowedUpdateOrigin("https://demo.trycloudflare.com"))
        assertTrue(AppUpdatePolicy.isAllowedUpdateOrigin("http://192.168.1.42:3006"))
        assertTrue(AppUpdatePolicy.isAllowedUpdateOrigin("http://10.0.0.8:3006"))
        assertTrue(AppUpdatePolicy.isAllowedUpdateOrigin("http://172.16.4.9:3006"))
        assertTrue(AppUpdatePolicy.isLanOrigin("http://192.168.1.42:3006"))
        assertFalse(AppUpdatePolicy.isLanOrigin("https://demo.trycloudflare.com"))

        // Public cleartext HTTP, loopback, userinfo, and subpaths must be rejected
        assertFalse(AppUpdatePolicy.isAllowedUpdateOrigin("http://example.com:3006"))
        assertFalse(AppUpdatePolicy.isAllowedUpdateOrigin("http://8.8.8.8:3006"))
        assertFalse(AppUpdatePolicy.isAllowedUpdateOrigin("http://127.0.0.1:3006"))
        assertFalse(AppUpdatePolicy.isAllowedUpdateOrigin("https://user:pass@example.com"))
        assertFalse(AppUpdatePolicy.isAllowedUpdateOrigin("https://example.com/nested"))
    }

    @Test
    fun `FR-3_2 candidate evaluation supports version bump and same-version sha256 hotfix while blocking downgrade`() {
        val shaA = "a".repeat(64)
        val shaB = "b".repeat(64)

        val upgrade = AppUpdatePolicy.evaluateCandidate(13, shaA, 14, shaB)
        assertTrue(upgrade.canUpdate)
        assertFalse(upgrade.isSameVersionHotfix)

        val hotfix = AppUpdatePolicy.evaluateCandidate(14, shaA, 14, shaB)
        assertTrue(hotfix.canUpdate)
        assertTrue(hotfix.isSameVersionHotfix)

        val identical = AppUpdatePolicy.evaluateCandidate(14, shaA, 14, shaA)
        assertFalse(identical.canUpdate)

        val downgrade = AppUpdatePolicy.evaluateCandidate(14, shaA, 13, shaB)
        assertFalse(downgrade.canUpdate)
        assertTrue(downgrade.reason.orEmpty().contains("降级"))
    }

    @Test
    fun `RL-5 archive verification enforces signer equality and forbids downgrade`() {
        assertNull(
            AppUpdatePolicy.verifyDownloadedArchive(
                currentPackageName = "run.hapi.companion",
                currentCode = 14,
                currentSigners = setOf("sig1"),
                apkPackageName = "run.hapi.companion",
                apkCode = 14,
                apkSigners = setOf("sig1"),
                expectedCode = 14,
            ),
        )
        assertNotNull(
            AppUpdatePolicy.verifyDownloadedArchive(
                currentPackageName = "run.hapi.companion",
                currentCode = 14,
                currentSigners = setOf("sig1"),
                apkPackageName = "run.hapi.companion",
                apkCode = 13,
                apkSigners = setOf("sig1"),
                expectedCode = 13,
            ),
        )
        assertNotNull(
            AppUpdatePolicy.verifyDownloadedArchive(
                currentPackageName = "run.hapi.companion",
                currentCode = 14,
                currentSigners = setOf("sig1"),
                apkPackageName = "run.hapi.companion",
                apkCode = 14,
                apkSigners = setOf("sig-other"),
                expectedCode = 14,
            ),
        )
    }

    @Test
    fun `FR-3_4 model label formatter beautifies DSH JSON tuples and preserves AGY human labels`() {
        assertEquals(
            "DeepSeek-V4-Pro",
            ModelLabelFormatter.formatModelLabel("""["deepseek-official","deepseek-v4-pro"]""", "dsh"),
        )
        assertEquals(
            "DeepSeek-V4.1-Flash",
            ModelLabelFormatter.formatModelLabel("""["deepseek-official","deepseek-v4.1-flash"]""", "dsh"),
        )
        assertEquals(
            "DeepSeek-V4.1-Flash",
            ModelLabelFormatter.formatModelLabel("""["deepseek-official","deepseek-flash"]""", "dsh"),
        )
        assertEquals(
            "Claude Opus 4.6 (Thinking)",
            ModelLabelFormatter.formatModelLabel("Claude Opus 4.6 (Thinking)", "agy"),
        )
        assertEquals(
            "gpt-5.4",
            ModelLabelFormatter.formatModelLabel("openai/gpt-5.4", "codex"),
        )
    }

    @Test
    fun `FR-3_3 parseStepProgressItems parses AGY update_steps from input and result`() {
        val toolFromInput = ChatToolCall(
            id = "step-1",
            name = "default_api:update_steps",
            state = ToolState.COMPLETED,
            input = JsonObject(
                mapOf(
                    "steps" to JsonArray(
                        listOf(
                            JsonObject(mapOf("title" to JsonPrimitive("检查网络"), "status" to JsonPrimitive("done"))),
                            JsonObject(mapOf("title" to JsonPrimitive("运行测试"), "status" to JsonPrimitive("in_progress"))),
                            JsonObject(mapOf("title" to JsonPrimitive("打包交付"), "status" to JsonPrimitive("pending"))),
                        ),
                    ),
                ),
            ),
            createdAt = 1L,
            description = null,
        )
        val parsed = parseStepProgressItems(toolFromInput)
        assertNotNull(parsed)
        assertEquals(3, parsed!!.size)
        assertEquals(StepProgressStatus.DONE, parsed[0].status)
        assertEquals(StepProgressStatus.IN_PROGRESS, parsed[1].status)
        assertEquals(StepProgressStatus.PENDING, parsed[2].status)

        val nonStepTool = toolFromInput.copy(name = "run_command")
        assertNull(parseStepProgressItems(nonStepTool))
    }

    @Test
    fun `Stage 3 parseAgyBridgeOffline extracts port, processRunning, and machineId from 409 response`() {
        val err = ApiError.from(
            status = 409,
            body = """{"code":"AGY_DESKTOP_BRIDGE_OFFLINE","error":"Antigravity 正在运行但未开启 9333 调试端口","port":9333,"processRunning":true,"machineId":"mach-1"}""",
        )
        val parsed = with(ChatQueueController) { err.parseAgyBridgeOffline(fallbackMachineId = "fallback") }
        assertNotNull(parsed)
        assertEquals(9333, parsed!!.port)
        assertTrue(parsed.processRunning)
        assertEquals("mach-1", parsed.machineId)
        assertTrue(parsed.message.contains("9333"))
    }
}

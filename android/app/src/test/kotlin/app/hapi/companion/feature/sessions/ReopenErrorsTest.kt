package app.hapi.companion.feature.sessions

import app.hapi.data.api.ApiError
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ReopenErrorsTest {
    @Test
    fun `the share picker and chat receive only actionable failure categories`() {
        val cases = listOf(
            ApiError(401) to "配对",
            ApiError(403, "access_denied") to "权限",
            ApiError(404, "session_not_found") to "找不到原窗口",
            ApiError(409, "resume_unavailable") to "暂时无法恢复",
            ApiError(409, "metadata_conflict") to "状态已变化",
            ApiError(429) to "稍后",
            ApiError(503, "no_machine_online") to "在线的电脑",
            IOException("https://private-host/secret") to "网络",
        )
        for ((failure, hint) in cases) {
            val message = formatReopenError(failure)
            assertTrue(message.contains(hint))
            assertFalse(message.contains("HTTP"))
            assertFalse(message.contains("private-host"))
        }
    }

    @Test
    fun `malformed and unknown responses never surface bodies or exception text`() {
        val body = """{"error":"private-host","missing":["cursorSessionId"]}"""
        for (content in listOf(null, body, "not-json private-host")) {
            assertEquals("会话信息不完整，请在电脑上检查原窗口。", formatReopenError(ApiError(422, body = content)))
        }
        for (failure in listOf(ApiError(500, "private-code", body), Exception("private-host"), Exception())) {
            assertEquals("未能确认窗口状态，请刷新后核对。", formatReopenError(failure))
        }
    }
}

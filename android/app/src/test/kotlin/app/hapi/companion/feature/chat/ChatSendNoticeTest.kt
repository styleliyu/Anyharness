package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ChatSendNoticeTest {
    @Test fun failedSendsUseOnlyKnownStatusInformation() {
        val diagnostic = "internal-example-1"
        val messages = mapOf(
            401 to "授权", 403 to "授权", 404 to "找不到", 409 to "状态已变化",
            413 to "内容过大", 429 to "稍后重试", 500 to "无法确认",
        )
        with(ChatQueueController) {
            for ((status, hint) in messages) {
                val text = ApiError(status, diagnostic, diagnostic).userReadableSendError()
                assertTrue(text.contains(hint), "status=$status")
                assertFalse(text.contains(diagnostic))
            }
            assertTrue(IllegalStateException(diagnostic).userReadableSendError().contains("无法确认"))
        }
    }
}

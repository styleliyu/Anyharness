package app.hapi.companion.feature.share

import app.hapi.data.api.ApiError
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest

private class TestShareGateway : ShareSessionGateway {
    var active = true
    var fail = false
    var reopens = 0
    var reopenFailure: Exception? = null
    var gate: CompletableDeferred<Unit>? = null
    override suspend fun isActive(sessionId: String): Boolean {
        gate?.await()
        if (fail) error("machine offline")
        return active
    }
    override suspend fun reopen(sessionId: String): String {
        reopens++
        reopenFailure?.let { throw it }
        return "replacement-id"
    }
}

class ShareTargetControllerTest {
    @Test fun `active targets resolve without resuming or sending`() = runTest {
        val gateway = TestShareGateway()
        val controller = ShareTargetController(gateway, backgroundScope)
        controller.select("original-id")
        testScheduler.runCurrent()
        assertEquals("original-id", controller.state.value.resolvedSessionId)
        assertEquals(0, gateway.reopens)
    }

    @Test fun `inactive targets require confirmation and resolve to returned session id`() = runTest {
        val gateway = TestShareGateway().apply { active = false }
        val controller = ShareTargetController(gateway, backgroundScope)
        controller.select("original-id")
        testScheduler.runCurrent()
        assertEquals("original-id", controller.state.value.confirmSessionId)
        assertNull(controller.state.value.resolvedSessionId)
        assertEquals(0, gateway.reopens)
        controller.select("original-id", confirmReopen = true)
        testScheduler.runCurrent()
        assertEquals("replacement-id", controller.state.value.resolvedSessionId)
        assertEquals(1, gateway.reopens)
    }

    @Test fun `failed resolution retains the selected id for retry`() = runTest {
        val gateway = TestShareGateway().apply { fail = true }
        val controller = ShareTargetController(gateway, backgroundScope)
        controller.select("id")
        testScheduler.runCurrent()
        assertEquals("id", controller.state.value.failedSessionId)
        assertFalse(controller.state.value.error.orEmpty().contains("machine offline"))
        assertFalse(controller.state.value.busy)
        assertNull(controller.state.value.resolvedSessionId)
        gateway.fail = false
        controller.select("id")
        testScheduler.runCurrent()
        assertEquals("id", controller.state.value.resolvedSessionId)
    }

    @Test fun `failed reopen hides protocol fields and still asks before retrying a stopped target`() = runTest {
        val gateway = TestShareGateway().apply {
            active = false
            reopenFailure = ApiError(422, body = """{"error":"internal","missing":["cursorSessionId"]}""")
        }
        val controller = ShareTargetController(gateway, backgroundScope)
        controller.select("private-id", confirmReopen = true)
        testScheduler.runCurrent()
        assertEquals("private-id", controller.state.value.failedSessionId)
        assertEquals("会话信息不完整，请在电脑上检查原窗口。", controller.state.value.error)
        gateway.reopenFailure = null
        controller.select("private-id")
        testScheduler.runCurrent()
        assertEquals("private-id", controller.state.value.confirmSessionId)
        assertEquals(1, gateway.reopens)
        assertNull(controller.state.value.resolvedSessionId)
    }

    @Test fun `duplicate taps coalesce and canceled hub operations never resolve a target`() = runTest {
        val gateway = TestShareGateway().apply { active = false; gate = CompletableDeferred() }
        val scope = CoroutineScope(Job() + StandardTestDispatcher(testScheduler))
        val controller = ShareTargetController(gateway, scope)
        controller.select("id", confirmReopen = true)
        controller.select("id", confirmReopen = true)
        testScheduler.runCurrent()
        assertTrue(controller.state.value.busy)
        scope.cancel()
        gateway.gate!!.complete(Unit)
        testScheduler.runCurrent()
        assertNull(controller.state.value.resolvedSessionId)
        assertEquals(0, gateway.reopens)
    }
}

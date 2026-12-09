package app.hapi.data.push

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PushPayloadTest {

    private fun permissionPayload(
        type: PushType? = PushType.PERMISSION_REQUEST,
        rawType: String = "permission-request",
        requestId: String? = "req-1",
        title: String? = "Permission Request",
        body: String? = "Codex Edit: hub/server.ts",
        contractVersion: String? = "1",
        sourceHubUrl: String? = null,
    ) = PushPayload(
        type = type,
        rawType = rawType,
        sessionId = "11111111-2222-3333-4444-555555555555",
        sessionName = "Codex - hapi",
        url = "/sessions/11111111-2222-3333-4444-555555555555",
        title = title,
        body = body,
        requestId = requestId,
        severity = PushSeverity.WARNING,
        contractVersion = contractVersion,
        sourceHubUrl = sourceHubUrl,
    )

    @Test
    fun `channel routing per type`() {
        assertEquals(PushPayload.CHANNEL_PERMISSION_REQUESTS, permissionPayload().channelId)
        assertEquals(PushPayload.CHANNEL_INPUT_REQUESTS, permissionPayload(type = PushType.INPUT_REQUEST, rawType = "input-request").channelId)
        assertEquals(PushPayload.CHANNEL_READY, permissionPayload(type = PushType.READY, rawType = "ready").channelId)
        assertEquals(PushPayload.CHANNEL_TASK_NOTIFICATIONS, permissionPayload(type = PushType.TASK_NOTIFICATION, rawType = "task-notification").channelId)
    }

    @Test
    fun `actions and unknown contract version guards`() {
        assertTrue(permissionPayload().supportsActions)
        assertFalse(permissionPayload(requestId = null).supportsActions)
        assertFalse(permissionPayload(type = PushType.INPUT_REQUEST).supportsActions)

        val unknownVersion = permissionPayload(contractVersion = "2")
        assertFalse(unknownVersion.isKnownContractVersion)
        assertFalse(unknownVersion.supportsActions)
        assertEquals(PushPayload.CHANNEL_TASK_NOTIFICATIONS, unknownVersion.channelId)
    }

    @Test
    fun `tag coalesces by type and sessionId and optional hub url`() {
        assertEquals(
            "permission-request-11111111-2222-3333-4444-555555555555",
            permissionPayload().notificationTag,
        )
        assertEquals(
            "permission-request-11111111-2222-3333-4444-555555555555:https://hub.example",
            permissionPayload(sourceHubUrl = "https://hub.example").notificationTag,
        )
    }

    @Test
    fun `blank title falls back to session name`() {
        assertEquals("Codex - hapi", permissionPayload(title = "").displayTitle)
    }
}

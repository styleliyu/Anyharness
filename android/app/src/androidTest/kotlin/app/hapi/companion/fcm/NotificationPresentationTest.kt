package app.hapi.companion.fcm

import android.app.Notification
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.R
import app.hapi.companion.feature.settings.AlertCategory
import app.hapi.companion.feature.settings.AlertStyle
import app.hapi.companion.feature.taskwatch.LocalAlertEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationPresentationTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val request = LocalAlertEvent(
        eventKey = "test-event",
        category = AlertCategory.APPROVAL,
        style = AlertStyle.BANNER_MUTED,
        hubUrl = "https://one.example",
        sessionId = "private-session",
        title = "私有项目",
        body = "请求使用 Read，请核对操作后再决定。",
        requestId = "test-request",
        includeQuickApprovalActions = true,
    )

    @Test
    fun privatePreviewHasASeparatePublicVersionWithoutTaskInformationOrActions() {
        val notification = checkNotNull(PushNotifications.buildLocalNotification(context, request))
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
        assertEquals(request.title, notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals(request.body, notification.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertNotNull(notification.contentIntent)
        val actions = checkNotNull(notification.actions)
        assertEquals(2, actions.size)
        val redacted = checkNotNull(notification.publicVersion)
        assertEquals("AnyHarness", redacted.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals(context.getString(R.string.watch_public_body), redacted.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertNull(redacted.extras.getCharSequence(Notification.EXTRA_BIG_TEXT))
        assertTrue(redacted.actions.isNullOrEmpty())
    }

    @Test
    fun differentComputersHaveSeparateOpenAndApprovalIntentsEvenForIdenticalRequests() {
        val first = checkNotNull(PushNotifications.buildLocalNotification(context, request))
        val other = request.copy(hubUrl = "https://two.example")
        val second = checkNotNull(PushNotifications.buildLocalNotification(context, other))
        assertNotEquals(first.contentIntent, second.contentIntent)
        val firstActions = checkNotNull(first.actions)
        val secondActions = checkNotNull(second.actions)
        assertNotEquals(firstActions[0].actionIntent, secondActions[0].actionIntent)
        assertNotEquals(firstActions[1].actionIntent, secondActions[1].actionIntent)
        val question = request.copy(isInputRequest = true, title = request.sessionId)
        val inputNotice = checkNotNull(PushNotifications.buildLocalNotification(context, question))
        assertTrue(inputNotice.actions.isNullOrEmpty())
        assertEquals("AnyHarness", inputNotice.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertNull(PushNotifications.buildLocalNotification(context, request.copy(style = AlertStyle.OFF)))
    }
}

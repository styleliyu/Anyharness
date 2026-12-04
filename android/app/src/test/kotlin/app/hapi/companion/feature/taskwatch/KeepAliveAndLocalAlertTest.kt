package app.hapi.companion.feature.taskwatch

import app.hapi.companion.feature.settings.AlertCategory
import app.hapi.companion.feature.settings.AlertStyle
import app.hapi.companion.feature.settings.KeepAliveMode
import app.hapi.companion.feature.settings.NotificationSettings
import app.hapi.protocol.wire.PendingRequest
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SyncEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KeepAliveAndLocalAlertTest {

    private fun summary(
        id: String,
        active: Boolean = true,
        thinking: Boolean = false,
        requests: List<PendingRequest> = emptyList(),
        updatedAt: Long = 1_000L,
        contentRevision: Long? = 1L,
        lifecycleState: String? = null,
    ) = SessionSummary(
        id = id,
        active = active,
        thinking = thinking,
        updatedAt = updatedAt,
        contentRevision = contentRevision,
        pendingRequestsCount = requests.size,
        pendingRequests = requests,
        metadata = SessionSummaryMetadata(
            name = "Session $id",
            path = "/repo/$id",
            lifecycleState = lifecycleState,
        ),
    )

    @Test
    fun `smart on-demand activates on work, waits 15m idle grace, cancels grace on new work, and releases after 15m`() {
        val controller = KeepAlivePolicyController(idleGraceMs = 900_000L)
        val idle = listOf(summary("s1", thinking = false))
        val running = listOf(summary("s1", thinking = true))

        // Initially idle -> stays stopped
        val d0 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, idle, false, nowMs = 0L)
        assertEquals(KeepAlivePhase.STOPPED, d0.phase)
        assertFalse(d0.shouldRunForegroundService)

        // Work starts -> active
        val d1 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, running, false, nowMs = 1_000L)
        assertEquals(KeepAlivePhase.ACTIVE, d1.phase)
        assertTrue(d1.shouldRunForegroundService)

        // All idle -> enters 15m grace window
        val d2 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, idle, false, nowMs = 10_000L)
        assertEquals(KeepAlivePhase.IDLE_GRACE, d2.phase)
        assertTrue(d2.shouldRunForegroundService)
        assertEquals(900_000L, d2.remainingGraceMs)

        // 10 minutes later still in grace
        val d3 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, idle, false, nowMs = 610_000L)
        assertEquals(KeepAlivePhase.IDLE_GRACE, d3.phase)
        assertTrue(d3.shouldRunForegroundService)
        assertEquals(300_000L, d3.remainingGraceMs)

        // New work during grace cancels countdown
        val d4 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, running, false, nowMs = 620_000L)
        assertEquals(KeepAlivePhase.ACTIVE, d4.phase)
        assertNull(d4.remainingGraceMs)

        // Idle again -> fresh 15m grace starts at 700_000L
        val d5 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, idle, false, nowMs = 700_000L)
        assertEquals(KeepAlivePhase.IDLE_GRACE, d5.phase)
        assertEquals(900_000L, d5.remainingGraceMs)

        // At 15m boundary -> releases foreground service
        val d6 = controller.evaluate(KeepAliveMode.SMART_ON_DEMAND, true, idle, false, nowMs = 1_600_000L)
        assertEquals(KeepAlivePhase.STOPPED, d6.phase)
        assertFalse(d6.shouldRunForegroundService)
    }

    @Test
    fun `always-on mode stays active whenever paired and stops immediately on unpair`() {
        val controller = KeepAlivePolicyController()
        val d1 = controller.evaluate(KeepAliveMode.ALWAYS_ON, hasPairedHub = true, sessions = emptyList(), hasExplicitOverlay = false, nowMs = 100L)
        assertEquals(KeepAlivePhase.ACTIVE, d1.phase)
        assertTrue(d1.shouldRunForegroundService)

        val d2 = controller.evaluate(KeepAliveMode.ALWAYS_ON, hasPairedHub = false, sessions = emptyList(), hasExplicitOverlay = false, nowMs = 200L)
        assertEquals(KeepAlivePhase.STOPPED, d2.phase)
        assertFalse(d2.shouldRunForegroundService)
    }

    @Test
    fun `default notification settings have zero vibration across all three categories`() {
        val defaults = NotificationSettings()
        assertEquals(AlertStyle.BANNER_MUTED, defaults.approvalStyle)
        assertEquals(AlertStyle.BANNER_MUTED, defaults.completedStyle)
        assertEquals(AlertStyle.BANNER_MUTED, defaults.errorStyle)
        assertFalse(defaults.approvalStyle.vibrates)
        assertFalse(defaults.completedStyle.vibrates)
        assertFalse(defaults.errorStyle.vibrates)
        assertTrue(defaults.quickApprovalActionsEnabled)
        assertEquals(KeepAliveMode.SMART_ON_DEMAND, defaults.keepAliveMode)
    }

    @Test
    fun `local alert engine suppresses foreground active session and deduplicates reconnect replays`() {
        val engine = LocalAlertEngine()
        val settings = NotificationSettings()
        val hub = "https://hub.example"

        // Baseline snapshot with pre-existing pending request emits nothing
        val existingReq = PendingRequest(id = "req-0", kind = "permission", tool = "Bash", since = 100L)
        assertTrue(
            engine.onSessionsSnapshot(
                hub,
                listOf(summary("s1", thinking = true, requests = listOf(existingReq))),
                settings,
                isAppForeground = false,
                openChatSessionId = null,
            ).isEmpty(),
        )

        // New approval while user is actively viewing s1 in foreground -> suppressed (RL-5)
        val req1 = PendingRequest(id = "req-1", kind = "permission", tool = "Bash", since = 200L)
        val suppressed = engine.onSessionsSnapshot(
            hub,
            listOf(summary("s1", thinking = true, requests = listOf(existingReq, req1))),
            settings,
            isAppForeground = true,
            openChatSessionId = "s1",
        )
        assertTrue(suppressed.isEmpty())

        // Reconnect resync replaying req-1 in background -> still deduplicated
        val replayed = engine.onSessionsSnapshot(
            hub,
            listOf(summary("s1", thinking = true, requests = listOf(existingReq, req1))),
            settings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertTrue(replayed.isEmpty())

        // New approval req-2 in background -> emitted with quick actions and zero vibration
        val req2 = PendingRequest(id = "req-2", kind = "permission", tool = "Edit", since = 300L)
        val alerts = engine.onSessionsSnapshot(
            hub,
            listOf(summary("s1", thinking = true, requests = listOf(req2))),
            settings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertEquals(1, alerts.size)
        val alert = alerts.single()
        assertEquals(AlertCategory.APPROVAL, alert.category)
        assertEquals("req-2", alert.requestId)
        assertFalse(alert.style.vibrates)
        assertTrue(alert.includeQuickApprovalActions)

        // Task finishes (thinking true -> false, 0 pending) -> emits COMPLETED alert
        val completedAlerts = engine.onSessionsSnapshot(
            hub,
            listOf(summary("s1", thinking = false, requests = emptyList(), contentRevision = 99L)),
            settings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertEquals(1, completedAlerts.size)
        assertEquals(AlertCategory.COMPLETED, completedAlerts.single().category)

        // Error ended event -> emits ERROR alert once and deduplicates repeat
        val err1 = engine.onSyncErrorEvent(
            hub,
            SyncEvent.SessionEnded(sessionId = "s1", reason = "error"),
            settings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertNotNull(err1)
        assertEquals(AlertCategory.ERROR, err1?.category)
        val errDup = engine.onSyncErrorEvent(
            hub,
            SyncEvent.SessionEnded(sessionId = "s1", reason = "error"),
            settings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertNull(errDup)
    }

    @Test
    fun `category OFF style and quickApprovalActionsEnabled false are strictly respected`() {
        val engine = LocalAlertEngine()
        val hub = "https://hub.example"
        engine.onSessionsSnapshot(hub, listOf(summary("s1", thinking = true)), NotificationSettings(), false, null)

        val disabledSettings = NotificationSettings(
            approvalStyle = AlertStyle.SOUND,
            completedStyle = AlertStyle.OFF,
            quickApprovalActionsEnabled = false,
        )
        val req = PendingRequest(id = "req-x", kind = "permission", tool = "Bash", since = 400L)
        val approvalAlerts = engine.onSessionsSnapshot(
            hub,
            listOf(summary("s1", thinking = true, requests = listOf(req))),
            disabledSettings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertEquals(1, approvalAlerts.size)
        assertEquals(AlertStyle.SOUND, approvalAlerts.single().style)
        assertFalse(approvalAlerts.single().includeQuickApprovalActions)

        val completedAlerts = engine.onSessionsSnapshot(
            hub,
            listOf(summary("s1", thinking = false, requests = emptyList(), contentRevision = 2L)),
            disabledSettings,
            isAppForeground = false,
            openChatSessionId = null,
        )
        assertTrue(completedAlerts.isEmpty())
    }
}

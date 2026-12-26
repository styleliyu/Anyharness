package app.hapi.companion.feature.taskwatch

import app.hapi.companion.fcm.notificationPreview
import app.hapi.companion.fcm.notificationTitle
import app.hapi.companion.feature.settings.AlertCategory
import app.hapi.companion.feature.settings.AlertStyle
import app.hapi.companion.feature.settings.KeepAliveMode
import app.hapi.companion.feature.settings.NotificationSettings
import app.hapi.protocol.wire.PendingRequest
import app.hapi.protocol.wire.QueueControl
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

    @Test
    fun `unlocked titles keep meaningful names while dropping identifiers paths and connections`() {
        val id = "a41638d0-64d5-4fb2"
        assertEquals("文档校对", notificationTitle(id, " 文档校对\n第二行"))
        assertEquals("设计图", notificationTitle(id, id, "D:\\Users\\private\\设计图\\"))
        assertEquals("项目", notificationTitle(id, "Session ${id.take(8)}", "/home/private/项目"))
        assertEquals("AnyHarness", notificationTitle(id, "https://private.example/?token=secret", "HTTP 503"))
        assertEquals("AnyHarness", notificationTitle(id, "检查 D:\\Users\\private\\repo"))
        assertEquals("AnyHarness", notificationTitle(id, "/private/$id"))
        assertEquals("AnyHarness", notificationTitle(id, "token=internal"))
        val longTitle = "名".repeat(71) + "😀" + "尾"
        assertEquals("名".repeat(71) + "…", notificationTitle(id, longTitle))
        assertEquals("已处理两处问题", notificationPreview("已处理两处问题", id))
        assertNull(notificationPreview("HTTP 500 at http://127.0.0.1:3000/$id", id))
    }

    @Test
    fun `sync errors preserve category routing and dedup but never echo server messages`() {
        val engine = LocalAlertEngine()
        val settings = NotificationSettings()
        val hub = "https://paired.example"
        val id = "private-session"
        val window = summary(id).copy(metadata = SessionSummaryMetadata(name = "修复预览", path = "/private/app"))
        engine.onSessionsSnapshot(hub, listOf(window), settings, false, null)
        fun alert(body: String) = engine.onSyncErrorEvent(
            hub,
            SyncEvent.Toast(data = SyncEvent.Toast.Data("Error $hub", body, id, "$hub/$id")),
            settings,
            false,
            null,
        )
        val limit = checkNotNull(alert("429 quota token=secret"))
        assertEquals("修复预览", limit.title)
        assertEquals(AlertCategory.ERROR, limit.category)
        assertEquals(hub, limit.hubUrl)
        assertEquals(id, limit.sessionId)
        assertTrue(limit.body.contains("暂时受限"))
        assertNull(alert("429 quota token=secret"))
        val failure = checkNotNull(alert("IOException: $hub/$id"))
        assertTrue(failure.body.contains("遇到问题"))
        for (event in listOf(limit, failure)) {
            val visible = event.title + event.body
            assertFalse(visible.contains(hub))
            assertFalse(visible.contains(id))
            assertFalse(visible.contains("secret"))
            assertFalse(visible.contains("Exception"))
        }
    }

    @Test
    fun `only known permission tools offer actions and each paired computer owns its own slot`() {
        val hub = "https://one.example"
        val settings = NotificationSettings()
        val engine = LocalAlertEngine()
        engine.onSessionsSnapshot(hub, emptyList(), settings, false, null)
        val requests = listOf(
            PendingRequest("read", "permission", "Read", 1L),
            PendingRequest("question", "input", "request_user_input", 2L),
            PendingRequest("unknown", "future", "Write", 3L),
            PendingRequest("invalid", "permission", "Bash --token secret", 4L),
        )
        val alerts = engine.onSessionsSnapshot(
            hub,
            listOf(summary("same", requests = requests)),
            settings,
            false,
            null,
        )
        assertEquals(4, alerts.size)
        val read = alerts.single { it.includeQuickApprovalActions }
        assertEquals("read", read.requestId)
        assertTrue(read.body.contains("Read"))
        assertTrue(alerts.single { it.isInputRequest }.body.contains("回复"))
        assertTrue(alerts.none { it.body.contains("secret") || it.body.contains("直接审批") })
        assertEquals(read.notificationTag, read.copy(title = "重命名").notificationTag)
        assertFalse(read.notificationTag.contains(hub))
        assertFalse(read.notificationTag == read.copy(hubUrl = "https://two.example").notificationTag)
        assertFalse(read.notificationTag == read.copy(requestId = "another").notificationTag)
    }

    @Test
    fun `following a different window clears the old task and stale requests have no approval actions`() {
        val original = WatchTarget("https://one.example", "s1", overlay = true, taskId = "task-1")
        assertEquals(original, original.followSession("s1"))
        val next = original.followSession("s2")
        assertEquals("s2", next.sessionId)
        assertNull(next.taskId)
        assertEquals(original.hubUrl, next.hubUrl)
        val pending = TaskWatchState(stage = WatchStage.Approval, requestId = "req")
        assertTrue(pending.canShowNotificationActions(true))
        assertFalse(pending.canShowNotificationActions(false))
        assertFalse(pending.copy(question = true).canShowNotificationActions(true))
        assertFalse(pending.copy(requestId = " ").canShowNotificationActions(true))
        for (stage in WatchStage.entries.filterNot { it == WatchStage.Approval }) {
            assertFalse(pending.copy(stage = stage).canShowNotificationActions(true))
        }
        val queue = QueueControl(1L, "held", "pending", "runtime", operationId = "op", action = "stop")
        val checking = TaskWatchState(stage = WatchStage.Syncing, queueControl = queue)
        assertTrue(checking.canShowNotificationActions(false))
        assertFalse(checking.copy(stage = WatchStage.Disconnected).canShowNotificationActions(true))
        assertFalse(checking.copy(queueControl = queue.copy(phase = "synced")).canShowNotificationActions(true))
    }
}

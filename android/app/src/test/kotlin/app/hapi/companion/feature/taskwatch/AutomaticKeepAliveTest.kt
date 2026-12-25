package app.hapi.companion.feature.taskwatch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomaticKeepAliveTest {
    private val window = Any()
    private var requested = true
    private var running = false
    private var startSucceeds = true
    private var starts = 0
    private var releases = 0
    private val keepAlive = AutomaticKeepAlive(
        isRequested = { requested },
        serviceRunning = { running },
        start = {
            starts++
            startSucceeds
        },
        release = { releases++ },
    )

    @Test
    fun `cached work waits for first draw and repeated snapshots submit only one start`() {
        keepAlive.reconcile()
        keepAlive.windowStarted(window)
        keepAlive.reconcile()
        assertEquals(0, starts)

        keepAlive.windowDrawn(window)
        assertEquals(1, starts)
        keepAlive.reconcile()
        keepAlive.windowStopped(window)
        running = true
        keepAlive.reconcile()
        assertEquals(1, starts)

        assertTrue(keepAlive.acceptStart(notificationsEnabled = true))
        keepAlive.reconcile()
        assertEquals(1, starts)
        assertEquals(0, releases)
    }

    @Test
    fun `late draw and stop from a replaced window cannot authorize or block its successor`() {
        val replacement = Any()
        requested = false
        keepAlive.windowStarted(window)
        keepAlive.windowDrawn(window)
        keepAlive.windowStarted(replacement)
        requested = true
        keepAlive.reconcile()
        assertEquals(0, starts)
        keepAlive.windowDrawn(window)
        keepAlive.reconcile()
        assertEquals(0, starts)

        keepAlive.windowStopped(window)
        keepAlive.windowDrawn(replacement)
        assertEquals(1, starts)
    }

    @Test
    fun `a stopped service waits for a new visible frame before restarting`() {
        keepAlive.windowStarted(window)
        keepAlive.windowDrawn(window)
        running = true
        assertTrue(keepAlive.acceptStart(notificationsEnabled = true))
        keepAlive.windowStopped(window)
        running = false
        keepAlive.serviceStopped()
        keepAlive.windowDrawn(window)
        keepAlive.reconcile()
        assertEquals(1, starts)

        keepAlive.windowStarted(window)
        keepAlive.reconcile()
        assertEquals(1, starts)
        keepAlive.windowDrawn(window)
        assertEquals(2, starts)
    }

    @Test
    fun `both draw and service callback check the current request`() {
        keepAlive.windowStarted(window)
        keepAlive.reconcile()
        requested = false
        keepAlive.windowDrawn(window)
        assertEquals(0, starts)

        requested = true
        keepAlive.reconcile()
        assertEquals(1, starts)
        requested = false
        keepAlive.reconcile()
        assertEquals(0, releases)
        requested = true
        keepAlive.reconcile()
        assertEquals(1, starts)

        requested = false
        running = true
        assertFalse(keepAlive.acceptStart(notificationsEnabled = true))
    }

    @Test
    fun `notification access revoked after submission rejects the pending start`() {
        keepAlive.windowStarted(window)
        keepAlive.windowDrawn(window)
        assertEquals(1, starts)
        running = true
        assertFalse(keepAlive.acceptStart(notificationsEnabled = false))
    }

    @Test
    fun `an existing service can take on background work and releases it only once`() {
        running = true
        keepAlive.reconcile()
        assertEquals(1, starts)
        assertTrue(keepAlive.acceptStart(notificationsEnabled = true))
        keepAlive.reconcile()
        assertEquals(1, starts)
        assertEquals(0, releases)

        requested = false
        keepAlive.reconcile()
        keepAlive.reconcile()
        assertEquals(1, releases)
    }

    @Test
    fun `a failed submission can retry on the next evaluation`() {
        startSucceeds = false
        keepAlive.windowStarted(window)
        keepAlive.windowDrawn(window)
        assertEquals(1, starts)

        startSucceeds = true
        keepAlive.reconcile()
        keepAlive.reconcile()
        assertEquals(2, starts)
    }
}

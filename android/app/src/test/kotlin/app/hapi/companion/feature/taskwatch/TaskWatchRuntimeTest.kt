package app.hapi.companion.feature.taskwatch

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskWatchRuntimeTest {
    @Test
    fun `appForeground state flow tracks foreground and background transitions`() {
        TaskWatchRuntime.setAppForeground(false)
        assertFalse(TaskWatchRuntime.appForeground.value)

        TaskWatchRuntime.setAppForeground(true)
        assertTrue(TaskWatchRuntime.appForeground.value)

        TaskWatchRuntime.setAppForeground(false)
        assertFalse(TaskWatchRuntime.appForeground.value)
    }
}

package app.hapi.companion.feature.taskwatch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HarnessPrefsRuntimeTest {

    @Test
    fun `runtime flows reflect island and code-wrap updates immediately`() {
        val originalIsland = HarnessPrefsRuntime.islandEnabled.value
        val originalWrap = HarnessPrefsRuntime.codeWrapEnabled.value
        try {
            HarnessPrefsRuntime.updateIslandEnabled(false)
            assertFalse(HarnessPrefsRuntime.islandEnabled.value)
            HarnessPrefsRuntime.updateIslandEnabled(true)
            assertTrue(HarnessPrefsRuntime.islandEnabled.value)

            HarnessPrefsRuntime.updateCodeWrapEnabled(false)
            assertFalse(HarnessPrefsRuntime.codeWrapEnabled.value)
            HarnessPrefsRuntime.updateCodeWrapEnabled(true)
            assertEquals(true, HarnessPrefsRuntime.codeWrapEnabled.value)
        } finally {
            HarnessPrefsRuntime.updateIslandEnabled(originalIsland)
            HarnessPrefsRuntime.updateCodeWrapEnabled(originalWrap)
        }
    }
}

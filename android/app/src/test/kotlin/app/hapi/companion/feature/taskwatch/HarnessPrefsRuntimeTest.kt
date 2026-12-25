package app.hapi.companion.feature.taskwatch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HarnessPrefsRuntimeTest {

    @Test
    fun agentFiltersPreserveBuiltinsAndCustomConnectorIds() {
        val longest = "x".repeat(64)
        val selected = normalizeAgentFilters(
            listOf("agy", " CODEX ", "dsh", "team-agent_2", "TEAM-AGENT_2", "2agent", longest),
        )
        assertEquals(setOf("agy", "codex", "dsh", "team-agent_2", "2agent", longest), selected)
        assertEquals(selected, normalizeAgentFilters(selected.sorted()))
        assertTrue(normalizeAgentFilters(listOf("", "-x", "_y", "x/y", "a b", longest + "1")).isEmpty())
    }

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

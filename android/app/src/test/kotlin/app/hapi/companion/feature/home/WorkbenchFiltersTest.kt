package app.hapi.companion.feature.home

import app.hapi.companion.feature.taskwatch.normalizeAgentFilters
import app.hapi.protocol.wire.BuiltinConnectors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkbenchFiltersTest {
    private val builtIns = BuiltinConnectors.buildFilterChips(BuiltinConnectors.manifests)

    @Test fun dynamicSelectionSurvivesCatalogChangeAndCanBeRemoved() {
        val custom = "project-agent_4"
        val expanded = builtIns + (custom to "Team")
        val next = WorkbenchFilterState().toggleFlavor("codex").toggleFlavor(custom)
        val selected = normalizeAgentFilters(next.selectedFlavors)
        assertEquals(expanded, agentFilterOptions(expanded, selected))
        assertEquals(builtIns + (custom to custom), agentFilterOptions(builtIns, selected))
        val restored = WorkbenchFilterState(selectedFlavors = selected)
        assertEquals(setOf("codex"), restored.toggleFlavor(custom).selectedFlavors)
        assertTrue(restored.toggleFlavor(null).selectedFlavors.isEmpty())
        assertEquals(builtIns, agentFilterOptions(builtIns, emptySet()))
    }

    @Test fun malformedObservedIdsDoNotBecomeUnselectableFilters() {
        val options = agentFilterOptions(builtIns + ("not an id" to "Broken"), emptySet())
        assertFalse(options.any { it.first == "not an id" })
        assertEquals(1, options.count { it.first == null })
    }
}

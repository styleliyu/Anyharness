package app.hapi.companion.feature.settings

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PromptInsertionTest {
    @Test fun keepsWhitespaceAndCurrentCaret() {
        val edit = insertPrompt("  before\nafter  ", 9, "first\nsecond")
        assertEquals("  before\nfirst\nsecond\nafter  ", edit.text)
        assertEquals(21, edit.selection.end)
        assertEquals("work\n  ", insertPrompt("  ", 0, "work").text)
        assertEquals("a \nb", insertPrompt("a ", -1, "b").text)
        assertEquals("📁\ncheck", insertPrompt("📁", 1, "check").text)
        assertEquals("line", insertPrompt("", 0, "line").text)
    }

    @Test fun missingTargetNeverFallsIntoAnInventedDirectory() {
        assertNull(promptScope("hub", null, "machine", "/repo"))
        assertNull(promptScope("hub", "account", " ", "/repo"))
        assertNull(promptScope("hub", "account", "machine", ""))
        assertEquals(PromptScope("hub", "account", "machine", "/repo"),
            promptScope("hub", "account", "machine", "/repo"))
    }
}

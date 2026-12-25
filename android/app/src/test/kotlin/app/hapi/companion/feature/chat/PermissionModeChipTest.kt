package app.hapi.companion.feature.chat

import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.catalog.PermissionModes
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PermissionModeChipTest {
    @Test fun currentModeUsesTheSameFallbackForComposerAndPicker() {
        for (value in listOf(null, "", "default")) {
            assertEquals(PermissionMode.RequestReview, PermissionModeChipRule.currentMode(value, "agy"))
            assertEquals(PermissionMode.Default, PermissionModeChipRule.currentMode(value, "codex"))
        }
        assertEquals(PermissionMode.ReadOnly, PermissionModeChipRule.currentMode("read-only", "codex"))
        assertNull(PermissionModeChipRule.currentMode("future", "codex"))
    }


    @Test fun defaultHidesEverywhere() {
        assertNull(PermissionModeChipRule.displayMode("default", "codex"))
        assertNull(PermissionModeChipRule.displayMode("default", "dsh"))
        assertNull(PermissionModeChipRule.displayMode("default", null))
    }

    @Test fun nonDefaultModeShowsWhenTheFlavorOffersIt() {
        assertEquals(PermissionMode.ReadOnly, PermissionModeChipRule.displayMode("read-only", "codex"))
        assertEquals(PermissionMode.Plan, PermissionModeChipRule.displayMode("plan", "dsh"))
        assertEquals(PermissionMode.AlwaysProceed, PermissionModeChipRule.displayMode("always-proceed", "agy"))
    }

    @Test fun modeOutsideTheFlavorListHides() {
        assertNull(PermissionModeChipRule.displayMode("always-proceed", "codex"))
        assertNull(PermissionModeChipRule.displayMode("read-only", "dsh"))
        assertNull(PermissionModeChipRule.displayMode("plan", null))
    }

    @Test fun dshMirrorsTheCatalog() {
        val dshOffersYolo = PermissionModes.forFlavor("dsh").contains(PermissionMode.Yolo)
        assertEquals(
            PermissionMode.Yolo.takeIf { dshOffersYolo },
            PermissionModeChipRule.displayMode("yolo", "dsh"),
        )
    }

    @Test fun unknownWireIdAndNullModeHide() {
        assertNull(PermissionModeChipRule.displayMode("future-mode", "codex"))
        assertNull(PermissionModeChipRule.displayMode(null, "codex"))
        assertNull(PermissionModeChipRule.displayMode("", "agy"))
    }
}

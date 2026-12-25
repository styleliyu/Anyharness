package app.hapi.companion.feature.settings

import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SummaryPatching
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PromptLibraryStateTest {
    private val target = PromptScope("https://hub", "team", "pc", "D:/Work")
    private val original = SavedPrompt("id", "核对", "原文")

    @Test fun aGapBetweenSummaryAndDetailPausesTheSameEdit() {
        val detail = Session(
            id = "s", namespace = target.namespace, seq = 1, createdAt = 1, updatedAt = 1, active = true,
            metadata = SessionMetadata(path = target.path, host = "PC", machineId = target.machineId),
            metadataVersion = 2, agentStateVersion = 1, thinking = false, thinkingAt = 0,
        )
        val summary = SummaryPatching.toSessionSummary(detail)
        val initial = assertNotNull(detail.promptScope(target.hubUrl, target.namespace, summary))
        val editor = PromptLibraryState(initial, original).copy(editing = true, name = "改名", body = "多行\n草稿")
        val updated = summary.copy(metadataVersion = 3)
        val gap = detail.promptScope(target.hubUrl, target.namespace, updated)
        assertNull(gap)
        assertFalse(editor.availableIn(gap))
        assertTrue(editor.availableIn(detail.copy(metadataVersion = 3).promptScope(target.hubUrl, target.namespace, updated)))
        assertEquals(original, editor.original)
        assertEquals("改名", editor.name)
        assertEquals("多行\n草稿", editor.body)
    }

    @Test fun previewsAndNewEditsStayBoundToTheChosenDirectory() {
        val preview = PromptLibraryState(target, original)
        val create = PromptLibraryState(target, editing = true, name = "新建", body = "草稿")
        for (page in listOf(preview, create)) {
            assertFalse(page.availableIn(null))
            assertFalse(page.availableIn(target.copy(hubUrl = "https://other")))
            assertFalse(page.availableIn(target.copy(namespace = "other")))
            assertFalse(page.availableIn(target.copy(machineId = "other")))
            assertFalse(page.availableIn(target.copy(path = "D:/Other")))
            assertTrue(page.availableIn(target.copy(path = "d:\\work\\")))
        }
    }

    @Test fun globalEditingRemainsAvailableAsTheDirectoryChanges() {
        val global = PromptLibraryState(null, editing = true, body = "全局草稿")
        assertTrue(global.availableIn(target))
        assertTrue(global.availableIn(null))
        assertTrue(global.availableIn(target.copy(path = "D:/Other")))
        assertNull(global.target)
        assertEquals("全局草稿", global.body)
    }
}

package app.hapi.companion.feature.diff

import app.hapi.companion.feature.files.FileWorkspace
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.wire.WorktreeMetadata
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DiffReviewDraftsTest {
    private val window = FileWorkspace("https://hub", "owner", "s", "desktop", "D:/project", null)
    private val first = DiffReviewComment("first", "src/App.kt", 10, 11, "-var a = 1\n+var a = 2", "请改成常量", snapshotId = "a")
    private val second = first.copy(id = "second", staged = true, comment = "补充单测")
    private val drafts = DiffReviewDrafts()

    @Test
    fun listsAreLocalToTheConnectionAccountWindowMachineAndWorktree() {
        assertNull(drafts.add(window, first))
        assertTrue(DiffReviewDrafts().comments(window).isEmpty())
        val checkout = WorktreeMetadata("D:/project", "feature", "feature", "D:/feature", 123)
        val otherWindows = listOf(
            window.copy(hubUrl = "https://hub-2"),
            window.copy(namespace = "another"),
            window.copy(sessionId = "other"),
            window.copy(machineId = "laptop"),
            window.copy(path = "D:/other"),
            window.copy(worktree = checkout),
            window.copy(worktree = checkout.copy(createdAt = 999)),
        )
        otherWindows.forEach {
            assertTrue(drafts.comments(it).isEmpty())
            assertNull(drafts.add(it, second))
        }
        assertEquals(listOf(first), drafts.comments(window.copy()))
    }

    @Test
    fun independentCommentsOnBothSidesKeepOrderAndDuplicatePaths() {
        assertNull(drafts.add(window, first))
        assertNull(drafts.add(window, second))
        assertNotNull(drafts.add(window, first))
        assertNotNull(drafts.edit(window, second, "  "))
        assertEquals(listOf(first, second), drafts.comments(window))
        assertNull(drafts.edit(window, second, " 检查缓存 "))
        val edited = second.copy(comment = "检查缓存")
        assertEquals(listOf(first, edited), drafts.comments(window))
        val output = DiffReviewFormatter.formatBatch(drafts.comments(window))
        assertTrue(output.contains("1. `src/App.kt:L10-L11`（审阅时未暂存）"))
        assertTrue(output.contains("2. `src/App.kt:L10-L11`（审阅时已暂存）"))
        assertTrue(output.contains("检查缓存"))
        assertFalse(output.contains("补充单测"))
        assertNull(drafts.remove(window, listOf(first)))
        assertEquals(listOf(edited), drafts.comments(window))
    }

    @Test
    fun reopenedFileMustVerifyTheOriginalPatchBeforeUsingLineNumbersOrInsertingWithoutWarning() {
        val file = GitFileStatus("App.kt", "src", first.path, GitFileChange.MODIFIED, false, 1, 1)
        val annotation = first.copy(snippet = "+original", sourceFingerprint = "first")
        val earlier = annotation.copy(id = "prior", snapshotId = "prior")
        val another = window.copy(namespace = "other")
        for (entry in listOf(annotation, second, earlier)) assertNull(drafts.add(window, entry))
        assertNull(drafts.add(another, annotation))
        drafts.checkSource(window, file, "a", null)
        val pending = drafts.comments(window).first()
        assertNull(pending.currentFileLine("a"))
        assertNotNull(reviewInsertWarning(listOf(pending), "a"))
        assertNotNull(drafts.insert(window, listOf(annotation)) { error("stale confirmation") })
        drafts.checkSource(window, file, "a", "first")
        assertEquals(10, drafts.comments(window).first().currentFileLine("a"))
        assertNull(reviewInsertWarning(listOf(drafts.comments(window).first()), "a"))
        assertNull(drafts.insert(window, listOf(annotation)) { true })
        drafts.checkSource(window, file, "a", "second")
        val changed = drafts.comments(window).first()
        assertNull(changed.currentFileLine("a"))
        assertTrue(changed.inserted)
        assertEquals("+original", changed.snippet)
        val warning = assertNotNull(reviewInsertWarning(listOf(changed), "a"))
        assertTrue(warning.contains("上次查看"))
        assertTrue(warning.contains("请检查是否重复"))
        assertEquals(listOf(second, earlier), drafts.comments(window).drop(1))
        assertEquals(listOf(annotation), drafts.comments(another))
    }

    @Test
    fun editingWhileRecheckingKeepsTheLatestVerificationAndTheOriginalAnchor() {
        val file = GitFileStatus("App.kt", "src", first.path, GitFileChange.MODIFIED, false, 1, 1)
        val annotation = first.copy(snippet = "+original", sourceFingerprint = "original")
        assertNull(drafts.add(window, annotation))
        drafts.checkSource(window, file, "a", null)
        val pending = drafts.comments(window).single()
        assertTrue(pending.sourceUnverified)

        drafts.checkSource(window, file, "a", "original")
        assertNull(drafts.edit(window, pending, " 保留这段说明 "))
        val verified = drafts.comments(window).single()
        assertEquals(annotation.copy(comment = "保留这段说明"), verified)
        assertEquals(10, verified.currentFileLine("a"))
        assertNull(reviewInsertWarning(listOf(verified), "a"))

        drafts.checkSource(window, file, "a", "changed")
        assertNotNull(drafts.insert(window, listOf(verified)) { error("stale insertion") })
        assertNotNull(drafts.remove(window, listOf(verified)))
        assertNotNull(drafts.edit(window, verified.copy(sourceFingerprint = "changed"), "错误的来源"))
        assertNull(drafts.edit(window, verified, "请核对改动"))
        val changed = drafts.comments(window).single()
        assertEquals(annotation.copy(comment = "请核对改动", sourceUnverified = true), changed)
        assertNull(changed.currentFileLine("a"))
        assertNotNull(reviewInsertWarning(listOf(changed), "a"))
    }

    @Test
    fun fileViewerOnlyJumpsToCurrentWorkingTreeCoordinates() {
        val live = first.copy(snippet = "+val x = 1\n // comment")
        assertEquals(10, live.currentFileLine("a"))
        assertNull(live.copy(staged = true).currentFileLine("a"))
        assertNull(live.currentFileLine("newer"))
        assertNull(first.currentFileLine("a"))
        assertNull(first.copy(snippet = "-removed").currentFileLine("a"))
        assertNull(first.copy(snippet = "").currentFileLine("a"))
    }

    @Test
    fun markdownCodeAndSignificantWhitespaceSurviveCopy() {
        val item = first.copy(path = "src/a`b.md", snippet = " ```diff\n+hello  \n ```  ")
        val text = DiffReviewFormatter.formatSingle(item)
        assertTrue(text.contains("``src/a`b.md:L10-L11``"))
        assertTrue(text.contains("````diff\n${item.snippet}\n````\n"))
    }

    @Test
    fun staleConfirmationCannotDeleteOrInsertARevisedList() {
        drafts.add(window, first)
        drafts.add(window, second)
        val previous = drafts.comments(window)
        drafts.edit(window, first, "修正后的批注")
        assertNotNull(drafts.remove(window, previous))
        assertNotNull(drafts.edit(window, first, "过期编辑"))
        assertNotNull(drafts.insert(window, previous) { error("unexpected insertion") })
        assertNotNull(drafts.insert(window, emptyList()) { error("empty selection") })
        assertEquals(listOf(first.copy(comment = "修正后的批注"), second), drafts.comments(window))
        assertNull(drafts.remove(window, drafts.comments(window)))
        assertTrue(drafts.comments(window).isEmpty())
    }

    @Test
    fun insertTouchesOnlyTheChosenCommentsAndIsRetriableWhenComposerIsUnavailable() {
        drafts.add(window, first)
        drafts.add(window, second)
        assertNotNull(drafts.insert(window, listOf(first)) { false })
        assertEquals(listOf(first, second), drafts.comments(window))
        val sentToComposer = mutableListOf<String>()
        assertNull(drafts.insert(window, listOf(second)) { sentToComposer.add(it) })
        assertEquals(listOf(DiffReviewFormatter.formatSingle(second)), sentToComposer)
        val inserted = second.copy(inserted = true)
        assertEquals(listOf(first, inserted), drafts.comments(window))
        assertNotNull(drafts.insert(window, listOf(second)) { error("stale second click") })
        assertNull(drafts.edit(window, inserted, "另加边界测试"))
        assertFalse(drafts.comments(window).last().inserted)
    }

    @Test
    fun directInsertStoresExactlyOneCopyOnlyAfterTheComposerAccepts() {
        assertNotNull(drafts.add(window, first) { false })
        assertTrue(drafts.comments(window).isEmpty())
        assertNull(drafts.add(window, first) { it == DiffReviewFormatter.formatSingle(first) })
        assertEquals(listOf(first.copy(inserted = true)), drafts.comments(window))
        assertNotNull(drafts.add(window, first) { error("duplicate") })
    }

    @Test
    fun refreshAndRepeatWarningsDoNotClaimLiveLineNumbers() {
        assertNull(reviewInsertWarning(listOf(first), "a"))
        val refreshed = assertNotNull(reviewInsertWarning(listOf(first), "b"))
        assertTrue(refreshed.contains("上次查看"))
        assertFalse(refreshed.contains("重复"))
        val inserted = second.copy(inserted = true)
        val both = assertNotNull(reviewInsertWarning(listOf(first, inserted), "b"))
        assertTrue(both.contains("2 条取自"))
        assertTrue(both.contains("1 条已插入过"))
    }

    @Test
    fun overloadNeverEvictsAnExistingReviewOrCallsTheComposer() {
        repeat(DiffReviewDrafts.TOTAL_LIMIT / DiffReviewDrafts.WINDOW_LIMIT) { group ->
            repeat(DiffReviewDrafts.WINDOW_LIMIT) { i ->
                assertNull(drafts.add(window.copy(sessionId = "s$group"), first.copy(id = i.toString())))
            }
            assertNotNull(drafts.add(window.copy(sessionId = "s$group"), second) { error("window full") })
        }
        assertNotNull(drafts.add(window, first) { error("connection full") })
        val oldest = window.copy(sessionId = "s0")
        val items = drafts.comments(oldest)
        assertEquals(DiffReviewDrafts.WINDOW_LIMIT, items.size)
        assertEquals("0", items.first().id)
        assertNull(drafts.remove(oldest, listOf(items.first())))
        assertNull(drafts.add(window, first))
    }

    @Test
    fun longCommentsAndSnippetsAreHandledWithoutPartialCopyOrSilentEviction() {
        val huge = DiffAnnotationAnchor("src/large.kt", 1, 1, "+".repeat(8193))
            .reviewDraft(staged = true, snapshotId = "a")
        assertTrue(huge.snippet.isEmpty())
        assertTrue(huge.staged)
        assertNotNull(drafts.add(window, huge.copy(comment = "a".repeat(DiffReviewDrafts.NOTE_LIMIT + 1))))
        val big = first.copy(snippet = "+x".repeat(4_096))
        repeat(7) { assertNull(drafts.add(window, big.copy(id = "large-$it"))) }
        assertNotNull(drafts.add(window, big.copy(id = "too-large")) { error("list too large") })
        assertEquals(7, drafts.comments(window).size)
        assertNull(drafts.add(window, huge.copy(comment = "请选择较短片段")))
    }
}

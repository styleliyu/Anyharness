package app.hapi.companion.feature.diff

import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class DiffFileTreeTest {
    private fun file(
        path: String,
        change: GitFileChange = GitFileChange.MODIFIED,
        staged: Boolean = false,
        oldPath: String? = null,
    ) = GitFileStatus(
        fileName = path.substringAfterLast('/'), filePath = path.substringBeforeLast('/', ""),
        fullPath = path, status = change, isStaged = staged, linesAdded = 2, linesRemoved = 1, oldPath = oldPath,
    )

    private val unstaged = file("src/ui/App.kt")
    private val staged = unstaged.copy(isStaged = true)
    private val first = DiffReviewComment("first", staged.fullPath, 3, 3, "+new", "检查边界", staged = true)
    private val second = first.copy(id = "second", inserted = true, snapshotId = "previous")

    @Test
    fun mixedPathSeparatorsAndCaseFindBothVersionsWithoutChangingOriginalOrder() = runTest {
        val other = file("src/ui/Other.kt")
        val files = listOf(unstaged, other, staged)
        val result = filterDiffFiles(files, listOf(first, second), DiffTreeFilter(query = "  .\\SRC\\ui/App  "))
        val rows = result.groups.getValue("src/ui")
        assertEquals(2, result.count)
        assertSame(unstaged, rows.first().file)
        assertSame(staged, rows.last().file)
        assertNotEquals(unstaged.diffKey(), staged.diffKey())
        assertEquals(listOf(0, 2), rows.map { it.annotations })
        assertEquals(listOf(unstaged, other, staged), files)
    }

    @Test
    fun allFiltersIntersectAndOnlyTheExactPathAndStagingSideOwnAnnotations() = runTest {
        val files = listOf(unstaged, staged, file("src/ui/app.kt", staged = true), file("test/ui/App.kt", staged = true))
        val comments = listOf(first, second, first.copy(id = "gone", path = "src/gone.kt"))
        val filter = DiffTreeFilter("APP", GitFileChange.MODIFIED, staged = true, annotatedOnly = true)
        val match = filterDiffFiles(files, comments, filter)
        assertEquals(1, match.count)
        assertSame(staged, match.groups.getValue("src/ui").single().file)
        for (missing in listOf(
            filter.copy(query = "test/"),
            filter.copy(change = GitFileChange.DELETED),
            filter.copy(staged = false),
        )) {
            assertEquals(0, filterDiffFiles(files, comments, missing).count)
        }
        assertEquals(0, filterDiffFiles(files, emptyList(), filter).count)
        assertEquals(files.size, filterDiffFiles(files, comments, DiffTreeFilter()).count)
    }

    @Test
    fun renamedFileIsSearchableByBothPathsButSelectionRetainsTheActualStatusEntry() = runTest {
        val renamed = file("docs/新文件.md", GitFileChange.RENAMED, true, "old/原文件.md")
        val byPrevious = filterDiffFiles(listOf(renamed), emptyList(), DiffTreeFilter("old\\原文件"))
        val row = byPrevious.groups.getValue("docs").single()
        assertSame(renamed, row.file)
        assertTrue(row.matchedOldPath)
        val byName = filterDiffFiles(listOf(renamed), emptyList(), DiffTreeFilter("新文件"))
        assertFalse(byName.groups.getValue("docs").single().matchedOldPath)
    }

    @Test
    fun addedIncludesUntrackedButPreservesTheirStatusAndAllOtherKindsStaySeparate() = runTest {
        val files = GitFileChange.entries.map { file("${it.name}.md", it) }
        for (kind in GitFileChange.entries) {
            val result = filterDiffFiles(files, emptyList(), DiffTreeFilter(change = kind))
            val expected = if (kind == GitFileChange.ADDED) setOf(kind, GitFileChange.UNTRACKED) else setOf(kind)
            assertEquals(expected, result.groups.getValue(".").map { it.file.status }.toSet())
            assertEquals(expected.size, result.count)
        }
    }

    @Test
    fun pendingIntersectsPathKindSideAndAnnotationsWithoutRemovingReviewedFiles() = runTest {
        val files = listOf(unstaged, staged, file("src/ui/Else.kt"))
        val comments = listOf(first, first.copy(id = "local", staged = false))
        val filter = DiffTreeFilter("APP", GitFileChange.MODIFIED, annotatedOnly = true, pendingOnly = true)
        val reviewed = setOf(unstaged)
        val pending = filterDiffFiles(files, comments, filter, reviewed)
        val match = pending.groups.getValue("src/ui").single()
        assertEquals(1, pending.count)
        assertSame(staged, match.file)
        assertFalse(match.reviewed)
        assertEquals(1, match.annotations)
        assertEquals(0, filterDiffFiles(files, comments, filter.copy(staged = false), reviewed).count)
        val visible = filterDiffFiles(files, comments, filter.copy(pendingOnly = false), reviewed)
        assertEquals(2, visible.count)
        assertEquals(listOf(true, false), visible.groups.getValue("src/ui").map { it.reviewed })
        assertEquals(3, files.size)
        assertEquals(2, comments.size)
    }

    @Test
    fun deepListsKeepExactTotalsAndSameNamesUnderDifferentDirectories() = runTest {
        val files = (1..1_350).map { file("src/module-$it/App.kt", staged = it % 2 == 0) }
        val result = filterDiffFiles(files, emptyList(), DiffTreeFilter("app.kt", staged = true))
        assertEquals(675, result.count)
        assertEquals(675, result.groups.size)
        assertSame(files.last(), result.groups.getValue("src/module-1350").single().file)
        val reviewed = files.dropLast(1).toSet()
        val pending = filterDiffFiles(files, emptyList(), DiffTreeFilter(pendingOnly = true), reviewed)
        assertEquals(1, pending.count)
        assertSame(files.last(), pending.groups.values.single().single().file)
        assertEquals(files.lastIndex, nextPendingIndex(files, reviewed, 0))
    }
}

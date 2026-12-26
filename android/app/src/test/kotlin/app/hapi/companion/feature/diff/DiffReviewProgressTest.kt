package app.hapi.companion.feature.diff

import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class DiffReviewProgressTest {
    private val file = GitFileStatus("App.kt", "src", "src/App.kt", GitFileChange.MODIFIED, false, 1, 1)
    private val staged = file.copy(isStaged = true)
    private val progress = DiffReviewProgress()

    private fun patch(value: String) = """
        diff --git a/src/App.kt b/src/App.kt
        index 1234567..abcdef0 100644
        --- a/src/App.kt
        +++ b/src/App.kt
        @@ -1 +1 @@
        -old
        +$value
    """.trimIndent()

    private fun live(value: String) = parseLiveDiff(file.fullPath, null, patch(value))
    private fun read(target: GitFileStatus = file) = progress.Read(target).apply { attach() }

    @Test fun loadingDoesNotMarkAndExplicitToggleOnlyChangesTheExactSide() {
        val preview = live("first")
        val local = read()
        val saved = read(staged)
        assertFalse(saved.setReviewed(true))
        assertTrue(local.accept(preview.fingerprint))
        assertTrue(saved.accept(preview.fingerprint))
        assertTrue(progress.reviewed.isEmpty())
        assertTrue(saved.setReviewed(true))
        val snapshot = progress.reviewed
        assertEquals(setOf(staged), snapshot)
        local.setReviewed(true)
        assertEquals(setOf(file, staged), progress.reviewed)
        assertEquals(setOf(staged), snapshot)
        saved.setReviewed(false)
        assertEquals(setOf(file), progress.reviewed)
        assertTrue(DiffReviewProgress().reviewed.isEmpty())
    }

    @Test fun reloadingTheSamePatchKeepsOnlyAnExplicitMarkAndEqualLineCountsCannotResurrectIt() {
        val first = read()
        first.accept(live("first").fingerprint)
        first.setReviewed(true)
        first.detach()
        assertEquals(setOf(file), progress.reviewed)
        val replay = read()
        replay.accept(live("first").fingerprint)
        assertEquals(setOf(file), progress.reviewed)
        read().accept(live("other").fingerprint)
        assertTrue(progress.reviewed.isEmpty())
        assertFalse(first.setReviewed(true))
        read().accept(live("first").fingerprint)
        assertTrue(progress.reviewed.isEmpty())
    }

    @Test fun staleReadsCanNeitherOverwriteANewerMarkNorClearItOnFailure() {
        val older = read()
        val current = read()
        assertTrue(current.accept(live("fresh").fingerprint))
        assertTrue(current.setReviewed(true))
        assertFalse(older.accept(null))
        assertFalse(current.accept(null))
        older.detach()
        assertEquals(setOf(file), progress.reviewed)
        val offline = read()
        assertTrue(offline.accept(null))
        assertFalse(offline.setReviewed(true))
        assertFalse(current.setReviewed(true))
        assertTrue(progress.reviewed.isEmpty())
        val cancelled = read()
        cancelled.detach()
        assertFalse(cancelled.accept(live("late").fingerprint))
    }

    @Test fun identicalDisplayedHunksWithDifferentGitIndexOrLongLineContentDoNotShareAMark() {
        val first = patch("x".repeat(100_000) + "甲")
        val parsed = parseLiveDiff(file.fullPath, null, first)
        val another = parseLiveDiff(file.fullPath, null, first.replace("abcdef0", "abcdef1"))
        val changed = parseLiveDiff(file.fullPath, null, first.dropLast(1) + "乙")
        assertEquals(parsed.diffs, another.diffs)
        val fingerprint = assertNotNull(parsed.fingerprint)
        assertTrue(fingerprint.length < 64)
        assertNotEquals(fingerprint, another.fingerprint)
        assertNotEquals(fingerprint, changed.fingerprint)
    }

    @Test fun emptyBinaryIncompleteOrMismatchedPreviewsCannotBeMarked() {
        val patch = patch("change")
        val header = "diff --git a/src/App.kt b/src/App.kt\n"
        for (raw in listOf(
            "", header, header + "Binary files a/src/App.kt and b/src/App.kt differ",
            header + "GIT binary patch", patch.replace("src/App.kt", "other/App.kt"),
            patch.replace("@@ -1 +1 @@", "@@ -1,4 +1,4 @@"),
            header + "@@ -1 +1 @@\n context", "$patch\n$patch",
        )) {
            val preview = parseLiveDiff(file.fullPath, null, raw)
            assertNull(preview.fingerprint)
            val current = read()
            current.accept(preview.fingerprint)
            assertFalse(current.setReviewed(true))
        }
        assertTrue(progress.reviewed.isEmpty())
    }

    @Test fun pureRenameAndModeOnlyChangesAreReviewableWhenGitConfirmsThem() {
        val rename = """
            diff --git a/src/Old.kt b/src/App.kt
            similarity index 100%
            rename from src/Old.kt
            rename to src/App.kt
        """.trimIndent()
        val original = "src/Old.kt"
        assertNotNull(parseLiveDiff(file.fullPath, original, rename).fingerprint)
        assertNull(parseLiveDiff(file.fullPath, original, rename.replace("100%", "82%")).fingerprint)
        assertNull(parseLiveDiff(file.fullPath, original, "$rename\nGIT binary patch").fingerprint)
        assertNull(parseLiveDiff(file.fullPath, "src/Other.kt", rename).fingerprint)
        assertNull(parseLiveDiff(file.fullPath, null, rename).fingerprint)
        val mode = "diff --git a/src/App.kt b/src/App.kt\nold mode 100644\nnew mode 100755"
        assertNotNull(parseLiveDiff(file.fullPath, null, mode).fingerprint)
    }

    @Test fun recentPreviewsRespectBothLimitsAndNeverRetainFailuresOrOversizeBodies() {
        val cache = RecentDiffPreviews(maxEntries = 2, byteBudget = 1_000)
        val body = live("first").copy(estimatedBytes = 450)
        val third = file.copy(fullPath = "src/Other.kt")
        cache.put(file, body)
        cache.put(staged, body)
        assertSame(body, cache[file])
        cache.put(third, body)
        assertNull(cache[staged])
        assertSame(body, cache[file])
        cache.put(third, body.copy(estimatedBytes = 700))
        assertNull(cache[file])
        assertNotNull(cache[third])
        cache.put(third, body.copy(estimatedBytes = 1_001))
        assertNull(cache[third])
        cache.put(staged, body.copy(error = "offline"))
        assertNull(cache[staged])
        cache.put(file, live("x".repeat(2_000)))
        assertNull(cache[file])
    }

    @Test fun largeFileListsKeepOnlySmallMarksIndependentOfTheParsedPreviewCache() {
        val cache = RecentDiffPreviews(maxEntries = 2)
        val patch = live("one")
        val files = List(2_000) { file.copy(fullPath = "src/$it.kt") }
        for (item in files) {
            val live = read(item)
            cache.put(item, patch)
            live.accept(patch.fingerprint)
            assertTrue(live.setReviewed(true))
            live.detach()
        }
        assertEquals(2_000, progress.reviewed.size)
        assertNull(cache[files.first()])
        assertNull(nextPendingIndex(files, progress.reviewed, files.lastIndex))
        read(files.first()).accept(null)
        assertEquals(0, nextPendingIndex(files, progress.reviewed, files.lastIndex))
    }

    @Test fun nextWalksTheCurrentScopeWrapsAndNeverSelectsTheCurrentItem() {
        val other = file.copy(fullPath = "src/Other.kt")
        val list = listOf(file, staged, other)
        assertEquals(1, nextPendingIndex(list, emptySet(), 0))
        assertEquals(2, nextPendingIndex(list, setOf(staged), 0))
        assertEquals(0, nextPendingIndex(list, setOf(staged, other), 2))
        assertNull(nextPendingIndex(list, setOf(staged, other), 0))
        assertNull(nextPendingIndex(list, list.toSet(), 1))
        assertNull(nextPendingIndex(listOf(staged), emptySet(), 0))
        assertNull(nextPendingIndex(emptyList(), emptySet(), 0))
        assertNull(nextPendingIndex(list, emptySet(), -1))
    }
}

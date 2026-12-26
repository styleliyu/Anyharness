package app.hapi.companion.feature.diff

import app.hapi.companion.feature.files.RENAME_CHANGED
import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.UnifiedDiffParser
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertSame
import kotlin.test.assertTrue

class DiffFileDetailsTest {
    private fun renamed(source: String, destination: String) = GitFileStatus(
        fileName = destination.substringAfterLast('/'), filePath = destination.substringBeforeLast('/', ""),
        fullPath = destination, status = GitFileChange.RENAMED, isStaged = true,
        linesAdded = 0, linesRemoved = 0, oldPath = source,
    )

    private val document = renamed("before/旧 文档.txt", "after/新 文档.txt")
    private val renameOnly = """
        diff --git a/before/旧 文档.txt b/after/新 文档.txt
        similarity index 100%
        rename from before/旧 文档.txt
        rename to after/新 文档.txt
    """.trimIndent()

    @Test
    fun unchangedContentRequiresTheSameRenamePairAndFullSimilarity() {
        val parsed = UnifiedDiffParser.parse(renameOnly)
        assertEquals(listOf(DiffSection.Notice("内容未变")), reviewSections(document, parsed))
        val renamedAgain = document.copy(fullPath = "after/下一个名字.txt")
        val unrelatedSource = document.copy(oldPath = "before/另一个文档.txt")
        for (status in listOf(renamedAgain, unrelatedSource)) {
            val result = assertIs<DiffSection.Notice>(reviewSections(status, parsed).single())
            assertEquals(RENAME_CHANGED, result.text)
        }
    }

    @Test
    fun renameWithChangesReturnsTheExactGitPatchWithoutSynthesizingAFullAddition() {
        val source = renamed("before/Start.kt", "after/End.kt")
        val parsed = UnifiedDiffParser.parse("""
            diff --git a/before/Start.kt b/after/End.kt
            similarity index 77%
            rename from before/Start.kt
            rename to after/End.kt
            index 4603c49..71b9db5 100644
            --- a/before/Start.kt
            +++ b/after/End.kt
            @@ -1,5 +1,5 @@
             first line
             second line
            -before value
            +after value
             fourth line
             fifth line
        """.trimIndent())
        val patch = assertIs<DiffSection.Patch>(reviewSections(source, parsed).single()).diff
        assertSame(parsed.single(), patch)
        assertEquals(1, patch.additions)
        assertEquals(1, patch.deletions)
        assertEquals("after/End.kt", patch.displayPath)
    }

    @Test
    fun binaryRenameIsNotReportedAsUnchanged() {
        val source = renamed("before/a.bin", "after/b.bin")
        val parsed = UnifiedDiffParser.parse("""
            diff --git a/before/a.bin b/after/b.bin
            similarity index 79%
            rename from before/a.bin
            rename to after/b.bin
            index c866266..072ceae 100644
            Binary files a/before/a.bin and b/after/b.bin differ
        """.trimIndent())
        val notice = assertIs<DiffSection.Notice>(reviewSections(source, parsed).single())
        assertTrue(notice.text.contains("二进制"))
        assertFalse(notice.text.contains("内容未变"))
    }

    @Test
    fun missingMetadataTruncatedHunksAndUnrelatedResultsDoNotExposeAnnotationTargets() {
        val addition = """
            diff --git a/after/新 文档.txt b/after/新 文档.txt
            new file mode 100644
            --- /dev/null
            +++ b/after/新 文档.txt
            @@ -0,0 +1 @@
            +whole file
        """.trimIndent()
        for (raw in listOf(
            "", renameOnly.replace("similarity index 100%", ""),
            renameOnly.replace("100%", "65%"),
            "$renameOnly\n@@ -1 +1 @@\n same",
            addition, "$renameOnly\n$addition",
        )) {
            val notice = assertIs<DiffSection.Notice>(reviewSections(document, UnifiedDiffParser.parse(raw)).single())
            assertFalse(notice.text.contains("内容未变"))
        }
    }

    @Test
    fun emptyChangesUntrackedFilesAndModeOnlyChangesRemainDistinct() {
        val ordinary = document.copy(status = GitFileChange.MODIFIED, oldPath = null)
        val empty = assertIs<DiffSection.Notice>(reviewSections(ordinary, emptyList()).single())
        val untracked = assertIs<DiffSection.Notice>(
            reviewSections(ordinary.copy(status = GitFileChange.UNTRACKED), emptyList()).single(),
        )
        val mode = UnifiedDiffParser.parse("diff --git a/x b/x\nold mode 100644\nnew mode 100755")
        assertTrue(empty.text.contains("没有可显示的文本改动"))
        assertTrue(untracked.text.contains("未跟踪"))
        assertEquals(listOf(DiffSection.Notice("文件模式 100644 → 100755")), reviewSections(ordinary, mode))
    }
}

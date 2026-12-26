package app.hapi.companion.feature.diff

import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.GitStatusParser
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class SessionDiffReviewTest {
    @Test
    fun `collects last turn paths from Edit tool calls scoped after latest user message`() {
        val blocks = listOf(
            UserTextBlock("u1", null, 1L, 1L, "first", null, null, null, null),
            ToolCallBlock(
                id = "t1", localId = null, createdAt = 2L, invokedAt = 2L,
                tool = ChatToolCall(
                    id = "call-1",
                    name = "Edit",
                    state = "completed",
                    input = buildJsonObject { put("file_path", "/repo/old.kt") },
                    description = null,
                    createdAt = 2L,
                ),
                children = emptyList(), meta = null,
            ),
            UserTextBlock("u2", null, 3L, 3L, "second", null, null, null, null),
            ToolCallBlock(
                id = "t2", localId = null, createdAt = 4L, invokedAt = 4L,
                tool = ChatToolCall(
                    id = "call-2",
                    name = "Edit",
                    state = "completed",
                    input = buildJsonObject { put("file_path", "/repo/src/New.kt") },
                    description = null,
                    createdAt = 4L,
                ),
                children = emptyList(), meta = null,
            ),
        )
        val paths = DiffScopeCollector.collectLastTurnPaths(blocks, basePath = "/repo", uncommitted = null)
        assertEquals(setOf("src/New.kt"), paths)
    }

    @Test
    fun `falls back to uncommitted files when last turn has no file tools`() {
        val status = GitStatusParser.buildGitStatusFiles(
            statusOutput = "# branch.head main\n1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt\n",
            unstagedDiffOutput = "3\t1\tsrc/App.kt\n",
            stagedDiffOutput = "",
        )
        val paths = DiffScopeCollector.collectLastTurnPaths(emptyList(), basePath = "/repo", uncommitted = status)
        assertEquals(setOf("src/App.kt"), paths)
    }

    @Test
    fun `last turn matches whole path suffixes without traversing every changed path for each miss`() {
        val turns = (0 until 3_000).mapTo(mutableSetOf()) { "app/module-$it/Other.kt" }
        turns += "lib/Shared.kt"
        turns += "worker/src/Visible.kt"
        var traversals = 0
        val observed = object : Set<String> by turns {
            override fun iterator(): Iterator<String> {
                traversals++
                return turns.iterator()
            }
        }
        fun file(path: String) = GitFileStatus(
            path.substringAfterLast('/'), path.substringBeforeLast('/', ""), path, GitFileChange.MODIFIED,
            isStaged = false, linesAdded = 1, linesRemoved = 0,
        )
        val expected = listOf("app/module-5/Other.kt", "deep/lib/Shared.kt", "src/Visible.kt").map(::file)
        val files = expected + file("otherlib/Shared.kt") + List(3_000) { file("new/$it.kt") }
        assertEquals(
            expected,
            DiffScopeCollector.filterFilesForScope(files, DiffScope.LAST_TURN, observed, "/repo"),
        )
        assertEquals(1, traversals)
    }

    @Test
    fun `formats single and multi-file review annotations cleanly`() {
        val c1 = DiffReviewComment("1", "src/App.kt", 10, 12, "+val x = 1", "改成常量")
        val c2 = DiffReviewComment("2", "src/Net.kt", 42, 42, "-timeout = 30", "加大超时")
        val single = DiffReviewFormatter.formatSingle(c1)
        assertTrue(single.contains("`src/App.kt:L10-L12`"))
        assertTrue(single.contains("改成常量"))

        val batch = DiffReviewFormatter.formatBatch(listOf(c1, c2))
        assertTrue(batch.contains("2 条代码审查意见"))
        assertTrue(batch.contains("1. `src/App.kt:L10-L12`"))
        assertTrue(batch.contains("2. `src/Net.kt:L42`"))
    }
}

package app.hapi.companion.feature.diff

import app.hapi.companion.feature.files.FilePreviewCache
import app.hapi.companion.feature.files.FilesGateway
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.ListDirectoryResponse
import java.io.File
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class SessionDiffModelsTest {
    private class CountingFilesGateway(
        var status: GitCommandResponse = GitCommandResponse(
            success = true,
            stdout = "# branch.head main\n1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt\n",
        ),
        var unstagedNumstat: GitCommandResponse = GitCommandResponse(success = true, stdout = "3\t1\tsrc/App.kt\n"),
        var stagedNumstat: GitCommandResponse = GitCommandResponse(success = true, stdout = ""),
        var diffResponse: GitCommandResponse = GitCommandResponse(
            success = true,
            stdout = """
                diff --git a/src/App.kt b/src/App.kt
                index 1111111..2222222 100644
                --- a/src/App.kt
                +++ b/src/App.kt
                @@ -1,2 +1,2 @@
                -val a = 1
                +val a = 2
            """.trimIndent(),
        ),
    ) : FilesGateway {
        var diffCalls = 0
        val origins = mutableListOf<String?>()
        override suspend fun gitStatus(sessionId: String): GitCommandResponse = status
        override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse =
            if (staged) stagedNumstat else unstagedNumstat
        override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse {
            diffCalls += 1
            origins += originalPath
            return diffResponse
        }
        override suspend fun readFile(sessionId: String, path: String) = FileReadResponse(success = false)
        override suspend fun searchFiles(sessionId: String, query: String, limit: Int) = FileSearchResponse(success = false)
        override suspend fun listDirectory(sessionId: String, path: String?) = ListDirectoryResponse(success = false)
    }

    @Test
    fun `git failures do not put diagnostics or credentials in the panel`() = runTest {
        val diagnostic = "java.lang.Exception requestId=internal\nhttps://example.invalid/?token=sample"
        val gateway = CountingFilesGateway(
            status = GitCommandResponse(false, stderr = diagnostic),
            diffResponse = GitCommandResponse(false, error = diagnostic),
        )
        assertEquals("无法读取 Git 状态，请刷新后重试。", fetchSessionGitChanges(gateway, "s").second)
        val diff = fetchSessionFileDiff(gateway, null, "s", "src/App.kt", false)
        assertNull(diff.diffs)
        assertNull(diff.fingerprint)
        assertEquals("无法读取文件改动，请刷新后重试。", diff.error)
    }

    @Test
    fun `fetchSessionGitChanges parses status and numstat through FilesGateway`() = runTest {
        val gateway = CountingFilesGateway()
        val (status, err) = fetchSessionGitChanges(gateway, "sess-1")
        assertNull(err)
        assertNotNull(status)
        assertEquals("main", status!!.branch)
        assertEquals(1, status.totalUnstaged)
        assertEquals("src/App.kt", status.unstagedFiles.single().fullPath)
        assertEquals(3, status.unstagedFiles.single().linesAdded)
        assertEquals(1, status.unstagedFiles.single().linesRemoved)
    }

    @Test
    fun `only a matching rename can populate the two-path diff cache`() = runTest {
        val gateway = CountingFilesGateway()
        val scope = "workspace-rename-with-edits"
        suspend fun load(source: String?) = fetchSessionFileDiff(
            gateway, scope, "rename", "src/App.kt", true, originalPath = source,
        )
        assertEquals(1, load(null).diffs?.single()?.additions)
        assertNull(load("src/Old.kt").diffs)
        gateway.diffResponse = GitCommandResponse(success = true, stdout = """
            diff --git a/src/Old.kt b/src/App.kt
            similarity index 90%
            rename from src/Old.kt
            rename to src/App.kt
            --- a/src/Old.kt
            +++ b/src/App.kt
            @@ -1 +1 @@
            -old
            +new
        """.trimIndent())
        assertEquals(1, load("src/Old.kt").diffs?.single()?.deletions)
        assertNull(load("elsewhere.kt").diffs)
        assertEquals("src/Old.kt", load("src/Old.kt").diffs?.single()?.oldPath)
        assertEquals(listOf(null, "src/Old.kt", "src/Old.kt", "elsewhere.kt"), gateway.origins)
    }

    @Test
    fun `fetchSessionFileDiff reuses FilePreviewCache and bypasses cache on forceRefresh`() = runTest {
        val tempDir: File = createTempDirectory("diff-cache-test").toFile()
        try {
            FilePreviewCache.clear(null, overrideDir = tempDir)
            val gateway = CountingFilesGateway()

            val (first, err1) = fetchSessionFileDiff(
                gateway = gateway,
                hubUrl = "http://127.0.0.1:3006",
                sessionId = "sess-cache",
                path = "src/App.kt",
                staged = false,
                cacheDirOverride = tempDir,
            )
            assertNull(err1)
            assertEquals(1, first?.size)
            assertEquals(1, gateway.diffCalls)

            val (second, err2) = fetchSessionFileDiff(
                gateway = gateway,
                hubUrl = "http://127.0.0.1:3006",
                sessionId = "sess-cache",
                path = "src/App.kt",
                staged = false,
                cacheDirOverride = tempDir,
            )
            assertNull(err2)
            assertEquals(1, second?.size)
            assertEquals("Cached diff should skip redundant RPC", 1, gateway.diffCalls)

            val (refreshed, err3) = fetchSessionFileDiff(
                gateway = gateway,
                hubUrl = "http://127.0.0.1:3006",
                sessionId = "sess-cache",
                path = "src/App.kt",
                staged = false,
                forceRefresh = true,
                cacheDirOverride = tempDir,
            )
            assertNull(err3)
            assertEquals(1, refreshed?.size)
            assertEquals("forceRefresh should bypass cache", 2, gateway.diffCalls)
        } finally {
            FilePreviewCache.clear(null, overrideDir = tempDir)
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `only a complete live response supplies proof for the viewed checkbox`() = runTest {
        val gateway = CountingFilesGateway()
        gateway.diffResponse = GitCommandResponse(
            true, stdout = "diff --git a/src/App.kt b/src/App.kt\n--- a/src/App.kt\n+++ b/src/App.kt\n@@ -1 +1 @@\n-old\n+current",
        )
        suspend fun load(force: Boolean) = fetchSessionFileDiff(
            gateway, "review-snapshot", "session", "src/App.kt", staged = false, forceRefresh = force,
        )
        val live = load(true)
        assertNotNull(live.fingerprint)
        val cached = load(false)
        assertEquals(live.diffs, cached.diffs)
        assertNull(cached.fingerprint)
        gateway.diffResponse = GitCommandResponse(false, error = "offline")
        val failed = load(true)
        assertEquals(live.diffs, failed.diffs)
        assertEquals("暂时无法连接电脑，请检查网络和电脑连接后重试。", failed.error)
        assertNull(failed.fingerprint)
        assertEquals(2, gateway.diffCalls)
    }

    @Test
    fun `unknown workspace skips all cache reads and writes`() = runTest {
        val tempDir = createTempDirectory("diff-no-workspace").toFile()
        try {
            val gateway = CountingFilesGateway()
            repeat(2) {
                val (diff, error) = fetchSessionFileDiff(
                    gateway, null, "s", "src/App.kt", false, cacheDirOverride = tempDir,
                )
                assertNull(error)
                assertEquals("src/App.kt", diff?.single()?.displayPath)
            }
            assertEquals(2, gateway.diffCalls)
            assertEquals(0, FilePreviewCache.stats(File(tempDir, "file_preview_cache")).fileCount)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `staged and unstaged revisions and different workspaces never share a cached diff`() = runTest {
        val tempDir = createTempDirectory("diff-workspaces").toFile()
        try {
            val gateway = CountingFilesGateway()
            val original = requireNotNull(gateway.diffResponse.stdout)
            suspend fun read(scope: String, staged: Boolean, refresh: Boolean = false): String? {
                val (diff, error) = fetchSessionFileDiff(
                    gateway, scope, "s", "src/App.kt", staged,
                    cacheDirOverride = tempDir, forceRefresh = refresh,
                )
                assertNull(error)
                return diff?.single()?.hunks?.single()?.lines?.last()?.text
            }
            assertEquals("val a = 2", read("worktree-a", false))
            gateway.diffResponse = gateway.diffResponse.copy(stdout = original.replace("= 2", "= 3"))
            assertEquals("val a = 3", read("worktree-a", true))
            gateway.diffResponse = gateway.diffResponse.copy(stdout = original.replace("= 2", "= 4"))
            assertEquals("val a = 4", read("worktree-b", false))
            assertEquals("val a = 2", read("worktree-a", false))
            assertEquals("val a = 3", read("worktree-a", true))
            assertEquals("val a = 4", read("worktree-a", false, refresh = true))
            assertEquals("val a = 4", read("worktree-a", false))
            assertEquals(4, gateway.diffCalls)
            gateway.diffResponse = GitCommandResponse(false, error = "offline")
            val (cached, reason) = fetchSessionFileDiff(
                gateway, "worktree-a", "s", "src/App.kt", true, forceRefresh = true, cacheDirOverride = tempDir,
            )
            assertEquals("暂时无法连接电脑，请检查网络和电脑连接后重试。", reason)
            assertEquals("val a = 3", cached?.single()?.hunks?.single()?.lines?.last()?.text)
            val (unknown, missing) = fetchSessionFileDiff(
                gateway, null, "s", "src/App.kt", true, forceRefresh = true, cacheDirOverride = tempDir,
            )
            assertEquals("暂时无法连接电脑，请检查网络和电脑连接后重试。", missing)
            assertNull(unknown)
        } finally {
            FilePreviewCache.clear(null, overrideDir = tempDir)
            tempDir.deleteRecursively()
        }
    }
}

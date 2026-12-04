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
        override suspend fun gitStatus(sessionId: String): GitCommandResponse = status
        override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse =
            if (staged) stagedNumstat else unstagedNumstat
        override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?): GitCommandResponse {
            diffCalls += 1
            return diffResponse
        }
        override suspend fun readFile(sessionId: String, path: String) = FileReadResponse(success = false)
        override suspend fun searchFiles(sessionId: String, query: String, limit: Int) = FileSearchResponse(success = false)
        override suspend fun listDirectory(sessionId: String, path: String?) = ListDirectoryResponse(success = false)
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
}

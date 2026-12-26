package app.hapi.companion.feature.files

import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.ListDirectoryResponse
import java.io.File
import java.nio.file.Files
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FilePreviewCacheTest {
    private lateinit var tempDir: File

    @Before
    fun setUp() {
        tempDir = Files.createTempDirectory("anyharness-file-cache-test").toFile()
        FilePreviewCache.clear(null, tempDir)
    }

    @After
    fun tearDown() {
        FilePreviewCache.clear(null, tempDir)
        tempDir.deleteRecursively()
    }

    @Test
    fun `reopening cached file renders immediately before network responds and refreshes silently`() = runTest {
        val hubUrl = "http://127.0.0.1:3006"
        val path = "docs/anyharness/README.md"
        val initialText = "# AnyHarness v0.5.0"
        val updatedText = "# AnyHarness v0.5.0 Updated"

        val firstGateway = StubFilesGateway(
            fileResponse = {
                FileReadResponse(
                    success = true,
                    content = Base64.getEncoder().encodeToString(initialText.toByteArray()),
                    size = initialText.length.toLong(),
                    modified = 1000L,
                )
            },
        )
        val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
        val firstVm = FileViewerViewModel(
            sessionId = "s1",
            path = path,
            initialStaged = false,
            initialMode = ViewerMode.FILE,
            focusLine = null,
            gateway = firstGateway,
            scope = this,
            cacheHubUrl = hubUrl,
            cacheDirOverride = tempDir,
            ioDispatcher = dispatcher,
            computeDispatcher = dispatcher,
        )
        firstVm.start()
        advanceUntilIdle()
        assertEquals(initialText, (firstVm.state.value.content as FileContentUiState.Text).text)

        val stats = FilePreviewCache.stats(File(tempDir, "file_preview_cache"))
        assertTrue("expected cached files on disk", stats.fileCount >= 1)
        assertTrue("expected non-zero cached bytes", stats.totalBytes > 0L)

        // Second open with a suspended network request must show cached text in 0ms!
        val gate = CompletableDeferred<Unit>()
        val secondGateway = StubFilesGateway(
            fileResponse = {
                gate.await()
                FileReadResponse(
                    success = true,
                    content = Base64.getEncoder().encodeToString(updatedText.toByteArray()),
                    size = updatedText.length.toLong(),
                    modified = 2000L,
                )
            },
        )
        val secondVm = FileViewerViewModel(
            sessionId = "s1",
            path = path,
            initialStaged = false,
            initialMode = ViewerMode.FILE,
            focusLine = null,
            gateway = secondGateway,
            scope = this,
            cacheHubUrl = hubUrl,
            cacheDirOverride = tempDir,
            ioDispatcher = dispatcher,
            computeDispatcher = dispatcher,
        )
        secondVm.start()
        runCurrent()
        assertEquals(
            "expected instant cache hit before network completion",
            initialText,
            (secondVm.state.value.content as FileContentUiState.Text).text,
        )

        // Complete background refresh -> content updates cleanly.
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(updatedText, (secondVm.state.value.content as FileContentUiState.Text).text)

        // Clear removes both memory and disk cache.
        FilePreviewCache.clear(null, tempDir)
        assertEquals(0, FilePreviewCache.stats(File(tempDir, "file_preview_cache")).fileCount)
    }

    private class StubFilesGateway(
        private val fileResponse: suspend () -> FileReadResponse,
    ) : FilesGateway {
        override suspend fun gitStatus(sessionId: String): GitCommandResponse =
            GitCommandResponse(success = true, stdout = "")

        override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse =
            GitCommandResponse(success = true, stdout = "")

        override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse =
            GitCommandResponse(success = true, stdout = "")

        override suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse =
            ListDirectoryResponse(success = true, entries = emptyList())

        override suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse =
            FileSearchResponse(success = true, files = emptyList())

        override suspend fun readFile(sessionId: String, path: String): FileReadResponse = fileResponse()
    }
}

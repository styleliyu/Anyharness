@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.files

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.GitCommandResponse
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext

class FileViewerViewModelTest {

    private fun TestScope.buildViewModel(
        gateway: FilesGateway,
        path: String = "src/app.ts",
        staged: Boolean? = null,
        mode: ViewerMode? = null,
        line: Int? = null,
        originalPath: String? = null,
    ): FileViewerViewModel {
        val dispatcher = StandardTestDispatcher(testScheduler)
        return FileViewerViewModel(
            sessionId = "s1",
            path = path,
            initialStaged = staged,
            originalPath = originalPath,
            initialMode = mode,
            focusLine = line,
            gateway = gateway,
            scope = CoroutineScope(SupervisorJob() + dispatcher),
            ioDispatcher = dispatcher,
            computeDispatcher = dispatcher,
        )
    }

    private fun b64(text: String): String = Base64.getEncoder().encodeToString(text.toByteArray())

    private val sampleDiff = """
        diff --git a/src/app.ts b/src/app.ts
        --- a/src/app.ts
        +++ b/src/app.ts
        @@ -1,2 +1,2 @@
         keep
        -old
        +new
    """.trimIndent()

    @Test
    fun `a renamed file only sends the original path on the matching diff side`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = """
                diff --git a/src/旧.ts b/src/app.ts
                similarity index 100%
                rename from src/旧.ts
                rename to src/app.ts
            """.trimIndent())
        }
        val viewer = buildViewModel(gateway, staged = true, mode = ViewerMode.DIFF, originalPath = "src/旧.ts")
        viewer.start()
        advanceUntilIdle()
        val renamed = assertIs<DiffUiState.Ready>(viewer.state.value.diff).files.single()
        assertEquals("src/旧.ts", renamed.oldPath)
        assertEquals(0, renamed.additions)
        gateway.diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff)
        viewer.setStaged(false)
        advanceUntilIdle()
        assertIs<DiffUiState.Ready>(viewer.state.value.diff)
        viewer.setStaged(true)
        advanceUntilIdle()
        assertEquals(RENAME_CHANGED, assertIs<DiffUiState.Failed>(viewer.state.value.diff).message)
        assertEquals(listOf("src/旧.ts", null, "src/旧.ts"), gateway.diffOrigins)
    }

    @Test
    fun `parses the diff and stays in diff mode`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff)
            readFileResult = FileReadResponse(success = true, content = b64("keep\nnew\n"))
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val state = viewModel.state.value
        assertEquals(ViewerMode.DIFF, state.mode)
        val diff = assertIs<DiffUiState.Ready>(state.diff)
        assertEquals("src/app.ts", diff.files.single().displayPath)
        assertEquals(1, diff.files.single().additions)
        assertEquals(listOf<Pair<String, Boolean?>>("src/app.ts" to false), gateway.diffFileCalls)
    }

    @Test
    fun `empty diff auto-falls back to file mode`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = "")
            readFileResult = FileReadResponse(success = true, content = b64("hello"))
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val state = viewModel.state.value
        assertEquals(ViewerMode.FILE, state.mode)
        assertEquals(DiffUiState.Empty, state.diff)
        val text = assertIs<FileContentUiState.Text>(state.content)
        assertEquals("hello", text.text)
        assertEquals("ts", text.language)
        assertEquals(false, text.isMarkdown)
    }

    @Test
    fun `failed diff auto-falls back to file mode with a useful Git hint`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = false, error = "not a repo")
            readFileResult = FileReadResponse(success = true, content = b64("x"))
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        assertEquals(ViewerMode.FILE, viewModel.state.value.mode)
        assertEquals("当前目录不是 Git 仓库，请切换到项目所在的窗口。", assertIs<DiffUiState.Failed>(viewModel.state.value.diff).message)
    }

    @Test
    fun `explicit file mode from the route disables auto behavior`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff)
            readFileResult = FileReadResponse(success = true, content = b64("body"))
        }
        val viewModel = buildViewModel(gateway, mode = ViewerMode.FILE, line = 12)
        viewModel.start()
        advanceUntilIdle()

        assertEquals(ViewerMode.FILE, viewModel.state.value.mode)
        assertEquals(12, viewModel.state.value.focusLine)
        // The diff still loaded, so the user can flip to it.
        assertIs<DiffUiState.Ready>(viewModel.state.value.diff)
    }

    @Test
    fun `staged toggle reloads the diff for the other side`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff)
            readFileResult = FileReadResponse(success = true, content = b64("x"))
        }
        val viewModel = buildViewModel(gateway, staged = false)
        viewModel.start()
        advanceUntilIdle()

        viewModel.setStaged(true)
        advanceUntilIdle()

        assertEquals(
            listOf<Pair<String, Boolean?>>("src/app.ts" to false, "src/app.ts" to true),
            gateway.diffFileCalls,
        )
        assertTrue(viewModel.state.value.staged)
        // Same side again is a no-op.
        viewModel.setStaged(true)
        advanceUntilIdle()
        assertEquals(2, gateway.diffFileCalls.size)
    }

    @Test
    fun `chat location opens source even without an explicit mode`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff)
            readFileResult = FileReadResponse(success = true, content = b64("first\nsecond"))
        }
        val viewer = buildViewModel(gateway, line = 2)
        viewer.start()
        advanceUntilIdle()
        assertEquals(ViewerMode.FILE, viewer.state.value.mode)
        assertEquals(2, viewer.state.value.focusLine)
        assertIs<DiffUiState.Ready>(viewer.state.value.diff)
    }

    @Test
    fun `large source cutoff counts each CRLF pair as one line break`() {
        fun text(source: String) = FileContentUiState.Text(source, "txt", false)
        assertEquals(false, text("\r\n".repeat(1_999)).preferReader)
        assertTrue(text("\r\n".repeat(2_000)).preferReader)
        assertTrue(text("\r".repeat(2_000)).preferReader)
        assertEquals(false, text("x".repeat(8_192)).preferReader)
        assertTrue(text("x".repeat(8_193)).preferReader)
    }

    @Test
    fun `save uses the selected snapshot once even when a refresh finishes during the picker`() = runTest {
        val gateway = FakeFilesGateway().apply {
            readFileResult = FileReadResponse(success = true, content = b64("original"))
        }
        val viewer = buildViewModel(gateway)
        viewer.start()
        advanceUntilIdle()
        val displayed = viewer.state.value
        assertTrue(viewer.beginSave(displayed))
        assertEquals(false, viewer.beginSave(displayed))
        gateway.readFileResult = FileReadResponse(success = true, content = b64("replacement"))
        viewer.refresh()
        advanceUntilIdle()
        assertEquals("original", viewer.takeSaveBytes()?.decodeToString())
        assertEquals(null, viewer.takeSaveBytes())
        assertEquals(false, viewer.beginSave(displayed))
        assertTrue(viewer.beginSave(viewer.state.value))
        assertEquals("replacement", viewer.takeSaveBytes()?.decodeToString())
    }

    @Test
    fun `save checks declared and actual sizes`() {
        val aboveLimit = 10 * 1024 * 1024 + 1
        val file = FileViewerUiState("test", "test", ViewerMode.FILE, false)
        assertEquals(false, file.canSave)
        assertTrue(file.copy(rawBytes = ByteArray(0)).canSave)
        assertEquals(false, file.copy(rawBytes = ByteArray(1), sizeBytes = aboveLimit.toLong()).canSave)
        assertEquals(false, file.copy(rawBytes = ByteArray(aboveLimit), sizeBytes = 1L).canSave)
    }

    @Test
    fun `large markdown opens in the bounded source reader and honors a preview choice`() = runTest {
        val gateway = FakeFilesGateway().apply {
            readFileResult = FileReadResponse(success = true, content = b64("a".repeat(150_000)))
        }
        val viewer = buildViewModel(gateway, path = "README.md")
        viewer.start()
        advanceUntilIdle()
        assertTrue(assertIs<FileContentUiState.Text>(viewer.state.value.content).preferReader)
        assertEquals(false, viewer.state.value.markdownPreview)
        viewer.setMarkdownPreview(true)
        viewer.refresh()
        advanceUntilIdle()
        assertTrue(viewer.state.value.markdownPreview)
        assertEquals(150_000, viewer.state.value.rawBytes?.size)
    }

    @Test
    fun `choosing an empty diff side clears the old diff and keeps the selection`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff)
        }
        val viewer = buildViewModel(gateway)
        viewer.start()
        advanceUntilIdle()
        gateway.diffFileResult = GitCommandResponse(success = true, stdout = "")
        viewer.setStaged(true)
        assertEquals(DiffUiState.Loading, viewer.state.value.diff)
        advanceUntilIdle()
        assertEquals(DiffUiState.Empty, viewer.state.value.diff)
        assertEquals(ViewerMode.DIFF, viewer.state.value.mode)
        assertTrue(viewer.state.value.staged)
    }

    @Test
    fun `late failed requests cannot overwrite refreshed text or the selected diff`() = runTest {
        val gate = CompletableDeferred<Unit>()
        var loads = 0
        val gateway = object : FilesGateway by FakeFilesGateway() {
            override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse {
                if (staged != true) {
                    withContext(NonCancellable) { gate.await() }
                    return GitCommandResponse(success = false, error = "obsolete side")
                }
                return GitCommandResponse(success = true, stdout = sampleDiff)
            }

            override suspend fun readFile(sessionId: String, path: String): FileReadResponse {
                if (loads++ == 0) {
                    withContext(NonCancellable) { gate.await() }
                    error("obsolete error")
                }
                return FileReadResponse(success = true, content = b64("fresh"))
            }
        }
        val viewer = buildViewModel(gateway)
        viewer.start()
        runCurrent()
        viewer.setStaged(true)
        viewer.refresh()
        runCurrent()
        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(viewer.state.value.staged)
        assertIs<DiffUiState.Ready>(viewer.state.value.diff)
        assertEquals("fresh", assertIs<FileContentUiState.Text>(viewer.state.value.content).text)
    }

    @Test
    fun `markdown files flag markdown and default to preview`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = "")
            readFileResult = FileReadResponse(success = true, content = b64("# Title"), size = 7, modified = 123L)
        }
        val viewModel = buildViewModel(gateway, path = "README.md")
        viewModel.start()
        advanceUntilIdle()

        val state = viewModel.state.value
        assertTrue(assertIs<FileContentUiState.Text>(state.content).isMarkdown)
        assertTrue(state.markdownPreview)
        assertEquals(7L, state.sizeBytes)
        assertEquals(123L, state.modifiedAt)

        viewModel.setMarkdownPreview(false)
        assertEquals(false, viewModel.state.value.markdownPreview)
    }

    @Test
    fun `image extensions decode to image content`() = runTest {
        val bytes = byteArrayOf(1, 2, 3, 4)
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = "")
            readFileResult = FileReadResponse(
                success = true,
                content = Base64.getEncoder().encodeToString(bytes),
            )
        }
        val viewModel = buildViewModel(gateway, path = "assets/logo.PNG")
        viewModel.start()
        advanceUntilIdle()

        val image = assertIs<FileContentUiState.Image>(viewModel.state.value.content)
        assertEquals("image/png", image.mimeType)
        assertTrue(bytes.contentEquals(image.bytes))
        assertEquals(ViewerMode.FILE, viewModel.state.value.mode)
    }

    @Test
    fun `NUL bytes classify as binary`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = "")
            readFileResult = FileReadResponse(
                success = true,
                content = Base64.getEncoder().encodeToString(byteArrayOf(104, 105, 0, 106)),
            )
        }
        val viewModel = buildViewModel(gateway, path = "blob.bin")
        viewModel.start()
        advanceUntilIdle()

        assertEquals(FileContentUiState.Binary, viewModel.state.value.content)
    }

    @Test
    fun `read failure explains a missing file without including the raw path`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = "")
            readFileResult = FileReadResponse(success = false, error = "File not found: D:/private/file requestId=local")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        assertEquals("未找到文件或目录，请刷新后重新选择。", assertIs<FileContentUiState.Failed>(viewModel.state.value.content).message)
    }

    @Test
    fun `viewer never displays transport bodies and keeps size and workspace warnings`() = runTest {
        val body = """{"size":12582912,"requestId":"internal","token":"sample"}"""
        val failures = listOf(
            ApiError(500, body = body) to "读取文件失败，请刷新后重试。",
            ApiError(403, code = "outside_workspace", body = body) to "该文件路径超出电脑授权的工作区范围，已拦截访问。",
            ApiError(413, body = body) to "文件大小约 12.0 MiB，超过手机端 10 MiB 轻量传输上限，已拦截以节省流量与内存。",
        )
        for ((failure, expected) in failures) {
            val gateway = object : FilesGateway by FakeFilesGateway() {
                override suspend fun readFile(sessionId: String, path: String): FileReadResponse = throw failure
                override suspend fun gitDiffFile(
                    sessionId: String, path: String, staged: Boolean?, originalPath: String?,
                ): GitCommandResponse = throw IllegalStateException("java.io.IOException: $body")
            }
            val viewer = buildViewModel(gateway)
            viewer.start()
            advanceUntilIdle()
            val state = viewer.state.value
            assertEquals(expected, assertIs<FileContentUiState.Failed>(state.content).message)
            assertEquals("加载 Diff 失败，请刷新后重试。", assertIs<DiffUiState.Failed>(state.diff).message)
            assertEquals(if (failure.status == 413) 12582912L else null, state.sizeBytes)
        }
    }

    @Test
    fun `a diagnostic looking line in source and a successful patch is still user content`() = runTest {
        val line = "val requestId = getRequestId()"
        val gateway = FakeFilesGateway().apply {
            readFileResult = FileReadResponse(success = true, content = b64(line))
            diffFileResult = GitCommandResponse(success = true, stdout = sampleDiff.replace("+new", "+$line"))
        }
        val viewer = buildViewModel(gateway)
        viewer.start()
        advanceUntilIdle()
        assertEquals(line, assertIs<FileContentUiState.Text>(viewer.state.value.content).text)
        val patch = assertIs<DiffUiState.Ready>(viewer.state.value.diff).files.single()
        assertEquals(line, patch.hunks.single().lines.last().text)
    }

    @Test
    fun `invalid base64 classifies as binary`() = runTest {
        val gateway = FakeFilesGateway().apply {
            diffFileResult = GitCommandResponse(success = true, stdout = "")
            readFileResult = FileReadResponse(success = true, content = "%%%not-base64%%%")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        assertEquals(FileContentUiState.Binary, viewModel.state.value.content)
    }
}

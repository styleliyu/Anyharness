@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.files

import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.wire.DirectoryEntry
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchItem
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.ListDirectoryResponse
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext

// ------------------------------------------------------------------ fakes --

internal class FakeFilesGateway : FilesGateway {
    var statusResult = GitCommandResponse(success = true, stdout = "")
    var unstagedNumstat = GitCommandResponse(success = true, stdout = "")
    var stagedNumstat = GitCommandResponse(success = true, stdout = "")
    var diffFileResult = GitCommandResponse(success = true, stdout = "")
    var readFileResult = FileReadResponse(success = true, content = "")
    var searchResult = FileSearchResponse(success = true, files = emptyList())
    var directories: MutableMap<String?, ListDirectoryResponse> = mutableMapOf()
    var throwOnStatus: Exception? = null

    val diffFileCalls = mutableListOf<Pair<String, Boolean?>>()
    val diffOrigins = mutableListOf<String?>()
    val searchCalls = mutableListOf<Pair<String, Int>>()
    val listDirectoryCalls = mutableListOf<String?>()
    val numstatCalls = mutableListOf<Boolean>()

    override suspend fun gitStatus(sessionId: String): GitCommandResponse {
        throwOnStatus?.let { throw it }
        return statusResult
    }

    override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse {
        numstatCalls += staged
        return if (staged) stagedNumstat else unstagedNumstat
    }

    override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse {
        diffFileCalls += path to staged
        diffOrigins += originalPath
        return diffFileResult
    }

    override suspend fun readFile(sessionId: String, path: String): FileReadResponse = readFileResult

    override suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse {
        searchCalls += query to limit
        return searchResult
    }

    override suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse {
        listDirectoryCalls += path
        return directories[path] ?: ListDirectoryResponse(success = true, entries = emptyList())
    }
}

class FilesViewModelTest {

    private fun TestScope.buildViewModel(gateway: FakeFilesGateway): FilesViewModel =
        FilesViewModel(
            sessionId = "s1",
            gateway = gateway,
            scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler)),
        )

    // ------------------------------------------------------------- changes --

    private val porcelain = listOf(
        "# branch.head main",
        "1 M. N... 100644 100644 100644 aaaaaaaa bbbbbbbb staged.txt",
        "1 .M N... 100644 100644 100644 cccccccc dddddddd unstaged.txt",
        "1 MM N... 100644 100644 100644 eeeeeeee ffffffff both.txt",
        "? fresh.txt",
    ).joinToString("\n")

    @Test
    fun `changes tab merges status with both numstat sides`() = runTest {
        val gateway = FakeFilesGateway().apply {
            statusResult = GitCommandResponse(success = true, stdout = porcelain)
            unstagedNumstat = GitCommandResponse(success = true, stdout = "3\t1\tunstaged.txt\n2\t2\tboth.txt")
            stagedNumstat = GitCommandResponse(success = true, stdout = "5\t0\tstaged.txt\n1\t0\tboth.txt")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val state = viewModel.changes.value
        assertEquals(false, state.loading)
        assertNull(state.error)
        val status = assertNotNull(state.status)
        assertEquals("main", status.branch)
        assertEquals(listOf(true, false).sorted(), gateway.numstatCalls.sorted())

        // Staged side takes counts from the staged numstat.
        assertEquals(listOf("staged.txt", "both.txt"), status.stagedFiles.map { it.fullPath })
        assertEquals(5, status.stagedFiles[0].linesAdded)
        assertEquals(1, status.stagedFiles[1].linesAdded)

        // Unstaged side: modified + both + untracked appended last.
        assertEquals(listOf("unstaged.txt", "both.txt", "fresh.txt"), status.unstagedFiles.map { it.fullPath })
        assertEquals(3, status.unstagedFiles[0].linesAdded)
        assertEquals(2, status.unstagedFiles[1].linesRemoved)
        assertEquals(GitFileChange.UNTRACKED, status.unstagedFiles[2].status)
    }

    @Test
    fun `status failure surfaces error with no status`() = runTest {
        val gateway = FakeFilesGateway().apply {
            statusResult = GitCommandResponse(success = false, error = "Session path not available")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val state = viewModel.changes.value
        assertNull(state.status)
        assertEquals("当前窗口的目录不可用，请在电脑上确认目录后刷新。", state.error)
        assertTrue(gateway.numstatCalls.isEmpty())
    }

    @Test
    fun `numstat failure degrades to zero counts plus banner`() = runTest {
        val gateway = FakeFilesGateway().apply {
            statusResult = GitCommandResponse(success = true, stdout = porcelain)
            unstagedNumstat = GitCommandResponse(success = false, stderr = "fatal: requestId=123\nAuthorization: Bearer sample")
            stagedNumstat = GitCommandResponse(success = true, stdout = "5\t0\tstaged.txt")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val state = viewModel.changes.value
        val status = assertNotNull(state.status)
        assertEquals(0, status.unstagedFiles[0].linesAdded)
        assertEquals(5, status.stagedFiles[0].linesAdded)
        assertEquals("未暂存 Diff 不可用：行数统计暂缺，请刷新后重试。", state.error)
    }

    @Test
    fun `transport failure on status maps to error state`() = runTest {
        val gateway = FakeFilesGateway().apply {
            throwOnStatus = IllegalStateException("java.lang.Exception: requestId=123\nhttps://example.invalid/?token=sample")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        assertNull(viewModel.changes.value.status)
        assertEquals("Git 状态不可用，请刷新后重试。", viewModel.changes.value.error)
    }

    // -------------------------------------------------------------- browse --

    private fun dir(name: String) = DirectoryEntry(name = name, type = "directory")
    private fun file(name: String, size: Long? = null) = DirectoryEntry(name = name, type = "file", size = size)

    @Test
    fun `root listing sorts dirs first and hides dot entries by default`() = runTest {
        val gateway = FakeFilesGateway().apply {
            directories[null] = ListDirectoryResponse(
                success = true,
                entries = listOf(
                    file("zeta.txt"),
                    dir("src"),
                    file(".env"),
                    dir(".git"),
                    file("Alpha.md"),
                    DirectoryEntry(name = "weird-socket", type = "other"),
                ),
            )
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val rows = viewModel.browse.value.rows
        assertEquals(listOf("src", "Alpha.md", "zeta.txt"), rows.map { rowName(it) })
        assertTrue(rows[0] is BrowseRow.Dir)

        viewModel.setShowHidden(true)
        assertEquals(
            listOf(".git", "src", ".env", "Alpha.md", "zeta.txt"),
            viewModel.browse.value.rows.map { rowName(it) },
        )
    }

    @Test
    fun `expanding a directory lazily loads it exactly once`() = runTest {
        val gateway = FakeFilesGateway().apply {
            directories[null] = ListDirectoryResponse(success = true, entries = listOf(dir("src")))
            directories["src"] = ListDirectoryResponse(success = true, entries = listOf(file("app.ts", size = 10)))
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        viewModel.toggleDirectory("src")
        advanceUntilIdle()

        var rows = viewModel.browse.value.rows
        assertEquals(listOf("src", "app.ts"), rows.map { rowName(it) })
        assertEquals(1, (rows[1] as BrowseRow.File).depth)
        assertEquals("src/app.ts", (rows[1] as BrowseRow.File).path)

        // Collapse and re-expand: entries come from the cache, no second call.
        viewModel.toggleDirectory("src")
        viewModel.toggleDirectory("src")
        advanceUntilIdle()
        rows = viewModel.browse.value.rows
        assertEquals(listOf("src", "app.ts"), rows.map { rowName(it) })
        assertEquals(listOf(null, "src"), gateway.listDirectoryCalls)
    }

    @Test
    fun `directory failure renders an inline error row`() = runTest {
        val gateway = FakeFilesGateway().apply {
            directories[null] = ListDirectoryResponse(success = false, error = "denied")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        val row = viewModel.browse.value.rows.single() as BrowseRow.Error
        assertEquals("没有访问权限，请在电脑上检查目录和文件权限。", row.message)
    }

    @Test
    fun `empty hidden and unsupported folders are distinguished without fetching again`() = runTest {
        val gateway = FakeFilesGateway().apply {
            directories[null] = ListDirectoryResponse(success = true, entries = listOf(dir("src"), dir("tmp")))
            directories["src"] = ListDirectoryResponse(
                success = true,
                entries = listOf(file(".env"), DirectoryEntry(name = "socket", type = "other")),
            )
        }
        val vm = buildViewModel(gateway)
        vm.start()
        advanceUntilIdle()
        vm.toggleDirectory("src")
        vm.toggleDirectory("tmp")
        advanceUntilIdle()

        val rows = vm.browse.value.rows
        assertEquals(BrowseRow.Empty("src", 1, hasHidden = true), rows[1])
        assertEquals(BrowseRow.Empty("tmp", 1, hasHidden = false), rows[3])
        vm.setShowHidden(true)
        assertEquals(listOf("src", ".env", "tmp", "<empty>"), vm.browse.value.rows.map(::rowName))
        vm.setShowHidden(false)
        assertEquals(rows, vm.browse.value.rows)
        assertEquals(listOf(null, "src", "tmp"), gateway.listDirectoryCalls)
    }

    @Test
    fun `missing directory entries show a safe retry scoped to the failed folder`() = runTest {
        val gateway = FakeFilesGateway().apply {
            directories[null] = ListDirectoryResponse(success = true, entries = listOf(dir("src"), file("other.txt")))
            directories["src"] = ListDirectoryResponse(success = true, error = "traceId=private")
        }
        val vm = buildViewModel(gateway)
        vm.start()
        advanceUntilIdle()
        vm.toggleDirectory("src")
        advanceUntilIdle()

        val failure = vm.browse.value.rows[1] as BrowseRow.Error
        assertEquals("加载目录失败，请刷新后重试。", failure.message)
        gateway.directories["src"] = ListDirectoryResponse(success = true, entries = listOf(file("demo.kt")))
        vm.retryDirectory("")
        vm.retryDirectory(failure.parentPath)
        vm.retryDirectory(failure.parentPath)
        assertEquals(BrowseRow.Loading("src", 1), vm.browse.value.rows[1])
        advanceUntilIdle()
        assertEquals(listOf("src", "demo.kt", "other.txt"), vm.browse.value.rows.map(::rowName))
        assertEquals(listOf(null, "src", "src"), gateway.listDirectoryCalls)
    }

    private fun rowName(row: BrowseRow): String = when (row) {
        is BrowseRow.Dir -> row.name
        is BrowseRow.File -> row.name
        is BrowseRow.Loading -> "<loading>"
        is BrowseRow.Empty -> "<empty>"
        is BrowseRow.Error -> "<error>"
    }

    // -------------------------------------------------------------- search --

    @Test
    fun `a delayed manual refresh cannot replace a different query or its results`() = runTest {
        val slow = CompletableDeferred<Unit>()
        val gateway = object : FilesGateway by FakeFilesGateway() {
            var calls = 0
            override suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse {
                if (++calls == 2) withContext(NonCancellable) { slow.await() }
                val hit = FileSearchItem(fileName = query, filePath = "src", fullPath = "src/$query", fileType = "file")
                return FileSearchResponse(success = true, files = listOf(hit))
            }
        }
        val vm = FilesViewModel("s", gateway, this)
        vm.start()
        vm.setSearchQuery("a")
        advanceUntilIdle()
        vm.refreshSearch()
        testScheduler.runCurrent()
        vm.setSearchQuery("b")
        assertTrue(vm.search.value.results.isEmpty())
        advanceUntilIdle()
        assertEquals("b", vm.search.value.results.single().fileName)
        slow.complete(Unit)
        advanceUntilIdle()
        assertEquals(3, gateway.calls)
        assertEquals("b", vm.search.value.query)
        assertEquals("b", vm.search.value.results.single().fileName)
    }

    @Test
    fun `a stale refresh of the same directory or status cannot replace newer data`() = runTest {
        val slow = CompletableDeferred<Unit>()
        val gateway = object : FilesGateway by FakeFilesGateway() {
            var directories = 0
            var statuses = 0
            override suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse {
                if (++directories == 1) {
                    withContext(NonCancellable) { slow.await() }
                    return ListDirectoryResponse(success = false, error = "stale")
                }
                return ListDirectoryResponse(success = true, entries = emptyList())
            }
            override suspend fun gitStatus(sessionId: String): GitCommandResponse {
                if (++statuses == 1) {
                    withContext(NonCancellable) { slow.await() }
                    return GitCommandResponse(success = false, error = "stale")
                }
                return GitCommandResponse(success = true, stdout = "")
            }
        }
        val vm = FilesViewModel("s", gateway, this)
        vm.start()
        testScheduler.runCurrent()
        vm.refreshChanges()
        vm.refreshBrowse()
        advanceUntilIdle()
        slow.complete(Unit)
        advanceUntilIdle()
        assertEquals(2, gateway.directories)
        assertEquals(2, gateway.statuses)
        assertEquals(BrowseRow.Empty("", 0, hasHidden = false), vm.browse.value.rows.single())
        assertNotNull(vm.changes.value.status)
        assertNull(vm.changes.value.error)
    }

    @Test
    fun `search debounces rapid typing into a single request`() = runTest {
        val gateway = FakeFilesGateway().apply {
            searchResult = FileSearchResponse(
                success = true,
                files = listOf(
                    FileSearchItem(fileName = "app.ts", filePath = "src", fullPath = "src/app.ts", fileType = "file"),
                ),
            )
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        viewModel.setSearchQuery("a")
        advanceTimeBy(100)
        viewModel.setSearchQuery("ap")
        advanceTimeBy(100)
        viewModel.setSearchQuery("app")
        advanceUntilIdle()

        assertEquals(listOf("app" to 200), gateway.searchCalls)
        val state = viewModel.search.value
        assertEquals("app", state.query)
        assertTrue(state.searched)
        assertEquals(false, state.limitReached)
        assertEquals(listOf("src/app.ts"), state.results.map { it.fullPath })
    }

    @Test
    fun `search caps and deduplicates by full path and clears the limit on the next query`() = runTest {
        val hits = List(201) { index ->
            FileSearchItem(fileName = "app.kt", filePath = "src$index", fullPath = "src$index/app.kt", fileType = "file")
        }
        val gateway = FakeFilesGateway().apply {
            searchResult = FileSearchResponse(success = true, files = hits)
        }
        val vm = buildViewModel(gateway)
        vm.start()
        vm.setSearchQuery("app")
        advanceUntilIdle()
        assertEquals(hits.take(200), vm.search.value.results)
        assertTrue(vm.search.value.limitReached)

        gateway.searchResult = FileSearchResponse(success = true, files = hits.take(200))
        vm.refreshSearch()
        advanceUntilIdle()
        assertTrue(vm.search.value.limitReached)

        gateway.searchResult = FileSearchResponse(success = true, files = listOf(hits[0], hits[0], hits[1]))
        vm.setSearchQuery("app.kt")
        assertEquals(false, vm.search.value.limitReached)
        advanceUntilIdle()
        assertEquals(hits.take(2), vm.search.value.results)
        assertEquals(false, vm.search.value.limitReached)
    }

    @Test
    fun `missing search results can be retried and a real empty response is shown as no matches`() = runTest {
        val gateway = FakeFilesGateway().apply {
            searchResult = FileSearchResponse(success = true, error = "requestId=private")
        }
        val vm = buildViewModel(gateway)
        vm.start()
        vm.setSearchQuery("app")
        advanceUntilIdle()
        assertEquals("搜索文件失败，请刷新后重试。", vm.search.value.error)
        gateway.searchResult = FileSearchResponse(success = true, files = emptyList())
        vm.refreshSearch()
        assertTrue(vm.search.value.loading)
        assertNull(vm.search.value.error)
        advanceUntilIdle()
        assertEquals(SearchUiState(query = "app", searched = true), vm.search.value)
        assertEquals(listOf("app" to 200, "app" to 200), gateway.searchCalls)
    }

    @Test
    fun `clearing the query resets results without a request`() = runTest {
        val gateway = FakeFilesGateway()
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        viewModel.setSearchQuery("app")
        advanceUntilIdle()
        assertEquals(1, gateway.searchCalls.size)

        viewModel.setSearchQuery("")
        advanceUntilIdle()
        assertEquals(1, gateway.searchCalls.size)
        assertTrue(viewModel.search.value.results.isEmpty())
        assertEquals(false, viewModel.search.value.searched)
    }

    @Test
    fun `search failure preserves the query and keeps execution details out of the banner`() = runTest {
        val gateway = FakeFilesGateway().apply {
            searchResult = FileSearchResponse(success = false, error = "ripgrep missing\nat cli.main requestId=secret")
        }
        val viewModel = buildViewModel(gateway)
        viewModel.start()
        advanceUntilIdle()

        viewModel.setSearchQuery("x")
        advanceUntilIdle()

        assertEquals("x", viewModel.search.value.query)
        assertEquals("搜索文件失败，请刷新后重试。", viewModel.search.value.error)
        assertTrue(viewModel.search.value.results.isEmpty())
    }
}

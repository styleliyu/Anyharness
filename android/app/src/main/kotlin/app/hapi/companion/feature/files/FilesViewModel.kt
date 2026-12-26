package app.hapi.companion.feature.files

import app.hapi.protocol.git.GitStatusFiles
import app.hapi.protocol.git.GitStatusParser
import app.hapi.protocol.wire.DirectoryEntry
import app.hapi.protocol.wire.FileSearchItem
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

// ------------------------------------------------------------- UI models --

/** Changes tab (web `useGitStatusFiles` + `files.tsx` Changes list). */
data class ChangesUiState(
    val loading: Boolean = true,
    /** null after load ⇒ git unavailable for this session (not a repo / no path). */
    val status: GitStatusFiles? = null,
    /** Banner text: status failure, or partial numstat failures. */
    val error: String? = null,
)

/** One row of the flattened Browse tree ([FilesViewModel.browse]). */
sealed interface BrowseRow {
    val depth: Int

    data class Dir(
        /** Session-root-relative path (`src/app`). */
        val path: String,
        val name: String,
        override val depth: Int,
        val expanded: Boolean,
    ) : BrowseRow

    data class File(
        val path: String,
        val name: String,
        override val depth: Int,
        val size: Long?,
        val modified: Long?,
    ) : BrowseRow

    /** Placeholder while a directory listing is in flight. */
    data class Loading(val parentPath: String, override val depth: Int) : BrowseRow

    data class Empty(val parentPath: String, override val depth: Int, val hasHidden: Boolean) : BrowseRow

    /** Inline listing failure for one directory (web `DirectoryErrorRow`). */
    data class Error(val parentPath: String, override val depth: Int, val message: String) : BrowseRow
}

data class BrowseUiState(
    val rows: List<BrowseRow> = emptyList(),
    val showHidden: Boolean = false,
)

/** Search tab (debounced `GET /files?query=`). */
data class SearchUiState(
    val query: String = "",
    val loading: Boolean = false,
    val results: List<FileSearchItem> = emptyList(),
    val error: String? = null,
    /** True once a search for the current query completed (drives the empty state). */
    val searched: Boolean = false,
    /** The server caps responses and does not report the total number of matches. */
    val limitReached: Boolean = false,
)

/**
 * Production passes resource-resolved labels from the Navigation holder.
 */
class FilesStrings(
    val gitStatusUnavailable: String = "Git 状态不可用",
    val unstagedDiffUnavailable: String = "未暂存 Diff 不可用：%1\$s",
    val stagedDiffUnavailable: String = "已暂存 Diff 不可用：%1\$s",
    val unknownError: String = "未知错误",
    val listDirectoryFailed: String = "加载目录失败",
    val searchFailed: String = "搜索文件失败",
)

/**
 * Files screen state: three independent tabs over the session's git/files
 * endpoints. Changes ports `useGitStatusFiles` (status + both numstat sides
 * merged in `:core:protocol`'s `GitStatusParser.buildGitStatusFiles`); Browse
 * is a lazily-expanded directory tree flattened to rows (dirs-first name sort
 * like web `directory-sort.ts`, plus an Android-only hidden-file toggle);
 * Search debounces the ripgrep-backed `/files` query.
 */
class FilesViewModel(
    private val sessionId: String,
    private val gateway: FilesGateway,
    private val scope: CoroutineScope,
    private val strings: FilesStrings = FilesStrings(),
    private val searchDebounceMs: Long = SEARCH_DEBOUNCE_MS,
) {
    private val changesState = MutableStateFlow(ChangesUiState())
    val changes: StateFlow<ChangesUiState> = changesState.asStateFlow()

    private val browseState = MutableStateFlow(BrowseUiState())
    val browse: StateFlow<BrowseUiState> = browseState.asStateFlow()

    private val searchState = MutableStateFlow(SearchUiState())
    val search: StateFlow<SearchUiState> = searchState.asStateFlow()

    /** null = never requested; entries null while loading. */
    private class DirNode(val entries: List<DirectoryEntry>? = null, val error: String? = null) {
        val loading: Boolean get() = entries == null && error == null
    }

    private val nodes = MutableStateFlow<Map<String, DirNode>>(emptyMap())
    private val expanded = MutableStateFlow<Set<String>>(emptySet())
    private var searchJob: Job? = null
    private var changesJob: Job? = null
    private var started = false

    fun start() {
        if (started) return
        started = true
        refreshChanges()
        loadDirectory(ROOT)
        if (searchState.value.query.isNotBlank()) refreshSearch()
    }

    // ------------------------------------------------------------- changes --

    @Synchronized
    fun refreshChanges() {
        changesJob?.cancel()
        changesState.update { it.copy(loading = true, error = null) }
        changesJob = scope.launch {
            val result = loadChanges()
            synchronized(this@FilesViewModel) {
                if (isActive) changesState.value = result
            }
        }
    }

    private suspend fun loadChanges(): ChangesUiState {
        val statusResult = try {
            gateway.gitStatus(sessionId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return ChangesUiState(
                loading = false,
                status = null,
                error = fileFailureMessage(strings.gitStatusUnavailable, cause = e),
            )
        }
        if (!statusResult.success) {
            return ChangesUiState(
                loading = false,
                status = null,
                error = fileFailureMessage(strings.gitStatusUnavailable, statusResult.error ?: statusResult.stderr),
            )
        }

        // Both numstat sides in parallel; a failed side degrades to zero
        // counts plus a banner note, never a failed tab (web parity).
        val (unstagedResult, stagedResult) = coroutineScope {
            val unstaged = async { runCatching { gateway.gitDiffNumstat(sessionId, staged = false) } }
            val staged = async { runCatching { gateway.gitDiffNumstat(sessionId, staged = true) } }
            unstaged.await() to staged.await()
        }

        val unstaged = unstagedResult.getOrNull()
        val staged = stagedResult.getOrNull()
        val status = GitStatusParser.buildGitStatusFiles(
            statusOutput = statusResult.stdout.orEmpty(),
            unstagedDiffOutput = if (unstaged?.success == true) unstaged.stdout.orEmpty() else "",
            stagedDiffOutput = if (staged?.success == true) staged.stdout.orEmpty() else "",
        )

        val errors = buildList {
            if (unstaged?.success != true) {
                add(strings.unstagedDiffUnavailable.format("行数统计暂缺，请刷新后重试。"))
            }
            if (staged?.success != true) {
                add(strings.stagedDiffUnavailable.format("行数统计暂缺，请刷新后重试。"))
            }
        }

        return ChangesUiState(
            loading = false,
            status = status,
            error = errors.joinToString(" ").ifEmpty { null },
        )
    }

    // -------------------------------------------------------------- browse --

    fun toggleDirectory(path: String) {
        val wasExpanded = path in expanded.value
        expanded.update { if (wasExpanded) it - path else it + path }
        if (!wasExpanded && nodes.value[path] == null) {
            loadDirectory(path)
        } else {
            rebuildBrowse()
        }
    }

    fun setShowHidden(showHidden: Boolean) {
        browseState.update { it.copy(showHidden = showHidden) }
        rebuildBrowse()
    }

    /** Re-lists the root and every expanded directory. */
    fun refreshBrowse() {
        loadDirectory(ROOT)
        for (path in expanded.value) loadDirectory(path)
    }

    fun retryDirectory(path: String) {
        if (browseState.value.rows.any { it is BrowseRow.Error && it.parentPath == path }) {
            loadDirectory(path)
        }
    }

    private fun loadDirectory(path: String) {
        val pending = DirNode()
        nodes.update { it + (path to pending) }
        rebuildBrowse()
        scope.launch {
            val node = try {
                val response = gateway.listDirectory(sessionId, path.ifEmpty { null })
                val entries = response.entries
                if (response.success && entries != null) {
                    DirNode(entries = entries)
                } else {
                    DirNode(error = fileFailureMessage(strings.listDirectoryFailed, response.error))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                DirNode(error = fileFailureMessage(strings.listDirectoryFailed, cause = e))
            }
            nodes.update { if (it[path] === pending) it + (path to node) else it }
            rebuildBrowse()
        }
    }

    @Synchronized
    private fun rebuildBrowse() {
        val rows = mutableListOf<BrowseRow>()
        appendChildren(ROOT, 0, rows)
        browseState.update { it.copy(rows = rows) }
    }

    private fun appendChildren(path: String, depth: Int, out: MutableList<BrowseRow>) {
        val node = nodes.value[path]
        when {
            node == null || node.loading -> out += BrowseRow.Loading(path, depth)
            node.error != null -> out += BrowseRow.Error(path, depth, node.error)
            else -> {
                val showHidden = browseState.value.showHidden
                val browsable = node.entries.orEmpty().filter { it.type == "directory" || it.type == "file" }
                val visible = (if (showHidden) browsable else browsable.filterNot { it.name.startsWith(".") })
                    .sortedWith(DIRS_FIRST_BY_NAME)
                if (visible.isEmpty()) {
                    out += BrowseRow.Empty(path, depth, hasHidden = browsable.isNotEmpty())
                }
                for (entry in visible) {
                    val childPath = if (path.isEmpty()) entry.name else "$path/${entry.name}"
                    when (entry.type) {
                        "directory" -> {
                            val isExpanded = childPath in expanded.value
                            out += BrowseRow.Dir(childPath, entry.name, depth, isExpanded)
                            if (isExpanded) appendChildren(childPath, depth + 1, out)
                        }
                        "file" -> out += BrowseRow.File(childPath, entry.name, depth, entry.size, entry.modified)
                    }
                }
            }
        }
    }

    // -------------------------------------------------------------- search --

    @Synchronized
    fun setSearchQuery(query: String) {
        if (query == searchState.value.query) return
        searchState.value = SearchUiState(query = query, loading = query.isNotBlank())
        if (started) requestSearch(query, searchDebounceMs)
    }

    @Synchronized
    fun refreshSearch() {
        requestSearch(searchState.value.query, 0L)
    }

    private fun requestSearch(query: String, debounce: Long) {
        searchJob?.cancel()
        if (query.isBlank()) return
        searchState.update { it.copy(loading = true, error = null) }
        searchJob = scope.launch {
            delay(debounce)
            val result = try {
                val response = gateway.searchFiles(sessionId, query, SEARCH_LIMIT)
                val files = response.files
                if (response.success && files != null) {
                    SearchUiState(
                        query = query,
                        results = files.take(SEARCH_LIMIT).distinctBy { it.fullPath },
                        searched = true,
                        limitReached = files.size >= SEARCH_LIMIT,
                    )
                } else {
                    SearchUiState(query, error = fileFailureMessage(strings.searchFailed, response.error), searched = true)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SearchUiState(query, error = fileFailureMessage(strings.searchFailed, cause = e), searched = true)
            }
            synchronized(this@FilesViewModel) {
                if (isActive) searchState.value = result
            }
        }
    }

    private companion object {
        const val ROOT = ""
        const val SEARCH_DEBOUNCE_MS = 300L

        /** Web default limit (`useSessionFileSearch`). */
        const val SEARCH_LIMIT = 200

        /** Dirs first, then case-insensitive name — web `sortDirectoryEntries` default. */
        val DIRS_FIRST_BY_NAME: Comparator<DirectoryEntry> =
            compareBy<DirectoryEntry> { it.type != "directory" }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name }
    }
}

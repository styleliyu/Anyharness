package app.hapi.companion.feature.diff

import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal data class DiffTreeFilter(
    val query: String = "",
    val change: GitFileChange? = null,
    val staged: Boolean? = null,
    val annotatedOnly: Boolean = false,
    val pendingOnly: Boolean = false,
) {
    val pathQuery: String get() = query.trim().replace('\\', '/').removePrefix("./")
}

internal data class DiffTreeRow(
    val file: GitFileStatus,
    val annotations: Int,
    val matchedOldPath: Boolean,
    val reviewed: Boolean,
)

internal data class DiffTreeResults(
    val groups: Map<String, List<DiffTreeRow>>,
    val count: Int,
    val pendingCount: Int,
)

private fun sideKey(path: String, staged: Boolean) = "${if (staged) "S" else "U"}:$path"

internal fun GitFileStatus.diffKey(): String = sideKey(fullPath, isStaged)

/** A path can occur twice in the same Git status. Keep the exact file and side for selection. */
internal suspend fun filterDiffFiles(
    files: List<GitFileStatus>,
    comments: List<DiffReviewComment>,
    filter: DiffTreeFilter,
    reviewed: Set<GitFileStatus> = emptySet(),
): DiffTreeResults {
    val context = currentCoroutineContext()
    val notes = comments.groupingBy { sideKey(it.path, it.staged) }.eachCount()
    val query = filter.pathQuery
    val groups = sortedMapOf<String, MutableList<DiffTreeRow>>()
    var count = 0
    var pendingCount = 0
    for ((index, file) in files.withIndex()) {
        if (index % 128 == 0) context.ensureActive()
        val seen = file in reviewed
        if (!seen) pendingCount++
        if (filter.staged != null && filter.staged != file.isStaged) continue
        if (filter.pendingOnly && seen) continue
        if (filter.change != null && filter.change != file.status &&
            !(filter.change == GitFileChange.ADDED && file.status == GitFileChange.UNTRACKED)
        ) continue
        val annotations = notes[file.diffKey()] ?: 0
        if (filter.annotatedOnly && annotations == 0) continue
        val path = file.fullPath.replace('\\', '/')
        val oldMatch = query.isNotEmpty() && !path.contains(query, ignoreCase = true)
        if (oldMatch && file.oldPath?.replace('\\', '/')?.contains(query, ignoreCase = true) != true) continue
        val folder = path.substringBeforeLast('/', "").ifEmpty { "." }
        groups.getOrPut(folder) { mutableListOf() }.add(DiffTreeRow(file, annotations, oldMatch, seen))
        count++
    }
    for (rows in groups.values) {
        context.ensureActive()
        rows.sortBy { it.file.fullPath }
    }
    return DiffTreeResults(groups, count, pendingCount)
}

internal fun GitFileChange.diffLabel(): String = when (this) {
    GitFileChange.ADDED -> "新增"
    GitFileChange.UNTRACKED -> "未跟踪"
    GitFileChange.MODIFIED -> "修改"
    GitFileChange.DELETED -> "删除"
    GitFileChange.RENAMED -> "重命名"
    GitFileChange.CONFLICTED -> "冲突"
}

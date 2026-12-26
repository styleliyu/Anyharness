package app.hapi.companion.feature.home

import app.hapi.companion.feature.directorybrowser.RemoteDirectoryBreadcrumb
import app.hapi.companion.feature.directorybrowser.RemoteDirectoryPath
import app.hapi.protocol.wire.MachineDirectoryEntry
import app.hapi.protocol.wire.MachineListDirectoryResponse
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal fun machineFolderBreadcrumbs(path: String): List<RemoteDirectoryBreadcrumb> {
    val trail = mutableListOf<RemoteDirectoryBreadcrumb>()
    var cursor = path
    while (true) {
        val parent = RemoteDirectoryPath.parent(cursor)
        val label = if (parent == null) cursor else cursor.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        trail += RemoteDirectoryBreadcrumb(label, cursor)
        cursor = parent ?: break
    }
    return trail.asReversed()
}

internal sealed interface MachineFolderListing {
    data object Loading : MachineFolderListing
    data object Failed : MachineFolderListing
    data object SelectionChanged : MachineFolderListing
    class Loaded(val folders: List<MachineDirectoryEntry>) : MachineFolderListing
}

internal suspend fun readMachineFolders(
    isCurrent: () -> Boolean,
    list: suspend () -> MachineListDirectoryResponse,
): MachineFolderListing {
    if (!isCurrent()) return MachineFolderListing.SelectionChanged
    val response = try {
        list()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
    currentCoroutineContext().ensureActive()
    if (!isCurrent()) return MachineFolderListing.SelectionChanged
    val entries = response?.takeIf { it.success }?.entries ?: return MachineFolderListing.Failed
    val folders = withContext(Dispatchers.Default) {
        entries.filter { it.type == "directory" }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
    }
    return if (isCurrent()) MachineFolderListing.Loaded(folders) else MachineFolderListing.SelectionChanged
}

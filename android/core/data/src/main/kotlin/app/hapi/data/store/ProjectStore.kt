package app.hapi.data.store

import app.hapi.data.api.HarnessApi
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HarnessProject
import app.hapi.protocol.wire.HarnessTasksResponse
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlin.coroutines.cancellation.CancellationException

@Serializable
data class ProjectSnapshot(
    val projects: List<HarnessProject> = emptyList(),
    val tasks: Map<String, HarnessTasksResponse> = emptyMap(),
    val syncedAt: Long? = null,
)

data class ProjectState(
    val snapshot: ProjectSnapshot = ProjectSnapshot(),
    val loading: Boolean = false,
    val error: String? = null,
    val offline: Boolean = true,
)

/** Hub is the authority. A failed fetch retains the last complete local snapshot. */
class ProjectStore(private val api: HarnessApi, private val scope: CoroutineScope, private val snapshotDir: File, namespace: String? = null) {
    private fun cacheFile(namespace: String) = File(snapshotDir, "projects-" + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(namespace.toByteArray(Charsets.UTF_8)) + ".json")
    private var file: File? = namespace?.let(::cacheFile)
    private val mutex = Mutex()
    private val refreshRequests = Channel<Unit>(Channel.CONFLATED)
    private var selectedProjectId: String? = null
    private var selectedArchived = false
    private val mutable = MutableStateFlow(ProjectState(snapshot = load()))
    val state = mutable.asStateFlow()
    init { scope.launch { for (request in refreshRequests) refresh() } }

    private fun load(): ProjectSnapshot = try {
        file?.takeIf { it.exists() }?.let { HapiJson.decodeFromString(it.readText()) } ?: ProjectSnapshot()
    } catch (_: Exception) { ProjectSnapshot() }

    private fun save(snapshot: ProjectSnapshot) {
        val file = file ?: return
        file.parentFile?.mkdirs()
        val pending = File(file.parentFile, file.name + ".pending")
        pending.writeText(HapiJson.encodeToString(snapshot))
        check(pending.renameTo(file)) { "项目缓存写入失败" }
    }

    suspend fun configure(namespace: String) = mutex.withLock {
        val target = cacheFile(namespace)
        if (target == file) return@withLock
        file = target
        mutable.value = ProjectState(snapshot = load())
        refreshRequests.trySend(Unit)
    }

    suspend fun refresh() = mutex.withLock {
        mutable.value = mutable.value.copy(loading = true, error = null)
        try {
            val projects = mutableListOf<HarnessProject>()
            var cursor: String? = null
            do {
                val page = api.getProjects(cursor)
                projects += page.items
                cursor = page.nextCursor
            } while (cursor != null)
            var snapshot = mutable.value.snapshot.copy(projects = projects, syncedAt = System.currentTimeMillis())
            selectedProjectId?.let { projectId ->
                if (projects.any { it.projectId == projectId }) {
                    val tasks = api.getProjectTasks(projectId, selectedArchived, includeHistory = false)
                    snapshot = snapshot.copy(tasks = snapshot.tasks + (projectId to tasks.copy(
                        sources = snapshot.tasks[projectId]?.sources ?: tasks.sources)))
                }
            }
            save(snapshot)
            mutable.value = ProjectState(snapshot = snapshot, offline = false)
        } catch (cancelled: CancellationException) {
            mutable.value = mutable.value.copy(loading = false)
            throw cancelled
        } catch (failure: Exception) {
            mutable.value = mutable.value.copy(loading = false, offline = failure is java.io.IOException, error = failure.message ?: "项目同步失败")
        }
    }

    suspend fun openProject(projectId: String, archived: Boolean = false) = mutex.withLock {
        selectedProjectId = projectId
        selectedArchived = archived
        mutable.value = mutable.value.copy(loading = true, error = null)
        try {
            val tasks = api.getProjectTasks(projectId, archived)
            val snapshot = mutable.value.snapshot.copy(tasks = mutable.value.snapshot.tasks + (projectId to tasks), syncedAt = System.currentTimeMillis())
            save(snapshot)
            mutable.value = ProjectState(snapshot = snapshot, offline = false)
        } catch (cancelled: CancellationException) {
            mutable.value = mutable.value.copy(loading = false)
            throw cancelled
        } catch (failure: Exception) {
            mutable.value = mutable.value.copy(loading = false, error = failure.message ?: "任务读取失败")
        }
    }

    fun leaveProject() { selectedProjectId = null }

    suspend fun refreshTaskStatus(projectId: String, archived: Boolean) = mutex.withLock {
        if (selectedProjectId != projectId || selectedArchived != archived) return@withLock
        val snapshot = mutable.value.snapshot
        try {
            val tasks = api.getProjectTasks(projectId, archived, includeHistory = false)
            mutable.value = mutable.value.copy(offline = false, snapshot = snapshot.copy(
                tasks = snapshot.tasks + (projectId to tasks.copy(sources = snapshot.tasks[projectId]?.sources ?: tasks.sources)),
                syncedAt = System.currentTimeMillis()))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            mutable.value = mutable.value.copy(offline = true)
        }
    }

    fun invalidate() {
        refreshRequests.trySend(Unit)
    }
}

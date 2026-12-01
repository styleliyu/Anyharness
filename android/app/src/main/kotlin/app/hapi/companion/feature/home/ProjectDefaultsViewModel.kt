package app.hapi.companion.feature.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.hapi.companion.di.HubGraph
import app.hapi.data.api.ApiError
import app.hapi.data.auth.JwtPeek
import app.hapi.protocol.wire.*
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

@Serializable
data class DefaultRoleDraft(val model: HarnessModelChoice? = null, val thinking: String = "inherit", val roleDefinitionId: String? = null)
@Serializable
data class DefaultsSave(val operationId: String, val scope: String, val id: String, val revision: Long, val changes: JsonObject)
@Serializable
data class ProjectDefaultsDraft(val main: DefaultRoleDraft, val worker: DefaultRoleDraft,
    val revision: Long, val pending: DefaultsSave? = null)

data class ProjectDefaultsState(val draft: ProjectDefaultsDraft? = null,
    val machine: JsonObject = JsonObject(emptyMap()), val connections: List<HarnessConnection> = emptyList(),
    val roles: List<JsonObject> = emptyList(),
    val loading: Boolean = true, val busy: Boolean = false, val conflict: Boolean = false,
    val error: String? = null, val notice: String? = null)

/** Project defaults affect future tasks; active runtimes keep their snapshots. */
class ProjectDefaultsViewModel(private val hub: HubGraph, val project: HarnessProject) : ViewModel() {
    private val mutable = MutableStateFlow(ProjectDefaultsState())
    val state = mutable.asStateFlow()
    private var draftKey: String? = null
    private val writes = Mutex()

    init { reload() }
    fun open() { if (!mutable.value.loading) reload() }

    fun reload(discardDraft: Boolean = false) {
        if (mutable.value.busy) return
        viewModelScope.launch {
            mutable.update { it.copy(loading = true, error = null) }
            try {
                val namespace = hub.session.ensureFreshToken()?.let { JwtPeek.peek(it)?.ns } ?: error("身份尚未就绪")
                val key = "project-defaults:$namespace:${project.projectId}"
                check(draftKey == null || draftKey == key) { "登录身份已变化，请重新打开项目" }
                draftKey = key
                val defaults = hub.session.api.getHarnessConfiguration("project", project.projectId)
                val machine = hub.session.api.getHarnessConfiguration("machine", project.machineId)
                val connections = hub.session.api.getHarnessConnections(project.machineId).items
                val roles = hub.session.api.getRoleDefinitions(project.machineId)["items"]?.jsonArray.orEmpty().map { it.jsonObject }
                val draft = if (discardDraft) null else (mutable.value.draft
                    ?: hub.chatDrafts.load(key)?.let { HapiJson.decodeFromString<ProjectDefaultsDraft>(it) })
                val selected = draft ?: ProjectDefaultsDraft(role(defaults.overrides, "main"), role(defaults.overrides, "worker"), defaults.revision)
                mutable.update { it.copy(draft = selected, machine = machine.overrides, connections = connections, roles = roles, loading = false,
                    conflict = selected.pending == null && selected.revision != defaults.revision,
                    notice = if (selected.pending != null) "上次保存结果待确认，请查询原操作" else null) }
                if (discardDraft) persist(selected)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) { mutable.update { it.copy(loading = false, error = failure.message ?: "无法读取项目默认设置") } }
        }
    }

    private fun role(config: JsonObject, name: String): DefaultRoleDraft {
        val value = config[name] as? JsonObject
        val model = value?.get("model") as? JsonObject
        val thinking = value?.get("thinking") as? JsonObject
        val definition = value?.get("roleDefinitionId") as? JsonObject
        return DefaultRoleDraft(
            roleDefinitionId = when (definition?.get("mode")?.jsonPrimitive?.content) { "value" -> definition["value"]?.jsonPrimitive?.content; "model-default" -> "none"; else -> null },
            model = if (model?.get("mode")?.jsonPrimitive?.content == "value") model["value"]?.let { HapiJson.decodeFromJsonElement<HarnessModelChoice>(it) } else null,
            thinking = when (thinking?.get("mode")?.jsonPrimitive?.content) {
                "value" -> thinking["value"]?.jsonPrimitive?.content ?: "inherit"
                "model-default" -> "model-default"
                else -> "inherit"
            },
        )
    }

    fun effective(worker: Boolean): DefaultRoleDraft {
        val draft = mutable.value.draft ?: return DefaultRoleDraft()
        val machineMain = role(mutable.value.machine, "main")
        val machineWorker = role(mutable.value.machine, "worker")
        fun overlay(parent: DefaultRoleDraft, child: DefaultRoleDraft) = DefaultRoleDraft(
            child.model ?: parent.model, child.thinking.takeUnless { it == "inherit" } ?: parent.thinking, child.roleDefinitionId ?: parent.roleDefinitionId)
        val main = overlay(machineMain, draft.main)
        val workerDefaults = overlay(machineWorker, draft.worker)
        val resolved = if (!worker) main else if (workerDefaults.model == null) overlay(main, workerDefaults) else workerDefaults
        return resolved.copy(thinking = resolved.thinking.takeUnless { it == "inherit" } ?: "model-default")
    }

    private suspend fun persist(draft: ProjectDefaultsDraft) = writes.withLock {
        if (draft != mutable.value.draft) return@withLock
        draftKey?.let { hub.chatDrafts.save(it, HapiJson.encodeToString(draft)) }
    }

    fun edit(worker: Boolean, model: HarnessModelChoice? = null, thinking: String? = null, changeModel: Boolean = false) {
        val state = mutable.value
        val draft = state.draft ?: return
        if (state.loading || state.busy || draft.pending != null) return
        val current = if (worker) draft.worker else draft.main
        val changed = if (changeModel) current.copy(model = model, thinking = "inherit") else current.copy(thinking = thinking ?: current.thinking)
        val next = if (worker) draft.copy(worker = changed) else draft.copy(main = changed)
        mutable.update { it.copy(draft = next, error = null, notice = null) }
        hub.scope.launch { persist(next) }
    }

    fun selectRole(worker: Boolean, role: String?) {
        val draft = mutable.value.draft ?: return
        if (mutable.value.loading || mutable.value.busy || draft.pending != null) return
        val next = if (worker) draft.copy(worker = draft.worker.copy(roleDefinitionId = role)) else draft.copy(main = draft.main.copy(roleDefinitionId = role))
        mutable.update { it.copy(draft = next, error = null) }; hub.scope.launch { persist(next) }
    }

    fun saveOrCheck() {
        val state = mutable.value
        if (state.busy || state.loading || state.conflict) return
        val initial = state.draft ?: return
        mutable.update { it.copy(busy = true, error = null, notice = null) }
        viewModelScope.launch {
            try {
                val request = initial.pending ?: DefaultsSave(UUID.randomUUID().toString(), "project", project.projectId, initial.revision,
                    buildJsonObject {
                        for ((name, value) in listOf("main" to initial.main, "worker" to initial.worker)) putJsonObject(name) {
                            putJsonObject("roleDefinitionId") {
                                put("mode", when (value.roleDefinitionId) { null -> "inherit"; "none" -> "model-default"; else -> "value" })
                                value.roleDefinitionId?.takeIf { it != "none" }?.let { put("value", it) }
                            }
                            putJsonObject("model") {
                                put("mode", if (value.model == null) "inherit" else "value")
                                value.model?.let { put("value", HapiJson.encodeToJsonElement(it)) }
                            }
                            putJsonObject("thinking") {
                                put("mode", when (value.thinking) { "inherit" -> "inherit"; "model-default" -> "model-default"; else -> "value" })
                                if (value.thinking !in listOf("inherit", "model-default")) put("value", value.thinking)
                            }
                        }
                    })
                val pending = initial.copy(pending = request)
                mutable.update { it.copy(draft = pending) }
                persist(pending)
                val operation = if (initial.pending != null) {
                    try { hub.session.api.getHarnessOperation(request.operationId).operation }
                    catch (failure: ApiError) {
                        if (failure.status != 404) throw failure
                        submit(request)
                    }
                } else submit(request)
                if (operation.state == "succeeded") {
                    val saved = operation.result?.let { HapiJson.decodeFromJsonElement<HarnessConfigurationResponse>(it) }
                        ?: error("保存回执缺少实际配置，请继续查询原操作")
                    val next = ProjectDefaultsDraft(role(saved.overrides, "main"), role(saved.overrides, "worker"), saved.revision)
                    mutable.update { it.copy(draft = next, notice = "已保存，之后新建的任务使用这些默认设置") }
                    persist(next)
                } else if (operation.state in listOf("failed", "cancelled")) {
                    val next = pending.copy(pending = null)
                    mutable.update { it.copy(draft = next, conflict = operation.error == "revision_conflict", error = operation.error ?: "保存失败，本地选择已保留") }
                    persist(next)
                } else mutable.update { it.copy(notice = "保存结果待确认，请继续查询原操作") }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) {
                mutable.update { it.copy(error = failure.message ?: "保存结果待确认，本地选择已保留") }
            } finally { mutable.update { it.copy(busy = false) } }
        }
    }

    private suspend fun submit(request: DefaultsSave): HarnessOperation = hub.session.api.patchHarnessConfiguration(request.scope, request.id, buildJsonObject {
        put("operationId", request.operationId); put("expectedRevision", request.revision); put("changes", request.changes)
    }).operation
}

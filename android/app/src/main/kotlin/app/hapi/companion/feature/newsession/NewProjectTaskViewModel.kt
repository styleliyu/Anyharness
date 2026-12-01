package app.hapi.companion.feature.newsession

import android.content.Context
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.attachments.AttachmentPreparer
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.data.api.ApiError
import app.hapi.data.auth.JwtPeek
import app.hapi.protocol.wire.*
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

@Serializable
data class NewTaskFile(val uri: String, val uploaded: AttachmentMetadata? = null)
@Serializable
data class NewProjectDraft(val text: String = "", val model: HarnessModelChoice? = null,
    val thinking: String = "inherit", val files: List<NewTaskFile> = emptyList(),
    val create: HarnessTaskCreateRequest? = null, val sendPending: Boolean = false,
    val submittedInput: JsonObject? = null, val repairTaskId: String? = null,
    val lastPreview: HarnessConfigurationPreview? = null)

data class NewProjectTaskState(val project: HarnessProject? = null, val draft: NewProjectDraft = NewProjectDraft(),
    val connections: List<HarnessConnection> = emptyList(), val loading: Boolean = true, val busy: Boolean = false,
    val status: String? = null, val error: String? = null, val sentSessionId: String? = null,
    val preview: HarnessConfigurationPreview? = null, val readinessError: String? = null,
    val canRetryInput: Boolean = false, val sentTaskId: String? = null) {
    val editable: Boolean get() = project != null && !busy && !draft.sendPending &&
        (draft.create == null || draft.repairTaskId != null)
}

/** Creating a task never sends a placeholder prompt. The local draft owns the input until acceptance. */
class NewProjectTaskViewModel(private val hub: HubGraph, private val projectId: String, context: Context) : ViewModel() {
    private val appContext = context.applicationContext
    private val mutable = MutableStateFlow(NewProjectTaskState())
    val state = mutable.asStateFlow()
    private var draftKey: String? = null
    private val writes = Mutex()
    private var completed = false

    init { reload() }

    fun reload() { viewModelScope.launch {
        if (mutable.value.busy) return@launch
        mutable.update { it.copy(loading = true, error = null) }
        try {
            val ns = (hub.session.authenticator.currentJwt() ?: hub.session.ensureFreshToken())
                ?.let { JwtPeek.peek(it)?.ns } ?: error("身份尚未就绪")
            val key = "new-task:$ns:$projectId"
            if (draftKey == null) {
                val saved = hub.chatDrafts.load(key)?.let { HapiJson.decodeFromString<NewProjectDraft>(it) }
                draftKey = key
                if (saved != null) mutable.update { it.copy(draft = saved, status = when {
                    saved.sendPending -> "发送结果待确认，请查询原输入"
                    saved.repairTaskId != null -> "草稿已关联到原任务，修正后可继续发送"
                    saved.create != null -> "任务创建或启动结果待确认，输入尚未发送；请继续核对"
                    else -> null
                }) }
            }
            check(draftKey == key) { "登录身份已变化，请返回项目页" }
            hub.projectStore.state.value.snapshot.projects.find { it.projectId == projectId }?.let { cached ->
                if (mutable.value.project == null) mutable.update { it.copy(project = cached) }
            }
            val project = hub.session.api.getHarnessProject(projectId)
            mutable.update { it.copy(project = project) }
            val connections = hub.session.api.getHarnessConnections(project.machineId)
            mutable.update { it.copy(connections = connections.items) }
            if (mutable.value.draft.create == null) refreshPreview()
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (failure: Exception) { mutable.update { it.copy(preview = null, readinessError = failure.message ?: "读取任务环境失败") } }
        finally { mutable.update { it.copy(loading = false) } }
    } }

    private suspend fun configurationRequest(draft: NewProjectDraft): JsonObject {
        val defaults = hub.session.api.getHarnessConfiguration("project", projectId)
        return buildJsonObject {
            put("projectId", projectId)
            put("expectedRevision", defaults.revision)
            putJsonObject("overrides") {
                putJsonObject("main") {
                    draft.model?.let { selected -> putJsonObject("model") {
                        put("mode", "value")
                        put("value", HapiJson.encodeToJsonElement(selected))
                    } }
                    if (draft.thinking != "inherit") putJsonObject("thinking") {
                        put("mode", if (draft.thinking == "model-default") "model-default" else "value")
                        if (draft.thinking != "model-default") put("value", draft.thinking)
                    }
                }
            }
        }
    }

    private suspend fun refreshPreview() {
        val draft = mutable.value.draft
        val preview = hub.session.api.previewHarnessConfiguration(configurationRequest(draft))
        if (mutable.value.draft.model != draft.model || mutable.value.draft.thinking != draft.thinking) return
        val updated = mutable.value.draft.copy(lastPreview = preview)
        mutable.update { it.copy(draft = updated, preview = preview, readinessError = preview.blocked) }
        persist(updated)
    }

    private suspend fun persist(value: NewProjectDraft) = writes.withLock {
        if (completed || value != mutable.value.draft) return@withLock
        val key = draftKey ?: error("草稿身份尚未就绪")
        hub.chatDrafts.save(key, HapiJson.encodeToString(value))
    }

    private fun edit(change: (NewProjectDraft) -> NewProjectDraft) {
        if (draftKey == null || !mutable.value.editable) return
        val draft = change(mutable.value.draft)
        mutable.update { it.copy(draft = draft, error = null) }
        // Persist on the Hub lifetime so leaving this page does not cancel the last edit.
        hub.scope.launch { persist(draft) }
    }
    fun text(value: String) = edit { it.copy(text = value) }
    fun model(value: HarnessModelChoice?) = updateConfiguration { it.copy(model = value, thinking = "inherit") }
    fun thinking(value: String) = updateConfiguration { it.copy(thinking = value) }
    private fun updateConfiguration(change: (NewProjectDraft) -> NewProjectDraft) {
        if (mutable.value.loading || mutable.value.draft.create != null || !mutable.value.editable) return
        edit { change(it).copy(lastPreview = null) }
        mutable.update { it.copy(preview = null, readinessError = null) }
        reload()
    }
    fun addFiles(uris: List<Uri>) = edit { it.copy(files = (it.files + uris.map { uri -> NewTaskFile(uri.toString()) }).distinctBy { file -> file.uri }) }
    fun removeFile(uri: String) = edit { it.copy(files = it.files.filterNot { file -> file.uri == uri }) }

    fun sendOrCheck(retryInput: Boolean = false) {
        if (mutable.value.busy || mutable.value.loading) return
        mutable.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            var freshCreate = false
            var target: HarnessCreatedTarget? = null
            var submittingFirstTime = false
            try {
                var draft = mutable.value.draft
                val project = mutable.value.project ?: error("请先读取项目")
                check(draft.text.isNotBlank() || draft.files.isNotEmpty()) { "请输入内容或添加附件" }
                if (draft.create == null) {
                    val request = configurationRequest(draft)
                    val currentPreview = hub.session.api.previewHarnessConfiguration(request)
                    val previouslyShown = mutable.value.preview
                    draft = draft.copy(lastPreview = currentPreview)
                    mutable.update { it.copy(draft = draft, preview = currentPreview, readinessError = currentPreview.blocked) }
                    persist(draft)
                    check(currentPreview.blocked == null) { currentPreview.blocked.orEmpty() }
                    if (previouslyShown != currentPreview) {
                        mutable.update { it.copy(status = "已更新实际开工配置，请核对后再发送") }
                        return@launch
                    }
                    val snapshot = hub.session.api.resolveHarnessConfiguration(request).snapshot
                    check(snapshot.main == currentPreview.main && snapshot.worker == currentPreview.worker) {
                        "配置刚刚变化，请重新读取环境并确认"
                    }
                    val model = mutable.value.connections.find { it.connectionId == snapshot.main.model.connectionId }
                        ?.models?.find { it.modelId == snapshot.main.model.modelId }
                    if (draft.files.any { appContext.contentResolver.getType(Uri.parse(it.uri))?.startsWith("image/") == true }) {
                        check(model?.inputKinds?.contains("image") == true) { "当前模型未声明图片输入，请选择支持图片的模型" }
                    }
                    withContext(Dispatchers.IO) {
                        for (file in draft.files) {
                            try {
                                appContext.contentResolver.openInputStream(Uri.parse(file.uri))?.close() ?: error("文件不可读")
                            } catch (failure: Exception) {
                                if (failure is CancellationException) throw failure
                                error("附件无法读取，请移除或重新选择文件")
                            }
                        }
                    }
                    draft = draft.copy(create = HarnessTaskCreateRequest(UUID.randomUUID().toString(), project.revision,
                        snapshot.runtimeDefinitionId, snapshot.configSnapshotId, UUID.randomUUID().toString()))
                    mutable.update { it.copy(draft = draft) }
                    persist(draft)
                    freshCreate = true
                }
                val create = draft.create!!
                mutable.update { it.copy(status = "正在核对原任务启动操作…") }
                var operation = try { hub.session.api.getHarnessOperation(create.operationId).operation }
                    catch (failure: ApiError) {
                        if (failure.status != 404) throw failure
                        hub.session.api.createHarnessTask(projectId, create).operation
                    }
                repeat(30) {
                    if (operation.state in listOf("accepted", "running")) {
                        delay(1000)
                        operation = hub.session.api.getHarnessOperation(create.operationId).operation
                    }
                }
                if (operation.state != "succeeded") {
                    if (operation.state == "failed" && !draft.sendPending && draft.repairTaskId == null) {
                        val editable = draft.copy(create = null, files = draft.files.map { it.copy(uploaded = null) })
                        mutable.update { it.copy(draft = editable, status = operation.error ?: "任务启动失败，可修正草稿后重新发送",
                            preview = null, readinessError = "请重新读取环境后继续") }
                        persist(editable)
                        hub.projectStore.invalidate()
                    } else mutable.update { it.copy(status = operation.error ?: "运行结果尚未确认，输入尚未发送；请稍后查询原任务") }
                    return@launch
                }
                val started = HapiJson.decodeFromJsonElement<HarnessCreatedTarget>(operation.result ?: error("任务回执缺少运行绑定"))
                val member = started.member ?: error("任务尚未确认主成员")
                check(member.runtimeId == started.runtimeId && member.sessionId == started.sessionId) { "任务绑定尚未确认" }
                target = started
                if (draft.sendPending) {
                    val receipt = try { hub.session.api.getHarnessOperation(create.initialLocalId).operation }
                        catch (failure: ApiError) { if (failure.status == 404) null else throw failure }
                    if (receipt?.kind == "task-first-input" && receipt.state == "succeeded" &&
                        receipt.result?.jsonObject?.get("taskId")?.jsonPrimitive?.contentOrNull == started.task.taskId) {
                        complete(started); return@launch
                    }
                    val queued = hub.session.api.getQueuedState(started.sessionId, listOf(create.initialLocalId))
                    if (create.initialLocalId in queued.queuedLocalIds || create.initialLocalId in queued.dispatchingLocalIds ||
                        queued.invokedLocalMessages.any { it.localId == create.initialLocalId }) {
                        complete(started); return@launch
                    }
                    mutable.update { it.copy(canRetryInput = false) }
                    check(create.initialLocalId !in queued.indeterminateLocalIds) { "该输入的执行结果待确认，请进入原任务核对" }
                    if (retryInput) {
                        hub.session.api.sendHarnessMessage(started.task.taskId, draft.submittedInput ?: inputBody(draft, create, started, member))
                        complete(started)
                    } else mutable.update { it.copy(canRetryInput = true, status = "原输入仍待确认。可以继续查询，或使用原内容和原身份重试。") }
                    return@launch
                }
                for (index in draft.files.indices) {
                    val file = draft.files[index]
                    if (file.uploaded != null) continue
                    mutable.update { it.copy(status = "正在准备附件 ${index + 1}/${draft.files.size}…") }
                    val result = AttachmentPreparer(appContext).prepare(Uri.parse(file.uri))
                    val prepared = (result as? PrepareResult.Ready)?.attachment ?: error("附件无法读取或超过大小限制，请保留草稿后核对文件")
                    val upload = hub.session.api.uploadFile(started.sessionId, prepared.filename, Base64.getEncoder().encodeToString(prepared.bytes), prepared.mimeType)
                    check(upload.success && upload.path != null) { upload.error ?: "附件上传失败" }
                    val attachment = AttachmentMetadata(id = prepared.id, filename = prepared.filename, mimeType = prepared.mimeType, size = prepared.sizeBytes, path = upload.path!!)
                    draft = draft.copy(files = draft.files.mapIndexed { i, entry -> if (i == index) entry.copy(uploaded = attachment) else entry })
                    mutable.update { it.copy(draft = draft) }; persist(draft)
                }
                val submitted = inputBody(draft, create, started, member)
                draft = draft.copy(sendPending = true, submittedInput = submitted)
                mutable.update { it.copy(draft = draft, status = "正在发送原输入…") }; persist(draft)
                submittingFirstTime = true
                hub.session.api.sendHarnessMessage(started.task.taskId, submitted)
                complete(started)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) {
                val draft = mutable.value.draft
                if (freshCreate && failure is ApiError && failure.status in listOf(400, 403, 404, 409, 422) &&
                    draft.create != null && target == null && !draft.sendPending) {
                    val absent = try { hub.session.api.getHarnessOperation(draft.create.operationId); false }
                        catch (lookup: ApiError) { lookup.status == 404 }
                        catch (cancelled: CancellationException) { throw cancelled }
                        catch (_: Exception) { false }
                    if (absent) {
                        val editable = draft.copy(create = null)
                        mutable.update { it.copy(draft = editable) }; persist(editable)
                    }
                }
                val rejectedBeforeAcceptance = submittingFirstTime && failure is ApiError &&
                    failure.code in setOf("configuration_unconfirmed", "model_connection_unavailable", "control_unsettled", "invalid_request")
                target?.takeIf { !draft.sendPending || rejectedBeforeAcceptance }?.let { started ->
                    val repair = draft.copy(sendPending = false, submittedInput = null, repairTaskId = started.task.taskId)
                    mutable.update { it.copy(draft = repair, status = "修正后继续发送到原任务") }
                    persist(repair)
                    hub.projectStore.invalidate()
                }
                mutable.update { it.copy(error = failure.message ?: "操作未完成，草稿已保留") }
            }
            finally { mutable.update { it.copy(busy = false) } }
        }
    }

    private fun inputBody(draft: NewProjectDraft, create: HarnessTaskCreateRequest, target: HarnessCreatedTarget, member: HarnessMember) =
        buildJsonObject {
            put("text", draft.text)
            put("localId", create.initialLocalId)
            put("bindingRevision", member.bindingRevision)
            put("expectedRuntimeId", target.runtimeId)
            put("configSnapshotId", create.configSnapshotId)
            if (draft.files.isNotEmpty()) put("attachments", HapiJson.encodeToJsonElement(draft.files.map { requireNotNull(it.uploaded) }))
        }

    private suspend fun complete(target: HarnessCreatedTarget) {
        writes.withLock { completed = true; draftKey?.let { hub.chatDrafts.clear(it) } }
        hub.projectStore.invalidate()
        mutable.update { it.copy(sentSessionId = target.sessionId, sentTaskId = target.task.taskId, status = "输入已接收") }
    }
}

package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.data.api.AgentControlApi
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.HarnessApi
import app.hapi.data.store.SessionDetailStore
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.ModelCatalog
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.catalog.PermissionModes
import app.hapi.protocol.wire.CodexModelSummary
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HarnessTaskControl
import app.hapi.protocol.wire.SavedTaskControl
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/**
 * Table-driven flavor capability rules replacing scattered hardcoded `flavor == "..."` branches.
 */
private data class FlavorCapabilityProfile(
    val usesReasoningEffort: Boolean = false,
    val defersOptimisticConfig: Boolean = false,
    val remembersPerModelEffort: Boolean = false,
    val hidesPermissionModes: Boolean = false,
    val blocksTerminalPermissionSwitch: Boolean = false,
    val fetchesRemoteModels: Boolean = false,
)

private val DEFAULT_FLAVOR_PROFILE = FlavorCapabilityProfile()

private val FLAVOR_CAPABILITY_PROFILES: Map<String, FlavorCapabilityProfile> = mapOf(
    "claude" to FlavorCapabilityProfile(),
    "codex" to FlavorCapabilityProfile(
        usesReasoningEffort = true,
        fetchesRemoteModels = true,
    ),
    "opencode" to FlavorCapabilityProfile(
        usesReasoningEffort = true,
    ),
    "copilot" to FlavorCapabilityProfile(
        blocksTerminalPermissionSwitch = true,
    ),
    "pi" to FlavorCapabilityProfile(
        defersOptimisticConfig = true,
        remembersPerModelEffort = true,
    ),
    "dsh" to FlavorCapabilityProfile(
        defersOptimisticConfig = true,
        remembersPerModelEffort = true,
        hidesPermissionModes = true,
        fetchesRemoteModels = true,
    ),
)

internal sealed interface RemoteModelCatalogState {
    data object Idle : RemoteModelCatalogState
    data object Loading : RemoteModelCatalogState
    data class Loaded(val models: List<CodexModelSummary>) : RemoteModelCatalogState
    data object Failed : RemoteModelCatalogState
}

/**
 * Pure state/business controller for session configuration & capabilities:
 * model catalog loading, effort / reasoning-effort switching, permission mode switching,
 * Harness task control state, and config-blocking invariants. Zero Compose UI dependencies.
 */
internal class SessionCapabilityController(
    private val sessionId: String,
    private val api: ChatSessionApi,
    private val sessionStore: SessionDetailStore,
    private val scope: CoroutineScope,
    private val drafts: ChatDrafts?,
    summaryFlow: Flow<SessionSummary?>,
    private val emitEvent: (ChatEvent) -> Unit,
) {
    val configOpPending = MutableStateFlow(false)
    val taskControlState = MutableStateFlow<HarnessTaskControl?>(null)
    var pendingTaskControl: SavedTaskControl? = null
    private val remoteModels = MutableStateFlow<RemoteModelCatalogState>(RemoteModelCatalogState.Idle)

    val config: StateFlow<SessionConfigUi> = combine(
        sessionStore.sessionDetail(sessionId),
        summaryFlow,
        remoteModels,
        configOpPending,
        taskControlState,
    ) { detail, summary, models, _, _ ->
        buildConfigUi(detail, summary, models)
    }.stateIn(
        scope,
        SharingStarted.Eagerly,
        buildConfigUi(
            sessionStore.currentDetail(sessionId),
            sessionStore.sessions.value.firstOrNull { it.id == sessionId },
            RemoteModelCatalogState.Idle,
        ),
    )

    private fun profileOf(flavor: String?): FlavorCapabilityProfile =
        if (flavor == null) DEFAULT_FLAVOR_PROFILE
        else FLAVOR_CAPABILITY_PROFILES[flavor] ?: DEFAULT_FLAVOR_PROFILE

    fun currentDetail(): Session? = sessionStore.currentDetail(sessionId)

    fun currentFlavor(): String? =
        currentDetail()?.metadata?.flavor
            ?: sessionStore.sessions.value.firstOrNull { it.id == sessionId }?.metadata?.flavor

    fun terminalControlled(detail: Session?): Boolean =
        detail?.agentState?.controlledByUser == true &&
            detail.metadata?.capabilities?.concurrentClients != true

    fun configurationBlocked(detail: Session?): Boolean =
        (taskControlState.value?.phase?.let { it != "synced" } == true || pendingTaskControl != null) ||
            (detail?.metadata?.let {
                it.piCatalogRefreshPending ||
                    it.runtimeConfiguration?.status in listOf("applying", "partial", "unknown")
            } ?: false)

    suspend fun refreshTaskControl() {
        val taskId = currentDetail()?.metadata?.harnessTask?.taskId ?: return
        val endpoint = api as? HarnessApi ?: return
        try {
            taskControlState.value = endpoint.getHarnessTaskControl(taskId).control
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Preserve the last confirmed state during reconnect.
        }
    }

    fun setPermissionMode(mode: PermissionMode) {
        val profile = profileOf(currentFlavor())
        if (profile.blocksTerminalPermissionSwitch && terminalControlled(currentDetail())) return
        runConfigChange(
            optimistic = { it.copy(permissionMode = mode.wireId) },
            call = { api.setPermissionMode(sessionId, mode.wireId) },
        )
    }

    fun setModel(model: String?) {
        val flavor = currentFlavor()
        val profile = profileOf(flavor)
        runConfigChange(
            optimistic = { if (profile.defersOptimisticConfig) it else it.copy(model = model) },
            call = {
                if (profile.remembersPerModelEffort && flavor != null) {
                    saveRememberedEffort(flavor, currentDetail())
                }
                api.setModel(sessionId, model)
                if (profile.remembersPerModelEffort && flavor != null && model != null) {
                    restoreRememberedEffort(flavor, model)
                }
            },
        )
    }

    fun setEffort(effort: String?) {
        val profile = profileOf(currentFlavor())
        runConfigChange(
            optimistic = {
                when {
                    profile.defersOptimisticConfig -> it
                    profile.usesReasoningEffort -> it.copy(modelReasoningEffort = effort)
                    else -> it.copy(effort = effort)
                }
            },
            call = {
                if (profile.usesReasoningEffort) {
                    api.setModelReasoningEffort(sessionId, effort)
                } else {
                    api.setEffort(sessionId, effort)
                }
            },
        )
    }

    fun confirmActualConfiguration() {
        val endpoint = api as? HarnessApi ?: return
        val detail = currentDetail() ?: return
        val identity = detail.metadata?.harnessTask ?: return
        val observation = detail.metadata?.runtimeConfiguration ?: return
        runConfigChange(optimistic = { it }, call = {
            val key = "config-confirm"
            val saved = drafts?.loadState(sessionId, key)?.takeIf { it.isNotBlank() }
            val body = saved?.let { HapiJson.parseToJsonElement(it).jsonObject } ?: buildJsonObject {
                put("operationId", UUID.randomUUID().toString())
                put("runtimeId", identity.runtimeId)
                put("observedAt", observation.observedAt)
                put("action", if (observation.status == "unknown") "observe" else "accept")
            }
            drafts?.saveState(sessionId, key, body.toString())
            val result = endpoint.confirmPiConfiguration(sessionId, body)
            if (result.operation.state in listOf("succeeded", "failed")) drafts?.saveState(sessionId, key, "")
            if (result.operation.state == "failed") error("实际配置已变化，请重新读取后确认")
            if (result.operation.state != "succeeded") error("实际设置确认结果待核对，请保留草稿并查询原操作")
        })
    }

    fun refreshModelOptions() {
        if (remoteModels.value !is RemoteModelCatalogState.Loading) {
            remoteModels.value = RemoteModelCatalogState.Idle
        }
        loadModelOptions()
    }

    fun loadModelOptions() {
        val flavor = currentFlavor()
        if (flavor == "pi" && api is HarnessApi) {
            refreshPiCatalog(api)
            return
        }
        if (!profileOf(flavor).fetchesRemoteModels) return
        if (remoteModels.value is RemoteModelCatalogState.Loading ||
            remoteModels.value is RemoteModelCatalogState.Loaded
        ) return

        remoteModels.value = RemoteModelCatalogState.Loading
        scope.launch {
            remoteModels.value = try {
                val response = fetchRemoteModelCatalog(flavor)
                val models = response.models
                if (response.success && models != null) {
                    RemoteModelCatalogState.Loaded(models)
                } else {
                    emitEvent(ChatEvent.Notice(ChatNotice.ModelsLoadFailed(response.error)))
                    RemoteModelCatalogState.Failed
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                emitEvent(ChatEvent.Notice(ChatNotice.ModelsLoadFailed(error.message)))
                RemoteModelCatalogState.Failed
            }
        }
    }

    private fun refreshPiCatalog(endpoint: HarnessApi) {
        if (!configOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                endpoint.refreshPiCatalog(sessionId)
                sessionStore.loadSessionDetail(sessionId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                emitEvent(ChatEvent.Notice(ChatNotice.ModelsLoadFailed(failure.message)))
            } finally {
                configOpPending.value = false
            }
        }
    }

    private suspend fun fetchRemoteModelCatalog(flavor: String?): CodexModelsResponse {
        if (flavor == "dsh" && api is AgentControlApi) {
            val dsh = api.getDshModels(sessionId)
            return CodexModelsResponse(
                success = dsh.success,
                models = dsh.availableModels?.map {
                    CodexModelSummary(it.modelId, it.name ?: it.modelId, it.modelId == dsh.currentModelId)
                },
                error = dsh.error,
            )
        }
        return api.getSessionCodexModels(sessionId)
    }

    private suspend fun saveRememberedEffort(flavor: String, before: Session?) {
        val oldModel = when (flavor) {
            "pi" -> before?.metadata?.piSelectedModel?.let { "${it.provider}/${it.modelId}" }
            else -> before?.metadata?.dshSelectedModel
        }
        val oldEffort = if (flavor == "pi") before?.effort else before?.metadata?.dshSelectedEffort
        if (oldModel != null && oldEffort != null) {
            drafts?.saveState(sessionId, "thinking:$flavor:$oldModel", oldEffort)
        }
    }

    private suspend fun restoreRememberedEffort(flavor: String, model: String) {
        sessionStore.loadSessionDetail(sessionId)
        val actual = currentDetail()
        val remembered = drafts?.loadState(sessionId, "thinking:$flavor:$model") ?: return
        val levels = if (flavor == "pi") {
            actual?.metadata?.piAvailableThinkingLevels
        } else {
            actual?.metadata?.dshEffortOptions?.map { it.value }
        }
        if (remembered in levels.orEmpty()) {
            api.setEffort(sessionId, remembered.takeUnless { it.isEmpty() })
        }
    }

    private fun runConfigChange(optimistic: (Session) -> Session, call: suspend () -> Unit) {
        if (!configOpPending.compareAndSet(expect = false, update = true)) return
        sessionStore.updateDetailLocal(sessionId, optimistic)
        scope.launch {
            try {
                call()
                if (profileOf(currentFlavor()).defersOptimisticConfig) {
                    sessionStore.loadSessionDetail(sessionId)
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                runCatching { sessionStore.loadSessionDetail(sessionId) }
                emitEvent(ChatEvent.Notice(ChatNotice.ConfigUpdateFailed(error.message)))
            } finally {
                configOpPending.value = false
            }
        }
    }

    private fun buildConfigUi(
        detail: Session?,
        summary: SessionSummary?,
        models: RemoteModelCatalogState,
    ): SessionConfigUi {
        val flavor = detail?.metadata?.flavor ?: summary?.metadata?.flavor
        val profile = profileOf(flavor)
        val model = when (flavor) {
            "pi" -> detail?.metadata?.piSelectedModel?.let { "${it.provider}/${it.modelId}" } ?: detail?.model
            "dsh" -> detail?.metadata?.dshSelectedModel ?: detail?.model
            else -> detail?.model
        }
        val modelOptions: List<CatalogOption>?
        var modelOptionsLoading = false
        var effort: String? = null
        var effortOptions: List<CatalogOption>? = null

        when {
            flavor == "pi" -> {
                modelOptions = detail?.metadata?.piAvailableModels.orEmpty()
                    .filter { !it.provider.isNullOrBlank() }
                    .map { CatalogOption("${it.provider}/${it.modelId}", "${it.name ?: it.modelId} · ${it.provider}") }
                effort = detail?.effort
                effortOptions = detail?.metadata?.piAvailableThinkingLevels
                    ?.map { CatalogOption(it, if (it == "off") "关闭" else it) }
            }
            flavor == "claude" -> {
                modelOptions = ModelCatalog.claudeModelOptions(model)
                effort = detail?.effort
                effortOptions = ModelCatalog.claudeEffortOptions(effort)
            }
            profile.fetchesRemoteModels -> {
                when (models) {
                    is RemoteModelCatalogState.Loaded -> {
                        modelOptions = models.models.map { row ->
                            CatalogOption(
                                value = row.id,
                                label = row.displayName + if (row.isDefault) " · default" else "",
                            )
                        }
                        val selected = models.models.firstOrNull { it.id == model }
                            ?: models.models.firstOrNull { it.isDefault }
                        val efforts = selected?.supportedReasoningEfforts.orEmpty()
                        if (profile.usesReasoningEffort && efforts.isNotEmpty()) {
                            effort = detail?.modelReasoningEffort
                            effortOptions = listOf(CatalogOption(null, "Default")) + efforts.map { level ->
                                CatalogOption(level, level.replaceFirstChar { it.uppercaseChar() })
                            }
                        }
                    }
                    is RemoteModelCatalogState.Loading -> {
                        modelOptions = emptyList()
                        modelOptionsLoading = true
                    }
                    else -> modelOptions = emptyList()
                }
            }
            else -> modelOptions = null
        }

        if (flavor == "dsh") {
            effort = detail?.metadata?.dshSelectedEffort
            effortOptions = detail?.metadata?.dshEffortOptions?.takeIf { it.isNotEmpty() }?.map {
                CatalogOption(it.value.ifEmpty { null }, it.name ?: it.value.ifEmpty { "提供方默认" })
            }
        }

        return SessionConfigUi(
            flavor = flavor,
            active = detail?.active ?: summary?.active ?: false,
            controlledByUser = terminalControlled(detail),
            permissionMode = detail?.permissionMode,
            permissionModes = if (profile.hidesPermissionModes) emptyList() else PermissionModes.forFlavor(flavor),
            model = model,
            modelOptions = modelOptions,
            modelOptionsLoading = modelOptionsLoading,
            effort = effort,
            effortOptions = effortOptions,
            runtimeStatus = detail?.metadata?.runtimeConfiguration?.status,
            catalogRefreshPending = detail?.metadata?.piCatalogRefreshPending == true,
            taskControlPhase = taskControlState.value?.phase,
            changeDisabled = configOpPending.value ||
                (profile.defersOptimisticConfig && (detail?.active != true || detail.thinking)),
        )
    }
}

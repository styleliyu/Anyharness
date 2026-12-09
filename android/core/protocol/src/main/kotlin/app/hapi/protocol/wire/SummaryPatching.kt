package app.hapi.protocol.wire

import app.hapi.protocol.catalog.AgentFlavor
import kotlin.math.max

/**
 * Summary-side patch path — port of `shared/src/sessionSummary.ts`
 * (`computePendingRequests*`, `computeTodoProgress`, `toSessionSummary`) and
 * list-cache patch rules (`patchSessionSummary`, `isRenderIrrelevantPatch`,
 * `sameSessionSummaryMetadata`, `canApplyVersionedSummaryPatch`).
 */
object SummaryPatching {

    const val PENDING_REQUEST_SUMMARY_CAP: Int = 5

    const val KIND_PERMISSION: String = "permission"
    const val KIND_INPUT: String = "input"

    private val INPUT_REQUEST_TOOLS = setOf(
        "AskUserQuestion",
        "ask_user_question",
        "ExitPlanMode",
        "exit_plan_mode",
        "request_user_input",
    )

    private fun classifyKind(tool: String): String =
        if (tool in INPUT_REQUEST_TOOLS) KIND_INPUT else KIND_PERMISSION

    // ------------------------------------------------------- derivations --

    fun computePendingRequestKinds(agentState: AgentState?): List<String> {
        val requests = agentState?.requests ?: return emptyList()
        val kinds = LinkedHashSet<String>()
        for (request in requests.values) {
            kinds.add(classifyKind(request.tool))
        }
        return if (KIND_PERMISSION in kinds && KIND_INPUT in kinds) {
            listOf(KIND_PERMISSION, KIND_INPUT)
        } else {
            kinds.toList()
        }
    }

    fun computePendingRequests(
        agentState: AgentState?,
        fallbackSince: Long,
        cap: Int = PENDING_REQUEST_SUMMARY_CAP,
    ): List<PendingRequest> {
        val requests = agentState?.requests ?: return emptyList()
        val items = requests.map { (id, request) ->
            PendingRequest(
                id = id,
                kind = classifyKind(request.tool),
                tool = request.tool,
                since = request.createdAt ?: fallbackSince,
            )
        }.sortedWith(compareBy({ it.since }, { it.id }))
        return if (cap >= items.size) items else items.take(max(0, cap))
    }

    fun computePendingRequestsCount(agentState: AgentState?): Int =
        agentState?.requests?.size ?: 0

    fun computeTodoProgress(todos: List<TodoItem>?): TodoProgress? {
        if (todos.isNullOrEmpty()) return null
        return TodoProgress(
            completed = todos.count { it.status == "completed" },
            total = todos.size,
        )
    }

    /**
     * `getSummaryAgentSessionId`: with a known flavor, only that flavor's id
     * field counts (trimmed, blank ⇒ null). Fallback chain applies when the
     * flavor is missing or unknown.
     */
    private fun summaryAgentSessionId(metadata: SessionMetadata): String? {
        val flavor = metadata.flavor
        if (AgentFlavor.isKnown(flavor)) {
            val flavorSessionId = when (flavor) {
                "codex" -> metadata.codexSessionId
                "agy" -> metadata.agySessionId
                "dsh" -> metadata.dshSessionId
                else -> null
            }
            return flavorSessionId?.trim()?.takeIf { it.isNotEmpty() }
        }
        return metadata.codexSessionId
            ?: metadata.agySessionId
            ?: metadata.dshSessionId
    }

    fun toSessionSummaryMetadata(metadata: SessionMetadata?): SessionSummaryMetadata? {
        if (metadata == null) return null
        return SessionSummaryMetadata(
            name = metadata.name,
            path = metadata.path,
            machineId = metadata.machineId,
            summary = metadata.summary?.let { SummaryText(it.text) },
            flavor = metadata.flavor,
            worktree = metadata.worktree,
            agentSessionId = summaryAgentSessionId(metadata),
            lifecycleState = metadata.lifecycleState,
            hapiMcpUrl = metadata.hapiMcpUrl,
            sessionOrigin = metadata.sessionOrigin,
            workspaceKind = metadata.workspaceKind,
            bridgeChannel = metadata.bridgeChannel,
            bridgeTarget = metadata.bridgeTarget,
        )
    }

    fun toSessionSummary(session: Session): SessionSummary = SessionSummary(
        id = session.id,
        active = session.active,
        thinking = session.thinking,
        activeAt = session.activeAt,
        updatedAt = session.updatedAt,
        contentRevision = session.contentRevision,
        readState = session.readState,
        createdAt = session.createdAt,
        lastUserMessageAt = session.lastUserMessageAt,
        hasConversationContent = session.hasConversationContent,
        pinned = session.pinned ?: false,
        globalPinned = session.globalPinned ?: false,
        metadata = toSessionSummaryMetadata(session.metadata),
        metadataVersion = session.metadataVersion,
        agentStateVersion = session.agentStateVersion,
        todosUpdatedAt = session.todosUpdatedAt ?: 0,
        todoProgress = computeTodoProgress(session.todos),
        pendingRequestsCount = computePendingRequestsCount(session.agentState),
        pendingRequestKinds = computePendingRequestKinds(session.agentState),
        pendingRequests = computePendingRequests(session.agentState, session.updatedAt),
        backgroundTaskCount = session.backgroundTaskCount ?: 0,
        futureScheduledMessageCount = 0,
        nextScheduledAt = null,
        model = session.model,
        modelReasoningEffort = session.modelReasoningEffort,
        effort = session.effort,
    )

    // ------------------------------------------------------- patch rules --

    fun applySessionSummaryPatch(current: SessionSummary, patch: SessionPatch): SessionSummary {
        var next = current.copy(
            contentRevision = patch.contentRevision?.let { max(current.contentRevision ?: 0, it) } ?: current.contentRevision,
            readState = SessionReadState.merge(current.readState, patch.readState),
            active = patch.active ?: current.active,
            thinking = patch.thinking ?: current.thinking,
            activeAt = patch.activeAt ?: current.activeAt,
            updatedAt = patch.updatedAt?.let { max(current.updatedAt, it) } ?: current.updatedAt,
            lastUserMessageAt = patch.lastUserMessageAt?.let { max(current.lastUserMessageAt ?: 0, it) } ?: current.lastUserMessageAt,
            backgroundTaskCount = patch.backgroundTaskCount ?: current.backgroundTaskCount,
            model = when (val model = patch.model) {
                is OptionalField.Present -> model.value
                OptionalField.Absent -> current.model
            },
            modelReasoningEffort = when (val value = patch.modelReasoningEffort) {
                is OptionalField.Present -> value.value
                OptionalField.Absent -> current.modelReasoningEffort
            },
            effort = when (val effort = patch.effort) {
                is OptionalField.Present -> effort.value
                OptionalField.Absent -> current.effort
            },
        )

        patch.todos?.let { todos ->
            if (todos.version >= current.todosUpdatedAt) {
                next = next.copy(
                    todoProgress = computeTodoProgress(todos.value),
                    todosUpdatedAt = todos.version,
                )
            }
        }
        patch.agentState?.let { agentState ->
            if (agentState.version >= current.agentStateVersion) {
                next = next.copy(
                    pendingRequestsCount = computePendingRequestsCount(agentState.value),
                    pendingRequestKinds = computePendingRequestKinds(agentState.value),
                    pendingRequests = computePendingRequests(agentState.value, next.updatedAt),
                    agentStateVersion = agentState.version,
                )
            }
        }
        patch.metadata?.let { metadata ->
            if (metadata.version >= current.metadataVersion) {
                next = next.copy(
                    metadata = toSessionSummaryMetadata(metadata.value),
                    metadataVersion = metadata.version,
                )
            }
        }
        return next
    }

    fun sameSessionSummaryMetadata(
        current: SessionSummaryMetadata?,
        next: SessionSummaryMetadata?,
    ): Boolean {
        if (current === next) return true
        if (current == null || next == null) return current == null && next == null
        return current.name == next.name
            && current.path == next.path
            && current.machineId == next.machineId
            && current.summary?.text == next.summary?.text
            && current.flavor == next.flavor
            && current.agentSessionId == next.agentSessionId
            && current.lifecycleState == next.lifecycleState
            && current.bridgeChannel == next.bridgeChannel
            && current.bridgeTarget == next.bridgeTarget
            && current.worktree?.basePath == next.worktree?.basePath
            && current.worktree?.branch == next.worktree?.branch
            && current.worktree?.name == next.worktree?.name
            && current.worktree?.worktreePath == next.worktree?.worktreePath
            && current.worktree?.createdAt == next.worktree?.createdAt
    }

    fun isRenderIrrelevantPatch(current: SessionSummary, next: SessionSummary): Boolean {
        return current.contentRevision == next.contentRevision && current.readState == next.readState &&
            current.active == next.active
            && current.thinking == next.thinking
            && current.updatedAt == next.updatedAt
            && current.lastUserMessageAt == next.lastUserMessageAt
            && current.backgroundTaskCount == next.backgroundTaskCount
            && current.model == next.model
            && current.modelReasoningEffort == next.modelReasoningEffort
            && current.effort == next.effort
            && current.pendingRequestsCount == next.pendingRequestsCount
            && current.todoProgress == next.todoProgress
            && current.pendingRequestKinds == next.pendingRequestKinds
            && current.pendingRequests.size == next.pendingRequests.size
            && current.pendingRequests.indices.all { i ->
                val req = current.pendingRequests[i]
                val nextReq = next.pendingRequests[i]
                req.id == nextReq.id && req.kind == nextReq.kind && req.tool == nextReq.tool
            }
            && sameSessionSummaryMetadata(current.metadata, next.metadata)
            && current.metadataVersion == next.metadataVersion
            && current.agentStateVersion == next.agentStateVersion
            && current.todosUpdatedAt == next.todosUpdatedAt
    }

    @Deprecated(
        "Gate against SessionSummary watermarks (applySessionSummaryPatch); " +
            "kept only to pin the legacy rule, mirroring the web reference."
    )
    fun canApplyVersionedSummaryPatch(patch: SessionPatch, detailPresent: Boolean): Boolean {
        if (patch.metadata == null && patch.agentState == null && patch.todos == null) {
            return true
        }
        return detailPresent
    }
}

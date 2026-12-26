package app.hapi.companion.feature.taskwatch

import app.hapi.companion.fcm.notificationTitle
import app.hapi.protocol.chat.isAskUserQuestionToolName
import app.hapi.protocol.chat.isRequestUserInputToolName
import app.hapi.protocol.wire.HarnessTask
import app.hapi.protocol.wire.HarnessTaskStatus
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

data class WatchTarget(
    val hubUrl: String,
    val sessionId: String,
    val overlay: Boolean,
    val taskId: String? = null,
    val expandImmediately: Boolean = false,
    val autoFollow: Boolean = true,
)

/** Process-only: monitoring never starts without a fresh user gesture. */
object TaskWatchRuntime {
    internal val mutableTarget = MutableStateFlow<WatchTarget?>(null)
    val target = mutableTarget.asStateFlow()

    private val mutableAppForeground = MutableStateFlow(false)
    /** True while any Activity of AnyHarness is visibly started in the foreground. */
    val appForeground = mutableAppForeground.asStateFlow()

    fun setAppForeground(foreground: Boolean) {
        mutableAppForeground.value = foreground
    }
}

enum class WatchStage { Syncing, Disconnected, Running, Approval, Input, Idle, Stopped, Error, Unavailable }

data class TaskWatchState(
    val title: String = "AnyHarness",
    val flavor: String? = null,
    val directoryName: String? = null,
    val stage: WatchStage = WatchStage.Syncing,
    val pending: Int = 0,
    val otherPendingCount: Int = 0,
    val otherPendingSessionId: String? = null,
    val otherRunningCount: Int = 0,
    val otherRunningSessionId: String? = null,
    val startedAt: Long? = null,
    val syncedAt: Long? = null,
    val requestId: String? = null,
    val question: Boolean = false,
    val queueControl: app.hapi.protocol.wire.QueueControl? = null,
    val aggregate: HarnessTaskStatus? = null,
    val mainSessionId: String? = null,
    val requestSessionId: String? = null,
)

/** An in-flight queue check is safe during resync. Stale prompts must never offer approval. */
internal fun TaskWatchState.canShowNotificationActions(quickApprovalActionsEnabled: Boolean): Boolean = when (stage) {
    WatchStage.Disconnected, WatchStage.Unavailable, WatchStage.Error, WatchStage.Stopped -> false
    WatchStage.Syncing -> queueControl?.settled == false && queueControl.operationId != null
    WatchStage.Approval -> quickApprovalActionsEnabled && !question && !requestId.isNullOrBlank()
    WatchStage.Input -> false
    WatchStage.Running, WatchStage.Idle -> requestId == null
}

internal fun WatchTarget.followSession(nextSessionId: String): WatchTarget = copy(
    sessionId = nextSessionId,
    taskId = taskId.takeIf { sessionId == nextSessionId },
    expandImmediately = false,
)

internal fun taskWatchState(task: HarnessTask): TaskWatchState {
    val status = task.status
    val request = status?.takeIf { it.phase == "waiting" }?.requests?.firstOrNull()
    val stage = when (status?.phase) {
        "offline" -> WatchStage.Disconnected
        "collaborating", "running" -> WatchStage.Running
        "waiting" -> if (request?.kind == "input") WatchStage.Input else WatchStage.Approval
        "failed" -> WatchStage.Error
        "stopped" -> WatchStage.Stopped
        "idle", "turn_finished" -> WatchStage.Idle
        "unavailable" -> WatchStage.Unavailable
        else -> WatchStage.Syncing
    }
    return TaskWatchState(
        title = notificationTitle(
            task.sessionId ?: task.session?.id,
            task.title.takeUnless { it == task.taskId },
            task.session?.metadata?.name,
            task.session?.metadata?.summary?.text,
            task.session?.metadata?.path,
        ),
        flavor = task.session?.metadata?.flavor,
        directoryName = task.session?.metadata?.path?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\')?.takeIf { it.isNotBlank() },
        stage = stage,
        pending = status?.requests?.size ?: 0,
        startedAt = status?.startedAt?.takeIf { stage == WatchStage.Running },
        syncedAt = status?.observedAt,
        requestId = request?.takeIf { it.kind == "permission" || it.kind == "input" }?.requestId,
        question = request?.kind == "input",
        requestSessionId = request?.sessionId,
        mainSessionId = task.sessionId,
        aggregate = status,
        queueControl = task.session?.queueControl?.takeIf { request == null || request.sessionId == task.sessionId },
    )
}

/**
 * Pure SSE watch projection for the focused session plus global background
 * pending-approval radar across all sessions (FR-4.2, RL-3).
 */
internal fun taskWatchState(
    session: Session?,
    connected: Boolean,
    fresh: Boolean,
    syncedAt: Long?,
    endedReason: String? = null,
    allSessions: List<SessionSummary> = emptyList(),
): TaskWatchState {
    val requests = session?.agentState?.requests.orEmpty().values
    val questions = requests.count { isAskUserQuestionToolName(it.tool) || isRequestUserInputToolName(it.tool) }
    val first = session?.agentState?.requests?.entries?.minByOrNull { it.value.createdAt ?: 0 }
    val stage = when {
        !connected -> WatchStage.Disconnected
        !fresh -> WatchStage.Syncing
        session?.queueControl?.settled == false -> WatchStage.Syncing
        endedReason == "error" -> WatchStage.Error
        session == null -> WatchStage.Unavailable
        !session.active -> WatchStage.Stopped
        questions > 0 -> WatchStage.Input
        requests.isNotEmpty() -> WatchStage.Approval
        session.thinking -> WatchStage.Running
        else -> WatchStage.Idle
    }
    val dirName = (session?.metadata?.worktree?.basePath ?: session?.metadata?.path)
        ?.trimEnd('/', '\\')
        ?.substringAfterLast('/')
        ?.substringAfterLast('\\')
        ?.takeIf { it.isNotBlank() }
    val otherPending = allSessions
        .filter { it.id != session?.id && it.active && it.pendingRequestsCount > 0 && it.metadata?.lifecycleState != "archived" }
        .sortedBy { it.pendingRequests.firstOrNull()?.since ?: it.updatedAt }
    val otherPendingCount = otherPending.sumOf { it.pendingRequestsCount }
    val otherRunning = allSessions
        .filter { it.id != session?.id && it.active && it.thinking && it.metadata?.lifecycleState != "archived" }
        .sortedByDescending { it.updatedAt }
    return TaskWatchState(
        queueControl = session?.queueControl,
        requestId = first?.key,
        question = first?.value?.tool?.let { isAskUserQuestionToolName(it) || isRequestUserInputToolName(it) } == true,
        title = notificationTitle(
            session?.id,
            session?.metadata?.name,
            session?.metadata?.summary?.text,
            session?.metadata?.worktree?.basePath,
            session?.metadata?.path,
        ),
        flavor = session?.metadata?.flavor,
        directoryName = dirName,
        stage = stage,
        pending = requests.size,
        otherPendingCount = otherPendingCount,
        otherPendingSessionId = otherPending.firstOrNull()?.id,
        otherRunningCount = otherRunning.size,
        otherRunningSessionId = otherRunning.firstOrNull()?.id,
        startedAt = session?.activeTurnStartedAt?.takeIf { stage == WatchStage.Running && it > 0 },
        syncedAt = syncedAt,
        mainSessionId = session?.id,
    )
}

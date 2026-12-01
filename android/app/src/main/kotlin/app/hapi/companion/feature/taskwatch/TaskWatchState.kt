package app.hapi.companion.feature.taskwatch

import app.hapi.protocol.chat.isAskUserQuestionToolName
import app.hapi.protocol.chat.isRequestUserInputToolName
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.HarnessTask
import app.hapi.protocol.wire.HarnessTaskStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

data class WatchTarget(val hubUrl: String, val sessionId: String, val overlay: Boolean, val taskId: String? = null)

/** Process-only: monitoring never starts without a fresh user gesture. */
object TaskWatchRuntime {
    internal val mutableTarget = MutableStateFlow<WatchTarget?>(null)
    val target = mutableTarget.asStateFlow()
}

enum class WatchStage { Syncing, Disconnected, Running, Approval, Input, Idle, Stopped, Error, Unavailable }

data class TaskWatchState(
    val title: String = "HAPI",
    val stage: WatchStage = WatchStage.Syncing,
    val pending: Int = 0,
    val startedAt: Long? = null,
    val syncedAt: Long? = null,
    val requestId: String? = null,
    val question: Boolean = false,
    val queueControl: app.hapi.protocol.wire.QueueControl? = null,
    val aggregate: HarnessTaskStatus? = null,
    val mainSessionId: String? = null,
    val requestSessionId: String? = null,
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
    return TaskWatchState(title = task.title, stage = stage, pending = status?.requests?.size ?: 0,
        startedAt = status?.startedAt?.takeIf { stage == WatchStage.Running }, syncedAt = status?.observedAt,
        requestId = request?.requestId, question = request?.kind == "input", requestSessionId = request?.sessionId,
        mainSessionId = task.sessionId, aggregate = status,
        queueControl = task.session?.queueControl?.takeIf { request == null || request.sessionId == task.sessionId })
}

/** Connection freshness outranks cached activity; idle is never evidence of success. */
internal fun taskWatchState(
    session: Session?,
    connected: Boolean,
    fresh: Boolean,
    syncedAt: Long?,
    endedReason: String? = null,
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
    return TaskWatchState(
        queueControl = session?.queueControl,
        requestId = first?.key,
        question = first?.value?.tool?.let { isAskUserQuestionToolName(it) || isRequestUserInputToolName(it) } == true,
        title = session?.metadata?.name?.takeIf { it.isNotBlank() }
            ?: session?.metadata?.summary?.text?.takeIf { it.isNotBlank() }
            ?: session?.metadata?.path?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\')
                ?.takeIf { it.isNotBlank() } ?: "HAPI",
        stage = stage,
        pending = requests.size,
        startedAt = session?.activeTurnStartedAt?.takeIf { stage == WatchStage.Running && it > 0 },
        syncedAt = syncedAt,
    )
}

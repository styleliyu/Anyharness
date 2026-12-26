package app.hapi.companion.feature.home

import app.hapi.data.api.ApiError
import app.hapi.data.store.LastSeenState
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.CleanupSessionRequest
import app.hapi.protocol.wire.SessionSummary
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal fun reviewedUnread(
    displayed: List<SessionSummary>,
    current: List<SessionSummary>,
    filter: WorkbenchFilterState,
    readState: LastSeenState,
    nowMs: Long = System.currentTimeMillis(),
): List<SessionSummary> {
    val byId = current.associateBy { it.id }
    return displayed.filter {
        it == byId[it.id] && filter.matches(it, readState, nowMs) && LastSeenStore.isUnread(it, readState)
    }
}

internal enum class CleanupStop(val reason: String) {
    CHANGED("窗口、筛选或连接已变化"),
    INVALID_VERSION("窗口记录不完整，无法安全清理"),
    UNSUPPORTED("窗口已移除或电脑端不支持安全清理"),
    UNCONFIRMED("未收到完整确认"),
}

internal data class CleanupResult(val confirmed: Int, val total: Int, val stop: CleanupStop? = null) {
    val message get() = if (stop == null) "已清理 $confirmed 条历史会话"
        else "已确认清理 $confirmed/$total 条。${stop.reason}，已停止，请刷新后重新核对。"
}

internal data class CleanupReview(
    val targets: List<SessionSummary>,
    val filter: WorkbenchFilterState,
    val query: String,
    val namespace: String,
    val epoch: Long,
) {
    val hasVersions = targets.all { CleanupSessionRequest.from(it) != null }

    suspend fun execute(
        stillCurrent: () -> Boolean,
        confirm: suspend () -> List<SessionSummary>,
        current: () -> List<SessionSummary>,
        readState: () -> LastSeenState,
        onProgress: (Int) -> Unit = {},
        cleanup: suspend (SessionSummary) -> Unit,
    ): CleanupResult {
        var deleted = 0
        fun stopped(reason: CleanupStop = CleanupStop.CHANGED) = CleanupResult(deleted, targets.size, reason)
        if (targets.size < 2 || targets.any { it.id.isBlank() } ||
            targets.distinctBy { it.id }.size != targets.size || !stillCurrent()
        ) return stopped()
        if (!hasVersions) return stopped(CleanupStop.INVALID_VERSION)
        val freshRows = try {
            confirm()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return stopped(CleanupStop.UNCONFIRMED)
        }
        if (!stillCurrent()) return stopped()
        val confirmed = freshRows.associateBy { it.id }
        val localRows = current()
        val local = localRows.associateBy { it.id }
        if (confirmed.size != freshRows.size || local.size != localRows.size) return stopped()
        val seen = readState()
        val now = System.currentTimeMillis()
        for (target in targets) {
            val fresh = confirmed[target.id] ?: return stopped()
            val version = CleanupSessionRequest.from(fresh) ?: return stopped(CleanupStop.INVALID_VERSION)
            if (local[target.id] != target || !WorkbenchSearchMerger.canBulkDelete(target, filter.followUpIds) ||
                !WorkbenchSearchMerger.canBulkDelete(fresh, filter.followUpIds) || !filter.matches(fresh, seen, now) ||
                version != CleanupSessionRequest.from(target) || fresh.metadata != target.metadata ||
                fresh.hasConversationContent != target.hasConversationContent
            ) return stopped()
        }
        onProgress(0)
        for (target in targets) {
            currentCoroutineContext().ensureActive()
            if (!stillCurrent() || current().singleOrNull { it.id == target.id } != target ||
                !filter.matches(target, readState(), System.currentTimeMillis())
            ) return stopped()
            try {
                cleanup(confirmed.getValue(target.id))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                // A missing receipt can also mean success. Never retry or fall back to ordinary deletion.
                return stopped(when ((failure as? ApiError)?.status) {
                    409 -> CleanupStop.CHANGED
                    404, 405, 501 -> CleanupStop.UNSUPPORTED
                    else -> CleanupStop.UNCONFIRMED
                })
            }
            deleted++
            onProgress(deleted)
        }
        return CleanupResult(deleted, targets.size)
    }
}

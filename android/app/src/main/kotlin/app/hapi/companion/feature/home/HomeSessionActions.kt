package app.hapi.companion.feature.home

import app.hapi.data.api.ApiError
import app.hapi.data.store.SessionListStore

// An exception message may contain a raw response body, a computer address or a file path.
internal fun Throwable.homeActionIssue(action: String): String = when ((this as? ApiError)?.status) {
    401 -> "无法$action，请检查与电脑的配对。"
    403 -> "无权$action，请在电脑上核对权限。"
    404, 409 -> "无法$action，请刷新后核对窗口或目录。"
    429 -> "操作过于频繁，请稍后再试。"
    else -> "未确认${action}结果，请检查电脑连接并刷新核对。"
}

internal const val DIRECTORY_READ_ISSUE = "无法读取此目录，请检查电脑连接和目录访问权限。"

internal suspend fun SessionListStore.archiveHomeSession(sessionId: String) {
    archiveSession(sessionId)
    runCatching { refresh() }
}

internal suspend fun SessionListStore.toggleHomeSessionPin(sessionId: String, pinned: Boolean) {
    setPinMode(sessionId, if (pinned) "none" else "project")
}

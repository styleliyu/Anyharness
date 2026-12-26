package app.hapi.companion.feature.sessions

import app.hapi.data.api.ApiError
import java.io.IOException

// Shared by chat, the session list and the share picker. Neither the response body
// nor the exception message is safe to render, even if the server returned JSON.
fun formatReopenError(error: Exception): String = when {
    error is IOException -> "暂时连不上电脑，请检查网络和电脑端是否在线。"
    error !is ApiError -> "未能确认窗口状态，请刷新后核对。"
    error.status == 422 -> "会话信息不完整，请在电脑上检查原窗口。"
    error.status == 401 -> "无法验证此次连接，请检查与电脑的配对。"
    error.status == 403 -> "无法访问此窗口，请在电脑上检查权限。"
    error.status == 404 -> "找不到原窗口，请刷新列表后重新选择。"
    error.status == 409 && error.code == "resume_unavailable" -> "此窗口暂时无法恢复，请在电脑上检查原窗口。"
    error.status == 409 -> "窗口状态已变化，请刷新后重新核对。"
    error.status == 429 -> "操作过于频繁，请稍后再试。"
    error.status == 503 && error.code == "no_machine_online" -> "没有在线的电脑，请先打开电脑端。"
    else -> "未能确认窗口状态，请刷新后核对。"
}

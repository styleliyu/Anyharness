package app.hapi.companion.feature.files

import app.hapi.data.api.ApiError
import java.io.IOException

internal const val OUTSIDE_WORKSPACE = "该文件路径超出电脑授权的工作区范围，已拦截访问。"

/** Only the local operation label can be interpolated. Transport details may include URLs or credentials. */
internal fun fileFailureMessage(
    operation: String,
    detail: String? = null,
    cause: Throwable? = null,
): String {
    val api = cause as? ApiError
    val reason = detail.orEmpty().take(512).lowercase()
    return when {
        api?.code == "outside_workspace" || "outside workspace" in reason ||
            "outside the session workspace" in reason -> OUTSIDE_WORKSPACE
        api?.status == 401 -> "连接已失效，请重新连接电脑后重试。"
        api?.status == 403 || "permission denied" in reason || "access denied" in reason ||
            reason == "denied" || "eacces" in reason -> "没有访问权限，请在电脑上检查目录和文件权限。"
        "not a git repository" in reason || reason == "not a repo" ->
            "当前目录不是 Git 仓库，请切换到项目所在的窗口。"
        "session path not available" in reason -> "当前窗口的目录不可用，请在电脑上确认目录后刷新。"
        api?.status == 404 || "no such file or directory" in reason || "file not found" in reason ||
            "enoent" in reason -> "未找到文件或目录，请刷新后重新选择。"
        api?.status == 408 || api?.status == 504 || cause is IOException ||
            reason == "offline" || "timed out" in reason -> "暂时无法连接电脑，请检查网络和电脑连接后重试。"
        else -> "$operation，请刷新后重试。"
    }
}

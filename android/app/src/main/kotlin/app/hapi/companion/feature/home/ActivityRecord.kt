package app.hapi.companion.feature.home

import kotlinx.serialization.Serializable

@Serializable
internal data class ActivityRecord(
    val sessionId: String,
    val kind: ActivityKind,
    val observedAt: Long,
)

@Serializable
internal enum class ActivityKind(val title: String, val request: Boolean = false) {
    STARTED("开始运行"),
    FINISHED("停止运行"),
    APPROVAL("收到审批", true),
    QUESTION("收到提问", true),
    REQUESTED("收到请求", true),
    CHANGED("待处理请求变化", true),
    RESOLVED("请求已结束", true),
}

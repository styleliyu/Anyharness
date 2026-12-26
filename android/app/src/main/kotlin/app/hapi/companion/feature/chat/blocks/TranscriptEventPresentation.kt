package app.hapi.companion.feature.chat.blocks

import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.EventPresentation
import app.hapi.protocol.chat.formatResetTime
import app.hapi.protocol.chat.getEventPresentation
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.roundToInt

private val goalStates = setOf("active", "paused", "budgetLimited", "usageLimited", "blocked", "complete")
private const val DEFAULT_FAILURE = "操作未能完成，请在电脑上检查会话状态。"
private val reportedFailures = setOf(
    "请求过于频繁，请稍后再试。",
    "模型当前不可用，请选择其他模型后重试。",
    "身份验证失败，请在电脑上重新登录。",
    "使用额度已用尽，请检查额度或稍后再试。",
    "上下文已满，请压缩对话或开启新窗口。",
    "网络连接中断，请检查网络后重试。",
    "服务暂时不可用，请稍后再试。",
    "请求受服务策略限制，请调整内容后重试。",
    "执行遇到异常，请在电脑上检查进度。",
    "DeepSeek Harness 启动失败，请在电脑上检查安装和登录状态。",
    "会话恢复失败，请在电脑上核对原会话状态。",
    "当前版本不支持恢复会话，请在电脑上更新 DeepSeek Harness。",
    DEFAULT_FAILURE,
)

/** Shared by the visible event row, search and export. Unknown wire payloads must never become display text. */
internal fun transcriptEventPresentation(event: AgentEvent): EventPresentation = when (event.type) {
    "message" -> sessionNotice((event as? AgentEvent.Message)?.message.orEmpty())
    "api-error" -> apiFailure(event as? AgentEvent.ApiError)
    "error" -> {
        val message = (event.raw["message"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        EventPresentation("⚠️", message?.takeIf { it.length <= 64 && it in reportedFailures } ?: DEFAULT_FAILURE)
    }
    "failed" -> EventPresentation("⚠️", DEFAULT_FAILURE)
    "rate-limit" -> EventPresentation("⏳", "请求过于频繁，请稍后再试。")
    "limit-reached", "limit-warning" -> usageLimit(event)
    "ready" -> EventPresentation(null, "会话已就绪")
    "permission-mode-changed" -> {
        val label = when ((event.raw["mode"] as? JsonPrimitive)?.content) {
            "default" -> "默认"
            "read-only" -> "只读"
            "auto" -> "自动"
            "plan" -> "计划"
            "autoReview" -> "自动审查"
            "request-review" -> "请求审查"
            "agent-decides" -> "由代理决定"
            "always-proceed" -> "始终放行"
            "yolo" -> "跳过权限检查"
            else -> null
        }
        EventPresentation("🔐", label?.let { "权限模式已切换为$it" } ?: "权限模式已变更，请核对当前权限。")
    }
    "thread-goal-updated" -> {
        val goal = event.raw["goal"] as? JsonObject
        val status = (goal?.get("status") as? JsonPrimitive)?.content
        if (status != null && status in goalStates) getEventPresentation(event)
        else EventPresentation(null, "目标已更新")
    }
    "switch", "title-changed", "turn-duration", "microcompact", "compact", "compact-summary",
    "recap", "thread-goal-cleared", "token-count" -> getEventPresentation(event)
    else -> EventPresentation(null, "会话状态已更新")
}

// Only convert notices emitted by the launcher. Ordinary message text, including code, is user content.
private fun sessionNotice(text: String): EventPresentation = when {
    text.startsWith("New conversation: /sessions/") -> EventPresentation(null, "新对话已创建，可在窗口列表中查看。")
    text.startsWith("Message not confirmed: ") && text.endsWith("Inspect the queue before retrying.") ->
        EventPresentation("⚠️", "尚未确认消息是否发送，请先核对队列，避免重复发送。")
    text == "Native thread creation/binding is unconfirmed. Do not retry blindly; inspect the runtime before recovery." ||
        text == "Native lifecycle outcome is unknown after transport loss. Do not retry blindly; inspect the shared runtime log." ->
        EventPresentation("⚠️", "操作结果尚未确认，请先在电脑上核对会话状态，避免重复操作。")
    text == "Cannot restore held DSH input without its saved model preference; queue reconciliation is required." ->
        EventPresentation("⚠️", "暂时无法恢复待发送的内容，请先核对模型设置和队列。")
    else -> EventPresentation(null, text)
}

private fun apiFailure(event: AgentEvent.ApiError?): EventPresentation {
    fun count(value: Double?): Int? = value?.takeIf { it in 0.0..10_000.0 && it % 1.0 == 0.0 }?.toInt()
    val attempt = count(event?.retryAttempt)
    val limit = count(event?.maxRetries)?.takeIf { it > 0 }
    return when {
        attempt != null && limit != null && attempt >= limit ->
            EventPresentation("⚠️", "多次尝试后仍未成功，请检查连接和服务状态。")
        attempt != null && limit != null -> EventPresentation("⏳", "正在重试（$attempt/$limit）")
        attempt != null && attempt > 0 -> EventPresentation("⏳", "正在重试")
        else -> EventPresentation("⚠️", "服务请求失败，请检查连接后重试。")
    }
}

private fun usageLimit(event: AgentEvent): EventPresentation {
    val warning = event as? AgentEvent.LimitWarning
    val reached = event as? AgentEvent.LimitReached
    val period = when (warning?.limitType ?: reached?.limitType) {
        "five_hour" -> "5 小时"
        "seven_day" -> "7 天"
        else -> ""
    }
    val percent = warning?.utilization?.takeIf { it in 0.0..1.0 }?.let { (100 * it).roundToInt() }
    val end = (warning?.endsAt ?: reached?.endsAt)?.takeIf { it.isFinite() && it > 0 }
    val text = buildString {
        append(period)
        when {
            reached != null -> append("用量已达上限")
            percent != null -> append("额度已使用 $percent%")
            else -> append("用量提醒")
        }
        if (end != null) append(" · ").append(formatResetTime(end)).append(" 重置")
    }
    return EventPresentation(if (reached != null) "⏳" else "⚠️", text)
}

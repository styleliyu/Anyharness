package app.hapi.companion.ui.components

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun approvalScrollHint(maxValue: Int, canScrollForward: Boolean): String? = when {
    maxValue == 0 || maxValue == Int.MAX_VALUE -> null
    canScrollForward -> "上滑查看后续参数"
    else -> "已到参数末尾"
}

internal data class ApprovalCommand(val command: String, val parameters: JsonObject?)

internal fun approvalCommand(arguments: JsonElement?): ApprovalCommand? {
    val args = arguments as? JsonObject ?: return null
    val key = if ("command" in args) "command" else "cmd"
    val command = (args[key] as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotBlank() } ?: return null
    return ApprovalCommand(command.content, if (args.size == 1) null else JsonObject(args - key))
}

internal fun approvalArgumentText(arguments: JsonElement): String {
    val parsed = approvalCommand(arguments) ?: return arguments.toString()
    return if (parsed.parameters == null) parsed.command else parsed.command + "\n" + parsed.parameters
}

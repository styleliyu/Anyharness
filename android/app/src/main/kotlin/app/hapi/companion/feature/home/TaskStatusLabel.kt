package app.hapi.companion.feature.home

import app.hapi.protocol.wire.HarnessTaskStatus

internal fun taskStatusLabel(status: HarnessTaskStatus?, offline: Boolean = false): String = when {
    offline || status?.phase == "offline" -> "状态待同步"
    status?.phase == "waiting" -> "${status.requests.size} 项待处理" + if (status.collaborative) " · 协作中" else if (status.running) " · 执行中" else ""
    status?.phase == "collaborating" -> "协作中"
    status?.phase == "running" -> "执行中"
    status?.phase == "unknown" -> "结果待确认"
    status?.phase == "control_unknown" -> "任务控制待确认"
    status?.phase == "stopping" -> "正在停止"
    status?.phase == "resuming" -> "正在恢复"
    status?.phase == "stopped" -> if (status.access == "restorable") "已停止 · 可尝试恢复" else "已停止"
    status?.phase == "failed" -> "有执行失败"
    status?.phase == "turn_finished" -> "本轮执行已结束"
    status?.phase == "idle" -> "等待输入"
    else -> "状态待确认"
}

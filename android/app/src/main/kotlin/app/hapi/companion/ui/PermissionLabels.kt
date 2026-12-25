package app.hapi.companion.ui

import app.hapi.protocol.catalog.PermissionMode

internal val PermissionMode.approvalLabel: String
    get() = when (this) {
        PermissionMode.Default -> "按需审批"
        PermissionMode.Auto -> "自动执行"
        PermissionMode.Plan -> "仅规划"
        PermissionMode.AutoReview -> "自动审核"
        PermissionMode.ReadOnly -> "只读"
        PermissionMode.Yolo -> "跳过审批"
        PermissionMode.RequestReview -> "请求审查"
        PermissionMode.AgentDecides -> "由 Agent 决定"
        PermissionMode.AlwaysProceed -> "无限制"
    }

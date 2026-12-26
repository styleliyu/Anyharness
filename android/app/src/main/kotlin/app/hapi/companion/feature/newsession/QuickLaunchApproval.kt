package app.hapi.companion.feature.newsession

import app.hapi.companion.ui.approvalLabel
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.wire.SpawnSessionRequest

/** A quick launch must send exactly the permission choice shown for this computer and assistant. */
internal data class QuickLaunchApproval(
    val machineId: String,
    val agent: String,
    val mode: PermissionMode?,
) {
    val skipsApproval: Boolean get() = mode == PermissionMode.Yolo

    val description: String get() = when {
        skipsApproval -> "跳过审批，可修改工作目录外的文件"
        mode != null -> mode.approvalLabel
        agent == "agy" -> "未开启「跳过审批」。后台运行不支持逐条弹窗审批。"
        agent == "dsh" -> "助手请求授权时，逐次确认。"
        else -> "由助手管理权限。"
    }

    fun matches(machine: String, request: SpawnSessionRequest): Boolean =
        machine == machineId && request.agent == agent && request.permissionMode == mode?.wireId &&
            request.yolo == (if (agent == "dsh" || mode != null) null else false)

    companion object {
        fun resolve(stored: NewSessionPrefsData, machineId: String, agent: String): QuickLaunchApproval {
            val settings = NewSessionLogic.resolvePreferredLaunchSettings(agent, stored.launchSettings[machineId]?.get(agent))
            return QuickLaunchApproval(machineId, agent, PermissionMode.fromWireId(settings.permissionMode))
        }
    }
}

internal class QuickLaunchPermissionChanged : IllegalStateException()

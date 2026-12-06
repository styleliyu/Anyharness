/**
 * Structured error codes shared across CLI, Hub, Desktop, and Android (v0.10.0 RL-5).
 */
export const APP_ERROR_CODES = {
    SESSION_INACTIVE: 'session_inactive',
    SESSION_NOT_FOUND: 'session_not_found',
    SESSION_ACCESS_DENIED: 'session_access_denied',
    MACHINE_OFFLINE: 'no_machine_online',
    MACHINE_NOT_FOUND: 'machine_not_found',
    HUB_NOT_CONNECTED: 'hub_not_connected',
    INVALID_BODY: 'invalid_body',
    MODEL_NOT_SUPPORTED: 'model_not_supported',
    MODEL_REMOTE_ONLY: 'model_remote_only',
    MODEL_APPLY_FAILED: 'model_apply_failed',
    MODEL_LOAD_TIMEOUT: 'model_load_timeout',
    ATTACHMENT_PATH_INVALID: 'attachment_path_invalid',
    AGY_TOOL_DENIED: 'agy_tool_denied',
    AGY_AUTH_REQUIRED: 'agy_auth_required',
    AGY_QUOTA_LIMITED: 'agy_quota_limited',
    AGY_CRASH: 'agy_crash',
    RESUME_FAILED: 'resume_failed',
    BRIDGE_UNAVAILABLE: 'bridge_unavailable',
    BRIDGE_DISCONNECTED: 'bridge_disconnected',
    BRIDGE_SETUP_REQUIRED: 'bridge_setup_required',
    BRIDGE_UI_MISMATCH: 'BRIDGE_UI_MISMATCH',
    BRIDGE_CONVERSATION_MISMATCH: 'bridge_conversation_mismatch',
} as const

export type AppErrorCode = typeof APP_ERROR_CODES[keyof typeof APP_ERROR_CODES]

export interface StructuredAppError {
    code: AppErrorCode
    error: string
    detail?: string
}

export const APP_ERROR_MESSAGES_ZH: Record<AppErrorCode, string> = {
    session_inactive: '会话当前处于休眠状态，发送消息将自动唤醒。',
    session_not_found: '未找到对应会话，可能已被清理。',
    session_access_denied: '无权访问该会话。',
    no_machine_online: '电脑端当前未在线，请确认桌面端已启动。',
    machine_not_found: '未找到对应电脑主机。',
    hub_not_connected: '电脑服务暂未就绪，请稍后重试。',
    invalid_body: '请求参数格式无效。',
    model_not_supported: '当前 Agent 不支持切换模型。',
    model_remote_only: '该会话当前由本地终端接管，暂不支持远程切换模型。',
    model_apply_failed: '应用模型或配置失败，请稍后重试。',
    model_load_timeout: '拉取模型列表超时，请检查连接后重试。',
    attachment_path_invalid: '附件路径无效或超出允许目录。',
    agy_tool_denied: 'Antigravity 无头模式拒绝了工具调用，请切换为自动执行后重试。',
    agy_auth_required: 'Antigravity 登录态已失效，请在电脑端重新登录。',
    agy_quota_limited: 'Antigravity 配额或频率受限，请稍后重试。',
    agy_crash: 'Antigravity 执行进程异常退出，请重试或查看诊断日志。',
    resume_failed: '唤醒休眠会话失败，请稍后重试。',
    bridge_unavailable: '对应桌面应用当前未运行，已自动回落后台 CLI 模式。',
    bridge_disconnected: '桌面直连已断开，可一键转后台 CLI 继续对话。',
    bridge_setup_required: '尚未完成桌面直连桥接插件安装，请在电脑底座 Agent 环境页启用。',
    BRIDGE_UI_MISMATCH: '桌面窗口界面元素不匹配或已更新，已阻止误触操作，可一键转后台 CLI 继续聊。',
    bridge_conversation_mismatch: '目标对话与桌面当前激活窗口不匹配，已阻止发送以防发错窗口，可切换桌面窗口或一键转后台 CLI 继续聊。',
}

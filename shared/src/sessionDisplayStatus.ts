/**
 * Single canonical display status shared across Hub, Desktop, and Android (v0.10.0 RL-2).
 */
export type SessionDisplayStatus =
    | 'running'
    | 'needs_approval'
    | 'completed'
    | 'dormant'
    | 'archived'
    | 'host_offline'

export interface SessionDisplayStatusInput {
    active: boolean
    thinking?: boolean
    pendingRequestsCount?: number
    lifecycleState?: string | null
}

export function deriveSessionDisplayStatus(
    session: SessionDisplayStatusInput,
    hostOnline: boolean = true
): SessionDisplayStatus {
    if (session.lifecycleState === 'archived') {
        return 'archived'
    }
    if (!hostOnline) {
        return 'host_offline'
    }
    if ((session.pendingRequestsCount ?? 0) > 0) {
        return 'needs_approval'
    }
    if (session.active && session.thinking) {
        return 'running'
    }
    if (session.active) {
        return 'completed'
    }
    return 'dormant'
}

export const SESSION_DISPLAY_STATUS_LABELS_ZH: Record<SessionDisplayStatus, string> = {
    running: '运行中',
    needs_approval: '等待审批',
    completed: '已完成',
    dormant: '休眠（可续聊）',
    archived: '已归档',
    host_offline: '电脑未连接',
}

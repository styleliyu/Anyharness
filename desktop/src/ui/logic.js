const IGNORED_DEVICE_MODEL_RE = /^(okhttp|curl|dart|undici|node|bun)\b/i;

export function getActiveDevices(devices) {
    return (Array.isArray(devices) ? devices : []).filter(d => d && !d.revoked_at);
}

/**
 * Pure paired/unpaired state selector (v0.10.0 FR-3.1).
 * When at least one active phone is paired and the user has not explicitly clicked
 * "Add new phone", hide the QR code and stop auto-rotating pairing grants.
 */
export function pairingMode(devices, showAddQr = false) {
    const active = getActiveDevices(devices);
    if (active.length > 0 && !showAddQr) {
        return 'paired';
    }
    return 'pairing';
}

export function sanitizeDeviceModel(model) {
    if (typeof model !== 'string') return '';
    const trimmed = model.trim();
    if (!trimmed || IGNORED_DEVICE_MODEL_RE.test(trimmed)) return '';
    return trimmed;
}

export function deviceDisplayName(dev) {
    const rawName = typeof dev?.name === 'string' ? dev.name.trim() : '';
    if (rawName && !IGNORED_DEVICE_MODEL_RE.test(rawName)) {
        return rawName;
    }
    const rawLabel = typeof dev?.label === 'string' ? dev.label.trim() : '';
    if (rawLabel && !IGNORED_DEVICE_MODEL_RE.test(rawLabel)) {
        return rawLabel;
    }
    const cleanModel = sanitizeDeviceModel(dev?.device_model);
    if (cleanModel) return cleanModel;
    return `已配对手机 ${String(dev?.id || '').slice(0, 6)}`;
}

/**
 * Computes true diagnostics summary strictly using `ok && level === 'ok'`
 * so warnings like 2400ms public congestion never show as "5/5 all green".
 */
export function healthSummary(items) {
    const list = Array.isArray(items) ? items : [];
    const okCount = list.filter(item => Boolean(item?.ok) && item?.level === 'ok').length;
    const hasError = list.some(item => item?.level === 'error' || !item?.ok);
    const hasWarn = list.some(item => item?.level === 'warn');
    return {
        total: list.length,
        okCount,
        allOk: list.length > 0 && okCount === list.length,
        level: hasError ? 'error' : hasWarn ? 'warn' : 'ok',
    };
}

export function sessionDisplayStatus(session) {
    const lifecycle = session?.metadata?.lifecycleState;
    if (lifecycle === 'archived') {
        return { key: 'archived', label: '已归档', tone: 'muted' };
    }
    if ((session?.pendingRequestsCount ?? 0) > 0) {
        if (!session.active) return { key: 'unresolved', label: '待核对', tone: 'warn' };
        if (session.pendingRequestKinds?.includes('input')) {
            return { key: 'needs_input', label: session.pendingRequestKinds.includes('permission') ? '待处理' : '等待回答', tone: 'warn' };
        }
        return { key: 'needs_approval', label: '等待审批', tone: 'warn' };
    }
    if (session?.active && session?.thinking) {
        return { key: 'running', label: '运行中', tone: 'ok' };
    }
    if (session?.active) {
        return { key: 'idle', label: '本轮结束', tone: 'muted' };
    }
    return { key: 'dormant', label: '已停止', tone: 'muted' };
}

export function windowPhase(session) {
    if (session.lifecycleState === 'archived') return 'archived';
    if (session.active && session.pendingCount > 0) return 'pending';
    if (session.active && session.thinking) return 'running';
    if (session.active || session.hasConversationContent || session.pendingCount > 0 ||
        session.unresolvedCount > 0 || session.backgroundTaskCount > 0 || session.futureScheduledMessageCount > 0) return 'history';
    return null;
}

export function filterWindows(sessions, phase) {
    const counts = { all: 0, pending: 0, running: 0, history: 0 };
    const rows = sessions.filter(session => {
        const group = windowPhase(session);
        if (!group || group === 'archived') return false;
        counts.all++;
        counts[group]++;
        return phase === 'all' || group === phase;
    });
    return { counts, rows };
}

const IGNORED_DEVICE_MODEL_RE = /^(okhttp|curl|dart|undici|node|bun)\b/i;

const agentNames = new Map([
    ['agy', ['Antigravity', 'AGY']],
    ['codex', ['Codex']],
    ['dsh', ['DeepSeek Harness', 'DSH']],
    ['claude', ['Claude']],
    ['cursor', ['Cursor']],
    ['opencode', ['OpenCode']]
]);

export function builtInAgentNames(flavor) {
    return typeof flavor === 'string' ? agentNames.get(flavor.toLowerCase()) : undefined;
}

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

const effortLabels = new Map([
    ['off', '关闭'], ['none', '关闭'], ['minimal', '极低'], ['low', '低'],
    ['medium', '中'], ['high', '高'], ['xhigh', '极高'], ['max', '最高']
]);

function recorded(value) {
    return typeof value === 'string' ? value.trim() : '';
}

export function sessionSettings(row) {
    const model = recorded(row.model);
    const reasoning = recorded(row.modelReasoningEffort);
    const general = recorded(row.effort);
    const effort = recorded(row.flavor).toLowerCase() === 'codex' ? reasoning || general : general || reasoning;
    const tier = recorded(row.serviceTier);
    const fields = [];
    if (model) fields.push({ key: 'model', label: '模型', raw: model, value: model });
    if (effort) fields.push({ key: 'effort', label: '推理', raw: effort, value: effortLabels.get(effort.toLowerCase()) ?? effort });
    if (tier) fields.push({
        key: 'serviceTier', label: '服务档位', raw: tier,
        value: tier === 'fast' ? 'Fast' : tier === 'standard' ? '标准' : tier,
        alias: tier === 'fast' ? '快速' : undefined
    });
    return fields;
}

export function matchesSettingFilters(session, filters) {
    if (!filters.length) return true;
    const fields = sessionSettings(session);
    return filters.every(filter => fields.some(field => field.key === filter.key && field.raw === filter.raw));
}

function matchesPath(value, query) {
    if (!value) return false;
    const path = value.toLowerCase().replaceAll('/', '\\');
    const term = query.replaceAll('/', '\\');
    return path.includes(term) || (term.endsWith('\\') && (path + '\\').endsWith(term));
}

export function matchesDirectory(ws, query) {
    const term = query.trim().toLowerCase();
    return ws && (ws.name?.toLowerCase().includes(term) || matchesPath(ws.path, term));
}

export function sessionTitle(session) {
    const title = recorded(session.title);
    const id = recorded(session.id);
    if (!title || title === id || title === id.slice(0, 8)) {
        return session.workspaceKind === 'scratch' ? '未命名对话' : '未命名任务';
    }
    return title;
}

export function matchesSession(session, owner, query) {
    const term = query.trim().toLowerCase();
    const fallback = session.workspaceKind === 'scratch' ? '自由对话' : '未归类';
    return !term || matchesDirectory(owner, term) || sessionTitle(session).toLowerCase().includes(term) ||
        matchesPath(session.path, term) || matchesPath(session.basePath, term) || (!owner && fallback.includes(term)) ||
        builtInAgentNames(session.flavor)?.some(name => name.toLowerCase().includes(term)) ||
        sessionSettings(session).some(field => field.raw.toLowerCase().includes(term) || field.alias === term ||
            (field.key !== 'model' && field.value.toLowerCase() === term));
}

export function filterWindows(sessions, phase, focus = 'all') {
    const counts = { all: 0, pending: 0, running: 0, history: 0 };
    const focusCounts = { pinned: 0, background: 0, scheduled: 0 };
    const rows = sessions.filter(session => {
        const group = windowPhase(session);
        if (!group || group === 'archived') return false;
        const inPhase = phase === 'all' || group === phase;
        const flags = {
            pinned: session.pinned === true,
            background: session.backgroundTaskCount > 0,
            scheduled: session.futureScheduledMessageCount > 0
        };
        // Each group of buttons previews the result of changing just that group.
        if (inPhase) {
            for (const key of Object.keys(focusCounts)) {
                if (flags[key]) focusCounts[key]++;
            }
        }
        if (focus !== 'all' && !flags[focus]) return false;
        counts.all++;
        counts[group]++;
        return inPhase;
    });
    return { counts, focusCounts, rows };
}

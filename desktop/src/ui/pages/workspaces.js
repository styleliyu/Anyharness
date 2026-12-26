import {
    api,
    state,
    $,
    sameTask,
    sessionSourceKey,
    syncSessionSource,
    watchSessions,
    setHtmlIfChanged,
    escapeHtml,
    showToast,
    formatRelativeTime,
    normalizeKey,
    agentLabel
} from '../store.js';
import { filterWindows, matchesDirectory, matchesSession, matchesSettingFilters, sessionSettings, sessionTitle, windowPhase } from '../logic.js';
import { renderSettingFilters, renderTaskBoard, taskStatus, taskTechnicalInfo } from './tasks.js';
import { bindReviewEvents, clearReview, refreshReview, renderReview } from './activity.js';

const BUILTIN_FLAVOR_ORDER = ['agy', 'codex', 'dsh'];
const FILTER_STORAGE_KEY = 'anyharness.desktop.selectedFlavors.v1';
const ROW_MOVE_KEYS = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
const DIRECTORY_ACTIONS = ['data-toggle-ws', 'data-open-folder', 'data-open-tool', 'data-launch-agy-bridge', 'data-ws-toggle', 'data-toggle-group'];
const PHASE_LABELS = { all: '全部窗口', pending: '待处理', running: '运行中', history: '历史' };
const FOCUS_LABELS = { pinned: '置顶', background: '后台任务', scheduled: '计划发送' };
let previousView = 'directories';
let technicalOwner = null;
let displayedSettings = null;

function hideTechnical(clearMarkup = false) {
    if (clearMarkup && (technicalOwner || state.taskTechnicalId)) {
        setHtmlIfChanged($('workspace-tree'), '');
        setHtmlIfChanged($('ws-archive-list'), '');
    }
    technicalOwner = null;
    state.taskTechnicalId = null;
}

function selectedTask(id, archived) {
    if (!id || state.page !== 'workspaces' || state.workspaceView === 'review' ||
        state.sessionStatus !== 'ready' || state.sessionSource !== sessionSourceKey()) return null;
    if (archived) {
        if ($('ws-archived').hidden || $('ws-archive-list').hidden) return null;
    } else if (state.workspaceView !== 'tasks' || state.taskDetailId !== id) return null;
    const matches = state.sessions.filter(row => row.id === id);
    return matches.length === 1 && (matches[0].lifecycleState === 'archived') === archived ? matches[0] : null;
}

function taskOwner(row) {
    return {
        id: row.id, archived: row.lifecycleState === 'archived', source: state.sessionSource, view: state.workspaceView,
        path: row.path, basePath: row.basePath, flavor: row.flavor, agentSessionId: row.agentSessionId ?? null
    };
}

function currentOwner(owner) {
    if (owner.source !== state.sessionSource || owner.view !== state.workspaceView) return false;
    const current = selectedTask(owner.id, owner.archived);
    // A missing native session ID may be temporary. Do not carry an explicit
    // disclosure across that gap to a different session with the same Hub ID.
    return sameTask(owner, current) && owner.agentSessionId === (current.agentSessionId ?? null);
}

function technicalStillCurrent() {
    return technicalOwner && technicalOwner.id === state.taskTechnicalId && currentOwner(technicalOwner);
}

function retireStaleSelections() {
    if (displayedSettings && !currentOwner(displayedSettings.owner)) displayedSettings = null;
    if (!technicalOwner || technicalStillCurrent()) return;
    const redraw = state.page === 'workspaces' && state.workspaceView !== 'review' && state.sessionStatus === 'ready';
    hideTechnical(!redraw);
    if (redraw) renderWorkspacesPage();
}

export function leaveWorkspaceReview() {
    displayedSettings = null;
    hideTechnical(true);
    if (state.workspaceView !== 'review') return;
    clearReview();
    state.workspaceView = previousView;
}

function availableFlavorOrder() {
    const list = [...BUILTIN_FLAVOR_ORDER];
    for (const custom of state.customAcpAgents ?? []) {
        const id = String(custom?.id || '').toLowerCase();
        if (id && !list.includes(id)) list.push(id);
    }
    for (const sess of state.sessions ?? []) {
        const f = String(sess?.flavor || '').toLowerCase();
        if (f && f !== 'unknown' && !list.includes(f)) list.push(f);
    }
    return list;
}

function loadSelectedFlavors() {
    if (state.selectedFlavors instanceof Set) return state.selectedFlavors;
    const restored = new Set();
    const allowed = new Set(availableFlavorOrder());
    try {
        const raw = localStorage.getItem(FILTER_STORAGE_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) {
                for (const item of arr) {
                    const f = String(item || '').toLowerCase();
                    if (allowed.has(f)) restored.add(f);
                }
            }
        }
    } catch { /* ignore storage errors */ }
    state.selectedFlavors = restored;
    return restored;
}

function saveSelectedFlavors(selected) {
    try {
        localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(Array.from(selected)));
    } catch { /* ignore storage errors */ }
}

function renderFilterChips(selectedFlavors) {
    const filterEl = $('ws-agent-filter');
    if (!filterEl) return;
    const allActive = selectedFlavors.size === 0;
    const flavorOrder = availableFlavorOrder();
    const chips = [
        `<button type="button" class="btn ${allActive ? 'btn-primary' : 'btn-secondary'} btn-xs" data-flavor-chip="all" aria-pressed="${allActive}">全部 Agent</button>`,
        ...flavorOrder.map(flavor => {
            const active = selectedFlavors.has(flavor);
            return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-secondary'} btn-xs" data-flavor-chip="${escapeHtml(flavor)}" aria-pressed="${active}">${escapeHtml(agentLabel(flavor))}</button>`;
        })
    ];
    setHtmlIfChanged(filterEl, chips.join(''));
}

function restoreButtonFocus(button) {
    if (!button || button.isConnected) return;
    const attribute = ['data-phase', 'data-focus', 'data-flavor-chip', 'data-task-detail', 'data-session-id',
        'data-reveal-workspace', 'data-match-setting', 'data-clear-setting', 'data-task-technical', 'data-open-task',
        'data-relax-filter', ...DIRECTORY_ACTIONS]
        .find(name => button.hasAttribute(name));
    if (!attribute) return;
    const id = button.closest('[data-task-row]')?.dataset.taskRow;
    const parent = id ? `[data-task-row="${CSS.escape(id)}"] ` : '';
    const toolDir = attribute === 'data-open-tool' ? `[data-tool-dir="${CSS.escape(button.dataset.toolDir)}"]` : '';
    const selector = `${parent}button[${attribute}="${CSS.escape(button.getAttribute(attribute))}"]${toolDir}`;
    const page = $('page-workspaces');
    const replacement = page.querySelector(selector);
    if (DIRECTORY_ACTIONS.includes(attribute) || (attribute === 'data-open-task' && state.workspaceView === 'directories')) {
        return (replacement || $('ws-search')).focus();
    }
    if (replacement) return replacement.focus({ preventScroll: attribute !== 'data-match-setting' });
    if (['data-match-setting', 'data-clear-setting', 'data-task-technical', 'data-session-id', 'data-relax-filter'].includes(attribute)) {
        const detail = id && page.querySelector(`${parent}button[data-task-detail]`);
        (detail || $('ws-focus').querySelector('[data-clear-setting]') || $('ws-search')).focus();
    }
}

function focusTechnicalToggle(id) {
    const button = $('page-workspaces').querySelector(`button[data-task-technical="${CSS.escape(id)}"]`);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
}

function visibleRowButton(button) {
    return !button.disabled && !button.closest('[hidden], [inert], [aria-hidden="true"]')
        && button.getClientRects().length > 0 && document.defaultView.getComputedStyle(button).visibility === 'visible';
}

function moveRowFocus(event) {
    const { key, target } = event;
    const tasks = state.workspaceView === 'tasks';
    if ((!tasks && state.workspaceView !== 'directories') || $('ws-current').hidden || target !== document.activeElement ||
        target?.isContentEditable || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    const fromSearch = key === 'Enter' && !event.repeat && target === $('ws-search');
    const windowKey = !tasks && target?.dataset?.openTask;
    const rowKey = tasks ? target?.dataset?.taskDetail : target?.dataset?.toggleWs || windowKey;
    if (!fromSearch && (!rowKey || !ROW_MOVE_KEYS.includes(key))) return;
    const tree = $('workspace-tree');
    const selector = tasks ? 'button[data-task-detail]' : windowKey ? 'button[data-open-task]' : 'button[data-toggle-ws]';
    let buttons = Array.from(tree.querySelectorAll(selector));
    // A search may match only free-standing windows, which have no directory toggle.
    if (fromSearch && !tasks && !buttons.length) buttons = Array.from(tree.querySelectorAll('button[data-open-task]'));
    const current = fromSearch ? -1 : buttons.indexOf(target);
    if (!fromSearch && (current < 0 || !visibleRowButton(target))) return;

    const step = key === 'ArrowUp' || key === 'End' ? -1 : 1;
    let index = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : current + step;
    while (buttons[index] && !visibleRowButton(buttons[index])) index += step;
    const next = buttons[index];
    if (!next && fromSearch) return;
    event.preventDefault();
    if (!next || next === target) return;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
}

function renderSessionGroups(ownerKey, matchedSessions, emptyHint) {
    if (!matchedSessions.length) {
        return `<div class="ws-empty-sessions">${escapeHtml(emptyHint)}</div>`;
    }
    const grouped = new Map();
    for (const sess of matchedSessions) {
        const key = String(sess.flavor || 'unknown').toLowerCase();
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(sess);
    }
    const flavorOrder = availableFlavorOrder();
    const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => {
        const ia = flavorOrder.indexOf(a);
        const ib = flavorOrder.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const expandedSet = state.expandedSessionGroups || (state.expandedSessionGroups = new Set());
    return `<div class="ws-sessions-wrap">${sortedGroups.map(([flavor, rows]) => {
        const groupId = `${ownerKey}::${flavor}`;
        const isExpanded = expandedSet.has(groupId);
        const visibleRows = isExpanded ? rows : rows.slice(0, 6);
        if (!isExpanded && state.taskTechnicalId && rows.findIndex(row => row.id === state.taskTechnicalId) >= visibleRows.length) {
            hideTechnical();
        }
        const toggleHtml = rows.length > 6
            ? `<button type="button" class="link-inline" data-toggle-group="${escapeHtml(groupId)}" aria-expanded="${isExpanded}" style="margin-top:6px;font-size:12px;">${isExpanded ? '收起多余窗口' : `展开全部 ${rows.length} 个窗口`}</button>`
            : '';
        return `
        <div class="agent-group-box">
            <div class="agent-group-head">
                <span>${flavor === 'unknown' ? '其他窗口' : escapeHtml(agentLabel(flavor))}</span>
                <span>${rows.length} 个窗口</span>
            </div>
            ${visibleRows.map(sess => {
                const title = escapeHtml(sessionTitle(sess));
                const id = escapeHtml(sess.id);
                const archived = sess.lifecycleState === 'archived';
                const technical = archived && state.taskTechnicalId === sess.id;
                const action = archived
                    ? `data-task-technical="${id}" aria-expanded="${technical}" ${technical ? 'aria-controls="task-technical-info"' : ''}`
                    : `data-open-task="${id}" aria-keyshortcuts="${ROW_MOVE_KEYS.join(' ')}" title="↑ ↓ 或 Home / End 定位窗口，回车查看任务详情"`;
                const status = taskStatus(sess);
                const dotCls = status.tone === 'warn' ? 'error' : status.tone === 'ok' ? 'ok' : '';
                const syncBadge = sess.bridgeChannel === 'desktop-bridge'
                    ? `<span class="origin-tag" style="color:var(--sage);border-color:var(--sage);" title="与桌面应用双向实时同步">桌面实时同步</span>`
                    : (sess.active ? '<span class="origin-tag">后台运行</span>' : '');
                return `
                    <button type="button" class="session-item" ${action}>
                        <span class="status-dot ${dotCls}" style="margin-top:5px"></span>
                        <span class="session-item-main">
                            <span class="session-item-title">${title}</span>
                            <span class="session-item-meta">
                                ${syncBadge}
                                <span>${escapeHtml(status.label)}</span>
                                <span>${escapeHtml(formatRelativeTime(sess.updatedAt))}</span>
                                <span>${archived ? '技术信息 ' + (technical ? '▴' : '▾') : '查看详情'}</span>
                            </span>
                        </span>
                    </button>
                    ${technical ? taskTechnicalInfo(sess) : ''}
                `;
            }).join('')}
            ${toggleHtml}
        </div>
    `;
    }).join('')}</div>`;
}

function workspaceLookup(visibleWorkspaces) {
    const roots = new Map();
    for (const ws of visibleWorkspaces) {
        const path = normalizeKey(ws.path);
        if (path && !roots.has(path)) roots.set(path, ws);
    }
    // Walk up from the worktree's base to preserve the most specific directory match.
    return session => {
        if (session.workspaceKind === 'scratch') return null;
        let path = normalizeKey(session.basePath || session.path);
        while (path) {
            if (roots.has(path)) return roots.get(path);
            const separator = path.lastIndexOf('\\');
            if (separator < 0) break;
            path = path.slice(0, separator);
        }
        return null;
    };
}

function recoveryButton(key, label, count) {
    return `<button type="button" class="link-inline" data-relax-filter="${key}">${escapeHtml(label)}，查看 ${count} 个窗口</button>`;
}

function emptyFilterRecovery(candidates, counts, ownerOf, query, selected) {
    const { windowPhase: phase, windowFocus: focus, taskSettingFilters, sessions } = state;
    if (phase !== 'all' && counts.all) return recoveryButton('phase', `取消「${PHASE_LABELS[phase]}」`, counts.all);
    if (focus !== 'all' && candidates.length) {
        const count = filterWindows(candidates, phase).rows.length;
        if (count) return recoveryButton('focus', `取消「${FOCUS_LABELS[focus]}」`, count);
    }

    const choices = taskSettingFilters.slice().reverse().map(field => ({
        key: field.key, label: `清除${field.label}筛选`, matches: session => matchesSettingFilters(session, [field])
    }));
    if (selected.size) choices.push({
        key: 'agents', label: '不限 Agent', matches: session => selected.has(session.flavor?.toLowerCase())
    });
    if (query) choices.push({
        key: 'search', label: '清除搜索词', matches: session => matchesSession(session, ownerOf(session), query)
    });
    if (!choices.length) return '';
    const eligible = filterWindows(sessions, phase, focus).rows;
    if (!eligible.length) return '';
    if (choices.length === 1) return recoveryButton(choices[0].key, choices[0].label, eligible.length);
    // A second mismatch means no single change can recover this window.
    for (const session of eligible) {
        let blocker;
        for (const choice of choices) {
            if (choice.matches(session)) continue;
            if (blocker) {
                blocker = null;
                break;
            }
            blocker = choice;
        }
        if (blocker) blocker.count = (blocker.count || 0) + 1;
    }
    const choice = choices.find(item => item.count);
    return choice ? recoveryButton(choice.key, choice.label, choice.count) : '';
}

export function renderWorkspacesPage() {
    const taskView = state.workspaceView === 'tasks';
    const review = state.workspaceView === 'review';
    $('ws-heading').textContent = review ? '执行回顾' : taskView ? '任务总览' : '工作目录';
    for (const button of $('ws-view').querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.view === state.workspaceView));
    }
    $('ws-rescan-btn').classList.toggle('hidden', review);
    $('ws-add-manual-btn').classList.toggle('hidden', review);
    $('ws-review').hidden = !review;
    $('ws-current').hidden = review;
    syncSessionSource();
    displayedSettings = null;
    if ((technicalOwner || state.taskTechnicalId) && !technicalStillCurrent()) hideTechnical(review);
    const settingFilters = state.taskSettingFilters;
    if (review) return renderReview();

    const activeButton = document.activeElement?.closest('button');
    const page = $('page-workspaces');
    const values = page.querySelector('[data-technical-values]');
    const reading = values && document.activeElement === values;
    const scrollTop = values?.scrollTop;
    const selectedFlavors = loadSelectedFlavors();
    renderFilterChips(selectedFlavors);
    const hasFilter = selectedFlavors.size > 0;

    const visible = state.workspaces.filter(w => w.visible);
    const ownerOf = workspaceLookup(visible);
    const hidden = state.workspaces.filter(w => w.hidden || !w.visible);
    const container = $('workspace-tree');
    const scratchDir = state.snapshot?.scratchDir || '';

    const search = $('ws-search');
    const placeholder = taskView ? '搜任务或配置 · 回车定位' : '搜目录或窗口 · 回车定位';
    if (search.placeholder !== placeholder) {
        search.setAttribute('aria-keyshortcuts', 'Control+f Enter');
        search.placeholder = placeholder;
        search.title = taskView ? 'Ctrl+F 搜索目录、窗口或配置，按回车定位首个任务的详情按钮' : 'Ctrl+F 搜索目录、路径、窗口或配置，按回车定位首个目录或未归类窗口';
    }
    const query = search.value.trim().toLowerCase();
    const phase = state.windowPhase;
    const focus = state.windowFocus;
    const filteringRows = query !== '' || phase !== 'all' || focus !== 'all' || settingFilters.length > 0;
    $('ws-reset').disabled = !filteringRows && !hasFilter;
    const candidates = [];
    const owners = new Map();
    for (const session of state.sessions) {
        if (hasFilter && !selectedFlavors.has(session.flavor?.toLowerCase())) continue;
        if (!matchesSettingFilters(session, settingFilters)) continue;
        const owner = ownerOf(session);
        if (!matchesSession(session, owner, query)) continue;
        candidates.push(session);
        owners.set(session.id, owner);
    }
    const { counts, focusCounts, rows } = filterWindows(candidates, phase, focus);
    const online = state.sessionStatus === 'ready';
    const notice = $('ws-notice');
    notice.classList.toggle('hidden', online);
    notice.textContent = state.sessionStatus === 'error' ? '读取窗口失败，正在等待下次刷新。'
        : state.sessionStatus === 'offline' ? '服务已停止，仅显示本机目录。' : '正在同步窗口…';
    setHtmlIfChanged($('ws-status'), Object.entries(PHASE_LABELS)
        .map(([key, label]) => `<button type="button" data-phase="${key}" aria-pressed="${phase === key}">${label} <b>${online ? counts[key] : '—'}</b></button>`).join(''));
    setHtmlIfChanged($('ws-focus'), Object.entries(FOCUS_LABELS)
        .map(([key, label]) => `<button type="button" class="btn btn-secondary btn-xs" data-focus="${key}" aria-pressed="${focus === key}">${label} <b>${online ? focusCounts[key] : '—'}</b></button>`).join('')
        + renderSettingFilters(settingFilters));
    const sessionsByWsKey = new Map();
    for (const session of rows) {
        const key = owners.get(session.id)?.key;
        if (!sessionsByWsKey.has(key)) sessionsByWsKey.set(key, []);
        sessionsByWsKey.get(key).push(session);
    }
    const scratchSessions = sessionsByWsKey.get(undefined) ?? [];
    const filteredVisible = visible.filter(ws => sessionsByWsKey.has(ws.key) ||
        (phase === 'all' && focus === 'all' && !settingFilters.length && matchesDirectory(ws, query) &&
            (!hasFilter || ws.sources?.some(src => selectedFlavors.has(src.toLowerCase())))));

    const archived = candidates.filter(row => row.lifecycleState === 'archived');
    const archive = $('ws-archived');
    archive.hidden = phase !== 'all' || focus !== 'all' || !archived.length;
    const archiveList = $('ws-archive-list');
    const detail = taskView && state.taskDetailId && rows.find(row => row.id === state.taskDetailId);
    if (!detail) {
        if (state.taskTechnicalId === state.taskDetailId) hideTechnical();
        state.taskDetailId = null;
    }
    if (state.taskTechnicalId && state.taskTechnicalId !== state.taskDetailId &&
        (archive.hidden || archiveList.hidden || !archived.some(row => row.id === state.taskTechnicalId))) {
        hideTechnical();
    }
    const recovery = online && !rows.length && (taskView || !filteredVisible.length) && (filteringRows || hasFilter)
        ? emptyFilterRecovery(candidates, counts, ownerOf, query, selectedFlavors) : '';
    if (taskView) {
        const empty = online ? (filteringRows || hasFilter ? '没有符合条件的任务。' : '新建窗口后，在这里查看各项目的任务。')
            : '连接服务后可查看各目录的任务。';
        setHtmlIfChanged(container, renderTaskBoard(rows, owners, focus, state.taskDetailId, settingFilters, Date.now(), state.taskTechnicalId) ||
            `<div class="empty-block task-empty">${empty}${recovery}<button type="button" class="link-inline" data-show-directories>查看目录</button></div>`);
        // The button must filter by the value that was drawn, even when the next poll
        // already has different settings but has not finished refreshing this page.
        if (detail) displayedSettings = { owner: taskOwner(detail), fields: sessionSettings(detail) };
        for (const button of container.querySelectorAll('button[data-task-detail]:not([aria-keyshortcuts])')) {
            button.setAttribute('aria-keyshortcuts', ROW_MOVE_KEYS.join(' '));
            button.title = '↑ ↓ 移动到相邻任务，Home / End 跳到首末任务';
        }
    } else if (!filteredVisible.length && !scratchSessions.length) {
        const msg = recovery ? '没有匹配的窗口。' : filteringRows ? '没有匹配的窗口，请调整筛选条件或搜索词。' : hasFilter
            ? '当前筛选的 Agent 暂无匹配的工作目录或窗口，可点击「全部 Agent」恢复查看。'
            : '暂未发现对手机开放的工作目录；可点击右上角「重新扫描」或「添加目录」。';
        setHtmlIfChanged(container, `<div class="empty-block task-empty">${escapeHtml(msg)}${recovery}</div>`);
    } else {
        const expandedWorkspaces = state.expandedWorkspaces;
        const cards = filteredVisible.map((ws, index) => {
            const name = escapeHtml(ws.name);
            const path = escapeHtml(ws.path);
            const description = `aria-describedby="ws-path-${index}"`;
            const matchedSessions = sessionsByWsKey.get(ws.key) ?? [];
            const runningCount = matchedSessions.filter(s => s.active && s.thinking && !s.pendingCount).length;
            const isWsExpanded = filteringRows
                ? !state.collapsedMatches.has(ws.key)
                : expandedWorkspaces.has(ws.key);
            const pendingCount = matchedSessions.filter(s => s.pendingCount > 0).length;
            const sourcePills = (ws.sources ?? []).map(src =>
                `<span class="pill pill-muted">${escapeHtml(agentLabel(src))}</span>`
            ).join('') + (ws.manual ? '<span class="pill pill-terra">手动补充</span>' : '');
            const branchPill = ws.gitBranch
                ? `<span class="pill pill-sage">${escapeHtml(ws.gitBranch)}</span>`
                : '';
            const countPill = !online ? '' : runningCount > 0
                ? `<span class="pill pill-sage">${runningCount} 运行中 · 共 ${matchedSessions.length} 窗口</span>`
                : `<span class="pill pill-muted">${matchedSessions.length} 窗口</span>`;

            const sessionsHtml = isWsExpanded
                ? renderSessionGroups(
                    ws.key,
                    matchedSessions,
                    hasFilter
                        ? '该目录下暂无所选 Agent 的窗口。'
                        : '该目录下暂无窗口；在手机或本机打开 Agent 后会自动归组至此。'
                )
                : '';

            return `
                <article class="ws-card">
                    <div class="ws-head">
                        <div style="cursor:pointer;flex:1;min-width:0;" data-toggle-ws="${escapeHtml(ws.key)}">
                            <div class="ws-title-line">
                                <span class="ws-name">${name}</span>
                                ${branchPill}
                                ${countPill}
                                ${pendingCount ? `<span class="pill pill-warn">${pendingCount} 待处理</span>` : ''}
                                ${sourcePills}
                            </div>
                            <div class="ws-path" id="ws-path-${index}">${path}</div>
                        </div>
                        <div class="ws-controls">
                            <button type="button" class="btn btn-secondary btn-xs" aria-expanded="${isWsExpanded}" data-toggle-ws="${escapeHtml(ws.key)}"
                                aria-label="${isWsExpanded ? '收起' : '展开'}窗口，${name}" ${description} aria-keyshortcuts="${ROW_MOVE_KEYS.join(' ')}"
                                title="↑ ↓ 或 Home / End 定位目录，回车展开或收起，Tab 移到打开目录">${isWsExpanded ? '收起窗口 ▴' : '展开窗口 ▾'}</button>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-folder="${path}" aria-label="打开目录，${name}" ${description}>打开目录 ↗</button>
                            <label class="switch-label">
                                <span>对手机开放</span>
                                <button type="button" class="switch" role="switch" aria-checked="true" data-ws-toggle="${path}" data-next-visible="false" aria-label="对手机开放，${name}" ${description}><span class="switch-thumb"></span></button>
                            </label>
                            <button type="button" class="btn btn-primary btn-xs" data-launch-agy-bridge="${path}" ${description} title="在电脑端以直连模式打开 Antigravity">Antigravity</button>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-tool="vscode" data-tool-dir="${path}" ${description}>VS Code</button>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-tool="terminal" data-tool-dir="${path}" ${description}>终端</button>
                        </div>
                    </div>
                    ${sessionsHtml}
                </article>
            `;
        });

        if (scratchSessions.length) {
            const openScratchBtn = scratchDir
                ? `<button type="button" class="btn btn-secondary btn-xs" data-open-folder="${escapeHtml(scratchDir)}">打开自由目录 ↗</button>`
                : '';
            cards.push(`
                <article class="ws-card">
                    <div class="ws-head">
                        <div>
                            <div class="ws-title-line">
                                <span class="ws-name">自由对话 / 未归类</span>
                                <span class="pill pill-sage">受控自由工作区</span>
                            </div>
                            <div class="ws-path">${escapeHtml(scratchDir || '不绑定项目目录的自由对话与未归类会话')}</div>
                        </div>
                        <div class="ws-controls">
                            ${openScratchBtn}
                        </div>
                    </div>
                    ${renderSessionGroups('scratch', scratchSessions, '暂无自由对话窗口。')}
                </article>
            `);
        }

        setHtmlIfChanged(container, cards.join(''));
    }

    $('ws-archive-toggle').textContent = `已归档 · ${archived.length} ${archiveList.hidden ? '▾' : '▴'}`;
    setHtmlIfChanged(archiveList, archive.hidden || archiveList.hidden ? '' : renderSessionGroups('archived', archived, ''));
    const hiddenBanner = $('hidden-ws-banner');
    if (hidden.length) {
        $('hidden-ws-summary').textContent = `另有 ${hidden.length} 个工作目录当前已对手机隐藏。`;
        hiddenBanner.classList.remove('hidden');
    } else {
        hiddenBanner.classList.add('hidden');
    }
    restoreButtonFocus(activeButton);
    if (values && !values.isConnected) {
        const id = values.dataset.technicalValues;
        const next = id === state.taskTechnicalId && page.querySelector('[data-technical-values]');
        if (next) {
            next.scrollTop = scrollTop;
            if (reading) next.focus({ preventScroll: true });
        } else if (reading) {
            const detail = page.querySelector(`button[data-task-detail="${CSS.escape(id)}"]`);
            (detail || $('ws-search')).focus();
        }
    }
}

export function openWorkspaceTask(requested) {
    const session = state.sessionStatus === 'ready' && typeof requested?.id === 'string' && requested.id.trim()
        ? state.sessions.find(row => row.id === requested.id) : null;
    const phase = session && windowPhase(session);
    if (!phase || phase === 'archived' || requested.lifecycleState === 'archived' || !sameTask(requested, session)) {
        showToast('当前列表中找不到原窗口，请刷新后重试。', true);
        return false;
    }
    leaveWorkspaceReview();
    state.workspaceView = 'tasks';
    state.taskDetailId = session.id;
    const ownerOf = workspaceLookup(state.workspaces.filter(ws => ws.visible));
    if (!matchesSession(session, ownerOf(session), $('ws-search').value)) $('ws-search').value = '';
    state.taskSettingFilters = state.taskSettingFilters.filter(field => matchesSettingFilters(session, [field]));
    const selected = loadSelectedFlavors();
    if (selected.size && !selected.has(session.flavor?.toLowerCase())) state.selectedFlavors = new Set();
    if (state.windowPhase !== phase) state.windowPhase = 'all';
    if (!filterWindows([session], 'all', state.windowFocus).rows.length) state.windowFocus = 'all';
    renderWorkspacesPage();
    const button = $('workspace-tree').querySelector(`[data-task-detail="${CSS.escape(session.id)}"]`);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'center' });
    return state.taskDetailId === session.id;
}

export function bindWorkspacesEvents({ switchPage, refreshWorkspacesAndSessions }) {
    // The session list may finish before the rest of a background refresh.
    watchSessions(retireStaleSelections);
    function refreshMatches() {
        hideTechnical();
        state.collapsedMatches.clear();
        renderWorkspacesPage();
    }
    function focusSearch() {
        const search = $(state.workspaceView === 'review' ? 'review-search' : 'ws-search');
        search.focus();
        search.select();
    }
    bindReviewEvents(openWorkspaceTask);
    document.addEventListener('keydown', event => {
        if (state.page !== 'workspaces' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (document.querySelector('dialog[open]')) return;
        if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            focusSearch();
        }
        moveRowFocus(event);
        if (event.key === 'Escape' && state.taskTechnicalId && event.target.closest('#ws-archive-list') &&
            (event.target.closest('#task-technical-info') || event.target.closest('[data-task-technical]')?.dataset.taskTechnical === state.taskTechnicalId)) {
            event.preventDefault();
            const id = state.taskTechnicalId;
            hideTechnical();
            renderWorkspacesPage();
            focusTechnicalToggle(id);
            return;
        }
        if (event.key === 'Escape' && state.taskDetailId && event.target.closest('[data-task-row]')?.dataset.taskRow === state.taskDetailId) {
            event.preventDefault();
            hideTechnical();
            state.taskDetailId = null;
            renderWorkspacesPage();
        }
    });
    $('ws-archive-toggle').addEventListener('click', event => {
        const list = $('ws-archive-list');
        list.hidden = !list.hidden;
        event.currentTarget.setAttribute('aria-expanded', String(!list.hidden));
        renderWorkspacesPage();
    });
    $('ws-view').addEventListener('click', event => {
        const button = event.target.closest('[data-view]');
        if (!button || button.dataset.view === state.workspaceView) return;
        leaveWorkspaceReview();
        previousView = state.workspaceView;
        state.workspaceView = button.dataset.view;
        if (state.workspaceView === 'review') void refreshReview('24h');
        renderWorkspacesPage();
    });
    function handleTechnical(event) {
        const archived = event.currentTarget === $('ws-archive-list');
        const copy = event.target.closest('[data-session-id]');
        if (copy) {
            // Only clicks for the still-open selection may bubble to the document copy handler.
            if (copy.isConnected === false || copy.dataset.sessionId !== state.taskTechnicalId ||
                archived !== technicalOwner?.archived || !technicalStillCurrent()) {
                event.stopPropagation();
                retireStaleSelections();
            }
            return true;
        }
        const button = event.target.closest('[data-task-technical]');
        if (!button) return false;
        const id = button.dataset.taskTechnical;
        const row = selectedTask(id, archived);
        if (!row || button.isConnected === false) return true;
        if (state.taskTechnicalId === id) hideTechnical();
        else {
            technicalOwner = taskOwner(row);
            state.taskTechnicalId = id;
        }
        renderWorkspacesPage();
        focusTechnicalToggle(id);
        return true;
    }
    $('ws-archive-list').addEventListener('click', handleTechnical);
    $('workspace-tree').addEventListener('click', event => {
        const relax = event.target.closest('[data-relax-filter]')?.dataset.relaxFilter;
        if (relax) {
            if (relax === 'phase') state.windowPhase = 'all';
            else if (relax === 'focus') state.windowFocus = 'all';
            else if (relax === 'search') $('ws-search').value = '';
            else if (relax === 'agents') {
                const selected = loadSelectedFlavors();
                selected.clear();
                saveSelectedFlavors(selected);
            } else {
                state.taskSettingFilters = state.taskSettingFilters.filter(item => item.key !== relax);
            }
            refreshMatches();
            $('ws-search').focus();
            return;
        }
        if (handleTechnical(event)) return;
        const open = event.target.closest('[data-open-task]');
        if (open) {
            openWorkspaceTask(state.sessions.find(row => row.id === open.dataset.openTask));
            return;
        }
        const match = event.target.closest('[data-match-setting]');
        if (match) {
            const id = match.closest('[data-task-row]')?.dataset.taskRow;
            if (!id || match.isConnected === false || id !== displayedSettings?.owner.id || !currentOwner(displayedSettings.owner)) return;
            const field = displayedSettings.fields.find(item => item.key === match.dataset.matchSetting);
            if (!field) return;
            const filters = state.taskSettingFilters;
            state.taskSettingFilters = filters.some(item => item.key === field.key)
                ? filters.filter(item => item.key !== field.key) : [...filters, { ...field, sourceId: id }];
            refreshMatches();
            return;
        }
        const detail = event.target.closest('[data-task-detail]');
        if (detail) {
            const id = detail.dataset.taskDetail;
            hideTechnical();
            state.taskDetailId = state.taskDetailId === id ? null : id;
            renderWorkspacesPage();
            return;
        }
        const reveal = event.target.closest('[data-reveal-workspace]');
        if (reveal || event.target.closest('[data-show-directories]')) {
            hideTechnical();
            state.workspaceView = 'directories';
            const key = reveal?.dataset.revealWorkspace;
            if (key) {
                state.expandedWorkspaces.add(key);
                state.collapsedMatches.delete(key);
            } else if (state.sessionStatus !== 'ready') {
                state.windowPhase = 'all';
                state.windowFocus = 'all';
                state.taskSettingFilters = [];
                $('ws-search').value = '';
            }
            renderWorkspacesPage();
            const target = Array.from($('workspace-tree').querySelectorAll('button[data-toggle-ws]'))
                .find(button => button.dataset.toggleWs === key);
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: 'center' });
            if (!target) $('ws-search').focus();
            return;
        }
        const toggle = event.target.closest('[data-toggle-ws]');
        if (!toggle) return;
        const key = toggle.dataset.toggleWs;
        const set = $('ws-search').value.trim() || state.windowPhase !== 'all' || state.windowFocus !== 'all' || state.taskSettingFilters.length
            ? state.collapsedMatches : state.expandedWorkspaces;
        if (set.has(key)) set.delete(key);
        else set.add(key);
        renderWorkspacesPage();
    });
    $('ws-search').addEventListener('input', refreshMatches);
    $('ws-focus').addEventListener('click', event => {
        const clear = event.target.closest('[data-clear-setting]');
        if (clear) {
            state.taskSettingFilters = state.taskSettingFilters.filter(item => item.key !== clear.dataset.clearSetting);
            refreshMatches();
            return;
        }
        const button = event.target.closest('[data-focus]');
        if (!button) return;
        const focus = button.dataset.focus;
        state.windowFocus = state.windowFocus === focus ? 'all' : focus;
        refreshMatches();
    });
    $('ws-reset').addEventListener('click', () => {
        state.windowPhase = 'all';
        state.windowFocus = 'all';
        state.taskSettingFilters = [];
        $('ws-search').value = '';
        const selected = loadSelectedFlavors();
        selected.clear();
        saveSelectedFlavors(selected);
        refreshMatches();
        focusSearch();
    });
    $('ws-status').addEventListener('click', event => {
        const button = event.target.closest('[data-phase]');
        if (!button) return;
        state.windowPhase = button.dataset.phase;
        refreshMatches();
    });
    $('ws-agent-filter')?.addEventListener('click', event => {
        const btn = event.target?.closest?.('[data-flavor-chip]');
        if (!btn) return;
        const flavor = btn.dataset.flavorChip;
        const selected = loadSelectedFlavors();
        if (flavor === 'all') {
            selected.clear();
        } else if (availableFlavorOrder().includes(flavor)) {
            if (selected.has(flavor)) selected.delete(flavor);
            else selected.add(flavor);
        }
        saveSelectedFlavors(selected);
        refreshMatches();
    });
    $('goto-hidden-settings').addEventListener('click', () => switchPage('settings'));
    $('ws-rescan-btn').addEventListener('click', async () => {
        try {
            await api['reconcile-workspaces']();
            showToast('工作目录已更新');
            await refreshWorkspacesAndSessions({ force: true });
        } catch {
            showToast('扫描目录失败，请稍后重试。', true);
        }
    });
    $('ws-add-manual-btn').addEventListener('click', async () => {
        try {
            const res = await api['add-manual-workspace']();
            if (!res) return;
            showToast('已添加工作目录并对手机开放');
            await refreshWorkspacesAndSessions({ force: true });
        } catch {
            showToast('添加目录失败，请确认目录可访问。', true);
        }
    });
}

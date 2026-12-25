import {
    api,
    state,
    $,
    setHtmlIfChanged,
    escapeHtml,
    showToast,
    formatRelativeTime,
    isWithinDir,
    agentShortLabel,
    originLabel
} from '../store.js';
import { filterWindows } from '../logic.js';
import { renderTaskBoard, taskStatus } from './tasks.js';

const BUILTIN_FLAVOR_ORDER = ['agy', 'codex', 'dsh'];
const FILTER_STORAGE_KEY = 'anyharness.desktop.selectedFlavors.v1';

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
            return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-secondary'} btn-xs" data-flavor-chip="${escapeHtml(flavor)}" aria-pressed="${active}">${escapeHtml(agentShortLabel(flavor))}</button>`;
        })
    ];
    setHtmlIfChanged(filterEl, chips.join(''));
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
        const toggleHtml = rows.length > 6
            ? `<button type="button" class="link-inline" data-toggle-group="${escapeHtml(groupId)}" style="margin-top:6px;font-size:12px;">${isExpanded ? '收起多余窗口' : `展开全部 ${rows.length} 个窗口`}</button>`
            : '';
        return `
        <div class="agent-group-box">
            <div class="agent-group-head">
                <span>${escapeHtml(agentShortLabel(flavor))}</span>
                <span>${rows.length} 个窗口</span>
            </div>
            ${visibleRows.map(sess => {
                const status = taskStatus(sess);
                const dotCls = status.tone === 'warn' ? 'error' : status.tone === 'ok' ? 'ok' : '';
                const syncBadge = sess.bridgeChannel === 'desktop-bridge'
                    ? `<span class="origin-tag" style="color:var(--sage);border-color:var(--sage);" title="与桌面应用双向实时同步">桌面实时同步</span>`
                    : (sess.active ? `<span class="origin-tag" title="后台无头 CLI 运行">后台运行</span>` : '');
                return `
                    <button type="button" class="session-item" data-session-id="${escapeHtml(sess.id)}" title="点击复制会话 ID：${escapeHtml(sess.id)}">
                        <span class="status-dot ${dotCls}" style="margin-top:5px"></span>
                        <span class="session-item-main">
                            <span class="session-item-title">${escapeHtml(sess.title)}</span>
                            <span class="session-item-meta">
                                <span class="origin-tag">${escapeHtml(originLabel(sess.origin))}</span>
                                ${syncBadge}
                                <span>${escapeHtml(status.label)}</span>
                                <span>${escapeHtml(formatRelativeTime(sess.updatedAt))}</span>
                            </span>
                        </span>
                    </button>
                `;
            }).join('')}
            ${toggleHtml}
        </div>
    `;
    }).join('')}</div>`;
}

function resolveOwnerWorkspace(visibleWorkspaces, session) {
    if (session.workspaceKind === 'scratch') return null;
    const targetPath = session.basePath || session.path;
    if (!targetPath) return null;
    let best = null;
    let bestLen = -1;
    for (const ws of visibleWorkspaces) {
        if (isWithinDir(targetPath, ws.path)) {
            const len = String(ws.path || '').replace(/[\\/]+$/, '').length;
            if (len > bestLen) {
                best = ws;
                bestLen = len;
            }
        }
    }
    return best;
}

export function renderWorkspacesPage() {
    const selectedFlavors = loadSelectedFlavors();
    renderFilterChips(selectedFlavors);
    const hasFilter = selectedFlavors.size > 0;

    const visible = state.workspaces.filter(w => w.visible);
    const hidden = state.workspaces.filter(w => w.hidden || !w.visible);
    const container = $('workspace-tree');
    const scratchDir = state.snapshot?.scratchDir || '';

    const query = $('ws-search').value.trim().toLowerCase();
    const phase = state.windowPhase;
    const taskView = state.workspaceView === 'tasks';
    $('ws-heading').textContent = taskView ? '任务总览' : '工作目录';
    for (const button of $('ws-view').querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.view === state.workspaceView));
    }
    const matches = ws => ws && [ws.name, ws.path].some(value => value?.toLowerCase().includes(query));
    const candidates = [];
    const owners = new Map();
    for (const session of state.sessions) {
        if (hasFilter && !selectedFlavors.has(session.flavor?.toLowerCase())) continue;
        const owner = resolveOwnerWorkspace(visible, session);
        if (query && !matches(owner) && ![session.title, session.path, owner ? '' : '自由对话'].some(value => value?.toLowerCase().includes(query))) continue;
        candidates.push(session);
        owners.set(session.id, owner);
    }
    const { counts, rows } = filterWindows(candidates, phase);
    const online = state.sessionStatus === 'ready';
    const notice = $('ws-notice');
    notice.classList.toggle('hidden', online);
    notice.textContent = state.sessionStatus === 'error' ? '读取窗口失败，正在等待下次刷新。'
        : state.sessionStatus === 'offline' ? '服务已停止，仅显示本机目录。' : '正在同步窗口…';
    setHtmlIfChanged($('ws-status'), Object.entries({ all: '全部窗口', pending: '待处理', running: '运行中', history: '历史' })
        .map(([key, label]) => `<button type="button" data-phase="${key}" aria-pressed="${phase === key}">${label} <b>${online ? counts[key] : '—'}</b></button>`).join(''));
    const sessionsByWsKey = new Map();
    for (const session of rows) {
        const key = owners.get(session.id)?.key;
        if (!sessionsByWsKey.has(key)) sessionsByWsKey.set(key, []);
        sessionsByWsKey.get(key).push(session);
    }
    const scratchSessions = sessionsByWsKey.get(undefined) ?? [];
    const filteredVisible = visible.filter(ws => sessionsByWsKey.has(ws.key) ||
        (phase === 'all' && matches(ws) && (!hasFilter || ws.sources?.some(src => selectedFlavors.has(src.toLowerCase())))));

    if (taskView) {
        const empty = online ? (phase !== 'all' || query || hasFilter ? '没有符合条件的任务。' : '新建窗口后，在这里查看各项目的任务。')
            : '连接服务后可查看各目录的任务。';
        setHtmlIfChanged(container, renderTaskBoard(rows, owners) ||
            `<div class="empty-block">${empty} <button type="button" class="link-inline" data-show-directories>查看目录</button></div>`);
    } else if (!filteredVisible.length && !scratchSessions.length) {
        const msg = query || phase !== 'all' ? '没有匹配的窗口，请调整状态、Agent 或搜索词。' : hasFilter
            ? '当前筛选的 Agent 暂无匹配的工作目录或窗口，可点击「全部 Agent」恢复查看。'
            : '暂未发现对手机开放的工作目录；可点击右上角「重新扫描」或「添加目录」。';
        setHtmlIfChanged(container, `<div class="empty-block">${escapeHtml(msg)}</div>`);
    } else {
        const expandedWorkspaces = state.expandedWorkspaces;
        const cards = filteredVisible.map(ws => {
            const matchedSessions = sessionsByWsKey.get(ws.key) ?? [];
            const runningCount = matchedSessions.filter(s => s.active && s.thinking && !s.pendingCount).length;
            const isWsExpanded = query || phase !== 'all'
                ? !state.collapsedMatches.has(ws.key)
                : expandedWorkspaces.has(ws.key);
            const pendingCount = matchedSessions.filter(s => s.pendingCount > 0).length;
            const sourcePills = (ws.sources ?? []).map(src =>
                `<span class="pill pill-muted">${escapeHtml(agentShortLabel(src))}</span>`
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
                                <span class="ws-name">${escapeHtml(ws.name)}</span>
                                ${branchPill}
                                ${countPill}
                                ${pendingCount ? `<span class="pill pill-warn">${pendingCount} 待处理</span>` : ''}
                                ${sourcePills}
                            </div>
                            <div class="ws-path">${escapeHtml(ws.path)}</div>
                        </div>
                        <div class="ws-controls">
                            <button type="button" class="btn btn-secondary btn-xs" aria-expanded="${isWsExpanded}" data-toggle-ws="${escapeHtml(ws.key)}">${isWsExpanded ? '收起窗口 ▴' : '展开窗口 ▾'}</button>
                            <label class="switch-label">
                                <span>对手机开放</span>
                                <button type="button" class="switch" role="switch" aria-checked="true" data-ws-toggle="${escapeHtml(ws.path)}" data-next-visible="false"><span class="switch-thumb"></span></button>
                            </label>
                            <button type="button" class="btn btn-primary btn-xs" data-launch-agy-bridge="${escapeHtml(ws.path)}" title="在电脑端以直连模式打开 Antigravity">Antigravity</button>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-tool="vscode" data-tool-dir="${escapeHtml(ws.path)}">VS Code</button>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-tool="terminal" data-tool-dir="${escapeHtml(ws.path)}">终端</button>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-folder="${escapeHtml(ws.path)}">目录 ↗</button>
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

    const archived = candidates.filter(row => row.lifecycleState === 'archived');
    const archive = $('ws-archived');
    archive.hidden = phase !== 'all' || !archived.length;
    const archiveList = $('ws-archive-list');
    $('ws-archive-toggle').textContent = `已归档 · ${archived.length} ${archiveList.hidden ? '▾' : '▴'}`;
    setHtmlIfChanged(archiveList, archive.hidden || archiveList.hidden ? '' : renderSessionGroups('archived', archived, ''));
    const hiddenBanner = $('hidden-ws-banner');
    if (hidden.length) {
        $('hidden-ws-summary').textContent = `另有 ${hidden.length} 个工作目录当前已对手机隐藏。`;
        hiddenBanner.classList.remove('hidden');
    } else {
        hiddenBanner.classList.add('hidden');
    }
}

export function bindWorkspacesEvents({ switchPage, refreshWorkspacesAndSessions }) {
    function refreshMatches() {
        state.collapsedMatches.clear();
        renderWorkspacesPage();
    }
    $('ws-archive-toggle').addEventListener('click', event => {
        const list = $('ws-archive-list');
        list.hidden = !list.hidden;
        event.currentTarget.setAttribute('aria-expanded', String(!list.hidden));
        renderWorkspacesPage();
    });
    $('ws-view').addEventListener('click', event => {
        const button = event.target.closest('[data-view]');
        if (!button) return;
        state.workspaceView = button.dataset.view;
        renderWorkspacesPage();
    });
    $('workspace-tree').addEventListener('click', event => {
        const reveal = event.target.closest('[data-reveal-workspace]');
        if (reveal || event.target.closest('[data-show-directories]')) {
            state.workspaceView = 'directories';
            const key = reveal?.dataset.revealWorkspace;
            if (key) {
                state.expandedWorkspaces.add(key);
                state.collapsedMatches.delete(key);
            } else {
                state.windowPhase = 'all';
                $('ws-search').value = '';
            }
            renderWorkspacesPage();
            const target = Array.from($('workspace-tree').querySelectorAll('button[data-toggle-ws]'))
                .find(button => button.dataset.toggleWs === key);
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: 'center' });
            return;
        }
        const toggle = event.target.closest('[data-toggle-ws]');
        if (!toggle) return;
        const key = toggle.dataset.toggleWs;
        const set = $('ws-search').value.trim() || state.windowPhase !== 'all'
            ? state.collapsedMatches : state.expandedWorkspaces;
        if (set.has(key)) set.delete(key);
        else set.add(key);
        renderWorkspacesPage();
    });
    $('ws-search').addEventListener('input', refreshMatches);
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
            showToast('已完成本机多 Agent 目录去重与本地会话同步');
            await refreshWorkspacesAndSessions({ force: true });
        } catch (error) {
            showToast(error.message || '扫描目录失败', true);
        }
    });
    $('ws-add-manual-btn').addEventListener('click', async () => {
        try {
            const res = await api['add-manual-workspace']();
            if (!res) return;
            showToast(`已补充开放目录：${res.path}`);
            await refreshWorkspacesAndSessions({ force: true });
        } catch (error) {
            showToast(error.message || '添加目录失败', true);
        }
    });
}

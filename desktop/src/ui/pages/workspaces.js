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
import { sessionDisplayStatus } from '../logic.js';

const FLAVOR_ORDER = ['agy', 'codex', 'dsh'];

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
    const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => {
        const ia = FLAVOR_ORDER.indexOf(a);
        const ib = FLAVOR_ORDER.indexOf(b);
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
                const status = sessionDisplayStatus({
                    active: sess.active,
                    thinking: sess.thinking,
                    pendingRequestsCount: sess.pendingCount,
                    metadata: { lifecycleState: sess.lifecycleState }
                });
                const dotCls = status.tone === 'warn' ? 'error' : status.tone === 'ok' ? 'ok' : '';
                return `
                    <div class="session-item" data-session-id="${escapeHtml(sess.id)}" title="点击复制会话 ID：${escapeHtml(sess.id)}">
                        <span class="status-dot ${dotCls}" style="margin-top:5px"></span>
                        <div class="session-item-main">
                            <div class="session-item-title">${escapeHtml(sess.title)}</div>
                            <div class="session-item-meta">
                                <span class="origin-tag">${escapeHtml(originLabel(sess.origin))}</span>
                                <span>${escapeHtml(status.label)}</span>
                                <span>${escapeHtml(formatRelativeTime(sess.updatedAt))}</span>
                            </div>
                        </div>
                    </div>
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
    const visible = state.workspaces.filter(w => w.visible);
    const hidden = state.workspaces.filter(w => w.hidden || !w.visible);
    const container = $('workspace-tree');
    const scratchDir = state.snapshot?.scratchDir || '';

    const sessionsByWsKey = new Map();
    const scratchSessions = [];
    for (const sess of state.sessions) {
        const owner = resolveOwnerWorkspace(visible, sess);
        if (!owner) {
            scratchSessions.push(sess);
        } else {
            if (!sessionsByWsKey.has(owner.key)) sessionsByWsKey.set(owner.key, []);
            sessionsByWsKey.get(owner.key).push(sess);
        }
    }

    if (!visible.length && !scratchSessions.length) {
        setHtmlIfChanged(container, '<div class="empty-block">暂未发现对手机开放的工作目录；可点击右上角「重新扫描目录与会话」或「手动补充目录」。</div>');
    } else {
        const expandedWorkspaces = state.expandedWorkspaces || (state.expandedWorkspaces = new Set());
        const cards = visible.map(ws => {
            const matchedSessions = sessionsByWsKey.get(ws.key) ?? [];
            const runningCount = matchedSessions.filter(s => s.active && s.thinking).length;
            const isWsExpanded = expandedWorkspaces.has(ws.key);
            const sourcePills = (ws.sources ?? []).map(src =>
                `<span class="pill pill-muted">${escapeHtml(agentShortLabel(src))}</span>`
            ).join('') + (ws.manual ? '<span class="pill pill-terra">手动补充</span>' : '');
            const branchPill = ws.gitBranch
                ? `<span class="pill pill-sage">${escapeHtml(ws.gitBranch)}</span>`
                : '';
            const countPill = runningCount > 0
                ? `<span class="pill pill-sage">${runningCount} 运行中 · 共 ${matchedSessions.length} 窗口</span>`
                : `<span class="pill pill-muted">${matchedSessions.length} 窗口</span>`;

            const sessionsHtml = isWsExpanded
                ? renderSessionGroups(
                    ws.key,
                    matchedSessions,
                    '该目录下暂无窗口；在手机或本机打开 Agent 后会自动归组至此。'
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
                                ${sourcePills}
                            </div>
                            <div class="ws-path">${escapeHtml(ws.path)}</div>
                        </div>
                        <div class="ws-controls">
                            <button type="button" class="btn btn-secondary btn-xs" data-toggle-ws="${escapeHtml(ws.key)}">${isWsExpanded ? '收起窗口 ▴' : '展开窗口 ▾'}</button>
                            <label class="switch-label">
                                <span>对手机开放</span>
                                <button type="button" class="switch" role="switch" aria-checked="true" data-ws-toggle="${escapeHtml(ws.path)}" data-next-visible="false"><span class="switch-thumb"></span></button>
                            </label>
                            <button type="button" class="btn btn-secondary btn-xs" data-open-tool="antigravity" data-tool-dir="${escapeHtml(ws.path)}">Antigravity</button>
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

    const hiddenBanner = $('hidden-ws-banner');
    if (hidden.length) {
        $('hidden-ws-summary').textContent = `另有 ${hidden.length} 个工作目录当前已对手机隐藏。`;
        hiddenBanner.classList.remove('hidden');
    } else {
        hiddenBanner.classList.add('hidden');
    }
}

export function bindWorkspacesEvents({ switchPage, refreshWorkspacesAndSessions }) {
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

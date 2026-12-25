import { escapeHtml, agentShortLabel, formatRelativeTime, originLabel } from '../store.js';
import { sessionDisplayStatus, windowPhase } from '../logic.js';

export function taskStatus(row) {
    return sessionDisplayStatus({
        active: row.active,
        thinking: row.thinking,
        pendingRequestsCount: row.pendingCount || row.unresolvedCount,
        pendingRequestKinds: row.pendingRequestKinds,
        metadata: { lifecycleState: row.lifecycleState }
    });
}

function activity(row) {
    const bits = [];
    const progress = row.todoProgress;
    if (progress?.total > 0 && progress.completed >= 0 && progress.completed <= progress.total) {
        bits.push(`<span class="task-progress"><progress max="${escapeHtml(progress.total)}" value="${escapeHtml(progress.completed)}" aria-label="待办进度"></progress>待办 ${escapeHtml(progress.completed)}/${escapeHtml(progress.total)}</span>`);
    }
    if (row.backgroundTaskCount > 0) bits.push(`<span>后台任务 ${escapeHtml(row.backgroundTaskCount)}</span>`);
    if (row.futureScheduledMessageCount > 0) {
        const at = row.nextScheduledAt > 0 ? new Date(row.nextScheduledAt).toLocaleString('zh-CN', {
            month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
        }) : '';
        bits.push(`<span>计划发送 ${escapeHtml(row.futureScheduledMessageCount)} 条${at ? ' · ' + escapeHtml(at) : ''}</span>`);
    }
    return bits.length ? `<div class="task-activity">${bits.join('')}</div>` : '';
}

function taskRow(row, owner) {
    const status = taskStatus(row);
    const count = row.pendingCount || row.unresolvedCount;
    const project = owner?.name || (row.workspaceKind === 'scratch' ? '自由对话' : '未归类');
    const location = owner
        ? `<button type="button" class="task-project" data-reveal-workspace="${escapeHtml(owner.key)}" title="定位到 ${escapeHtml(owner.path)}">${escapeHtml(project)} ↗</button>`
        : `<span>${project}</span>`;
    const stamp = row.updatedAt ? escapeHtml(formatRelativeTime(row.updatedAt)) : '';
    return `<article class="task-row">
        <div class="task-content">
            <h3>${row.pinned ? '<span class="task-pin">置顶</span>' : ''}${escapeHtml(row.title)}</h3>
            <div class="task-meta">${location}<span>${escapeHtml(agentShortLabel(row.flavor))}</span><span>${escapeHtml(originLabel(row.origin))}</span></div>
            ${activity(row)}
        </div>
        <div class="task-state">
            <span class="task-label ${status.tone}">${status.label}${count > 0 ? ' · ' + escapeHtml(count) : ''}</span>
            <span>${stamp}</span>
        </div>
        <button type="button" class="btn btn-secondary btn-xs" data-session-id="${escapeHtml(row.id)}" aria-label="复制会话 ID，${escapeHtml(row.title)}">复制 ID</button>
    </article>`;
}

export function renderTaskBoard(rows, owners) {
    const sections = [
        ['pending', '待处理'],
        ['running', '运行中'],
        ['history', '历史窗口']
    ];
    return sections.map(([phase, title]) => {
        const matches = rows.filter(row => windowPhase(row) === phase);
        if (!matches.length) return '';
        matches.sort((a, b) => Number(b.unresolvedCount > 0) - Number(a.unresolvedCount > 0)
            || Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
        const summary = phase === 'pending'
            ? `${matches.reduce((sum, row) => sum + row.pendingCount, 0)} 项请求，在手机上处理`
            : '';
        return `<section class="task-group ${phase}">
            <h2>${title} <span>${matches.length}</span><small>${escapeHtml(summary)}</small></h2>
            <div class="task-list">${matches.map(row => taskRow(row, owners.get(row.id))).join('')}</div>
        </section>`;
    }).join('');
}

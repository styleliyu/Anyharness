import { escapeHtml, agentLabel, formatRelativeTime, normalizeKey } from '../store.js';
import { sessionDisplayStatus, sessionSettings, sessionTitle, windowPhase } from '../logic.js';

const localTime = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
});

function validTime(time) {
    return Number.isFinite(time) && time > 0 && time <= 8.64e15;
}

export function taskStatus(row) {
    return sessionDisplayStatus({
        active: row.active,
        thinking: row.thinking,
        pendingRequestsCount: row.pendingCount || row.unresolvedCount,
        pendingRequestKinds: row.pendingRequestKinds,
        metadata: { lifecycleState: row.lifecycleState }
    });
}

const scheduleOrder = { future: 0, due: 1, unknown: 2 };

function schedulePhase(at, now) {
    if (!validTime(at)) return 'unknown';
    return at > now ? 'future' : 'due';
}

function scheduleLabel(row, now) {
    const phase = schedulePhase(row.nextScheduledAt, now);
    // The summary may have aged since the Hub counted future messages. It contains no delivery result.
    if (phase === 'due') return `计划发送 · 原定 ${localTime.format(row.nextScheduledAt)} · 等待更新`;
    const at = phase === 'future' ? `下次 ${localTime.format(row.nextScheduledAt)}` : '时间待确认';
    return `计划发送 ${escapeHtml(row.futureScheduledMessageCount)} 条 · ${at}`;
}

function activity(row, now) {
    const bits = [];
    const progress = row.todoProgress;
    if (progress?.total > 0 && progress.completed >= 0 && progress.completed <= progress.total) {
        bits.push(`<span class="task-progress"><progress max="${escapeHtml(progress.total)}" value="${escapeHtml(progress.completed)}" aria-label="待办进度"></progress>待办 ${escapeHtml(progress.completed)}/${escapeHtml(progress.total)}</span>`);
    }
    if (row.backgroundTaskCount > 0) bits.push(`<span>后台任务 ${escapeHtml(row.backgroundTaskCount)}</span>`);
    if (row.futureScheduledMessageCount > 0) {
        bits.push(`<span class="task-schedule">${scheduleLabel(row, now)}</span>`);
    }
    return bits.length ? `<div class="task-activity">${bits.join('')}</div>` : '';
}

export function renderSettingFilters(filters) {
    return filters.map(field => `<button type="button" class="btn btn-secondary btn-xs" data-clear-setting="${field.key}" title="清除${field.label}筛选">
        <span>${field.label} · ${escapeHtml(field.value)}</span><span aria-hidden="true">×</span>
    </button>`).join('');
}

export function taskTechnicalInfo(row) {
    const worktree = row.path && row.basePath && normalizeKey(row.path) !== normalizeKey(row.basePath);
    const rawSettings = sessionSettings(row)
        .filter(field => field.raw !== field.value)
        .map(field => `<dt>${field.label}原值</dt><dd>${escapeHtml(field.raw)}</dd>`).join('');
    return `<div id="task-technical-info">
        <div data-technical-values="${escapeHtml(row.id)}" role="region" tabindex="0" aria-label="${rawSettings ? '工作目录、会话 ID 与设置原值' : '工作目录和会话 ID'}">
            <dl class="task-fields">
                <dt>工作目录</dt><dd>${escapeHtml(row.path || row.basePath || '未提供')}</dd>
                ${worktree ? `<dt>主仓库</dt><dd>${escapeHtml(row.basePath)}</dd>` : ''}
                <dt>会话 ID</dt><dd>${escapeHtml(row.id)}</dd>
                ${rawSettings}
            </dl>
        </div>
        <button type="button" class="btn btn-secondary btn-xs" data-session-id="${escapeHtml(row.id)}" aria-label="复制会话 ID，${escapeHtml(sessionTitle(row))}">复制 ID</button>
    </div>`;
}

function taskDetails(row, owner, project, filters, technical) {
    const settings = sessionSettings(row);
    const values = settings.map(field => {
        const alias = field.alias ? `（${field.alias}）` : '';
        const active = filters.some(filter => filter.key === field.key);
        return `<span class="task-setting">
            <span>${field.label} <code data-setting-field="${field.key}">${escapeHtml(field.value)}</code>${alias}</span>
            <button type="button" data-match-setting="${field.key}" aria-pressed="${active}" aria-label="筛选相同${field.label}" title="只看相同${field.label}的窗口，再次点击取消">${active ? '取消' : '筛选'}</button>
        </span>`;
    }).join('');
    return `<div class="task-details" id="task-details">
        <dl class="task-fields">
            <dt>项目</dt><dd>${escapeHtml(project)}</dd>
            ${owner?.gitBranch ? `<dt>项目分支</dt><dd>${escapeHtml(owner.gitBranch)}</dd>` : ''}
            <dt>最近更新</dt><dd>${validTime(row.updatedAt) ? localTime.format(row.updatedAt) : '时间待确认'}</dd>
            <dt>会话设置</dt>
            <dd id="task-session-settings">
                ${values || '未记录'}
                ${settings.length ? '<span class="task-settings-note">仅显示会话记录，实际请求使用的配置可能不同。</span>' : ''}
            </dd>
        </dl>
        <button type="button" class="link-inline" data-task-technical="${escapeHtml(row.id)}" aria-expanded="${technical}" ${technical ? 'aria-controls="task-technical-info"' : ''}>技术信息 ${technical ? '▴' : '▾'}</button>
        ${technical ? taskTechnicalInfo(row) : ''}
    </div>`;
}

export function duplicateLabels(rows) {
    const groups = new Map();
    for (const row of rows) {
        const title = sessionTitle(row);
        if (!groups.has(title)) groups.set(title, []);
        groups.get(title).push(row.id);
    }
    const labels = new Map();
    for (const ids of groups.values()) {
        if (ids.length < 2) continue;
        // A task changing status or moving up the list keeps its number within the same set.
        ids.sort().forEach((id, index) => labels.set(id, `同名 ${index + 1}/${ids.length}`));
    }
    return labels;
}

function taskRow(row, owner, expanded, filters, now, technical, duplicate) {
    const status = taskStatus(row);
    const count = row.pendingCount || row.unresolvedCount;
    const id = escapeHtml(row.id);
    const title = escapeHtml(sessionTitle(row));
    const project = owner?.name || (row.workspaceKind === 'scratch' ? '自由对话' : '未归类');
    const location = owner
        ? `<button type="button" class="task-project" data-reveal-workspace="${escapeHtml(owner.key)}" title="在目录中查看项目">${escapeHtml(project)} ↗</button>`
        : `<span>${escapeHtml(project)}</span>`;
    const agent = row.flavor && row.flavor !== 'unknown' ? agentLabel(row.flavor) : '';
    const context = escapeHtml([duplicate, project, agent, status.label].filter(Boolean).join('，'));
    const stamp = validTime(row.updatedAt) ? escapeHtml(formatRelativeTime(row.updatedAt)) : '';
    return `<article class="task-row" data-task-row="${id}">
        <div class="task-content">
            <h3>${row.pinned ? '<span class="task-pin">置顶</span>' : ''}${title}</h3>
            <div class="task-meta">
                ${location}${agent ? `<span>${escapeHtml(agent)}</span>` : ''}
                ${duplicate ? `<span class="task-duplicate">${duplicate}</span>` : ''}
            </div>
            ${activity(row, now)}
        </div>
        <div class="task-state">
            <span class="task-label ${status.tone}">${status.label}${count > 0 ? ' · ' + escapeHtml(count) : ''}</span>
            <span>${stamp}</span>
        </div>
        <div class="task-actions">
            <button type="button" class="btn btn-secondary btn-xs" data-task-detail="${id}" aria-expanded="${expanded}" ${expanded ? 'aria-controls="task-details"' : ''} aria-label="${expanded ? '收起' : '查看'}详情，${title}，${context}">${expanded ? '收起' : '详情'}</button>
        </div>
        ${expanded ? taskDetails(row, owner, project, filters, technical) : ''}
    </article>`;
}

function byPriority(a, b) {
    return Number(b.unresolvedCount > 0) - Number(a.unresolvedCount > 0)
        || Number(!!b.pinned) - Number(!!a.pinned)
        || (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
}

function bySchedule(a, b, now) {
    const first = schedulePhase(a.nextScheduledAt, now);
    const second = schedulePhase(b.nextScheduledAt, now);
    return scheduleOrder[first] - scheduleOrder[second]
        || (first === 'unknown' ? 0 : a.nextScheduledAt - b.nextScheduledAt)
        || Number(!!b.pinned) - Number(!!a.pinned)
        || String(a.id).localeCompare(String(b.id));
}

export function renderTaskBoard(rows, owners, focus, detailId, filters = [], now = Date.now(), technicalId = null) {
    const duplicates = duplicateLabels(rows);
    const sections = focus === 'scheduled' ? [['scheduled', '计划发送']] : [
        ['pending', '待处理'],
        ['running', '运行中'],
        ['history', '历史窗口']
    ];
    return sections.map(([phase, title]) => {
        const matches = phase === 'scheduled' ? [...rows] : rows.filter(row => windowPhase(row) === phase);
        if (!matches.length) return '';
        matches.sort(phase === 'scheduled' ? (a, b) => bySchedule(a, b, now) : byPriority);
        let summary = '';
        if (phase === 'pending') summary = `${matches.reduce((sum, row) => sum + row.pendingCount, 0)} 项请求，在手机上处理`;
        if (phase === 'scheduled') summary = '按下次发送时间排列 · 本机时间';
        return `<section class="task-group ${phase}">
            <h2>${title} <span>${matches.length}</span><small>${escapeHtml(summary)}</small></h2>
            <div class="task-list">${matches.map(row =>
                taskRow(row, owners.get(row.id), row.id === detailId, filters, now, row.id === technicalId, duplicates.get(row.id))).join('')}</div>
        </section>`;
    }).join('');
}

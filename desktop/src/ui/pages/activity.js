import { $, agentLabel, api, escapeHtml, sessionSourceKey, setHtmlIfChanged, showToast, state, watchSessions } from '../store.js';
import { windowPhase } from '../logic.js';
import { activityDuration, reviewDirectoryKey, reviewPath, selectActivity } from './activityReport.js';
import { bindHandoff } from './handoff.js';

const PAGE_SIZE = 20;
let handoff;
let renderedPage;
const clock = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
});

export async function requestReview(range, read = api['activity-review']) {
    handoff?.close(false);
    renderedPage = null;
    const pending = { range, source: sessionSourceKey(), status: 'loading', page: 0, turnPage: 0, directoryId: null };
    state.activityReview = pending;
    let result;
    try {
        result = await read(range);
    } catch {
        // Raw IPC errors can contain host details.
    }
    if (state.activityReview !== pending) return false;
    if (pending.source !== sessionSourceKey()) pending.status = 'changed';
    else if (result?.offline) pending.status = 'offline';
    else if (!Array.isArray(result?.sessions)) pending.status = 'error';
    else {
        pending.status = 'ready';
        pending.result = result;
    }
    return true;
}

export function reviewTarget(row, session) {
    if (!row || !session || session.id !== row.id) return false;
    if (row.path && (!reviewPath(row.path) || reviewPath(session.path) !== reviewPath(row.path))) return false;
    const phase = windowPhase(session);
    return phase !== null && phase !== 'archived';
}

function directoryBanner(directory) {
    const label = directory ? [directory.machineName, directory.directoryName || '所选目录'].filter(Boolean).join(' · ') : '目录已不可用';
    return `<div id="review-directory" role="group" aria-label="目录筛选">
        <span role="status"><strong>只看此目录</strong> ${escapeHtml(label)}</span>
        <button type="button" class="btn btn-xs btn-secondary" id="review-directory-clear" aria-keyshortcuts="Escape"
            aria-controls="review-results" title="取消目录筛选（Esc）">取消目录筛选</button>
    </div>`;
}

function directoryLine(row, view) {
    if (!row.path) return '';
    const id = escapeHtml(row.id);
    const label = escapeHtml(row.directoryName || '工作目录');
    const revealed = view.pathId === row.id;
    const focus = view.directoryId == null && reviewDirectoryKey(row)
        ? `<button type="button" class="review-directory-link" data-review-directory="${id}"
            aria-controls="review-results" aria-label="只看此目录，${escapeHtml(row.machineName || '所属电脑')}，${label}">只看此目录</button>` : '';
    return `<div class="review-directory-line">
        ${row.directoryName === row.title ? '' : `<span class="task-meta">${label}</span>`}
        <button type="button" class="review-directory-link" data-review-path="${id}" aria-expanded="${revealed}"
            ${revealed ? 'aria-controls="review-path"' : ''}>${revealed ? '收起路径' : '完整路径'}</button>
        ${focus}
    </div>${revealed ? `<p id="review-path" class="ws-path">${escapeHtml(row.path)}</p>` : ''}`;
}

function summary(totals) {
    return `<section class="review-summary card">
        <dl class="metrics-grid">
            <div class="metric-card"><dt class="metric-kicker">累计执行</dt><dd class="metric-val">${activityDuration(totals.activeMs)}</dd></div>
            <div class="metric-card"><dt class="metric-kicker">累计等待</dt><dd class="metric-val">${activityDuration(totals.waitMs)}</dd></div>
            <div class="metric-card"><dt class="metric-kicker">执行轮次</dt><dd class="metric-val">${escapeHtml(totals.turnCount)} 轮</dd></div>
        </dl>
        <p>按窗口累计。执行时长已扣除有记录的等待，窗口内重叠的时间只计一次。
            <button type="button" class="btn btn-secondary btn-xs" id="review-handoff" aria-haspopup="dialog" aria-controls="handoff-modal">交接摘要</button>
        </p>
    </section>`;
}

function pagination(kind, page, count) {
    const pages = Math.ceil(count / PAGE_SIZE);
    if (pages <= 1) return '';
    const label = kind === 'window' ? '窗口' : '轮次';
    return `<form class="review-pager" data-review-jump="${kind}" aria-label="${label}翻页">
        <button type="button" class="btn btn-xs btn-secondary" data-${kind}-page="-1" ${page === 0 ? 'disabled' : ''}>上一页</button>
        <label>
            <input type="number" id="review-${kind}-page" name="page" required min="1" max="${pages}" step="1"
                value="${page + 1}" inputmode="numeric" autocomplete="off" aria-label="${label}页码，回车跳转">
            / ${pages}
        </label>
        <button type="submit" class="btn btn-xs btn-secondary">跳转</button>
        <button type="button" class="btn btn-xs btn-secondary" data-${kind}-page="1" ${page + 1 === pages ? 'disabled' : ''}>下一页</button>
    </form>`;
}

function pageOf(items, page = 0) {
    return items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
}

function pageLabel(page, count) {
    const pages = Math.ceil(count / PAGE_SIZE);
    return pages > 1 ? ` · 第 ${page + 1} 页，共 ${pages} 页` : '';
}

function turnWait(turn) {
    const duration = activityDuration(turn.waitMs);
    if (!turn.waitMs) return duration;
    const kinds = Array.isArray(turn.waitKinds) ? turn.waitKinds : [];
    const labels = [];
    if (kinds.includes('permission')) labels.push('审批');
    if (kinds.includes('input')) labels.push('回答');
    if (!kinds.length || kinds.some(kind => kind !== 'permission' && kind !== 'input')) labels.push('其他');
    return duration + ' ' + labels.map(label => `<span class="review-wait-kind">${label}</span>`).join(' ');
}

function turnTable(row, page) {
    return `<div class="review-turns" id="review-turns">
        <table id="review-turn-table" tabindex="-1" aria-label="本窗口的执行轮次${pageLabel(page, row.turns.length)}">
            <thead><tr><th>记录区间</th><th>执行</th><th>等待</th></tr></thead>
            <tbody>${pageOf(row.turns, page).map(turn => `<tr>
                <td>${clock.format(turn.start)} 至 ${clock.format(turn.end)}${turn.open ? ' · 当时未结束' : ''}</td>
                <td>${activityDuration(turn.activeMs)}</td><td>${turnWait(turn)}</td>
            </tr>`).join('')}</tbody>
        </table>
        ${pagination('turn', page, row.turns.length)}
    </div>`;
}

function reviewRow(row, session, view) {
    const id = escapeHtml(row.id);
    const title = escapeHtml(row.title);
    const expanded = view.detailId === row.id;
    const target = reviewTarget(row, session)
        ? `<button type="button" class="btn btn-xs btn-secondary" data-review-task="${id}" aria-label="定位任务，${title}">定位任务</button>`
        : `<span class="review-unavailable">${session?.lifecycleState === 'archived' ? '已归档' : '仅可回顾'}</span>`;
    const meta = [row.flavor && agentLabel(row.flavor), row.machineName, clock.format(row.lastActivityAt)].filter(Boolean);
    return `<article class="task-row review-row${expanded ? ' expanded' : ''}" data-review-row="${id}">
        <div class="task-content">
            <h3>${title}</h3>
            <div class="task-meta">${escapeHtml(meta.join(' · '))}${row.open ? ' · 当时未结束' : ''}</div>
            ${directoryLine(row, view)}
        </div>
        <div class="task-state">
            <span class="task-label ok">执行 ${activityDuration(row.activeMs)}</span>
            <span>等待 ${activityDuration(row.waitMs)}</span>
        </div>
        <div class="task-actions">
            <button type="button" class="btn btn-xs btn-secondary" data-review-turns="${id}" aria-expanded="${expanded}"
                aria-keyshortcuts="ArrowUp ArrowDown Home End Escape" title="↑ ↓ 切换窗口，Home / End 到本页首末窗口，回车展开或收起轮次"
                ${expanded ? 'aria-controls="review-turns"' : ''} aria-label="${expanded ? '收起' : '查看'} ${escapeHtml(row.turnCount)} 轮记录，${title}">
                ${escapeHtml(row.turnCount)} 轮 ${expanded ? '▴' : '▾'}
            </button>
            ${target}
        </div>
        ${expanded ? turnTable(row, view.turnPage) : ''}
    </article>`;
}

function notice(text) {
    return `<div class="empty-block" role="status">${text}</div>`;
}

export function reviewHtml(view, search, sessions, { sort = 'recent', waiting = false } = {}) {
    if (!view || view.status === 'loading') return notice('正在读取执行记录…');
    if (view.status === 'offline') return notice('服务已停止，启动后请刷新回顾。');
    if (view.status === 'changed') return notice('服务已变化，请刷新回顾。');
    if (view.status === 'error') return notice(view.range === '7d'
        ? '无法读取执行记录，请刷新或改查近 24 小时。'
        : '无法读取执行记录，请检查本机服务后刷新。');
    const report = view.result;
    if (!report.sessions.length) return notice('这段时间没有执行记录。');
    const { rows, totals, filtered, orderLabel, directory } = selectActivity(report, search, {
        sort, waiting, directoryId: view.directoryId
    });
    const banner = view.directoryId == null ? '' : directoryBanner(directory);
    if (!rows.length) {
        if (banner) return banner + notice('此目录没有匹配的窗口，请调整筛选条件或取消目录筛选。');
        if (!waiting) return notice('没有匹配的窗口，请调整搜索词。');
        return notice(search.trim() ? '没有匹配的窗口，请调整搜索词或取消「仅有等待」。' : '这段时间未记录到等待，可取消「仅有等待」查看全部窗口。');
    }
    const live = new Map(sessions.map(session => [session.id, session]));
    return `${banner}${summary(totals)}
        <section class="task-group review-group">
            <h2 id="review-windows" tabindex="-1" aria-live="polite" aria-keyshortcuts="Enter ArrowDown Home End Escape">${filtered ? '匹配窗口' : '执行窗口'} <span>${rows.length}</span><small>${orderLabel}${pageLabel(view.page, rows.length)}</small></h2>
            <div class="task-list">${pageOf(rows, view.page).map(row => reviewRow(row, live.get(row.id), view)).join('')}</div>
            ${pagination('window', view.page, rows.length)}
        </section>`;
}

export function setReviewDirectory(view, directoryId, { search = '', sort, waiting } = {}) {
    if (view?.status !== 'ready') return false;
    const previous = view.directoryId;
    if (directoryId !== null && !reviewDirectoryKey(view.result.sessions.find(row => row.id === directoryId))) return false;
    Object.assign(view, { directoryId, page: 0, turnPage: 0, detailId: null, pathId: null });
    if (directoryId === null && previous) {
        const { rows } = selectActivity(view.result, search, { sort, waiting });
        const index = rows.findIndex(row => row.id === previous);
        if (index >= 0) view.page = Math.floor(index / PAGE_SIZE);
    }
    return true;
}

export function setReviewPage(view, kind, page, { search = '', sort, waiting } = {}) {
    if (view?.status !== 'ready' || !Number.isSafeInteger(page) || page < 0) return false;
    const { rows } = selectActivity(view.result, search, { sort, waiting, directoryId: view.directoryId });
    if (kind === 'window' && page * PAGE_SIZE < rows.length) {
        Object.assign(view, { page, turnPage: 0, detailId: null, pathId: null });
        return true;
    }
    if (kind !== 'turn') return false;
    const row = pageOf(rows, view.page).find(item => item.id === view.detailId);
    if (!row || page * PAGE_SIZE >= row.turns.length) return false;
    view.turnPage = page;
    return true;
}

function resetReviewControls() {
    $('review-search').value = '';
    $('review-sort').value = 'recent';
    $('review-waiting').checked = false;
    $('review-period').textContent = '';
    $('review-options').classList.add('hidden');
}

function reviewControls() {
    return { search: $('review-search').value, sort: $('review-sort').value, waiting: $('review-waiting').checked };
}

function currentPage() {
    const view = state.activityReview;
    if (state.page !== 'workspaces' || state.workspaceView !== 'review' || view?.status !== 'ready' ||
        renderedPage?.view !== view || view.source !== sessionSourceKey() || renderedPage.page !== view.page ||
        renderedPage.turnPage !== view.turnPage || renderedPage.directoryId !== view.directoryId) return null;
    const { search, sort, waiting } = reviewControls();
    return renderedPage.search === search && renderedPage.sort === sort && renderedPage.waiting === waiting ? view : null;
}

function focusReviewRow(button) {
    button.focus({ preventScroll: true });
    button.closest('[data-review-row]')?.scrollIntoView({ block: 'nearest' });
    button.scrollIntoView({ block: 'nearest' });
}

function moveReviewFocus(event, search, heading) {
    const { target, key } = event;
    const start = search || heading;
    if (search && key !== 'Enter') return;
    if (key === 'Enter') {
        if (event.repeat) {
            event.preventDefault();
            return;
        }
        if (!start) return;
    } else if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    const buttons = Array.from($('review-results').querySelectorAll('button[data-review-turns]')).filter(button =>
        !button.disabled && !button.closest('[hidden], [inert], [aria-hidden="true"], .hidden') &&
        button.getClientRects().length && document.defaultView.getComputedStyle(button).visibility === 'visible');
    const current = buttons.indexOf(target);
    if (!buttons.length || (!start && current < 0)) return;
    const next = key === 'End' ? buttons.at(-1) : start || key === 'Home' ? buttons[0]
        : buttons[current + (key === 'ArrowUp' ? -1 : 1)];
    event.preventDefault();
    if (next && next !== target) focusReviewRow(next);
}

function onSessionsChanged() {
    const view = state.activityReview;
    if (!view || state.workspaceView !== 'review') return;
    if (view.source !== sessionSourceKey()) return renderReview();
    if (state.sessionStatus === 'offline' && (view.status === 'ready' || view.status === 'loading')) {
        state.activityReview = { status: 'offline', range: view.range, source: view.source };
        resetReviewControls();
        renderReview();
    }
}

export function renderReview() {
    if (state.workspaceView !== 'review') return;
    const active = document.activeElement;
    const view = state.activityReview;
    const source = sessionSourceKey();
    const focusedReport = active?.closest?.('#handoff-modal, #review-options, #review-results');
    if (view && view.source !== source) {
        state.activityReview = { status: 'changed', range: view.range, source };
        resetReviewControls();
    }
    handoff?.invalidate();
    for (const button of $('review-range').querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.reviewRange === state.activityReview?.range));
    }
    const loading = state.activityReview?.status === 'loading';
    $('review-refresh').disabled = loading;
    $('review-results').setAttribute('aria-busy', String(loading));
    const report = state.activityReview?.result;
    $('review-options').classList.toggle('hidden', !report);
    $('review-period').textContent = report ? `${clock.format(report.since)} 至 ${clock.format(report.until)} · 本机时间` : '';
    const sessions = state.sessionStatus === 'ready' ? state.sessions : [];
    const controls = reviewControls();
    setHtmlIfChanged($('review-results'), reviewHtml(state.activityReview, controls.search, sessions, controls));
    renderedPage = report ? { view, page: view.page, turnPage: view.turnPage, directoryId: view.directoryId, ...controls } : null;
    if (!report && !loading && focusedReport) {
        return $('review-refresh').focus({ preventScroll: true });
    }
    if (active && !active.isConnected) {
        if (active.id === 'review-handoff' || active.id === 'review-directory-clear') {
            return $(active.id)?.focus({ preventScroll: true });
        }
        if (active.id === 'review-windows' || active.id === 'review-turn-table' ||
            active.id === 'review-window-page' || active.id === 'review-turn-page') {
            const target = $(active.id);
            if (target && active.type === 'number') target.value = active.value;
            return target?.focus({ preventScroll: true });
        }
        const attr = ['data-review-turns', 'data-review-task', 'data-review-directory', 'data-review-path', 'data-window-page', 'data-turn-page']
            .find(name => active.hasAttribute(name));
        if (attr) {
            const selector = `button[${attr}="${CSS.escape(active.getAttribute(attr))}"]:enabled`;
            const target = $('review-results').querySelector(selector) ||
                (attr === 'data-review-task' && $('review-results').querySelector(`[data-review-turns="${CSS.escape(active.dataset.reviewTask)}"]`)) ||
                (attr.endsWith('-page') ? $('review-results').querySelector(`button[${attr}]:enabled`) : null);
            if (attr === 'data-review-task' && target?.dataset.reviewTurns) focusReviewRow(target);
            else target?.focus({ preventScroll: true });
        }
    }
}

export async function refreshReview(range) {
    if (state.workspaceView !== 'review' || state.page !== 'workspaces') return;
    const fromRefresh = document.activeElement === $('review-refresh');
    const request = requestReview(range);
    renderReview();
    if (!await request) return;
    renderReview();
    if (fromRefresh && document.activeElement === document.body) $('review-refresh').focus({ preventScroll: true });
}

export function clearReview() {
    handoff?.close(false);
    renderedPage = null;
    state.activityReview = null;
    resetReviewControls();
    setHtmlIfChanged($('review-results'), '');
}

export function bindReviewEvents(openTask) {
    // Withdraw the previous report before the new host's tasks and device list finish loading.
    watchSessions(onSessionsChanged);
    handoff = bindHandoff(() => {
        const view = state.activityReview;
        if (state.page !== 'workspaces' || state.workspaceView !== 'review' ||
            view?.status !== 'ready' || view.source !== sessionSourceKey()) return null;
        return {
            source: view.source, report: view.result, page: view.page, turnPage: view.turnPage, detailId: view.detailId,
            directoryId: view.directoryId, ...reviewControls()
        };
    });
    $('review-refresh').addEventListener('click', () => refreshReview(state.activityReview?.range || '24h'));
    $('review-range').addEventListener('click', event => {
        const range = event.target.closest('[data-review-range]')?.dataset.reviewRange;
        if (range && range !== state.activityReview?.range) void refreshReview(range);
    });
    function changeList() {
        const view = state.activityReview;
        if (!view) return;
        view.page = 0;
        view.turnPage = 0;
        view.detailId = null;
        view.pathId = null;
        renderReview();
    }
    $('review-search').addEventListener('input', changeList);
    $('review-search').setAttribute('aria-keyshortcuts', 'Control+f Enter');
    $('review-search').setAttribute('aria-controls', 'review-results');
    $('review-search').title = '回车定位本页首个窗口的轮次按钮';
    $('review-sort').addEventListener('change', changeList);
    $('review-waiting').addEventListener('change', changeList);
    function focusDirectory(directoryId) {
        const view = state.activityReview;
        const previous = view?.directoryId;
        if (view?.source !== sessionSourceKey() || !setReviewDirectory(view, directoryId, reviewControls())) return renderReview();
        renderReview();
        if (directoryId) {
            $('review-directory-clear')?.focus({ preventScroll: true });
            $('review-directory')?.scrollIntoView({ block: 'nearest' });
        } else {
            const row = $('review-results').querySelector(`[data-review-directory="${CSS.escape(previous)}"]`);
            (row || $('review-search')).focus();
        }
    }
    function goToPage(kind, page) {
        const view = state.activityReview;
        if (view?.source !== sessionSourceKey()) return renderReview();
        if (!setReviewPage(view, kind, page, reviewControls())) return;
        renderReview();
        const target = $(kind === 'window' ? 'review-windows' : 'review-turn-table');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'start' });
    }
    function toggleTurns(id) {
        const view = state.activityReview;
        if (view?.source !== sessionSourceKey()) return renderReview();
        view.detailId = view.detailId === id ? null : id;
        view.turnPage = 0;
        renderReview();
        const trigger = $('review-results').querySelector(`[data-review-turns="${CSS.escape(id)}"]`);
        if (trigger) focusReviewRow(trigger);
    }
    function togglePath(id) {
        const view = state.activityReview;
        if (view?.source !== sessionSourceKey()) return renderReview();
        view.pathId = view.pathId === id ? null : id;
        renderReview();
        $('review-results').querySelector(`[data-review-path="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
        if (view.pathId) $('review-path')?.scrollIntoView({ block: 'nearest' });
    }
    $('review-results').addEventListener('submit', event => {
        event.preventDefault();
        const kind = event.target.dataset.reviewJump;
        if (kind && event.target.isConnected !== false && currentPage()) goToPage(kind, event.target.elements.page.valueAsNumber - 1);
    });
    function reviewKeys(event) {
        const { target, key } = event;
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey ||
            event.altKey || event.shiftKey || !target?.isConnected || target !== document.activeElement || target.isContentEditable ||
            target.closest('[inert], [hidden], .hidden') || document.querySelector('dialog[open]')) return;
        const search = target === $('review-search');
        const heading = target.id === 'review-windows';
        const turns = target.dataset?.reviewTurns;
        if (!search && target.matches('input, select, textarea')) return;
        const selection = document.getSelection?.();
        if (selection && !selection.isCollapsed && $('review-results').contains(selection.anchorNode)) return;
        const view = currentPage();
        if (!view) return;
        if (key !== 'Escape') {
            if (search || heading || turns) moveReviewFocus(event, search, heading);
            return;
        }
        if (search || (!view.pathId && !view.detailId && !view.directoryId && !turns && !heading)) return;
        event.preventDefault();
        if (event.repeat) return;
        if (view.pathId) togglePath(view.pathId);
        else if (view.detailId) toggleTurns(view.detailId);
        else if (view.directoryId) focusDirectory(null);
        else $('review-search').focus();
    }
    $('review-search').addEventListener('keydown', reviewKeys);
    $('review-results').addEventListener('keydown', reviewKeys);
    $('review-results').addEventListener('click', event => {
        const button = event.target.closest('button');
        const view = currentPage();
        if (!button || button.disabled || button.isConnected === false || !view) return;
        const action = button.dataset;
        if (button.id === 'review-handoff') return handoff.open();
        if (action.reviewPath) return togglePath(action.reviewPath);
        if (action.reviewDirectory) return focusDirectory(action.reviewDirectory);
        if (button.id === 'review-directory-clear') return focusDirectory(null);
        if (action.reviewTurns) return toggleTurns(action.reviewTurns);
        if (action.windowPage) return goToPage('window', view.page + Number(action.windowPage));
        if (action.turnPage) return goToPage('turn', view.turnPage + Number(action.turnPage));
        if (action.reviewTask) {
            const row = view.result.sessions.find(item => item.id === action.reviewTask);
            const session = state.sessions.find(item => item.id === action.reviewTask);
            if (state.sessionStatus === 'ready' && reviewTarget(row, session)) return openTask(session);
            showToast('当前列表中找不到原窗口，请刷新后重试。', true);
            renderReview();
        }
    });
}

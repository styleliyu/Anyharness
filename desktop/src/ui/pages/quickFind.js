import { $, escapeHtml, formatRelativeTime, sameTask, state, watchSessions } from '../store.js';
import { findQuickTasks } from '../quickSearch.js';
import { duplicateLabels } from './tasks.js';

const destinations = [
    { title: '任务总览', page: 'workspaces', view: 'tasks', keywords: '窗口 工作台 tasks' },
    { title: '工作目录', page: 'workspaces', view: 'directories', keywords: '项目 文件夹 folders' },
    { title: '执行回顾', page: 'workspaces', view: 'review', keywords: '记录 等待 交接预览 保存为文本 导出交接摘要 复制摘要 review handoff export' },
    { title: '连接与设备', page: 'connect', keywords: '手机 配对 扫码 二维码 connect' },
    { title: 'Agent 环境', page: 'agents', keywords: '智能体 工具 agents' },
    { title: '设置', page: 'settings', keywords: '网络 外观 主题 启动 更新 settings' }
];

const scopes = ['all', 'windows', 'pages'];

function emptyCaption(scope, query) {
    if (scope === 'windows') return query ? '没有匹配的窗口，试试更短的关键词。' : '暂无已加载的窗口，可切换到「页面」。';
    if (scope === 'pages') return '没有匹配的页面，试试「配对」或「设置」。';
    return '没有匹配的任务或页面，试试项目名或更短的关键词。';
}

export function quickResults(sessions, text, scope = 'all', customAgents) {
    const query = text.trim().toLowerCase();
    const words = query.split(/\s+/);
    const pages = destinations.filter(item => {
        const name = (item.title + ' ' + item.keywords).toLowerCase();
        return words.every(word => name.includes(word));
    });
    const limit = !query && scope === 'all' ? 5 : 30;
    const { items, total } = findQuickTasks(sessions, query, scope === 'pages' ? 0 : limit, customAgents);
    const duplicates = duplicateLabels(items.map(item => ({ id: item.session.id, title: item.title })));
    for (const item of items) item.duplicate = duplicates.get(item.session.id);
    const choices = scope === 'windows' ? items : [...items, ...pages];
    const truncated = scope !== 'pages' && total > items.length;
    const summary = [];
    if (items.length) summary.push(truncated ? `${total} 个窗口，显示前 ${items.length} 个` : `${total} 个窗口`);
    if (scope !== 'windows' && pages.length) summary.push(pages.length + ' 个页面');
    return {
        choices, truncated, windowCount: total, pageCount: pages.length,
        caption: summary.join('  ·  ') || emptyCaption(scope, query)
    };
}

function option(item, index) {
    const timestamp = item.session?.updatedAt;
    const when = item.duplicate && Number.isFinite(timestamp) && timestamp > 0 && timestamp <= 8.64e15
        ? formatRelativeTime(timestamp) : '';
    const detail = item.session ? [item.duplicate, item.project, item.agent, when].filter(Boolean).map(escapeHtml).join(' · ') : '';
    return `<div class="quick-option" role="option" id="quick-option-${index}" data-index="${index}" aria-selected="false">
        <span class="quick-option-main"><strong>${escapeHtml(item.title)}</strong>${detail ? '<small>' + detail + '</small>' : ''}</span>
        <span class="quick-option-tag">${item.session ? escapeHtml(item.status) : '页面'}</span>
    </div>`;
}

export function bindQuickFind({ switchPage, openWorkspaceTask }) {
    const opener = $('quick-find');
    const dialog = $('quick-dialog');
    const input = $('quick-query');
    const list = $('quick-options');
    const count = $('quick-count');
    const scopeButtons = scopes.map(name => $('quick-scope-' + name));
    let scope = 'all';
    let choices = [];
    let cursor = -1;
    let source;
    let unsubscribe;
    let composing = false;
    let compositionTimer;
    let renderedQuery = '';
    let result;

    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End PageUp PageDown Enter Escape');

    function syncScopes() {
        scopeButtons.forEach((button, index) => {
            button.setAttribute('aria-pressed', String(scopes[index] === scope));
        });
        scopeButtons[1].textContent = result ? '窗口 ' + result.windowCount : '窗口';
        scopeButtons[2].textContent = result ? '页面 ' + result.pageCount : '页面';
    }

    function setScope(next) {
        if (!dialog.open || composing) return;
        if (scope !== next) {
            scope = next;
            render();
        }
        if (dialog.open) input.focus({ preventScroll: true });
    }

    function close() {
        unsubscribe?.();
        unsubscribe = null;
        if (dialog.open) {
            dialog.close();
            // A background refresh may have removed the original focus target.
            if (document.activeElement === document.body) opener.focus({ preventScroll: true });
        }
        clearTimeout(compositionTimer);
        compositionTimer = undefined;
        composing = false;
        renderedQuery = '';
        result = null;
        scope = 'all';
        syncScopes();
        source = null;
        choices = [];
        cursor = -1;
        input.value = '';
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
        list.replaceChildren();
        count.textContent = '';
    }

    function select(index) {
        list.children[cursor]?.setAttribute('aria-selected', 'false');
        cursor = index;
        const row = list.children[cursor];
        const caption = !row && choices.length ? '列表已更新，请重新选择。' : result.caption;
        count.setAttribute('data-compact', String(!!row && !result.truncated));
        if (count.textContent !== caption) count.textContent = caption;
        if (!row) {
            input.removeAttribute('aria-activedescendant');
            return;
        }
        row.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', row.id);
        row.scrollIntoView({ block: 'nearest' });
    }

    function pageIndex(direction) {
        if (cursor < 0) return direction > 0 ? 0 : choices.length - 1;
        // Task rows include project details and are taller than page links.
        let remaining = list.clientHeight;
        let index = cursor;
        while (list.children[index + direction]) {
            remaining -= list.children[index + direction].offsetHeight;
            if (remaining < 0 && index !== cursor) break;
            index += direction;
        }
        return index;
    }

    function render(keepSelection = false) {
        if (!dialog.open) return;
        if (source !== state.sessionSource) return close();
        if (composing) return;
        const previous = choices[cursor];
        const sessions = state.sessionStatus === 'ready' ? state.sessions : [];
        renderedQuery = input.value;
        result = quickResults(sessions, renderedQuery, scope, state.customAcpLoaded === true ? state.customAcpAgents : undefined);
        choices = result.choices;
        syncScopes();
        // A refresh can reorder rows while Enter is being pressed. Never transfer
        // selection from a missing task to the new occupant of its position.
        const index = keepSelection
            ? choices.findIndex(item => previous && (previous.session
                ? sameTask(previous.session, item.session) : previous === item))
            : choices.length ? 0 : -1;
        list.innerHTML = choices.map(option).join('');
        select(index);
        if (!keepSelection) list.scrollTop = 0;
    }

    function open() {
        if (dialog.open) {
            input.focus();
            return true;
        }
        if (document.querySelector('.shell')?.inert || document.querySelector('dialog[open], .modal-backdrop:not(.hidden)')) return false;
        source = state.sessionSource;
        input.setAttribute('aria-expanded', 'true');
        dialog.showModal();
        unsubscribe = watchSessions(() => render(true));
        render();
        input.focus();
        return true;
    }

    function activate(index) {
        const item = choices[index];
        if (!dialog.open || composing || !item) return;
        if (source !== state.sessionSource) return close();
        if (item.session) {
            const current = state.sessions.find(task => task.id === item.session.id);
            if (state.sessionStatus !== 'ready' || !sameTask(item.session, current)) return render(true);
            close();
            switchPage('workspaces');
            openWorkspaceTask(current);
        } else {
            close();
            switchPage(item.page);
            const target = item.view
                ? document.querySelector('#ws-view [data-view="' + item.view + '"]')
                : document.querySelector('.nav-item[data-page="' + item.page + '"]');
            if (item.view) target.click();
            target.focus();
        }
    }

    // Some IMEs finish composition before the confirming key or native dialog cancel.
    function guardCompositionCommit() {
        clearTimeout(compositionTimer);
        compositionTimer = setTimeout(() => { compositionTimer = undefined; }, 0);
    }

    opener.addEventListener('click', open);
    scopeButtons.forEach((button, index) => button.addEventListener('click', () => setScope(scopes[index])));
    $('quick-close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (!composing && compositionTimer === undefined) close();
    });
    dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const box = dialog.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
    });
    input.addEventListener('compositionstart', () => { composing = dialog.open; });
    input.addEventListener('input', event => {
        if (!event.isComposing && input.value !== renderedQuery) render();
    });
    input.addEventListener('compositionend', () => {
        if (!dialog.open || !composing) return;
        composing = false;
        guardCompositionCommit();
        render(input.value === renderedQuery);
    });
    list.addEventListener('click', event => {
        const row = event.target.closest('[role="option"]');
        if (row && list.contains(row)) activate(Number(row.dataset.index));
    });
    document.addEventListener('keydown', event => {
        if (composing || event.isComposing || event.keyCode === 229) {
            if (dialog.open && event.key === 'Escape') guardCompositionCommit();
            return;
        }
        if (event.defaultPrevented || event.altKey || event.metaKey) return;
        if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
            if (event.repeat ? dialog.open : open()) event.preventDefault();
            return;
        }
        if (dialog.open && event.ctrlKey && !event.shiftKey && /^[123]$/.test(event.key)) {
            event.preventDefault();
            if (!event.repeat && compositionTimer === undefined) setScope(scopes[Number(event.key) - 1]);
            return;
        }
        if (!dialog.open || event.ctrlKey || event.shiftKey) return;
        if (compositionTimer !== undefined && (event.key === 'Escape' || event.key === 'Enter')) {
            event.preventDefault();
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
        } else if (event.target === input && event.key === 'Enter') {
            event.preventDefault();
            if (!event.repeat) activate(cursor);
        } else if (event.target === input && choices.length) {
            let next;
            switch (event.key) {
                case 'ArrowUp': next = cursor <= 0 ? choices.length - 1 : cursor - 1; break;
                case 'ArrowDown': next = (cursor + 1) % choices.length; break;
                case 'Home': next = 0; break;
                case 'End': next = choices.length - 1; break;
                case 'PageUp': next = pageIndex(-1); break;
                case 'PageDown': next = pageIndex(1); break;
                default: return;
            }
            event.preventDefault();
            select(next);
        }
    });
    return close;
}

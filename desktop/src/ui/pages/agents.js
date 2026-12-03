import {
    api,
    state,
    $,
    setHtmlIfChanged,
    setTextIfChanged,
    escapeHtml,
    showToast,
    agentShortLabel
} from '../store.js';

export function syncAgentMenuState() {
    for (const menu of document.querySelectorAll('.popover-menu[data-agent-menu]')) {
        menu.classList.toggle('hidden', menu.dataset.agentMenu !== state.openAgentMenu);
    }
}

export function syncHealthStripState() {
    const diagItems = state.diagnostics?.items ?? [];
    const okCount = diagItems.filter(i => i.ok).length;
    const allOk = diagItems.length > 0 && okCount === diagItems.length;
    const expanded = state.healthExpanded === null ? !allOk : state.healthExpanded;
    setTextIfChanged($('health-toggle-label'), expanded ? '收起详情' : '展开详情');
    $('health-strip-toggle').setAttribute('aria-expanded', String(expanded));
    $('health-strip-body').classList.toggle('hidden', !expanded);
}

export function syncCompatState() {
    $('compat-toggle').setAttribute('aria-expanded', String(state.compatExpanded));
    $('agent-compat-grid').classList.toggle('hidden', !state.compatExpanded);
}

export function renderAgentsPage() {
    const diagItems = state.diagnostics?.items ?? [];
    const okCount = diagItems.filter(i => i.ok).length;
    const allOk = diagItems.length > 0 && okCount === diagItems.length;
    const hasError = diagItems.some(i => i.level === 'error');

    $('health-overall-dot').className = `status-dot ${allOk ? 'ok' : hasError ? 'error' : 'warn'}`;
    setTextIfChanged($('health-overall-text'), diagItems.length
        ? (allOk ? `五维环境自检 · ${okCount}/${diagItems.length} 项全部正常` : `五维环境自检 · ${okCount}/${diagItems.length} 项正常，点击排查异常`)
        : '五维环境自检 · 检测中…');
    syncHealthStripState();
    setHtmlIfChanged($('health-strip-body'), diagItems.map(item => `
        <div class="diag-row">
            <span class="status-dot ${escapeHtml(item.level)}" style="margin-top:5px"></span>
            <div>
                <div class="diag-label">${escapeHtml(item.label)}</div>
                <div class="diag-msg">${escapeHtml(item.message)}</div>
                ${item.hint ? `<div class="diag-hint">${escapeHtml(item.hint)}</div>` : ''}
            </div>
        </div>
    `).join(''));

    const primaryOrder = ['agy', 'codex', 'dsh'];
    const primaryAgents = state.agents
        .filter(a => a.primary)
        .sort((a, b) => primaryOrder.indexOf(a.id) - primaryOrder.indexOf(b.id));
    const compatAgents = state.agents.filter(a => !a.primary);

    setHtmlIfChanged($('agent-primary-grid'), primaryAgents.map(agent => {
        const wsCount = state.workspaces.filter(w => w.visible && (w.sources ?? []).includes(agent.id)).length;
        const sessCount = state.sessions.filter(s => String(s.flavor).toLowerCase() === agent.id).length;
        return `
            <article class="agent-card">
                <div class="agent-card-top">
                    <div class="agent-badge-row">
                        <span class="agent-monogram ${escapeHtml(agent.id)}">${escapeHtml(agentShortLabel(agent.id))}</span>
                        <div>
                            <div class="agent-name">${escapeHtml(agent.label)}</div>
                            <div class="agent-sub">${agent.version ? `v${escapeHtml(agent.version)}` : (agent.found ? '已自动探测' : '未在本机发现')}</div>
                        </div>
                    </div>
                    <div class="agent-menu-wrap">
                        <button type="button" class="icon-btn" data-agent-menu-btn="${escapeHtml(agent.id)}" aria-label="更多操作">
                            <svg class="ico" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
                        </button>
                        <div class="popover-menu hidden" data-agent-menu="${escapeHtml(agent.id)}">
                            <button type="button" class="popover-item" data-agent-config="${escapeHtml(agent.id)}">手动指定程序路径 / 参数…</button>
                            <button type="button" class="popover-item" data-agent-reset="${escapeHtml(agent.id)}">恢复自动探测</button>
                            <button type="button" class="popover-item" data-agent-docs="${escapeHtml(agent.id)}">查看官方文档 ↗</button>
                        </div>
                    </div>
                </div>
                <div class="btn-row">
                    <span class="pill ${agent.found ? 'pill-sage' : 'pill-terra'}">${agent.found ? '已就绪' : '未发现'}</span>
                    <span class="pill ${agent.credentialsReady ? 'pill-sage' : 'pill-muted'}">${agent.credentialsReady ? '本机凭据就绪' : '未检测到凭据'}</span>
                </div>
                <div class="agent-meta-list">
                    <div>探测来源：${escapeHtml(agent.source || '未定位到可执行文件')}</div>
                    <div>已关联：${wsCount} 个目录 · ${sessCount} 个活跃/本地窗口</div>
                </div>
                <div class="agent-path-line" title="${escapeHtml(agent.executable || '')}">${escapeHtml(agent.executable || '点击右上角 ⋯ 手动选择程序')}</div>
            </article>
        `;
    }).join(''));
    syncAgentMenuState();

    syncCompatState();
    setHtmlIfChanged($('agent-compat-grid'), compatAgents.map(agent => `
        <div class="compat-item">
            <div>
                <div class="pref-title">${escapeHtml(agent.label)}</div>
                <div class="tiny-note">${agent.found ? escapeHtml(agent.source || '已发现') : '未安装'}</div>
            </div>
            <button type="button" class="btn btn-secondary btn-xs" data-agent-config="${escapeHtml(agent.id)}">配置</button>
        </div>
    `).join(''));
}

export function openAgentModal(agentId) {
    const agent = state.agents.find(a => a.id === agentId);
    if (!agent) return;
    state.editingAgentId = agentId;
    state.openAgentMenu = null;
    const saved = state.snapshot?.config?.agents?.[agentId] ?? {};
    $('agent-modal-title').textContent = `${agent.label} 高级配置`;
    $('agent-exec-input').value = saved.executable || '';

    const isDsh = agentId === 'dsh';
    $('agent-dsh-flags-group').classList.toggle('hidden', !isDsh);
    if (isDsh) {
        const args = Array.isArray(saved.args) ? saved.args : [];
        const pIdx = args.indexOf('--profile');
        const patchIdx = args.indexOf('--patch');
        $('dsh-profile-input').value = pIdx >= 0 && args[pIdx + 1] ? args[pIdx + 1] : 'acp';
        $('dsh-patch-input').value = patchIdx >= 0 && args[patchIdx + 1] ? args[patchIdx + 1] : '';
    }
    $('agent-modal').classList.remove('hidden');
    syncAgentMenuState();
}

export function closeAgentModal() {
    state.editingAgentId = null;
    $('agent-modal').classList.add('hidden');
}

export async function saveAgentModal(refreshAll) {
    const agentId = state.editingAgentId;
    if (!agentId || !state.snapshot?.config) return;
    const execPath = $('agent-exec-input').value.trim();
    const nextAgents = { ...(state.snapshot.config.agents ?? {}) };
    const args = [];
    if (agentId === 'dsh') {
        const profile = $('dsh-profile-input').value.trim();
        const patch = $('dsh-patch-input').value.trim();
        if (profile && (profile !== 'acp' || patch)) args.push('--profile', profile);
        if (patch) {
            if (!args.length) args.push('--profile', 'acp');
            args.push('--patch', patch);
        }
    }
    if (!execPath && !args.length) delete nextAgents[agentId];
    else nextAgents[agentId] = { executable: execPath, args };
    try {
        await api.apply({ ...state.snapshot.config, agents: nextAgents });
        closeAgentModal();
        showToast('CLI 配置已保存并平滑热更新 Runner（Hub 不断连）。');
        await refreshAll();
    } catch (error) {
        showToast(error.message || '保存 CLI 配置失败', true);
    }
}

export async function resetAgentAuto(agentId, refreshAll) {
    if (!state.snapshot?.config) return;
    const nextAgents = { ...(state.snapshot.config.agents ?? {}) };
    delete nextAgents[agentId];
    try {
        await api.apply({ ...state.snapshot.config, agents: nextAgents });
        state.openAgentMenu = null;
        closeAgentModal();
        showToast('已恢复该 CLI 的自动探测配置。');
        await refreshAll();
    } catch (error) {
        showToast(error.message || '恢复失败', true);
    }
}

export function bindAgentsEvents({ refreshAll, refreshAgentsAndDiagnostics }) {
    $('agents-redetect-btn').addEventListener('click', async () => {
        await refreshAgentsAndDiagnostics({ force: true });
        showToast('已重新探测本机 Agent CLI 环境');
    });
    $('health-strip-toggle').addEventListener('click', () => {
        const currentExpanded = $('health-strip-toggle').getAttribute('aria-expanded') === 'true';
        state.healthExpanded = !currentExpanded;
        syncHealthStripState();
    });
    $('compat-toggle').addEventListener('click', () => {
        state.compatExpanded = !state.compatExpanded;
        syncCompatState();
    });
    $('agent-modal-close').addEventListener('click', closeAgentModal);
    $('agent-modal-cancel').addEventListener('click', closeAgentModal);
    $('agent-modal-save').addEventListener('click', () => saveAgentModal(refreshAll));
    $('agent-reset-auto-btn').addEventListener('click', () => {
        if (state.editingAgentId) void resetAgentAuto(state.editingAgentId, refreshAll);
    });
    $('agent-pick-exec-btn').addEventListener('click', async () => {
        const chosen = await api['choose-program']();
        if (chosen) $('agent-exec-input').value = chosen;
    });
}

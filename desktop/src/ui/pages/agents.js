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
import { healthSummary } from '../logic.js';

const EFFORT_LABELS = {
    '': '跟随模型默认',
    low: '轻度思考 (Low)',
    medium: '均衡思考 (Medium)',
    high: '深度思考 (High)',
    xhigh: '极致思考 (Extra High)'
};

const MODE_LABELS = {
    '': '自动默认',
    default: '标准确认',
    auto: '自动执行',
    yolo: '全自动 (免确认)',
    plan: '规划模式',
    read_only: '只读模式'
};

export function syncAgentMenuState() {
    for (const menu of document.querySelectorAll('.popover-menu[data-agent-menu]')) {
        menu.classList.toggle('hidden', menu.dataset.agentMenu !== state.openAgentMenu);
    }
}

export function syncHealthStripState() {
    const diagItems = state.diagnostics?.items ?? [];
    const summary = healthSummary(diagItems);
    const expanded = state.healthExpanded === null ? !summary.allOk : state.healthExpanded;
    setTextIfChanged($('health-toggle-label'), expanded ? '收起详情' : '展开详情');
    $('health-strip-toggle').setAttribute('aria-expanded', String(expanded));
    $('health-strip-body').classList.toggle('hidden', !expanded);
}

async function ensureAgentDefaultsAndCatalog(force = false) {
    if (!force && state.agentDefaultsLoaded && state.capabilitiesCatalogLoaded) return;
    try {
        const [defaultsRes, catalogRes] = await Promise.all([
            api['get-agent-defaults']?.().catch(() => null),
            api['get-capabilities-catalog']?.(force).catch(() => null)
        ]);
        if (defaultsRes?.defaults) {
            state.agentDefaults = defaultsRes.defaults;
            state.agentDefaultsLoaded = true;
        }
        if (catalogRes?.agents) {
            state.capabilitiesCatalog = catalogRes.agents;
            state.capabilitiesCatalogLoaded = true;
        }
    } catch { /* ignore when service stopped */ }
}

function buildInlineDefaultsHtml(agentId) {
    const defaults = state.agentDefaults?.[agentId] ?? {};
    const catalog = state.capabilitiesCatalog?.[agentId]?.capabilities ?? null;
    const models = Array.isArray(catalog?.models) ? catalog.models : [];
    const currentModel = defaults.model || '';
    const currentEffort = defaults.effort || '';
    const currentMode = defaults.permissionMode || '';

    const selectedModelMeta = models.find(m => m.id === currentModel);
    const effortOptions = Array.isArray(selectedModelMeta?.effortLevels) && selectedModelMeta.effortLevels.length
        ? selectedModelMeta.effortLevels
        : (Array.isArray(catalog?.effortLevels) && catalog.effortLevels.length
            ? catalog.effortLevels
            : ['low', 'medium', 'high']);

    const permissionModes = Array.isArray(catalog?.permissionModes) && catalog.permissionModes.length
        ? catalog.permissionModes
        : [
            { id: 'default', label: '标准确认' },
            { id: 'yolo', label: '全自动 (免确认)' }
        ];

    const modelChoices = [
        `<option value="">跟随 CLI 默认</option>`,
        ...models.map(m => {
            const label = m.label || m.id;
            const selected = m.id === currentModel ? ' selected' : '';
            return `<option value="${escapeHtml(m.id)}"${selected}>${escapeHtml(label)}</option>`;
        }),
        ...(currentModel && !models.some(m => m.id === currentModel)
            ? [`<option value="${escapeHtml(currentModel)}" selected>${escapeHtml(currentModel)}</option>`]
            : [])
    ].join('');

    const effortChoices = [
        `<option value="">${escapeHtml(EFFORT_LABELS[''])}</option>`,
        ...effortOptions.map(ev => {
            const id = typeof ev === 'string' ? ev : ev.id;
            const label = (typeof ev === 'object' && ev?.label) ? ev.label : (EFFORT_LABELS[id] || id);
            const selected = id === currentEffort ? ' selected' : '';
            return `<option value="${escapeHtml(id)}"${selected}>${escapeHtml(label)}</option>`;
        })
    ].join('');

    const modeChoices = [
        `<option value="">${escapeHtml(MODE_LABELS[''])}</option>`,
        ...permissionModes.map(pm => {
            const id = typeof pm === 'string' ? pm : pm.id;
            const label = MODE_LABELS[id] || (typeof pm === 'object' && pm?.label ? pm.label : id);
            const selected = id === currentMode ? ' selected' : '';
            return `<option value="${escapeHtml(id)}"${selected}>${escapeHtml(label)}</option>`;
        })
    ].join('');

    return `
        <div class="agent-defaults-grid" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);display:grid;gap:8px;">
            <div style="font-size:12px;color:var(--text-muted);font-weight:500;">新建窗口默认配置（自动同步至手机端）</div>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
                <span>默认模型</span>
                <select class="log-select" data-default-agent="${escapeHtml(agentId)}" data-default-field="model" style="max-width:190px;flex:1;">
                    ${modelChoices}
                </select>
            </label>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
                <span>思考程度</span>
                <select class="log-select" data-default-agent="${escapeHtml(agentId)}" data-default-field="effort" style="max-width:190px;flex:1;">
                    ${effortChoices}
                </select>
            </label>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
                <span>权限模式</span>
                <select class="log-select" data-default-agent="${escapeHtml(agentId)}" data-default-field="permissionMode" style="max-width:190px;flex:1;">
                    ${modeChoices}
                </select>
            </label>
        </div>
    `;
}

export function renderAgentsPage() {
    const diagItems = state.diagnostics?.items ?? [];
    const summary = healthSummary(diagItems);

    $('health-overall-dot').className = `status-dot ${summary.level}`;
    setTextIfChanged($('health-overall-text'), diagItems.length
        ? (summary.allOk ? `环境自检 · ${summary.okCount}/${summary.total} 项正常` : `环境自检 · ${summary.okCount}/${summary.total} 项正常，存在需关注项`)
        : '环境自检 · 检测中…');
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
        .filter(a => a.primary && primaryOrder.includes(a.id))
        .sort((a, b) => primaryOrder.indexOf(a.id) - primaryOrder.indexOf(b.id));

    if (!state.agentDefaultsLoaded && state.snapshot?.phase === 'running') {
        void ensureAgentDefaultsAndCatalog(false).then(() => {
            if (state.page === 'agents') renderAgentsPage();
        });
    }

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
                    <span class="pill ${agent.credentialsReady ? 'pill-sage' : 'pill-muted'}">${agent.credentialsReady ? '已登录' : '未登录'}</span>
                </div>
                <div class="agent-meta-list">
                    <div>状态：${agent.found ? '可直接运行' : '未定位到程序'}</div>
                    <div>已关联：${wsCount} 个目录 · ${sessCount} 个活跃/本地窗口</div>
                </div>
                <div class="agent-path-line" title="${escapeHtml(agent.executable || '')}">${escapeHtml(agent.executable || '点击右上角 ⋯ 手动选择程序')}</div>
                ${buildInlineDefaultsHtml(agent.id)}
            </article>
        `;
    }).join(''));
    syncAgentMenuState();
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
        showToast('CLI 配置已保存并平滑热更新后台服务（连接不中断）。');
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
        await ensureAgentDefaultsAndCatalog(true);
        renderAgentsPage();
        showToast('已重新探测本机 Agent CLI 环境与模型目录');
    });
    $('health-strip-toggle').addEventListener('click', () => {
        const currentExpanded = $('health-strip-toggle').getAttribute('aria-expanded') === 'true';
        state.healthExpanded = !currentExpanded;
        syncHealthStripState();
    });
    $('agent-primary-grid').addEventListener('change', async (event) => {
        const select = event.target?.closest?.('select[data-default-agent]');
        if (!select) return;
        const agentId = select.dataset.defaultAgent;
        const field = select.dataset.defaultField;
        if (!agentId || !field) return;
        const value = select.value.trim() || null;
        const prev = state.agentDefaults?.[agentId] ?? {};
        const nextEntry = { ...prev, [field]: value };
        try {
            const res = await api['save-agent-defaults']({ defaults: { [agentId]: nextEntry } });
            if (res?.defaults) state.agentDefaults = res.defaults;
            renderAgentsPage();
            showToast(`已保存 ${agentShortLabel(agentId)} 默认配置，手机端新建窗口将自动预填`);
        } catch (error) {
            showToast(error.message || '保存默认配置失败', true);
            renderAgentsPage();
        }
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

import {
    api,
    state,
    $,
    setHtmlIfChanged,
    setTextIfChanged,
    escapeHtml,
    showToast,
    agentLabel,
    normalizeKey,
    sessionSourceKey,
    getAgyBridgePrefs,
    saveAgyBridgePrefs
} from '../store.js';
import { healthSummary } from '../logic.js';

const MODE_LABELS = {
    default: '标准确认',
    auto: '自动执行',
    autoReview: '自动审查',
    yolo: '全自动（免确认）',
    plan: '规划模式',
    'read-only': '只读模式',
    'request-review': '请求确认',
    'agent-decides': '由助手决定是否确认',
    'always-proceed': '始终继续（免确认）'
};

export function syncAgentMenuState() {
    for (const menu of document.querySelectorAll('.popover-menu[data-agent-menu]')) {
        const id = menu.dataset.agentMenu;
        const expanded = id === state.openAgentMenu;
        menu.classList.toggle('hidden', !expanded);
        $(`agent-menu-btn-${id}`)?.setAttribute('aria-expanded', String(expanded));
    }
}

function handleAgentKeys(event) {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const { key, target } = event;
    if (event.repeat && (key === 'Enter' || key === ' ' || key === 'Escape')) {
        event.preventDefault();
        return;
    }
    const trigger = target.closest('[data-agent-menu-btn]');
    const menu = target.closest('[data-agent-menu]');
    if (key === 'Escape') {
        const id = state.openAgentMenu;
        const detail = target.closest('details[data-technical][open]');
        if (id) {
            state.openAgentMenu = null;
            syncAgentMenuState();
            $(`agent-menu-btn-${id}`)?.focus();
        } else if (detail) {
            detail.open = false;
            detail.querySelector('summary')?.focus();
        } else return;
        event.preventDefault();
        return;
    }
    if ((!trigger && !menu) || (key !== 'ArrowDown' && key !== 'ArrowUp')) return;
    event.preventDefault();
    if (trigger) {
        state.openAgentMenu = trigger.dataset.agentMenuBtn;
        syncAgentMenuState();
    }
    const actions = Array.from($(`agent-menu-${state.openAgentMenu}`).querySelectorAll('button:enabled'));
    if (!actions.length) return;
    const current = actions.indexOf(target);
    const next = key === 'ArrowDown' ? (current + 1) % actions.length : (current <= 0 ? actions.length : current) - 1;
    actions[next].focus();
}

export function syncHealthStripState() {
    const diagItems = state.diagnostics?.items ?? [];
    const summary = healthSummary(diagItems);
    const expanded = state.healthExpanded === null ? !summary.allOk : state.healthExpanded;
    setTextIfChanged($('health-toggle-label'), expanded ? '收起详情' : '展开详情');
    $('health-strip-toggle').setAttribute('aria-expanded', String(expanded));
    $('health-strip-toggle').setAttribute('aria-controls', 'health-strip-body');
    $('health-strip-body').classList.toggle('hidden', !expanded);
}

let defaultsRequest = null;
let defaultsSaving = false;

function currentDefaults() {
    return state.snapshot?.phase === 'running' && state.agentDefaultsLoaded && state.agentDefaultsSource === sessionSourceKey();
}

async function ensureAgentDefaultsAndCatalog(force = false, commands = api) {
    if (state.snapshot?.phase !== 'running' || defaultsSaving) return;
    const source = sessionSourceKey();
    if (!force && currentDefaults() && state.capabilitiesCatalogLoaded) return;
    if (!force && defaultsRequest?.source === source) return defaultsRequest.promise;
    const request = { source };
    defaultsRequest = request;
    request.promise = Promise.allSettled([
        Promise.resolve().then(() => commands?.['get-agent-defaults']?.()),
        Promise.resolve().then(() => commands?.['get-capabilities-catalog']?.(force))
    ]).then(([defaults, catalog]) => {
        if (request !== defaultsRequest || source !== sessionSourceKey()) return;
        state.agentDefaultsSource = source;
        state.agentDefaultsLoaded = Boolean(defaults.value?.defaults && !defaults.value.offline);
        state.capabilitiesCatalogLoaded = Boolean(catalog.value?.agents && !catalog.value.offline);
        state.agentDefaults = state.agentDefaultsLoaded ? defaults.value.defaults : {};
        state.capabilitiesCatalog = state.capabilitiesCatalogLoaded ? catalog.value.agents : {};
    }).finally(() => {
        if (request === defaultsRequest) defaultsRequest = null;
    });
    return request.promise;
}

function modelName(model) {
    // Some tools encode a provider and model together. Keep the original ID out of the markup.
    for (const text of [model.label, model.id]) {
        if (typeof text !== 'string' || !text.trim() || text.length > 160) continue;
        if (/[\\\u0000-\u001f\u007f]|^\s*[\[\{/]|:\/|\/\/|token|password|secret|api[-_ ]?key|bearer|\bsk[-_]|令牌|密钥/i.test(text)) continue;
        return text.trim();
    }
    return '';
}

function defaultChoices(agentId) {
    const response = state.capabilitiesCatalog?.[agentId];
    const catalog = response?.success && response.capabilities?.flavor === agentId ? response.capabilities : null;
    const models = Array.isArray(catalog?.models)
        ? catalog.models.filter(item => typeof item?.id === 'string' && item.id.trim() && item.id.length <= 160 && modelName(item))
        : [];
    // Older DSH catalogs advertised modes the adapter cannot apply.
    const noPermissionControl = agentId === 'dsh' || (Array.isArray(catalog?.permissionModes) && !catalog.permissionModes.length);
    const modes = !noPermissionControl && Array.isArray(catalog?.permissionModes)
        ? catalog.permissionModes.filter(item => typeof item?.mode === 'string' && Object.hasOwn(MODE_LABELS, item.mode))
        : [];
    return { models, modes, noPermissionControl };
}

function needsApprovalWarning(mode) {
    return mode?.tone === 'danger' || mode?.mode === 'yolo' || mode?.mode === 'always-proceed';
}

function buildInlineDefaultsHtml(agentId, label) {
    if (state.snapshot?.phase !== 'running') return '';
    const defaults = currentDefaults() && state.agentDefaults?.[agentId];
    if (!defaults) {
        const pending = defaultsRequest?.source === sessionSourceKey();
        return `<div class="agent-sub">${pending ? '正在读取新窗口默认设置…' : '暂未读取到新窗口默认设置，请重新检测。'}</div>`;
    }
    const { models, modes, noPermissionControl } = defaultChoices(agentId);
    const current = modes.find(option => option.mode === defaults.permissionMode);
    const currentName = Object.hasOwn(MODE_LABELS, defaults.permissionMode) ? MODE_LABELS[defaults.permissionMode] : '未确认当前权限';
    const modelMissing = defaults.model && !models.some(model => model.id === defaults.model);
    const modelChoices = [
        '<option value="">跟随工具默认</option>',
        ...models.map((model, index) => {
            const selected = model.id === defaults.model ? ' selected' : '';
            return `<option value="${index + 1}"${selected}>${escapeHtml(modelName(model))}</option>`;
        }),
        modelMissing ? '<option value="unavailable" disabled selected>已保存的模型（当前未列出）</option>' : ''
    ].join('');
    const modeChoices = [
        current ? '' : `<option value="" disabled selected>${noPermissionControl ? '工具未提供此选项' : currentName}</option>`,
        ...modes.map(option => {
            const selected = option === current ? ' selected' : '';
            return `<option value="${option.mode}"${selected}>${MODE_LABELS[option.mode]}</option>`;
        })
    ].join('');
    const warning = !noPermissionControl && needsApprovalWarning(current || { mode: defaults.permissionMode });
    const status = !noPermissionControl && !modes.length ? '暂未读取到可选权限，请重新检测。'
        : !noPermissionControl && !current ? '当前权限未列出，请核对可用选项。'
            : !models.length ? '暂未读取到可选模型，请重新检测。' : '';
    return `
        <div class="agent-defaults-grid">
            <div>新窗口默认设置</div>
            <label>
                <span>默认模型</span>
                <select class="log-select" id="agent-model-${agentId}" aria-label="${escapeHtml(label)} 默认模型" data-default-agent="${agentId}" data-default-field="model"${models.length ? '' : ' disabled'}>
                    ${modelChoices}
                </select>
            </label>
            <label>
                <span>权限模式</span>
                <select class="log-select" id="agent-permissionMode-${agentId}" aria-label="${escapeHtml(label)} 权限模式" data-default-agent="${agentId}" data-default-field="permissionMode"${modes.length ? '' : ' disabled'}${warning ? ` aria-describedby="agent-mode-note-${agentId}"` : ''}>
                    ${modeChoices}
                </select>
            </label>
            ${warning ? `<div id="agent-mode-note-${agentId}">新窗口可能无需逐次确认就能执行操作，请核对工作目录。</div>` : ''}
            ${status ? `<div>${status}</div>` : ''}
        </div>
    `;
}

function setCustomAcpAgents(agents) {
    if (!Array.isArray(agents)) return;
    state.customAcpAgents = agents;
    state.customAcpLoaded = true;
}

async function ensureCustomAcpAgents(force = false) {
    if (!force && state.customAcpLoaded) return;
    try {
        const agyPrefs = getAgyBridgePrefs();
        const [acpRes, dshRes, codexRes, agyRes] = await Promise.all([
            api['get-custom-acp-agents']?.().catch(() => null),
            api['dsh-bridge-status']?.().catch(() => null),
            api['codex-daemon-status']?.().catch(() => null),
            api['agy-bridge-status']?.(agyPrefs.port).catch(() => null)
        ]);
        setCustomAcpAgents(acpRes?.agents);
        if (dshRes) {
            state.dshBridgeStatus = dshRes;
        }
        if (codexRes) {
            state.codexDaemonStatus = codexRes;
        }
        if (agyRes) {
            state.agyBridgeStatus = agyRes;
        }
    } catch { /* ignore */ }
}

function agyStatusText(status) {
    switch (status?.state || status?.status) {
        case 'invalid_port': return '端口无效。请选择 1024–65535 之间的端口，不能使用 9222。';
        case 'port_conflict_chrome': return '端口被其他程序占用。请更换端口，避免连接到浏览器。';
        case 'single_instance_locked': return '直连需要重启。请先保存工作，从托盘退出 Antigravity 后再启动。';
        case 'launch_failed': return '无法启动 Antigravity，请检查程序路径。';
        case 'launched_pending': return '正在启动，请稍后重新检测端口。';
        case 'already_ready':
        case 'launched_ready':
        case 'cdp_ready': return '桌面直连已就绪。';
        case 'not_running': return '未启用桌面直连，可使用后台模式。';
        default: return '暂时无法确认桌面连接，请重新检测。';
    }
}

function buildAgyBridgeControlsHtml() {
    const prefs = getAgyBridgePrefs();
    const status = state.agyBridgeStatus;
    const activePort = status?.ready && Number.isInteger(status.port) ? status.port : null;
    return `
        <div class="agent-connection">
            <div>${agyStatusText(status)}</div>
            ${activePort ? `<div>当前直连端口 ${activePort}</div>` : ''}
            <label>
                <span>调试端口</span>
                <input type="number" min="1024" max="65535" value="${prefs.port}" data-agy-bridge-port class="log-select" />
            </label>
            <div class="agent-warning">仅限本机使用。默认端口 9333，不可使用 9222。</div>
            <label>
                <input type="checkbox" data-agy-bridge-bg-throttle ${prefs.disableBackgroundThrottle ? 'checked' : ''} />
                <span>减少最小化或锁屏时的后台限速</span>
            </label>
            <div class="btn-row">
                ${status?.ready ? '' : '<button type="button" class="btn btn-primary btn-xs" data-agy-bridge-action="launch">启动桌面直连</button>'}
                <button type="button" class="btn btn-secondary btn-xs" data-agy-bridge-action="probe">检测端口</button>
            </div>
        </div>
    `;
}

function versionLabel(version) {
    return typeof version === 'string' && /^v?\d+(?:\.\d+){1,4}(?:[-+][a-z0-9.-]+)?$/i.test(version)
        ? escapeHtml(version) : '未知';
}

function buildCodexDaemonHintHtml() {
    const status = state.codexDaemonStatus;
    if (!status) return '';
    const count = status.unregisteredWorkspaces?.length ?? 0;
    const connection = status.daemonRunning
        ? `桌面服务版本 ${versionLabel(status.daemonVersion)} · 命令行版本 ${versionLabel(status.cliVersion)}`
        : '未检测到 Codex 桌面服务。';
    return `
        <div class="agent-connection">
            <div>${connection}</div>
            ${status.daemonRunning && !status.versionMatched ? '<div>无法确认版本匹配，暂时使用独立连接。</div>' : ''}
            ${count ? `<div>有 ${count} 个目录尚未在 Codex 桌面端登记。要在侧栏中查看，请用桌面端打开相应目录。</div>` : ''}
        </div>
    `;
}

function buildDshBridgeControlsHtml() {
    const status = state.dshBridgeStatus;
    if (!status) return '';
    if (!status.profileExists) return '<div>未找到桌面配置，暂时无法启用直连。</div>';
    const action = status.hasDuplicateConflict ? 'restore' : status.installed ? 'uninstall' : 'install';
    const label = action === 'restore' ? '恢复备份' : action === 'uninstall'
        ? '停用桌面直连' : status.overwritten ? '重新启用直连' : '启用桌面直连';
    const message = status.hasDuplicateConflict ? '插件重复注册，请先恢复备份。'
        : status.overwritten ? '桌面配置已变更，直连插件需要重新启用。'
            : status.installed ? '桌面直连插件已启用。' : '启用直连会修改桌面插件配置。';
    return `
        <div class="agent-connection">
            <div>${message}</div>
            <div class="btn-row">
                <button type="button" class="btn btn-secondary btn-xs" data-dsh-bridge-action="${action}">${label}</button>
                ${status.hasBackup && action !== 'restore' ? '<button type="button" class="btn btn-secondary btn-xs" data-dsh-bridge-action="restore">恢复备份</button>' : ''}
            </div>
        </div>
    `;
}

function buildBridgeStatusPill(agent) {
    if (agent.id === 'agy') {
        const status = state.agyBridgeStatus;
        if (['port_conflict_chrome', 'invalid_port'].includes(status?.state)) {
            return '<span class="pill pill-terra">直连端口不可用</span>';
        }
        if (state.diagnostics?.agyBridge?.portLost || status?.state === 'single_instance_locked') {
            return '<span class="pill pill-terra">直连需重启</span>';
        }
        if (status?.ready) return '<span class="pill pill-sage">直连可用</span>';
    }
    if (agent.id === 'dsh') {
        const status = state.dshBridgeStatus;
        if (status?.hasDuplicateConflict) return '<span class="pill pill-terra">插件冲突</span>';
        if (status?.overwritten) return '<span class="pill pill-terra">直连已停用</span>';
    }
    if (agent.id === 'codex' && state.codexDaemonStatus?.daemonRunning) {
        const status = state.codexDaemonStatus;
        if (!status.versionMatched) {
            return status.cliVersion && status.daemonVersion
                ? '<span class="pill pill-terra">直连版本不兼容</span>'
                : '<span class="pill pill-terra">直连版本未确认</span>';
        }
        return '<span class="pill pill-sage">直连可用</span>';
    }
    const connected = state.sessions.some(
        session => String(session.flavor || '').toLowerCase() === agent.id && session.bridgeChannel === 'desktop-bridge'
    );
    return connected ? '<span class="pill pill-sage">桌面同步中</span>' : '';
}

function buildAgentDetailsHtml(agent, differentProgram) {
    const connection = agent.id === 'agy' ? buildAgyBridgeControlsHtml()
        : agent.id === 'dsh' ? buildDshBridgeControlsHtml() : buildCodexDaemonHintHtml();
    return `
        <details class="technical-panel" data-technical data-agent-details="${escapeHtml(agent.id)}">
            <summary id="agent-summary-${agent.id}" aria-label="${escapeHtml(agent.label)} 程序与连接详情">程序与连接详情</summary>
            <dl class="technical-info">
                <dt>版本</dt><dd>${versionLabel(agent.version)}</dd>
                <dt>${differentProgram ? '检测到的程序' : '程序路径'}</dt><dd>${agent.found && agent.executable ? escapeHtml(agent.executable) : '未找到程序'}</dd>
            </dl>
            <button type="button" class="btn btn-secondary btn-xs" aria-haspopup="dialog" aria-controls="agent-modal" id="agent-settings-${agent.id}" aria-label="${escapeHtml(agent.label)} 启动设置" data-agent-config="${escapeHtml(agent.id)}">启动设置</button>
            ${connection}
        </details>
    `;
}

function renderCustomAcpCards(loading) {
    const grid = $('agent-custom-acp-grid');
    if (!grid) return;
    const list = state.customAcpAgents ?? [];
    if (!list.length) {
        const label = loading ? '正在读取工具列表…' : state.customAcpLoaded ? '尚未添加自定义工具。' : '暂未读取到工具列表，请重新检测。';
        setHtmlIfChanged(grid, `<div class="empty-block" style="grid-column:1 / -1;">${label}</div>`);
        return;
    }
    setHtmlIfChanged(grid, list.map(agent => {
        const count = state.sessions.filter(session => String(session.flavor).toLowerCase() === agent.id).length;
        const usage = agent.usageReporting === 'native' ? '已支持' : agent.usageReporting === 'live-stream' ? '实时上报' : '未上报';
        return `
            <article class="agent-card" aria-label="${escapeHtml(agent.displayName)}">
                <div class="agent-card-top">
                    <div class="agent-badge-row">
                        <span class="agent-monogram">ACP</span>
                        <div>
                            <div class="agent-name">${escapeHtml(agent.displayName)}</div>
                            <div class="agent-sub">${count} 个窗口 · 用量${usage}</div>
                        </div>
                    </div>
                    <button type="button" class="btn btn-ghost-danger btn-xs" id="remove-acp-${escapeHtml(agent.id)}" aria-label="移除 ${escapeHtml(agent.displayName)}" data-delete-custom-acp="${escapeHtml(agent.id)}">移除</button>
                </div>
                <details class="technical-panel" data-technical>
                    <summary id="acp-summary-${escapeHtml(agent.id)}" aria-label="${escapeHtml(agent.displayName)} 工具详情">工具详情</summary>
                    <dl class="technical-info">
                        <dt>标识</dt><dd>${escapeHtml(agent.id)}</dd>
                        <dt>连接方式</dt><dd>ACP 标准输入输出</dd>
                    </dl>
                    <div>启动命令和参数保存在本机，此处隐藏。</div>
                </details>
            </article>
        `;
    }).join(''));
}

const HEALTH_CHECKS = {
    hub: ['本机服务', '请在「连接与设备」中启动服务。'],
    runner: ['任务执行', '执行器还未就绪，请稍后重新检测。'],
    remote: ['手机连接', '连接较慢或不可用，请在「连接与设备」中检查网络。'],
    workspace: ['目录访问', '请检查是否已开放目录，以及当前账户是否有读写权限。'],
    agents: ['常用工具', '请查看下方工具状态，在启动设置中指定缺失的程序。']
};

function diagnosticRow(item) {
    const [label, hint] = Object.hasOwn(HEALTH_CHECKS, item.id) ? HEALTH_CHECKS[item.id] : ['环境检查', '请重新检测。'];
    const level = item.level === 'warn' ? 'warn' : item.ok && item.level === 'ok' ? 'ok' : 'error';
    const issue = item.id === 'agents' && state.diagnostics?.agyBridge?.portLost
        ? 'Antigravity 直连已断开，请查看程序与连接详情。' : hint;
    return `
        <div class="diag-row">
            <span class="status-dot ${level}" style="margin-top:5px"></span>
            <div>
                <div class="diag-label">${label}</div>
                <div class="diag-msg">${level === 'ok' ? '正常' : issue}</div>
            </div>
        </div>
    `;
}

export function renderAgentsPage(loadMissing = true) {
    const diagItems = state.diagnostics?.items ?? [];
    const summary = healthSummary(diagItems);

    $('health-overall-dot').className = `status-dot ${summary.level}`;
    setTextIfChanged($('health-overall-text'), diagItems.length
        ? (summary.allOk ? `环境自检 · ${summary.okCount}/${summary.total} 项正常` : `环境自检 · ${summary.okCount}/${summary.total} 项正常，存在需关注项`)
        : '环境自检 · 检测中…');
    syncHealthStripState();
    setHtmlIfChanged($('health-strip-body'), diagItems.map(diagnosticRow).join(''));

    const primaryOrder = ['agy', 'codex', 'dsh'];
    const primaryAgents = state.agents
        .filter(a => a.primary && primaryOrder.includes(a.id))
        .sort((a, b) => primaryOrder.indexOf(a.id) - primaryOrder.indexOf(b.id));

    const loadCustom = loadMissing && !state.customAcpLoaded;
    const loadDefaults = loadMissing && state.snapshot?.phase === 'running' && (!currentDefaults() || !state.capabilitiesCatalogLoaded);
    if (loadDefaults || loadCustom) {
        // A failed lookup must not cause another lookup on the render it triggers.
        void Promise.all([
            loadDefaults && ensureAgentDefaultsAndCatalog(),
            loadCustom && ensureCustomAcpAgents()
        ]).then(() => {
            if (state.page === 'agents') renderAgentsPage(false);
        });
    }

    const grid = $('agent-primary-grid');
    const active = document.activeElement;
    const restoreId = active?.closest?.('#agent-primary-grid, #agent-custom-acp-grid') && active.id;
    const expanded = new Set(Array.from(grid.querySelectorAll('details[data-agent-details][open]'), item => item.dataset.agentDetails));
    setHtmlIfChanged(grid, primaryAgents.map(agent => {
        const wsCount = state.workspaces.filter(w => w.visible && (w.sources ?? []).includes(agent.id)).length;
        const sessCount = state.sessions.filter(s => String(s.flavor).toLowerCase() === agent.id).length;
        const saved = state.snapshot?.agentStartup?.[agent.id]?.executable;
        const differentProgram = agent.found && saved && normalizeKey(saved) !== normalizeKey(agent.executable);
        const pathHint = differentProgram ? '检测到的程序与启动设置不同，请核对后再使用。'
            : agent.found ? '' : saved ? '请核对已保存的程序位置和当前账户的读取权限。'
                : '请安装工具后重新检测。已安装时，可手动选择可信程序。';
        return `
            <article class="agent-card" aria-labelledby="agent-name-${agent.id}">
                <div class="agent-card-top">
                    <div class="agent-badge-row">
                        <span class="agent-monogram ${escapeHtml(agent.id)}" aria-hidden="true">${escapeHtml(agentLabel(agent.id).slice(0, 1))}</span>
                        <div>
                            <div class="agent-name" id="agent-name-${agent.id}">${escapeHtml(agent.label)}</div>
                            <div class="agent-sub">${wsCount} 个目录 · ${sessCount} 个窗口</div>
                        </div>
                    </div>
                    <div class="agent-menu-wrap">
                        <button type="button" class="icon-btn" id="agent-menu-btn-${agent.id}" aria-controls="agent-menu-${agent.id}" aria-expanded="false" aria-describedby="agent-status-${agent.id}" data-agent-menu-btn="${escapeHtml(agent.id)}" aria-label="${escapeHtml(agent.label)} 更多操作">
                            <svg class="ico" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
                        </button>
                        <div class="popover-menu hidden" id="agent-menu-${agent.id}" role="group" aria-label="${escapeHtml(agent.label)} 操作" data-agent-menu="${escapeHtml(agent.id)}">
                            <button type="button" class="popover-item" id="agent-menu-settings-${agent.id}" aria-haspopup="dialog" aria-controls="agent-modal" aria-label="${escapeHtml(agent.label)} 启动设置" data-agent-config="${escapeHtml(agent.id)}">启动设置</button>
                            <button type="button" class="popover-item" id="agent-reset-${agent.id}" aria-label="恢复 ${escapeHtml(agent.label)} 自动查找" data-agent-reset="${escapeHtml(agent.id)}">恢复自动查找</button>
                            <button type="button" class="popover-item" id="agent-docs-${agent.id}" aria-label="查看 ${escapeHtml(agent.label)} 官方文档" data-agent-docs="${escapeHtml(agent.id)}">查看官方文档 ↗</button>
                        </div>
                    </div>
                </div>
                <div class="btn-row" id="agent-status-${agent.id}" role="status" aria-label="${escapeHtml(agent.label)} 可用状态" aria-atomic="true">
                    <span class="pill ${pathHint ? 'pill-terra' : 'pill-sage'}">${differentProgram ? '程序需核对' : agent.found ? '已找到程序' : '未找到程序'}</span>
                    <span class="pill ${agent.credentialsReady ? 'pill-muted' : 'pill-terra'}">${agent.credentialsReady ? '已检测到登录信息' : '未检测到登录信息'}</span>
                    ${buildBridgeStatusPill(agent)}
                </div>
                ${pathHint ? `<div class="agent-sub" id="agent-path-hint-${agent.id}">${pathHint}</div>
                    <div class="btn-row">
                        <button type="button" class="btn btn-secondary btn-xs" id="agent-fix-${agent.id}" aria-haspopup="dialog" aria-controls="agent-modal" aria-describedby="agent-path-hint-${agent.id}" aria-label="${escapeHtml(agent.label)} 启动设置" data-agent-config="${agent.id}">启动设置</button>
                    </div>`
                    : !agent.credentialsReady ? '<div class="agent-sub">请打开对应工具，检查是否已登录。</div>' : ''}
                ${buildInlineDefaultsHtml(agent.id, agent.label)}
                ${buildAgentDetailsHtml(agent, differentProgram)}
            </article>
        `;
    }).join('') || `<div class="empty-block" role="status">${state.lastFetched.agents
        ? '暂未读取到常用工具，请重新检测。' : '正在检测本机工具…'}</div>`);
    for (const item of grid.querySelectorAll('details[data-agent-details]')) {
        if (expanded.has(item.dataset.agentDetails)) item.open = true;
    }
    renderCustomAcpCards(loadCustom);
    syncAgentMenuState();
    if (restoreId && !active.isConnected && state.page === 'agents') {
        ($(restoreId) ?? $('agents-redetect-btn')).focus({ preventScroll: true });
    }
}

let editingStartup = null;
let activeAgentDialog = null;
let agentWritePending = false;

function showAgentDialog(id, initialId, fallbackId) {
    const backdrop = $(id);
    const shell = document.querySelector('.shell');
    const active = document.activeElement;
    const restoreId = active?.closest('#page-agents') && !active.closest('[data-agent-menu]') ? active.id : null;
    // The page-wide status banner is inside the inert shell while a dialog is open.
    const feedback = document.createElement('div');
    feedback.id = id + '-feedback';
    feedback.className = 'tiny-note';
    feedback.hidden = true;
    feedback.setAttribute('role', 'alert');
    backdrop.querySelector('.modal-body').append(feedback);
    activeAgentDialog = { backdrop, shell, wasInert: shell.inert, restoreId, fallbackId, feedback };
    shell.inert = true;
    backdrop.classList.remove('hidden');
    $(initialId).focus();
}

function agentFeedback(message, field) {
    if (!activeAgentDialog) return showToast(message, true);
    const { feedback, invalid } = activeAgentDialog;
    invalid?.removeAttribute('aria-invalid');
    invalid?.removeAttribute('aria-errormessage');
    activeAgentDialog.invalid = field;
    feedback.hidden = !message;
    feedback.textContent = message;
    if (field) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-errormessage', feedback.id);
        field.focus();
    }
}

function hideAgentDialog(id) {
    const backdrop = $(id);
    backdrop.classList.add('hidden');
    if (activeAgentDialog?.backdrop !== backdrop) return;
    const { shell, wasInert, restoreId, fallbackId } = activeAgentDialog;
    agentFeedback('');
    activeAgentDialog.feedback.remove();
    activeAgentDialog = null;
    shell.inert = wasInert;
    if (state.page === 'agents') {
        const previous = restoreId && $(restoreId);
        const next = previous && !previous.closest('.hidden, [hidden], details:not([open])') ? previous : $(fallbackId);
        (next ?? $('agents-redetect-btn')).focus({ preventScroll: true });
    }
}

function bindAgentDialog(id, close) {
    const backdrop = $(id);
    backdrop.addEventListener('input', event => {
        if (activeAgentDialog?.backdrop === backdrop && (!activeAgentDialog.invalid || event.target === activeAgentDialog.invalid)) {
            agentFeedback('');
        }
    });
    backdrop.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            if (!event.repeat && !agentWritePending) close();
            return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
            if (agentWritePending || (event.key === 'Enter' && !event.target.matches('button')) ||
                (event.repeat && event.target.matches('button'))) event.preventDefault();
            return;
        }
        if (event.key !== 'Tab') return;
        const controls = Array.from(backdrop.querySelectorAll('button:enabled, input:enabled'))
            .filter(control => !control.closest('.hidden, [hidden], [inert]'));
        const first = controls[0];
        const last = controls.at(-1);
        if (first && event.target === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
    });
}

async function submitAgentEdit(write) {
    const backdrop = activeAgentDialog?.backdrop;
    const setBusy = pending => {
        agentWritePending = pending;
        if (!backdrop) return;
        backdrop.setAttribute('aria-busy', String(pending));
        for (const button of backdrop.querySelectorAll('button')) button.setAttribute('aria-disabled', String(pending));
        for (const input of backdrop.querySelectorAll('input')) input.readOnly = pending;
    };
    setBusy(true);
    try { return await write(); }
    finally { setBusy(false); }
}

async function chooseAgentProgram(inputId, choose) {
    const dialog = activeAgentDialog;
    if (!dialog || agentWritePending) return;
    try {
        const path = await choose();
        if (path && dialog === activeAgentDialog && !agentWritePending) {
            $(inputId).value = path;
            if (dialog.invalid === $(inputId)) agentFeedback('');
        }
    } catch {
        if (dialog === activeAgentDialog) agentFeedback('无法打开文件选择器，请手动输入程序路径。');
    }
}

export function openAgentModal(agentId) {
    const agent = state.agents.find(a => a.id === agentId);
    if (!agent || activeAgentDialog || agentWritePending) return;
    state.editingAgentId = agentId;
    state.openAgentMenu = null;
    const expected = state.snapshot?.agentStartup?.[agentId] ?? null;
    editingStartup = { id: agentId, expected };
    const saved = expected ?? {};
    $('agent-modal-title').textContent = `${agent.label} 启动设置`;
    $('agent-exec-input').value = saved.executable || '';
    $('agent-extra-args-note').classList.toggle('hidden', !saved.hasExtraArgs);
    $('agent-custom-args-note').classList.toggle('hidden', !saved.customArgsOnly);
    const showDsh = agentId === 'dsh' && !saved.customArgsOnly;
    $('agent-dsh-flags-group').classList.toggle('hidden', !showDsh);
    $('dsh-profile-input').value = showDsh ? saved.profile || 'acp' : '';
    $('dsh-patch-input').value = showDsh ? saved.patch || '' : '';
    if (saved.hasExtraArgs) $('agent-exec-input').setAttribute('aria-describedby', 'agent-extra-args-note');
    else $('agent-exec-input').removeAttribute('aria-describedby');
    showAgentDialog('agent-modal', 'agent-exec-input', `agent-menu-btn-${agentId}`);
    syncAgentMenuState();
}

export function closeAgentModal() {
    if (agentWritePending) return;
    state.editingAgentId = null;
    editingStartup = null;
    hideAgentDialog('agent-modal');
    $('agent-exec-input').value = '';
    $('dsh-profile-input').value = '';
    $('dsh-patch-input').value = '';
}

function openCustomAcpModal() {
    if (activeAgentDialog || agentWritePending) return;
    $('custom-acp-id-input').value = '';
    $('custom-acp-name-input').value = '';
    $('custom-acp-cmd-input').value = '';
    $('custom-acp-args-input').value = '';
    showAgentDialog('custom-acp-modal', 'custom-acp-id-input', 'add-custom-acp-btn');
}

function closeCustomAcpModal() {
    if (agentWritePending) return;
    hideAgentDialog('custom-acp-modal');
    $('custom-acp-cmd-input').value = '';
    $('custom-acp-args-input').value = '';
}

export function agentErrorMessage(error, fallback) {
    // IPC errors can include full launch commands, credentials, paths or stack traces.
    const reason = String(error?.message ?? '');
    if (/认证失败|登录失效|未登录|\b(?:401|unauthorized|authentication failed)\b/i.test(reason)) {
        return '认证失败，请重新登录后再试。';
    } else if (/版本不兼容|版本不匹配|version mismatch|incompatible version/i.test(reason)) {
        return '版本不兼容，请更新工具后再试。';
    } else if (/权限不足|\b(?:EACCES|EPERM|403|forbidden)\b/i.test(reason)) {
        return '没有操作权限，请检查本机和服务的访问设置。';
    }
    if (reason.includes('工具设置已变化')) return '工具设置已变化，请重新检测后再试。';
    return fallback;
}

function showAgentError(error, fallback) {
    agentFeedback(agentErrorMessage(error, fallback));
}

async function saveCustomAcpModal(save) {
    if (agentWritePending || activeAgentDialog?.backdrop !== $('custom-acp-modal')) return;
    const id = $('custom-acp-id-input').value.trim().toLowerCase();
    const displayName = $('custom-acp-name-input').value.trim();
    const command = $('custom-acp-cmd-input').value.trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
        agentFeedback('标识需以字母或数字开头，最多 64 位，只能包含小写字母、数字、短横线或下划线。', $('custom-acp-id-input'));
        return;
    }
    if (['agy', 'codex', 'dsh'].includes(id)) {
        agentFeedback('此标识已由内置工具使用，请更换标识。', $('custom-acp-id-input'));
        return;
    }
    if (!displayName || !command) {
        if (!displayName) agentFeedback('请填写显示名称。', $('custom-acp-name-input'));
        else agentFeedback('请填写程序名或路径。', $('custom-acp-cmd-input'));
        return;
    }
    const argsRaw = $('custom-acp-args-input').value.trim();
    const args = argsRaw ? argsRaw.split(/\s+/).filter(Boolean) : [];
    const exists = state.customAcpAgents.some(agent => agent.id === id);
    const prompt = exists
        ? '此标识已有工具。保存将替换原命令与全部参数，留空参数将清除旧参数。确认使用新配置？'
        : '使用此工具时会在本机运行程序。同标识的配置将被覆盖。确认信任并保存？';
    if (!window.confirm(prompt)) return;
    try {
        const res = await submitAgentEdit(() => save({ id, displayName, command, args }));
        setCustomAcpAgents(res?.agents);
        closeCustomAcpModal();
        renderAgentsPage();
        showToast('已保存自定义工具。');
    } catch (error) {
        showAgentError(error, '无法保存自定义工具，请检查设置。');
    }
}

export async function saveAgentModal(refreshAll, apply = api?.apply) {
    const agentId = state.editingAgentId;
    if (agentWritePending || !agentId || editingStartup?.id !== agentId || !state.snapshot?.config) return;
    const { expected } = editingStartup;
    const saved = expected ?? {};
    const executable = $('agent-exec-input').value.trim();
    const edit = { id: agentId, action: 'save', executable, expected };
    if (agentId === 'dsh' && !saved.customArgsOnly) {
        edit.profile = $('dsh-profile-input').value.trim();
        edit.patch = $('dsh-patch-input').value.trim();
    }
    const changedProgram = executable !== (saved.executable ?? '');
    const clearsProfile = saved.profile && saved.profile !== 'acp' && (!edit.profile || edit.profile === 'acp');
    const clearsPatch = saved.patch && !edit.patch;
    const carriesOptions = saved.hasExtraArgs || edit.patch || (edit.profile && edit.profile !== 'acp');
    if (changedProgram && carriesOptions) {
        if (!window.confirm('更换程序后，启动参数可能会将登录信息传给新程序。确认信任新程序并沿用参数？')) return;
        if (saved.hasExtraArgs) edit.confirmedExtraArgs = true;
    } else if ((clearsProfile || clearsPatch) && !window.confirm('将清除已指定的配置名称或补丁文件路径。确认保存？')) {
        return;
    }
    try {
        await submitAgentEdit(() => apply({ agentStartupEdit: edit }));
        closeAgentModal();
        showToast('已保存启动设置。');
        await refreshAll();
    } catch (error) {
        if (/程序不存在|请检查程序路径/.test(error?.message ?? '')) {
            agentFeedback('未找到所选程序。请点「浏览…」选择可信的程序文件，并确认当前账户可以读取。', $('agent-exec-input'));
        } else {
            showAgentError(error, '无法保存启动设置，请检查程序路径和参数。');
        }
    }
}

export async function resetAgentAuto(agentId, refreshAll, apply = api?.apply) {
    if (agentWritePending || !state.snapshot?.config) return;
    const expected = editingStartup?.id === agentId ? editingStartup.expected : state.snapshot.agentStartup?.[agentId] ?? null;
    const edit = { id: agentId, action: 'reset', expected };
    if (expected && !window.confirm('恢复自动查找会清除此工具的程序路径及全部启动参数，包括未显示的参数。确认清除？')) return;
    if (expected?.hasExtraArgs) edit.confirmedExtraArgs = true;
    try {
        await submitAgentEdit(() => apply({ agentStartupEdit: edit }));
        const fromMenu = state.openAgentMenu === agentId;
        state.openAgentMenu = null;
        syncAgentMenuState();
        closeAgentModal();
        if (fromMenu && state.page === 'agents') $(`agent-menu-btn-${agentId}`)?.focus();
        showToast('已恢复自动查找。');
        await refreshAll();
    } catch (error) {
        showAgentError(error, '无法恢复自动查找，请稍后重试。');
    }
}

async function saveDefaultSelection(select, commands) {
    const { defaultAgent: id, defaultField: field } = select.dataset;
    if (select.isConnected === false || !['agy', 'codex', 'dsh'].includes(id) || !['model', 'permissionMode'].includes(field)) return;
    const previous = state.agentDefaults?.[id];
    const { models, modes } = defaultChoices(id);
    const current = modes.find(item => item.mode === previous?.permissionMode);
    const choice = modes.find(item => item.mode === select.value);
    const revert = () => {
        if (field === 'permissionMode') select.value = current?.mode ?? '';
        else {
            const index = models.findIndex(item => item.id === previous?.model);
            select.value = !previous?.model ? '' : index < 0 ? 'unavailable' : String(index + 1);
        }
    };
    if (defaultsRequest?.source === sessionSourceKey() || defaultsSaving || !currentDefaults() || !previous) {
        revert();
        showToast('请等待新窗口设置更新后再修改。', true);
        return;
    }
    const value = field === 'permissionMode' ? choice?.mode : select.value ? models[Number(select.value) - 1]?.id : null;
    if (value === undefined || (field === 'model' && !models.length)) {
        revert();
        showToast('当前工具未提供此选项，请重新检测。', true);
        return;
    }
    if (value === previous[field]) return;
    if (field === 'permissionMode' && needsApprovalWarning(choice) &&
        !window.confirm(`将 ${agentLabel(id)} 的新窗口设为「${MODE_LABELS[value]}」后，助手可能无需逐次确认就能执行操作。确认更改默认权限？`)) {
        revert();
        return;
    }
    const source = sessionSourceKey();
    defaultsSaving = true;
    select.setAttribute('aria-busy', 'true');
    try {
        // Only change this field. A phone may have updated the other defaults since the page loaded.
        const result = await commands['save-agent-defaults']({ defaults: { [id]: { [field]: value } } });
        if (source !== sessionSourceKey()) return;
        const saved = result?.defaults?.[id];
        if (!result?.ok || saved?.[field] !== value) {
            state.agentDefaultsLoaded = false;
            showToast('无法确认新窗口设置是否已保存，请重新检测。', true);
        } else {
            state.agentDefaults = result.defaults;
            showToast(`已保存 ${agentLabel(id)} 的新窗口默认设置。`);
        }
    } catch (error) {
        if (source !== sessionSourceKey()) return;
        revert();
        // Electron can forward only the message of a rejected IPC call.
        if (error?.status === 403 || String(error?.message ?? '').includes('Only default namespace can update agent defaults')) {
            agentFeedback('当前账户没有修改新窗口默认设置的权限，本次更改未保存。');
        } else {
            showAgentError(error, '无法保存新窗口默认设置，请检查服务连接。');
        }
    } finally {
        defaultsSaving = false;
        select.removeAttribute('aria-busy');
        if (state.page === 'agents') renderAgentsPage(false);
    }
}

export function bindAgentsEvents({ refreshAll, refreshAgentsAndDiagnostics, commands = api }) {
    bindAgentDialog('agent-modal', closeAgentModal);
    bindAgentDialog('custom-acp-modal', closeCustomAcpModal);
    $('page-agents').addEventListener('keydown', handleAgentKeys);
    $('agent-primary-grid').addEventListener('focusout', event => {
        if (!state.openAgentMenu || !event.relatedTarget) return;
        const wrap = event.target.closest('.agent-menu-wrap');
        if (wrap && !wrap.contains(event.relatedTarget)) {
            state.openAgentMenu = null;
            syncAgentMenuState();
        }
    });
    $('agent-modal-cancel').setAttribute('aria-keyshortcuts', 'Escape');
    $('custom-acp-modal-cancel').setAttribute('aria-keyshortcuts', 'Escape');
    $('add-custom-acp-btn').setAttribute('aria-haspopup', 'dialog');
    $('add-custom-acp-btn').setAttribute('aria-controls', 'custom-acp-modal');
    for (const field of ['custom-acp-id-input', 'custom-acp-name-input', 'custom-acp-cmd-input']) {
        $(field).setAttribute('aria-required', 'true');
    }
    const warning = $('custom-acp-modal').querySelector('.modal-foot .tiny-note');
    warning.id = 'custom-acp-warning';
    $('custom-acp-modal').querySelector('[role="dialog"]').setAttribute('aria-describedby', warning.id);
    const redetect = $('agents-redetect-btn');
    redetect.addEventListener('click', async () => {
        if (redetect.getAttribute('aria-busy') === 'true') return;
        const source = sessionSourceKey();
        const previous = state.agents;
        redetect.setAttribute('aria-busy', 'true');
        try {
            await refreshAgentsAndDiagnostics({ force: true });
            if (source !== sessionSourceKey()) return;
            await Promise.all([ensureAgentDefaultsAndCatalog(true, commands), ensureCustomAcpAgents(true)]);
            if (source !== sessionSourceKey() || state.page !== 'agents') return;
            renderAgentsPage(false);
            if (state.agents !== previous && state.agents.some(agent => agent.primary)) showToast('已重新检测本机工具');
            else showToast('未取得新的工具检测结果，请稍后重试。', true);
        } catch {
            if (source === sessionSourceKey() && state.page === 'agents') showToast('未取得新的工具检测结果，请稍后重试。', true);
        } finally {
            redetect.removeAttribute('aria-busy');
        }
    });
    $('health-strip-toggle').addEventListener('click', () => {
        const currentExpanded = $('health-strip-toggle').getAttribute('aria-expanded') === 'true';
        state.healthExpanded = !currentExpanded;
        syncHealthStripState();
    });
    $('agent-primary-grid').addEventListener('click', async (event) => {
        const agyBtn = event.target?.closest?.('[data-agy-bridge-action]');
        if (agyBtn) {
            const action = agyBtn.dataset.agyBridgeAction;
            const prefs = getAgyBridgePrefs();
            try {
                if (action === 'probe') {
                    const st = await api['agy-bridge-status'](prefs.port);
                    state.agyBridgeStatus = st;
                    renderAgentsPage();
                    showToast(agyStatusText(st), !st?.ready);
                } else if (action === 'launch') {
                    agyBtn.disabled = true;
                    const res = await api['launch-antigravity-bridge']({
                        port: prefs.port,
                        disableBackgroundThrottle: prefs.disableBackgroundThrottle
                    });
                    const st = await api['agy-bridge-status'](prefs.port).catch(() => null);
                    if (st) state.agyBridgeStatus = st;
                    renderAgentsPage();
                    showToast(agyStatusText(res), !res?.ok);
                }
            } catch (error) {
                showAgentError(error, '直连操作失败，请检查程序和端口设置。');
            } finally {
                agyBtn.disabled = false;
            }
            return;
        }
        const dshBtn = event.target?.closest?.('[data-dsh-bridge-action]');
        if (!dshBtn) return;
        const action = dshBtn.dataset.dshBridgeAction;
        try {
            const res = action === 'install'
                ? await api['dsh-bridge-install']()
                : action === 'uninstall'
                    ? await api['dsh-bridge-uninstall']()
                    : await api['dsh-bridge-restore']();
            if (res?.status) state.dshBridgeStatus = res.status;
            renderAgentsPage();
            const label = action === 'install'
                ? '已启用桌面直连。'
                : action === 'uninstall'
                    ? '已停用桌面直连。'
                    : '已恢复桌面配置备份。';
            showToast(label);
        } catch (error) {
            showAgentError(error, '无法修改桌面插件，请检查配置和可用备份。');
        }
    });
    $('agent-primary-grid').addEventListener('change', async (event) => {
        const portInput = event.target?.closest?.('input[data-agy-bridge-port]');
        if (portInput) {
            const parsed = Number(portInput.value.trim());
            if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535 || parsed === 9222) {
                showToast('端口需在 1024–65535 之间且不可使用 9222（默认 9333）', true);
                portInput.value = String(getAgyBridgePrefs().port);
                return;
            }
            saveAgyBridgePrefs({ port: parsed });
            const st = await api['agy-bridge-status']?.(parsed).catch(() => null);
            if (st) state.agyBridgeStatus = st;
            renderAgentsPage();
            showToast('已更新直连端口。');
            return;
        }
        const bgCheck = event.target?.closest?.('input[data-agy-bridge-bg-throttle]');
        if (bgCheck) {
            saveAgyBridgePrefs({ disableBackgroundThrottle: Boolean(bgCheck.checked) });
            showToast(bgCheck.checked ? '已减少后台限速。' : '已恢复默认后台限速。');
            return;
        }
        const select = event.target?.closest?.('select[data-default-agent]');
        if (select) await saveDefaultSelection(select, commands);
    });
    $('agent-modal-close').addEventListener('click', closeAgentModal);
    $('agent-modal-cancel').addEventListener('click', closeAgentModal);
    $('agent-modal-save').addEventListener('click', () => saveAgentModal(refreshAll, commands?.apply));
    $('agent-reset-auto-btn').addEventListener('click', () => {
        if (state.editingAgentId) return resetAgentAuto(state.editingAgentId, refreshAll, commands?.apply);
    });
    $('agent-pick-exec-btn').addEventListener('click', () => chooseAgentProgram('agent-exec-input', commands['choose-program']));
    $('add-custom-acp-btn')?.addEventListener('click', openCustomAcpModal);
    $('custom-acp-modal-close')?.addEventListener('click', closeCustomAcpModal);
    $('custom-acp-modal-cancel')?.addEventListener('click', closeCustomAcpModal);
    $('custom-acp-modal-save')?.addEventListener('click', () => saveCustomAcpModal(commands['save-custom-acp-agent']));
    $('custom-acp-pick-cmd-btn')?.addEventListener('click', () => chooseAgentProgram('custom-acp-cmd-input', commands['choose-program']));
    $('agent-custom-acp-grid')?.addEventListener('click', async (event) => {
        const btn = event.target?.closest?.('[data-delete-custom-acp]');
        if (!btn) return;
        const id = btn.dataset.deleteCustomAcp;
        if (!id || agentWritePending || !window.confirm('将移除此工具及其启动命令和参数，已安装的程序会保留。确认移除？')) return;
        try {
            const res = await submitAgentEdit(() => commands['delete-custom-acp-agent'](id));
            setCustomAcpAgents(res?.agents);
            renderAgentsPage();
            showToast('已移除自定义工具。');
        } catch (error) {
            showAgentError(error, '无法移除自定义工具，请稍后重试。');
        }
    });
}

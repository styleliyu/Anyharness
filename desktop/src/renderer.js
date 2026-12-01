/* global workbench */
const api = window.workbench;
let state, agents = [], page = 'overview', editing = null, busy = false, qrUrl = '';
let projectData = { items: [], offline: true }, pendingProjects = [], importResult = null;
let readiness = {}, importAttempt = null;
let modelServices = { items: [], providers: [] }, activeAuthId = null, authState = null;
let accessDevices = [], qrExpiresAt = 0, modelImport = null, roleImport = null;
const labels = { overview: '工作台', projects: '项目', agents: 'Agent 环境', models: '模型与服务', pairing: '手机连接', settings: '服务与设置' };
const phases = { stopped: '未启动', starting: '正在连接', running: '本机服务运行中', stopping: '正在停止', error: '需要处理' };
const linkText = { waiting: 'HTTPS 入口正在建立', unavailable: 'HTTPS 入口建立超时', ready: 'HTTPS 中继已就绪', manual_unchecked: '自填 HTTPS 地址待手机验证', not_configured: '尚未配置 HTTPS 入口', not_started: '连接服务尚未运行' };
const content = document.querySelector('#content');
function el(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
function button(text, action, className) { const node = el('button', text, className); node.disabled = busy; node.addEventListener('click', () => run(action)); return node; }
function card(title, description) { const node = el('section', undefined, 'card'); node.append(el('h2', title)); if (description) node.append(el('p', description, 'muted')); return node; }
function row(...nodes) { const node = el('div', undefined, 'row'); node.append(...nodes); return node; }
function path(text) { return el('p', text, 'path'); }
function notice(text) { document.querySelector('#notice').textContent = text; }
async function run(action) {
    if (busy) return;
    busy = true;
    notice('');
    try { await action(); }
    catch (error) { notice(error.message); }
    try { await refresh(); }
    catch (error) { if (!document.querySelector('#notice').textContent) notice(error.message); }
    finally { busy = false; render(); }
}
async function refresh() {
    state = await api.state();
    if (page === 'pairing') {
        if (state.phase !== 'running') qrUrl = '';
        else if (!qrUrl || Date.now() >= qrExpiresAt) { qrUrl = await api.pairing() || ''; qrExpiresAt = Date.now() + 105000; }
        accessDevices = (await api['access-devices']()).items;
    }
    if (page === 'overview') readiness = await api.readiness();
    if (page === 'projects') projectData = await api.projects();
    if (state.phase === 'running' && page === 'models') modelServices = await api['model-services']();
    if (page === 'models' && activeAuthId) authState = await api['model-action']('auth-status', { authSessionId: activeAuthId });
}
async function save(config) { await api.save(config); agents = await api.agents(); }
async function previewProjects(paths, selected = true) {
    pendingProjects = (await api['preview-projects']([...new Set(paths)])).map(item => ({ ...item, selected: selected && !item.error }));
    importResult = null;
}
async function importSelectedProjects() {
    if (!importAttempt) {
        const items = pendingProjects.filter(item => item.selected);
        if (!items.length) throw new Error('请选择要导入的项目');
        if (items.length > 100) throw new Error('一次最多导入 100 个项目，请分批确认');
        importAttempt = { paths: items.map(item => item.path),
            added: [...new Set(items.filter(item => !item.shared).map(item => item.path))], operationId: crypto.randomUUID() };
    }
    const { paths, added, operationId } = importAttempt;
    const roots = [...new Set([...state.config.workspaceRoots, ...added])];
    if (roots.length !== state.config.workspaceRoots.length) {
        await api.apply({ ...state.config, workspaceRoots: roots });
    }
    if ((await api.state()).phase !== 'running') await api.start();
    const result = await api['import-projects'](paths, operationId);
    if (!Array.isArray(result.items)) throw new Error('原导入仍待确认，请稍后继续核对');
    importResult = { ...result, paths, added };
    pendingProjects = [];
    importAttempt = null;
}
function render() {
    if (!state) return;
    document.querySelector('#title').textContent = labels[page];
    const status = document.querySelector('#status'); status.textContent = phases[state.phase]; status.className = 'badge' + (state.phase === 'running' ? ' good' : '');
    document.querySelectorAll('nav button').forEach(node => node.classList.toggle('selected', node.dataset.page === page));
    content.replaceChildren();
    if (state.error && !document.querySelector('#notice').textContent) notice(state.error);
    if (page === 'overview') {
        const hero = card('电脑环境与设备管理', '设置开放目录、运行环境和模型服务，配对后在手机选择项目并直接对话。');
        hero.prepend(el('div', '◈', 'icon'));
        hero.append(row(button(state.phase === 'running' ? '管理项目与目录' : '启动连接服务', () => state.phase === 'running' ? (page = 'projects') : api.start(), 'primary'), button('连接手机', async () => { page = 'pairing'; await refresh(); })));
        if (!state.installed) hero.append(el('p', '未找到内置后端。开发环境请先构建桌面包。', 'muted'));
        content.append(hero);
        const grid = el('div', undefined, 'grid');
        const runtime = card('本机执行', `Hub ${readiness.hub ? '已启动' : '未就绪'} · Runner ${readiness.runner ? '已连接' : '未就绪'}`);
        runtime.append(button('服务与诊断', () => { page = 'settings'; }));
        const phone = card('手机连接', `${linkText[state.linkState]} · ${readiness.paired == null ? '配对状态未读取' : `${readiness.paired} 台已配对设备`}`);
        phone.append(button('配对与设备', () => { page = 'pairing'; }));
        const projects = card('项目和目录', readiness.projects == null ? '项目清单未读取'
            : `已导入 ${readiness.projects} 个 · ${readiness.unshared} 个目录需要检查 · 开放 ${state.config.workspaceRoots.length} 处`);
        projects.append(button('导入或管理项目', () => { page = 'projects'; }));
        const model = readiness.model;
        const models = card('电脑默认模型', model
            ? `${model.name}${model.connection ? ' · ' + model.connection : ''} · ${model.ready ? '凭据与目录已就绪，实际调用待验证' : '服务需要检查'}`
            : '未读取到默认模型。配置后，未设置项目默认的新任务会使用它。');
        models.append(button('配置模型与服务', () => { page = 'models'; }));
        grid.append(runtime, phone, projects, models); content.append(grid);
        const next = card('日常使用');
        next.append(el('p', '关闭窗口会收进托盘，服务继续运行。打开任务后，手机和电脑都可以发送消息、处理审批或接续历史。', 'muted'));
        content.append(next);
    } else if (page === 'projects') {
        const box = card('已导入项目', '电脑和手机使用同一份项目清单。移除只隐藏入口，不删除文件、历史或停止工作。');
        if (state.phase !== 'running' && !importAttempt) box.append(el('p', '启动连接服务后可查看与管理项目；零项目也可启动和配对。', 'empty'), button('启动连接服务', () => api.start()));
        else {
            if (!importAttempt) {
                box.append(row(button('多选目录导入', async () => previewProjects(await api['choose-projects']())),
                    button('从父目录识别', async () => previewProjects((await api['scan-projects']()).map(value => value.path), false))));
                const paste = el('details'); paste.append(el('summary', '粘贴多行项目路径'));
                const paths = el('textarea'); paths.setAttribute('aria-label', '每行一个项目路径');
                paste.append(paths, button('预览路径', () => previewProjects(paths.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean)))); box.append(paste);
            }
            if (pendingProjects.length) {
                const preview = card('确认导入', '勾选范围外的项目会开放标出的目录及其子目录，可用下方的范围管理先开放父目录。新增范围会短暂重连服务。');
                for (const candidate of pendingProjects) {
                    const check = el('input'); check.type = 'checkbox'; check.checked = candidate.selected; check.disabled = Boolean(candidate.error || importAttempt);
                    check.addEventListener('change', () => { candidate.selected = check.checked; });
                    const label = el('label'); label.append(check, document.createTextNode(`${candidate.path} · ${candidate.error ?? (candidate.shared ? '已在开放范围内' : '将开放此目录')}`)); preview.append(label);
                }
                preview.append(button(importAttempt ? '继续核对原导入' : '确认开放并导入', importSelectedProjects, 'primary'));
                if (!importAttempt) preview.append(button('取消预览', () => { pendingProjects = []; }));
                box.append(preview);
            }
            if (importResult?.added.length) box.append(el('p', `已开放 ${importResult.added.join('、')}。可在下方取消开放。`, 'muted'));
            if (importResult) for (const item of importResult.items) box.append(el('p', `${item.project?.path ?? importResult.paths[Number(item.clientEntryId)]}：${item.error ?? ({ created: '已导入', existing: '原项目已存在', restored: '已恢复入口' }[item.status])}`, item.status === 'failed' ? 'error' : 'muted'));
            for (const project of projectData.items) box.append(row(path(`${project.displayName}\n${project.path}`),
                button('重新关联目录', async () => {
                    const selected = await api['choose-directory']();
                    if (!selected) return;
                    const [target] = await api['preview-projects']([selected]);
                    if (!target.shared) throw new Error(target.error || '请先在下方开放此目录');
                    if (window.confirm(`旧目录：${project.path}\n新目录：${target.path}\n运行中的任务继续用原启动目录。确认重新关联？`)) {
                        await api['relink-project'](project, target.path, crypto.randomUUID());
                    }
                }), button('从列表移除', () => api['patch-project'](project, { visibility: 'removed' }))));
            if (!projectData.items.length) box.append(el('p', '还没有导入项目。可在这里导入，或由手机从开放目录导入。', 'empty'));
        }
        content.append(box);
        const roots = card('手机可浏览范围', '新导入只能浏览这些目录。没有开放目录时拒绝浏览和创建任务。修改范围会重连服务，已有任务与历史保留。');
        roots.append(button('添加开放目录', async () => { const selected = await api['choose-directory'](); if (selected) await api.apply({ ...state.config, workspaceRoots: [...state.config.workspaceRoots, selected] }); }));
        for (const root of state.config.workspaceRoots) roots.append(row(path(root), button('取消开放', () => api.apply({ ...state.config, workspaceRoots: state.config.workspaceRoots.filter(value => value !== root) }))));
        content.append(roots);
    } else if (page === 'agents') {
        const intro = card('按需使用不同 Agent', '选择已有官方程序，或从官方页面完成安装/认证。模型和权限在“项目与任务”中按 Agent 实际能力配置。高级 ACP 参数可保持为空。');
        intro.append(button('重新检测', async () => { agents = await api.agents(); })); content.append(intro);
        intro.append(button('使用已准备的独立 Pi CLI', async () => {
            const prepared = await api['prepared-pi']();
            if (!prepared) throw new Error('没有找到配套 Pi 1.4.0 运行包与 Node，请配置独立启动入口');
            await save({ ...state.config, agents: { ...state.config.agents, pi: prepared } });
        }));
        for (const agent of agents) {
            const box = el('section', undefined, 'card agent');
            const info = el('div'); info.append(el('h3', agent.label), el('small', agent.found ? '程序已发现 · 登录状态由 Agent 验证' : '尚未发现程序'), path(agent.executable || '未配置路径'));
            box.append(info, row(button('选择程序', async () => { const selected = await api['choose-program'](); if (selected) await save({ ...state.config, agents: { ...state.config.agents, [agent.id]: { executable: selected, args: state.config.agents[agent.id]?.args || [] } } }); }), button('官方安装 / 登录', () => api.docs(agent.id))));
            if (agent.id === 'pi') {
                box.append(el('p', 'Node 启动：先选择 node.exe，再选择官方 Pi CLI 脚本。Desktop EXE 不能作为 CLI。', 'muted'));
                if (state.config.agents.pi?.entrypoint) box.append(path(state.config.agents.pi.entrypoint));
                box.append(button('选择 Pi CLI 脚本入口', async () => {
                    const entrypoint = await api['choose-pi-entry']();
                    if (entrypoint) await save({ ...state.config, agents: { ...state.config.agents, pi: { ...state.config.agents.pi, executable: agent.executable, entrypoint, args: [] } } });
                }));
            }
            if (agent.id === 'dsh') {
                const details = el('details', undefined, 'editor'); details.open = editing === 'dsh'; details.append(el('summary', 'ACP 启动参数'));
                const input = el('textarea'); input.value = JSON.stringify(state.config.agents.dsh?.args || []); input.setAttribute('aria-label', 'DSH ACP 参数');
                details.append(input, button('保存参数', async () => { editing = null; await save({ ...state.config, agents: { ...state.config.agents, dsh: { executable: agent.executable, args: JSON.parse(input.value) } } }); }));
                details.addEventListener('toggle', () => { editing = details.open ? 'dsh' : null; }); box.append(details);
            }
            content.append(box);
        }
    } else if (page === 'models') {
        const intro = card('模型与服务', '连接保存在电脑私有目录。凭据保存、目录可选与实际调用是不同状态；账号授权不会发送聊天消息。');
        content.append(intro);
        if (state.phase !== 'running') { intro.append(el('p', '请先启动连接服务。')); return; }
        if (modelServices.error) intro.append(el('p', modelServices.error, 'error'));
        if (modelServices.providers.length) {
            const create = card('添加服务连接');
            const name = el('input'); name.placeholder = '连接名称'; name.setAttribute('aria-label', '连接名称');
            const provider = el('select'); provider.setAttribute('aria-label', '模型提供方');
            for (const item of modelServices.providers) { const option = el('option', item.name); option.value = item.providerId; provider.append(option); }
            const endpoint = el('input'); endpoint.placeholder = '自定义兼容服务地址（可选）'; endpoint.setAttribute('aria-label', '服务地址');
            const protocol = el('select'); protocol.setAttribute('aria-label', '兼容协议');
            for (const value of ['openai-completions', 'openai-responses']) { const option = el('option', value); option.value = value; protocol.append(option); }
            const models = el('textarea'); models.placeholder = '自定义模型 ID，每行一个（可选）'; models.setAttribute('aria-label', '自定义模型 ID');
            create.append(name, provider, endpoint, protocol, models, button('添加连接', async () => {
                const result = await api['model-action']('create', { operationId: crypto.randomUUID(), providerId: provider.value, displayName: name.value.trim() || provider.selectedOptions[0].textContent,
                    ...(endpoint.value.trim() ? { endpoint: endpoint.value.trim(), protocol: protocol.value, modelIds: models.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) } : {}) });
                if (result.operation.state !== 'succeeded') throw new Error(result.operation.error || '创建结果待确认');
            }, 'primary')); content.append(create);
        }
        const roles = card('声明式 Agent 角色', '导入名称、职责、允许工具和可选模型/思考声明。角色不能指定可执行程序、插件或扩大项目权限；手机项目默认设置中可分别选择主/工作角色。');
        roles.append(button('选择角色 JSON 并预览', async () => { roleImport = await api['role-import-preview'](); }));
        if (roleImport) {
            const selected = [];
            for (const item of roleImport.items) {
                const check = el('input'); check.type = 'checkbox'; check.disabled = !!item.errors.length; check.checked = !item.errors.length;
                if (check.checked) selected.push(item.index);
                check.addEventListener('change', () => { const index = selected.indexOf(item.index); if (check.checked && index < 0) selected.push(item.index); else if (!check.checked && index >= 0) selected.splice(index, 1); });
                const label = el('label'); label.append(check, document.createTextNode(item.name + ' · ' + item.tools.join('、'))); roles.append(label);
                if (item.errors.length) roles.append(el('p', item.errors.join('；'), 'error'));
            }
            roles.append(button('确认导入角色', async () => { const result = await api['role-import-apply'](roleImport.planId, selected); if (result.operation.state !== 'succeeded') throw new Error('角色导入结果待确认'); roleImport = null; }), button('取消角色预览', () => { roleImport = null; }));
        }
        content.append(roles);
        const importer = card('导入 Pi 模型配置', '预览后选择提供方。模型声明和覆盖项会保留；命令求值、未知字段和 headers 凭据目前会阻止相应项导入。原文件不修改。');
        importer.append(button('选择 models.json 并预览', async () => { if (modelImport) await api['model-import-discard'](modelImport.planId); modelImport = await api['model-import-preview'](); }));
        if (modelImport) {
            const selected = [];
            for (const item of modelImport.items) {
                const check = el('input'); check.type = 'checkbox'; check.checked = !item.errors.length; check.disabled = !!item.errors.length;
                if (check.checked) selected.push(item.providerId);
                check.addEventListener('change', () => { const index = selected.indexOf(item.providerId); if (check.checked && index < 0) selected.push(item.providerId); else if (!check.checked && index >= 0) selected.splice(index, 1); });
                const label = el('label'); label.append(check, document.createTextNode(`${item.displayName} · ${item.models} 个声明模型 / ${item.overrides} 个覆盖项${item.hasCredential ? ' · 含凭据（默认不导入）' : ''}${item.environment ? ' · 引用 ' + item.environment : ''}`)); importer.append(label);
                if (item.errors.length) importer.append(el('p', item.errors.join('；'), 'error'));
            }
            const credentials = el('input'); credentials.type = 'checkbox'; const credentialLabel = el('label'); credentialLabel.append(credentials, document.createTextNode('允许将所选项的 API Key 写入电脑私有凭据存储')); importer.append(credentialLabel);
            const environment = el('input'); environment.type = 'checkbox'; const environmentLabel = el('label'); environmentLabel.append(environment, document.createTextNode('允许读取预览中列出的电脑环境变量作为 API Key')); importer.append(environmentLabel);
            importer.append(button('确认导入所选服务', async () => { modelImport.result = await api['model-import-apply'](modelImport.planId, selected, credentials.checked, environment.checked); }, 'primary'), button('取消预览并清除临时秘密', async () => { await api['model-import-discard'](modelImport.planId); modelImport = null; }));
            if (modelImport.result) for (const item of modelImport.result.items) importer.append(el('p', item.providerId + '：' + item.message, item.status === 'imported' ? 'muted' : 'error'));
        }
        content.append(importer);
        for (const connection of modelServices.items) {
            const box = card(connection.displayName, `${connection.providerId} · 凭据：${connection.credentialStatus} · 目录：${connection.catalogStatus} · ${connection.models.length} 个模型`);
            if (connection.endpoint) box.append(path(connection.endpoint));
            const operation = action => api['model-action'](action, { connectionId: connection.connectionId, operationId: crypto.randomUUID(), expectedRevision: connection.revision });
            if (connection.authMethods.includes('api_key')) {
                const key = el('input'); key.type = 'password'; key.autocomplete = 'off'; key.placeholder = 'API Key（不会读取或回显旧值）'; key.setAttribute('aria-label', `${connection.displayName} API Key`);
                box.append(key, button('保存密钥并刷新', async () => {
                    const secret = key.value; key.value = '';
                    const result = await api['model-action']('credential', { connectionId: connection.connectionId, operationId: crypto.randomUUID(), expectedRevision: connection.revision, kind: 'api-key', secret });
                    if (result.operation.state !== 'succeeded') throw new Error(result.operation.error || '凭据已提交，需核对结果');
                }));
            }
            if (connection.authMethods.includes('oauth')) box.append(button('官方账号授权', async () => {
                const result = await api['model-action']('auth-sessions', { connectionId: connection.connectionId, operationId: crypto.randomUUID(), expectedRevision: connection.revision, method: 'oauth' });
                activeAuthId = result.authSessionId || result.operation?.result?.authSessionId;
                if (!activeAuthId) throw new Error('授权启动结果待确认');
            }));
            box.append(row(button('刷新模型目录', () => operation('refresh')), button('退出此连接', () => operation('logout'))));
            if (connection.models.length) {
                const details = el('details'); details.append(el('summary', '查看目录（不代表已做模型调用）'));
                for (const model of connection.models) {
                    const current = modelServices.defaults?.overrides.main?.model?.value;
                    if (current?.connectionId === connection.connectionId && current.modelId === model.modelId) {
                        details.append(el('p', model.name + ' · 当前电脑默认', 'muted'));
                    } else if (connection.credentialStatus === 'configured' && connection.catalogStatus === 'available') {
                        details.append(row(el('span', model.name), button('设为电脑默认', () => api['model-action']('set-default', {
                            connectionId: connection.connectionId, modelId: model.modelId, expectedRevision: modelServices.defaults.revision,
                            operationId: crypto.randomUUID()
                        }))));
                    } else details.append(el('p', model.name, 'muted'));
                }
                box.append(details);
            }
            content.append(box);
        }
        if (authState && activeAuthId) {
            const box = card('账号授权', `状态：${authState.state}`);
            const interaction = authState.interaction;
            const link = authState.authLink?.url || interaction?.url;
            if (link) box.append(button('在电脑浏览器打开授权页', () => api['open-auth-url'](link)));
            if (interaction?.userCode) box.append(el('p', `用户码：${interaction.userCode}`));
            if (interaction?.message) box.append(el('p', interaction.message));
            if (interaction && ['text', 'secret', 'manual_code', 'select'].includes(interaction.kind)) {
                const input = el(interaction.kind === 'select' ? 'select' : 'input'); input.id = 'auth-response'; input.setAttribute('aria-label', '授权输入');
                if (interaction.kind === 'secret') input.type = 'password';
                for (const option of interaction.options || []) { const node = el('option', option.label); node.value = option.id; input.append(node); }
                box.append(input, button('提交授权输入', async () => {
                    const value = input.value; input.value = '';
                    await api['model-action']('auth-respond', { authSessionId: activeAuthId, operationId: crypto.randomUUID(), expectedRevision: authState.revision, interactionId: interaction.interactionId, value });
                }));
            }
            box.append(row(button('刷新授权状态', async () => { authState = await api['model-action']('auth-status', { authSessionId: activeAuthId }); }),
                button('取消授权', () => api['model-action']('auth-cancel', { authSessionId: activeAuthId, operationId: crypto.randomUUID(), expectedRevision: authState.revision }))));
            if (authState.credentialsSaved) box.append(el('p', '凭据已保存；模型目录与实际调用状态分别确认。'));
            content.append(box);
        }
    } else if (page === 'pairing') {
        const box = card('配对一次，随时接续', '打开配套 AnyHarness Android 应用，选择“扫描二维码”。配对资料保存在手机，电脑身份与历史保存在本机持久目录。');
        if (qrUrl) {
            const pair = el('div', undefined, 'pair'), image = el('img'); image.src = qrUrl; image.alt = '手机配对二维码'; image.className = 'qr';
            const info = el('div'); info.append(el('h3', '使用手机应用扫码'), path(state.publicUrl), el('p', '一次性配对码，2 分钟内有效。每台手机取得独立凭据，可单独撤销。', 'muted')); pair.append(image, info); box.append(pair);
        } else box.append(el('p', state.phase === 'running' ? '配对二维码将在 HTTPS 入口就绪后显示。' : '请先启动连接服务。', 'empty'));
        box.append(el('p', linkText[state.linkState] || '连接状态待确认', state.linkState === 'unavailable' ? 'error' : 'muted'));
        box.append(button('刷新配对二维码', async () => { qrUrl = ''; }));
        box.append(button('更换旧共享凭据（需先停服务）', () => api.rotate(), 'danger')); content.append(box);
        box.append(button('手机 APK 下载入口', () => api['update-url']()));
        const devices = card('已配对设备', '撤销单台设备会断开其访问和事件流，不停止电脑任务。旧共享凭据需通过上方新二维码重新配对，才能单独撤销。');
        for (const device of accessDevices) {
            const item = el('div', undefined, 'row');
            item.append(el('span', `${device.name} · ${device.revoked_at ? '已撤销' : '已授权'} · ${new Date(device.created_at).toLocaleString()}`), path(device.id));
            if (!device.revoked_at) item.append(button('撤销设备访问', () => api['revoke-device'](device.id), 'danger'));
            devices.append(item);
        }
        if (accessDevices.some(device => !device.revoked_at)) devices.append(el('p', '配对列表显示已授权记录。最近在线状态尚无记录。', 'muted'));
        if (accessDevices.some(device => !device.revoked_at)) devices.append(button('撤销所有独立设备', () => api['revoke-devices'](), 'danger'));
        if (!accessDevices.length) devices.append(el('p', '暂无独立设备配对记录。', 'muted'));
        content.append(devices);
        content.append(card('连接条件', '电脑需要保持开机和联网。关闭工作台窗口可留在托盘；退出应用会让手机离线。连接地址变化时需重新扫码。当前测试 APK 未配置 Firebase，FCM 远程推送不可用。'));
    } else {
        const service = card('连接服务', '停止服务会让手机离线，但不会停止已有 Agent 任务或清空历史。重新启动后，任务恢复按 Agent 的实际能力处理，旧输入不会自动重放。');
        service.append(row(button('启动', () => api.start(), 'primary'), button('停止连接服务', () => api.stop()), button('打开项目与任务', () => api.tasks()))); content.append(service);
        const settings = card('持久配置');
        const relay = el('input'); relay.type = 'checkbox'; relay.checked = state.config.relay;
        const relayLabel = el('label'); relayLabel.append(relay, document.createTextNode(' 使用内置 HTTPS 中继（首次启动会建立远程入口）'));
        const tcp = el('input'); tcp.type = 'checkbox'; tcp.checked = state.config.relayForceTcp;
        const tcpLabel = el('label'); tcpLabel.append(tcp, document.createTextNode(' 使用 TCP 中继（适合 UDP 受限的网络）'));
        const login = el('input'); login.type = 'checkbox'; login.checked = state.config.startOnLogin; login.disabled = !state.packaged;
        const loginLabel = el('label'); loginLabel.append(login, document.createTextNode(' 登录 Windows 时启动工作台'));
        const url = el('input'); url.placeholder = 'https://你的固定Hub地址（可选）'; url.value = state.config.publicUrl;
        settings.append(relayLabel, tcpLabel, loginLabel, el('label', '已有 HTTPS 入口（填写后使用该入口，不再建立中继）'), url, el('p', '先停止连接服务，再保存配置。固定入口应转发到下方本机地址；端口首次分配后持久保存。', 'muted'), path(state.origin), button('保存设置', () => save({ ...state.config, relay: relay.checked, relayForceTcp: tcp.checked, startOnLogin: login.checked, publicUrl: url.value })), path(state.home), button('打开数据目录', () => api['open-data']())); content.append(settings);
        const logs = card('运行日志'); logs.append(el('pre', state.logs.join('\n') || '暂无日志', 'logs')); content.append(logs);
    }
}
document.querySelector('#nav').addEventListener('click', event => { const next = event.target.closest('[data-page]'); if (next) void run(async () => { page = next.dataset.page; editing = null; await refresh(); }); });
async function init() { await refresh(); agents = await api.agents(); render(); }
init().catch(error => notice(error.message));
setInterval(async () => { if (busy || editing) return; try {
    if (page === 'models' && activeAuthId && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        const next = await api['model-action']('auth-status', { authSessionId: activeAuthId });
        if (next.revision !== authState?.revision) { authState = next; modelServices = await api['model-services'](); render(); }
    }
    const previous = JSON.stringify([state?.phase, state?.error, state?.publicUrl, state?.linkState, qrUrl, accessDevices, readiness]);
    await refresh();
    if (previous !== JSON.stringify([state.phase, state.error, state.publicUrl, state.linkState, qrUrl, accessDevices, readiness]) && ['overview', 'pairing'].includes(page)) render();
    else document.querySelector('#status').textContent = phases[state.phase];
} catch (error) { notice(error.message); } }, 2000);

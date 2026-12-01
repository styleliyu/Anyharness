const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');

const providerFields = new Set(['name', 'baseUrl', 'api', 'apiKey', 'headers', 'compat', 'authHeader', 'models', 'modelOverrides']);
const modelFields = new Set(['name', 'reasoning', 'thinkingLevelMap', 'input', 'inputLimits', 'cost', 'promptCache', 'contextWindow', 'maxTokens', 'samplingParams', 'samplingParamsByThinkingLevel', 'compat']);
class ModelImport {
    constructor(controller) { this.controller = controller; this.plans = new Map(); this.rolePlans = new Map(); }
    async preview(file) {
        const launch = this.controller.preparedPi();
        if (!launch) throw new Error('请先配置受支持的 Pi 1.4.0 SDK');
        if (fs.statSync(file).size > 1024 * 1024) throw new Error('配置文件不能超过 1 MB');
        const root = path.resolve(path.dirname(launch.entrypoint), '../..');
        const load = relative => import(pathToFileURL(path.join(root, relative)).href);
        const { stripJsonComments } = await load('dist/utils/json.js');
        const { ModelsConfigSchema } = await load('dist/core/model-config.js');
        const sdkRequire = createRequire(path.join(root, 'package.json'));
        const { Compile } = await import(pathToFileURL(sdkRequire.resolve('typebox/compile')).href);
        let source;
        try { source = JSON.parse(stripJsonComments(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))); }
        catch { throw new Error('无法解析 models.json；原文件未修改'); }
        if (!source || !source.providers || typeof source.providers !== 'object' || Array.isArray(source.providers)
            || Object.keys(source).some(key => !['$schema','providers'].includes(key))) throw new Error('仅支持 Pi models.json 的 providers 声明；扩展、MCP 和执行代码不能在此导入');
        if (Object.keys(source.providers).length > 100) throw new Error('一次最多导入 100 个提供方');
        const rows = Object.entries(source.providers).map(([id, provider]) => {
            const errors = [], config = structuredClone(provider);
            if (!/^[A-Za-z0-9_.-]+$/.test(id) || !config || typeof config !== 'object' || Array.isArray(config)) return { id, errors: ['提供方身份或声明无效'] };
            for (const key of Object.keys(config)) if (!providerFields.has(key)) errors.push(`未支持的提供方字段：${key}`);
            const secret = config.apiKey; delete config.apiKey;
            let environment;
            if (typeof secret === 'string') {
                if (secret.trim().startsWith('!')) errors.push('apiKey 命令求值不受支持');
                else if (secret.includes('$')) {
                    const match = secret.match(/^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/);
                    if (!match) errors.push('只支持单个环境变量形式的 apiKey 引用');
                    else environment = match[1] || match[2];
                }
            } else if (secret !== undefined) errors.push('apiKey 必须是文字');
            if (config.models !== undefined && !Array.isArray(config.models)) { errors.push('models 必须是数组'); config.models = []; }
            if (config.modelOverrides !== undefined && (!config.modelOverrides || typeof config.modelOverrides !== 'object' || Array.isArray(config.modelOverrides))) { errors.push('modelOverrides 必须是对象'); config.modelOverrides = {}; }
            if (config.baseUrl && !config.api) errors.push('自定义服务地址需要明确 api 协议');
            for (const model of config.models || []) for (const key of Object.keys(model || {})) if (!['id','api','baseUrl'].includes(key) && !modelFields.has(key)) errors.push(`未支持的模型字段：${key}`);
            for (const model of Object.values(config.modelOverrides || {})) for (const key of Object.keys(model || {})) if (!modelFields.has(key)) errors.push(`未支持的覆盖字段：${key}`);
            function inspect(value) {
                if (typeof value === 'string' && (value.trim().startsWith('!') || value.includes('${') || /^\$[A-Za-z_]/.test(value))) errors.push('声明内含命令或未支持的环境引用');
                if (!value || typeof value !== 'object') return;
                for (const [key, entry] of Object.entries(value)) {
                    if (/^(headers|apiKey|authorization|password|secret|token|__proto__|constructor|prototype)$/i.test(key)) errors.push(`字段 ${key} 不能进入公开配置；当前不支持导入 headers 凭据`);
                    if (key === 'baseUrl') { try { const url = new URL(entry); if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw Error(); } catch { errors.push('服务地址不符合 HTTPS/本机回环要求'); } }
                    inspect(entry);
                }
            }
            inspect(config);
            if (!Compile(ModelsConfigSchema).Check({ providers: { [id]: config } })) errors.push('声明不符合 Pi 1.4.0 的模型配置格式');
            if (config.api && !['openai-completions','openai-responses'].includes(config.api)) errors.push('当前导入支持 openai-completions / openai-responses；其他原生提供方请使用官方接入入口');
            return { id, config, secret, environment, errors: [...new Set(errors)], createId: randomUUID(), credentialId: randomUUID() };
        });
        for (const [id, plan] of this.plans) if (plan.expiresAt < Date.now()) this.plans.delete(id);
        const id = randomUUID(); this.plans.set(id, { rows, expiresAt: Date.now() + 10 * 60_000 });
        return { planId: id, file: path.basename(file), items: rows.map(row => ({ providerId: row.id, displayName: row.config?.name || row.id,
            models: row.config?.models?.length || 0, overrides: Object.keys(row.config?.modelOverrides || {}).length,
            hasCredential: typeof row.secret === 'string', environment: row.environment, errors: row.errors })) };
    }
    async apply(id, selected, importCredentials, resolveEnvironment) {
        const plan = this.plans.get(id);
        if (!plan || plan.expiresAt < Date.now()) throw new Error('导入预览已过期，请重新选择文件');
        if (!Array.isArray(selected) || selected.some(value => typeof value !== 'string')) throw new Error('导入选择无效');
        const results = [];
        for (const row of plan.rows.filter(row => selected.includes(row.id))) {
            if (row.errors.length) { results.push({ providerId: row.id, status: 'blocked', message: row.errors.join('；') }); continue; }
            try {
                if (importCredentials && row.environment && (!resolveEnvironment || !process.env[row.environment])) throw new Error(`环境变量 ${row.environment} 未获准解析或不存在`);
                const create = await this.controller.modelAction('create', { operationId: row.createId, providerId: row.id, displayName: row.config.name || row.id,
                    ...(row.config.baseUrl ? { endpoint: row.config.baseUrl, protocol: row.config.api } : {}), providerConfiguration: row.config });
                const connection = create.connection || create.operation?.result?.connection;
                if (!connection || create.operation.state !== 'succeeded') throw new Error('连接创建结果待确认，重试将核对原操作');
                if (importCredentials && row.secret) {
                    let previous;
                    try { previous = (await this.controller.api(`/api/operations/${row.credentialId}`)).operation; }
                    catch (error) { if (error.status !== 404) throw error; }
                    if (previous && previous.state !== 'succeeded') throw new Error('凭据提交结果待核对，请在连接中刷新，不能重复提交原秘密');
                    if (!previous) {
                        const credential = await this.controller.modelAction('credential', { connectionId: connection.connectionId, operationId: row.credentialId,
                            expectedRevision: connection.revision, kind: 'api-key', secret: row.environment ? process.env[row.environment] : row.secret });
                        if (credential.operation.state !== 'succeeded') throw new Error('凭据已提交，目录或运行端仍待核对，请刷新连接');
                    }
                }
                results.push({ providerId: row.id, status: 'imported', message: importCredentials && row.secret ? '已接入并处理凭据' : '声明已导入，尚未导入凭据；请授权并刷新目录' });
            } catch (error) { results.push({ providerId: row.id, status: 'failed', message: error.message }); }
        }
        return { items: results };
    }
    previewRoles(file) {
        if (fs.statSync(file).size > 1024 * 1024) throw new Error('角色文件不能超过 1 MB');
        let input;
        try { input = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('角色文件应为 JSON 声明'); }
        if (!input || Object.keys(input).some(key => key !== 'roles') || !Array.isArray(input.roles) || !input.roles.length || input.roles.length > 100) throw new Error('角色文件格式为 {"roles":[...]}，最多 100 项；不接受执行插件或程序定义');
        const allowed = new Set(['read','write','edit','bash','grep','find','ls','task_member']);
        const rows = input.roles.map((role, index) => {
            const errors = [];
            if (!role || typeof role !== 'object' || Array.isArray(role)) return { index, errors: ['角色声明无效'] };
            const extra = Object.keys(role).filter(key => !['name','instructions','allowedTools','model','thinking'].includes(key));
            if (extra.length) errors.push('不支持的字段：' + extra.join('、'));
            if (typeof role.name !== 'string' || !role.name.trim() || role.name.length > 100) errors.push('名称应为 1–100 字符');
            if (typeof role.instructions !== 'string' || !role.instructions.trim() || role.instructions.length > 16000) errors.push('职责说明应为 1–16000 字符');
            if (!Array.isArray(role.allowedTools) || role.allowedTools.length > 8 || role.allowedTools.some(tool => !allowed.has(tool))) errors.push('allowedTools 必须为明确的受支持工具列表');
            if (role.model && (Object.keys(role.model).some(key => !['connectionId','providerId','modelId'].includes(key)) || !role.model.connectionId || !role.model.providerId || !role.model.modelId)) errors.push('model 需要明确的 connectionId、providerId、modelId');
            if (role.thinking && !['off','minimal','low','medium','high','xhigh','max'].includes(role.thinking)) errors.push('思考档位不受支持');
            return { index, errors, definition: { ...role, roleDefinitionId: randomUUID() } };
        });
        for (const [id, plan] of this.rolePlans) if (plan.expiresAt < Date.now()) this.rolePlans.delete(id);
        const planId = randomUUID(); this.rolePlans.set(planId, { rows, operationId: randomUUID(), expiresAt: Date.now() + 600000 });
        return { planId, items: rows.map(row => ({ index: row.index, name: row.definition?.name || '未命名角色', tools: row.definition?.allowedTools || [], errors: row.errors })) };
    }
    async applyRoles(id, selected) {
        const plan = this.rolePlans.get(id);
        if (!plan || plan.expiresAt < Date.now()) throw new Error('角色预览已过期，请重新选择');
        if (!Array.isArray(selected) || selected.some(index => !Number.isInteger(index))) throw new Error('角色选择无效');
        const rows = plan.rows.filter(row => selected.includes(row.index));
        if (!rows.length || rows.some(row => row.errors.length)) throw new Error('请选择至少一个有效角色');
        if (plan.selected && JSON.stringify(plan.selected) !== JSON.stringify(selected)) throw new Error('已提交选择不能改变，请查询原操作或重新预览');
        plan.selected = selected;
        return this.controller.api(`/api/machines/${this.controller.machineId}/role-definitions`, { operationId: plan.operationId, definitions: rows.map(row => row.definition) });
    }
    discard(id) { this.plans.delete(id); }
}
module.exports = { ModelImport };

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BUILTIN_IDS = new Set(['agy', 'codex', 'dsh']);
const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function getCustomAcpConfigPath(homeDir = os.homedir()) {
    return path.join(homeDir, '.anyharness', 'custom-acp-agents.json');
}

function normalizeCustomAcpAgent(input) {
    if (!input || typeof input !== 'object') {
        throw new Error('自定义 ACP Agent 配置格式无效');
    }
    const id = String(input.id || '').trim().toLowerCase();
    if (!VALID_ID_RE.test(id)) {
        throw new Error('Agent ID 仅允许小写字母、数字、短横线或下划线，且须以字母/数字开头');
    }
    if (BUILTIN_IDS.has(id)) {
        throw new Error(`不允许覆盖内置主力连接器 "${id}"（主力保持原生协议，不降级为 ACP）`);
    }
    const displayName = String(input.displayName || '').trim();
    if (!displayName) throw new Error('显示名称不能为空');
    const command = String(input.command || '').trim();
    if (!command) throw new Error('可执行命令不能为空');
    const args = Array.isArray(input.args)
        ? input.args.map(v => String(v)).filter(v => v.length > 0)
        : typeof input.args === 'string'
            ? input.args.trim().split(/\s+/).filter(Boolean)
            : [];
    const shortLabel = String(input.shortLabel || displayName.slice(0, 12)).trim() || id.toUpperCase();
    return {
        id,
        displayName,
        shortLabel,
        accentTone: String(input.accentTone || 'slate').trim() || 'slate',
        command,
        args,
        usageReporting: input.usageReporting === 'native' || input.usageReporting === 'live-stream'
            ? input.usageReporting
            : 'unavailable'
    };
}

function loadCustomAcpAgents(configPath = getCustomAcpConfigPath()) {
    if (!fs.existsSync(configPath)) return [];
    try {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const list = Array.isArray(parsed?.agents) ? parsed.agents : [];
        const valid = [];
        for (const item of list) {
            try {
                valid.push(normalizeCustomAcpAgent(item));
            } catch { /* skip malformed entries */ }
        }
        return valid;
    } catch {
        return [];
    }
}

function saveCustomAcpAgents(agents, configPath = getCustomAcpConfigPath()) {
    const normalized = [];
    const seen = new Set();
    for (const item of agents) {
        const entry = normalizeCustomAcpAgent(item);
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        normalized.push(entry);
    }
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const tmp = `${configPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, agents: normalized }, null, 2), 'utf8');
    fs.renameSync(tmp, configPath);
    return normalized;
}

function upsertCustomAcpAgent(agent, configPath = getCustomAcpConfigPath()) {
    const normalized = normalizeCustomAcpAgent(agent);
    const existing = loadCustomAcpAgents(configPath).filter(a => a.id !== normalized.id);
    return saveCustomAcpAgents([...existing, normalized], configPath);
}

function removeCustomAcpAgent(id, configPath = getCustomAcpConfigPath()) {
    const cleanId = String(id || '').trim().toLowerCase();
    if (!cleanId || BUILTIN_IDS.has(cleanId)) {
        throw new Error('不可删除内置主力连接器');
    }
    const existing = loadCustomAcpAgents(configPath);
    const next = existing.filter(a => a.id !== cleanId);
    return saveCustomAcpAgents(next, configPath);
}

module.exports = {
    BUILTIN_IDS,
    getCustomAcpConfigPath,
    normalizeCustomAcpAgent,
    loadCustomAcpAgents,
    saveCustomAcpAgents,
    upsertCustomAcpAgent,
    removeCustomAcpAgent
};

import { builtInAgentNames, sessionDisplayStatus, sessionSettings, sessionTitle, windowPhase } from './logic.js';

const fallbackAgent = ['其他助手'];
const reservedNames = new Set(['其他助手', '未指定助手', 'unknown', ...builtInAgentNames('agy'), ...builtInAgentNames('dsh')].map(normalized));

function agentNames(session, registered) {
    const builtIn = builtInAgentNames(session.flavor);
    if (builtIn) return builtIn;
    const custom = typeof session.flavor === 'string' && registered?.get(session.flavor.toLowerCase());
    return custom && !privateLabel(custom.key, session) ? [custom.name] : fallbackAgent;
}

function normalized(value) {
    const text = /[\u3000\uff01-\uff5e]/.test(value) ? value.normalize('NFKC') : value;
    return text.toLowerCase().trim().replace(/\s+/g, ' ');
}

function safeAgentName(value) {
    if (typeof value !== 'string' || value.length > 120 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return null;
    const name = value.trim();
    const key = normalized(name);
    if (!key || builtInAgentNames(key) || reservedNames.has(key)) return null;
    if (!/^[\p{L}\p{M}\p{N} ._()+!?，。、·「」【】'’\-]+$/u.test(key)) return null;
    if (/(?:^|\s)-{1,2}\w|\b(?:git|npm|bun|npx|yarn|pnpm|node|python3?|powershell|pwsh|cmd|bash|curl)\s+\S|\.(?:exe|cmd|bat|ps1|sh)\b/.test(key)) return null;
    if (/(?:token|password|api[_ -]?key|secret|bearer|密码|令牌|密钥|私钥|[a-z0-9_-]{24,})/.test(key)) return null;
    return { name, key };
}

function registeredNames(agents) {
    if (!Array.isArray(agents) || !agents.length) return null;
    const labels = new Map();
    const owners = new Map();
    for (const agent of agents) {
        const id = typeof agent?.id === 'string' ? agent.id.toLowerCase() : '';
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || builtInAgentNames(id) || id === 'unknown') continue;
        const label = safeAgentName(agent.displayName);
        if (label) owners.set(label.key, owners.has(label.key) ? null : id);
        labels.set(id, labels.has(id) ? null : label);
    }
    // IDs are join keys only. An ambiguous display name cannot identify a tool.
    for (const [id, label] of labels) {
        if (label && (owners.get(label.key) !== id || labels.has(label.key))) labels.set(id, null);
    }
    return labels;
}

function leaf(path) {
    if (typeof path !== 'string') return '';
    const clean = path.trim().replace(/[\\/]+$/, '');
    const name = clean.slice(Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\')) + 1).trim();
    return /^(?:[a-z]:|\.{1,2})$/i.test(name) ? '' : name;
}

function privateLabel(name, row) {
    if (/[\\/]/.test(name)) {
        const text = name.replaceAll('\\', '/');
        if (/[a-z]:\/|\/\/|(?:^|[\s"'(（:：])~?\/\S/.test(text)) return true;
        for (const raw of [row.basePath, row.path]) {
            const path = typeof raw === 'string' ? raw.trim().toLowerCase().replaceAll('\\', '/').replace(/\/+$/, '') : '';
            if (path.length > 2 && text.includes(path)) return true;
        }
    }
    const customId = builtInAgentNames(row.flavor) ? null : row.flavor;
    for (const raw of [row.id, row.agentSessionId, row.machineId, row.metadata?.machineId, customId]) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const id = raw.trim().toLowerCase();
        if (name === id || name === id.slice(0, 8) || name === '窗口 ' + id.slice(0, 8)) return true;
        if ((id.length >= 8 || (id.length >= 3 && /[._:-]/.test(id))) && name.includes(id)) return true;
    }
    return false;
}

function titleOf(session) {
    const title = sessionTitle(session);
    return privateLabel(title.toLowerCase(), session) ? sessionTitle({ workspaceKind: session.workspaceKind }) : title;
}

function projectOf(session) {
    if (session.workspaceKind === 'scratch') return '自由对话';
    const folder = leaf(session.basePath) || leaf(session.path);
    return folder && !privateLabel(folder.toLowerCase(), session) ? folder : '未归类';
}

function statusOf(session) {
    return sessionDisplayStatus({
        active: session.active,
        thinking: session.thinking,
        pendingRequestsCount: session.pendingCount || session.unresolvedCount,
        pendingRequestKinds: Array.isArray(session.pendingRequestKinds) ? session.pendingRequestKinds : []
    }).label;
}

function additionalTerms(session, registered) {
    const fields = [...agentNames(session, registered), statusOf(session)];
    if (session.pendingCount > 0 && session.active) fields.push('待处理');
    if (session.pinned || session.globalPinned) fields.push('置顶');
    if (session.backgroundTaskCount > 0) fields.push('后台任务');
    if (session.futureScheduledMessageCount > 0) fields.push('计划发送');
    for (const field of sessionSettings(session)) {
        fields.push(field.label, field.value, field.raw);
        if (field.alias) fields.push(field.alias);
    }
    return normalized(fields.join(' '));
}

function match(session, phrase, words, registered) {
    const title = normalized(titleOf(session));
    let project;
    let titleHits = 0;
    let projectHits = 0;
    let more;
    for (const word of words) {
        if (title.includes(word)) titleHits++;
        else if ((project ??= normalized(projectOf(session))).includes(word)) projectHits++;
        else if (!(more ??= additionalTerms(session, registered)).includes(word)) return null;
    }
    const heading = title === phrase ? 3 : title.startsWith(phrase) ? 2 : title.includes(phrase) ? 1 : 0;
    return { heading, titleHits, projectHits };
}

function compare(a, b) {
    return b.heading - a.heading || b.titleHits - a.titleHits || b.projectHits - a.projectHits
        || b.pending - a.pending || b.pinned - a.pinned || b.updated - a.updated || a.index - b.index;
}

export function findQuickTasks(sessions, query, limit = 30, customAgents) {
    if (!Array.isArray(sessions)) return { total: 0, items: [] };
    const registered = registeredNames(customAgents);
    const size = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 30;
    const phrase = typeof query === 'string' ? normalized(query) : '';
    const words = phrase ? [...new Set(phrase.split(' '))] : [];
    const noSearch = { heading: 0, titleHits: 0, projectHits: 0 };
    const best = [];
    let total = 0;
    for (let index = 0; index < sessions.length; index++) {
        const session = sessions[index];
        if (typeof session?.id !== 'string' || !session.id.trim()) continue;
        const phase = windowPhase(session);
        if (!phase || phase === 'archived') continue;
        const rank = phrase ? match(session, phrase, words, registered) : noSearch;
        if (!rank) continue;
        total++;
        if (!size) continue;
        best.push({
            session, index, ...rank,
            pending: phase === 'pending' ? 2 : session.unresolvedCount > 0 ? 1 : 0,
            pinned: Number(Boolean(session.pinned || session.globalPinned)),
            updated: Number.isFinite(session.updatedAt) ? session.updatedAt : 0
        });
        // Count every hit but never retain or sort the entire matching history.
        if (best.length === size * 2) {
            best.sort(compare);
            best.length = size;
        }
    }
    const items = best.sort(compare).slice(0, size).map(({ session }) => ({
        session, title: titleOf(session), project: projectOf(session), agent: agentNames(session, registered)[0], status: statusOf(session)
    }));
    return { total, items };
}

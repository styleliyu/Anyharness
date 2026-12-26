const EDITABLE_IDS = new Set(['agy', 'codex', 'dsh']);

function dshOptions(args) {
    const positions = new Map();
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (flag === '--') break;
        // Never guess at duplicate or non-pair options. The rest of the command stays editable by path only.
        if (/^--(?:profile|patch)=/.test(flag)) return null;
        if (flag !== '--profile' && flag !== '--patch') continue;
        if (positions.has(flag) || !args[i + 1] || args[i + 1].startsWith('-')) return null;
        positions.set(flag, i);
        i++;
    }
    const value = (flag, fallback) => positions.has(flag) ? args[positions.get(flag) + 1] : fallback;
    return {
        profile: value('--profile', 'acp'),
        patch: value('--patch', ''),
        positions
    };
}

function agentStartupSettings(agents = {}) {
    const settings = {};
    for (const id of EDITABLE_IDS) {
        const agent = agents[id];
        if (!agent) continue;
        const args = agent.args ?? [];
        const options = id === 'dsh' ? dshOptions(args) : null;
        settings[id] = {
            id,
            executable: agent.executable,
            hasExtraArgs: args.length > (options?.positions.size ?? 0) * 2,
            ...(id === 'dsh' && (options
                ? { profile: options.profile, patch: options.patch }
                : { customArgsOnly: true }))
        };
    }
    return settings;
}

function editDshOptions(args, edit) {
    const previous = dshOptions(args);
    if (!previous) {
        if (edit.profile !== undefined || edit.patch !== undefined) throw new Error('工具设置已变化，请重新打开启动设置');
        return args;
    }
    if (typeof edit.profile !== 'string' || typeof edit.patch !== 'string') throw new Error('请检查启动参数');
    const profile = edit.profile.trim() || 'acp';
    const patch = edit.patch.trim();
    if (profile.startsWith('-') || patch.startsWith('-')) throw new Error('请检查启动参数');
    if (profile === previous.profile && patch === previous.patch) return args;

    // Replace only the two form-owned pairs in place. Insert new pairs before any positional arguments.
    const updates = new Map();
    if (profile !== previous.profile || (patch && !previous.positions.has('--profile'))) {
        // The host supplies the default profile only when there are no explicit arguments.
        const hasExtras = args.length > previous.positions.size * 2;
        updates.set('--profile', profile !== 'acp' || patch || hasExtras ? profile : '');
    }
    if (patch !== previous.patch) updates.set('--patch', patch);
    const result = [];
    for (const [key, value] of updates) {
        if (value && !previous.positions.has(key)) result.push(key, value);
    }
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (updates.has(flag) && previous.positions.get(flag) === i) {
            const value = updates.get(flag);
            if (value) result.push(flag, value);
            i++;
        } else result.push(flag);
    }
    return result;
}

function applyAgentStartupEdit(agents, edit) {
    if (!EDITABLE_IDS.has(edit?.id) || !['save', 'reset'].includes(edit.action)) throw new Error('工具设置无效');
    const { id } = edit;
    const shown = agentStartupSettings(agents)[id] ?? null;
    // A background update may have installed a profile since the form was opened.
    const fields = ['id', 'executable', 'profile', 'patch', 'hasExtraArgs', 'customArgsOnly'];
    if (shown === null ? edit.expected !== null : fields.some(key => shown[key] !== edit.expected?.[key])) {
        throw new Error('工具设置已变化，请重新打开启动设置');
    }
    const current = agents[id] ?? { executable: '', args: [] };
    const reset = edit.action === 'reset';
    if (!reset && typeof edit.executable !== 'string') throw new Error('请检查程序路径');
    const executable = reset ? '' : edit.executable.trim();
    if ((reset || current.executable !== executable) && shown?.hasExtraArgs
        && edit.confirmedExtraArgs !== true) {
        throw new Error('工具设置已变化，请重新打开启动设置');
    }
    const next = { ...agents };
    if (reset) {
        delete next[id];
    } else {
        const args = id === 'dsh' ? editDshOptions(current.args, edit) : current.args;
        if (!executable && !args.length) delete next[id];
        else next[id] = { ...current, executable, args };
    }
    return next;
}

function customAcpSummaries(agents) {
    return agents.map(({ id, displayName, shortLabel, usageReporting }) => ({ id, displayName, shortLabel, usageReporting }));
}

module.exports = { agentStartupSettings, applyAgentStartupEdit, customAcpSummaries };

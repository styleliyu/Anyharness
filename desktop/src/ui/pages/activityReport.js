import { agentLabel } from '../store.js';

export function activityDuration(ms) {
    if (ms <= 0) return '0 秒';
    if (ms < 1000) return '不足 1 秒';
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} 分` + (seconds % 60 ? ` ${seconds % 60} 秒` : '');
    return `${Math.floor(minutes / 60)} 小时` + (minutes % 60 ? ` ${minutes % 60} 分` : '');
}

function reviewMatches(row, query) {
    return [row.title, row.path, row.machineName, row.flavor, agentLabel(row.flavor)]
        .some(value => typeof value === 'string' && value.toLowerCase().replaceAll('\\', '/').includes(query));
}

export function reviewPath(value) {
    if (typeof value !== 'string') return null;
    const path = value.trim().replaceAll('\\', '/');
    if (/^[a-z]:\//i.test(path)) return path.replace(/\/+$/, '').toLowerCase();
    if (/^\/(?!\/)/.test(path)) return path.replace(/\/+$/, '') || '/';
    return null;
}

export function reviewDirectoryKey(row) {
    if (!Number.isSafeInteger(row?.machineIndex) || row.machineIndex < 1) return null;
    const path = reviewPath(row.path);
    return path ? row.machineIndex + ':' + path : null;
}

export function selectActivity(report, search, { sort = 'recent', waiting = false, directoryId = null } = {}) {
    const term = search.trim().toLowerCase().replaceAll('\\', '/');
    const directory = directoryId === null ? null : report.sessions.find(row => row.id === directoryId);
    const key = reviewDirectoryKey(directory);
    const filtered = Boolean(term || waiting || directoryId !== null);
    const rows = report.sessions.filter(row =>
        (!waiting || row.waitMs > 0) &&
        (directoryId === null || (key && reviewDirectoryKey(row) === key)) &&
        (!term || reviewMatches(row, term))
    );
    const totals = filtered ? rows.reduce((sum, row) => {
        sum.activeMs += row.activeMs;
        sum.waitMs += row.waitMs;
        sum.turnCount += row.turnCount;
        return sum;
    }, { activeMs: 0, waitMs: 0, turnCount: 0 }) : report.totals;
    const metric = sort === 'active' ? 'activeMs' : sort === 'wait' ? 'waitMs' : 'lastActivityAt';
    rows.sort((a, b) => b[metric] - a[metric] || b.lastActivityAt - a.lastActivityAt);
    const orderLabel = sort === 'active' ? '执行时间从长到短' : sort === 'wait' ? '等待时间从长到短' : '最近活动在前';
    return { rows, totals, filtered, orderLabel, directory: key ? directory : null };
}

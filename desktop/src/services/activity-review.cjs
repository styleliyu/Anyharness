const path = require('node:path');
const { redactLogLine } = require('../runtime/process-runner.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 2_000;
const MAX_INTERVALS = 50_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REVIEW_TIMEOUT_MS = 10_000;
const WAIT_KINDS = ['permission', 'input', 'other'];
const INVALID_RESPONSE = '电脑返回的执行记录格式不正确，请刷新后重试。';
const TOO_LARGE = '执行记录过多，请缩短回顾范围。';
const reads = new WeakMap();
const reports = new WeakMap();

function displayText(value, maxLength, secrets) {
    if (typeof value !== 'string' || value.length > maxLength) return null;
    const text = value.trim();
    if (!text || /[\u0000-\u001f\u007f]|:\/\/|www\.|(?:token|password|api[_-]?key|secret)\s*[:=]/i.test(text)) return null;
    return redactLogLine(text, secrets) === text ? text : null;
}

// A short ID such as "a" or "build" may also be part of a real title.
function mentionsIdentifier(text, value) {
    if (typeof value !== 'string' || !value.trim()) return false;
    const id = value.trim().toLowerCase();
    return text === id || text === '窗口 ' + id.slice(0, 8)
        || ((id.length >= 8 || (id.length >= 3 && /[._:-]/.test(id))) && text.includes(id));
}

function reviewLabel(value, session, secrets) {
    const label = displayText(value, 120, secrets);
    if (!label) return null;
    const text = label.toLowerCase();
    if ([session.id, session.agentSessionId, session.machineId].some(id => mentionsIdentifier(text, id))) return null;
    const normalized = text.replaceAll('\\', '/');
    if (/[a-z]:\/|(?:^|[\s(（])\/\S/.test(normalized)) return null;
    const directory = typeof session.path === 'string' && session.path.trim().replaceAll('\\', '/').toLowerCase();
    return directory?.length > 1 && normalized.includes(directory) ? null : label;
}

function clipByStart(intervals, since, until, includeWaitKind = false) {
    const spans = [];
    for (const interval of intervals) {
        if (!Number.isSafeInteger(interval?.start) || (interval.end !== null && !Number.isSafeInteger(interval.end))) {
            throw new Error(INVALID_RESPONSE);
        }
        const start = Math.max(since, interval.start);
        const end = Math.min(until, interval.end ?? until);
        if (start >= end) continue;
        const span = { start, end, open: interval.end === null || interval.end > until };
        if (includeWaitKind) span.kind = WAIT_KINDS.includes(interval.kind) ? interval.kind : 'other';
        spans.push(span);
    }
    return spans.sort((a, b) => a.start - b.start);
}

function union(spans) {
    const merged = [];
    for (const { start, end } of spans) {
        const previous = merged.at(-1);
        if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
        else merged.push({ start, end });
    }
    return merged;
}

// Prefix durations on disjoint waits let every overlapping turn be inspected
// independently without scanning all waits again for each turn.
function measureWaits(waits) {
    const spans = union(waits);
    const prefix = [0];
    for (const span of spans) prefix.push(prefix.at(-1) + span.end - span.start);
    function before(time) {
        let lo = 0, hi = spans.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (spans[mid].end <= time) lo = mid + 1;
            else hi = mid;
        }
        return prefix[lo] + (lo < spans.length ? Math.max(0, time - spans[lo].start) : 0);
    }
    return span => before(span.end) - before(span.start);
}

// Visit turn ends oldest first. A kind overlaps if any wait that began before
// this turn ended extends past its start, even for turns nested in other turns.
function addWaitKinds(turns, waits) {
    const latestEnd = { permission: 0, input: 0, other: 0 };
    let next = 0;
    for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        while (next < waits.length && waits[next].start < turn.end) {
            const { kind, end } = waits[next++];
            latestEnd[kind] = Math.max(latestEnd[kind], end);
        }
        turn.waitKinds = WAIT_KINDS.filter(kind => latestEnd[kind] > turn.start);
    }
}

function summarizeSession(session, since, until, secrets) {
    const id = displayText(session.id, 128, secrets);
    if (!id || id !== session.id || !/^[a-zA-Z0-9._:-]+$/.test(id)) return null;
    const rounds = clipByStart(session.turns, since, until);
    if (rounds.length === 0) return null;
    const work = union(rounds);
    const waits = clipByStart(session.waits, since, until, true);
    const waiting = measureWaits(waits);
    const waitMs = work.reduce((sum, span) => sum + waiting(span), 0);
    const activeMs = work.reduce((sum, span) => sum + span.end - span.start, 0) - waitMs;
    const turns = rounds.map(span => {
        const waitMs = waiting(span);
        return { ...span, activeMs: span.end - span.start - waitMs, waitMs };
    }).sort((a, b) => b.end - a.end || b.start - a.start);
    addWaitKinds(turns, waits);

    const location = displayText(session.path, 1_024, secrets);
    const directory = location && /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(location) ? location : null;
    const directoryName = directory && reviewLabel(path.win32.basename(directory), session, secrets);
    const title = reviewLabel(session.title, session, secrets);
    return {
        id, title, directoryName, path: directory, flavor: displayText(session.flavor, 64, secrets),
        machineName: reviewLabel(session.machineName, session, secrets) || reviewLabel(session.host, session, secrets),
        activeMs, waitMs, turnCount: turns.length, lastActivityAt: turns[0].end,
        open: turns.some(turn => turn.open), turns
    };
}

function summarizeActivity(payload, request, secrets = []) {
    if (!Array.isArray(payload?.sessions) || !Number.isSafeInteger(payload.since) ||
        !Number.isSafeInteger(payload.until) || !Number.isSafeInteger(payload.generatedAt)) {
        throw new Error(INVALID_RESPONSE);
    }
    const since = Math.max(0, request.since, payload.since);
    const until = Math.min(request.until, payload.until, payload.generatedAt);
    if (since >= until) throw new Error(INVALID_RESPONSE);
    if (payload.sessions.length > MAX_SESSIONS) throw new Error(TOO_LARGE);
    const sessions = [];
    const seen = new Set();
    const machines = new Map();
    const totals = { activeMs: 0, waitMs: 0, turnCount: 0 };
    let intervals = 0;
    for (const session of payload.sessions) {
        if (!Array.isArray(session?.turns) || !Array.isArray(session.waits)) throw new Error(INVALID_RESPONSE);
        intervals += session.turns.length + session.waits.length;
        if (intervals > MAX_INTERVALS) throw new Error(TOO_LARGE);
        const row = summarizeSession(session, since, until, secrets);
        if (!row) continue;
        if (seen.has(row.id)) throw new Error(INVALID_RESPONSE);
        seen.add(row.id);
        // Names can collide. Keep the actual machine identity in the main
        // process and give the renderer an index valid only in this report.
        const machineId = displayText(session.machineId, 128, secrets);
        row.machineIndex = null;
        if (machineId && machineId === session.machineId) {
            if (!machines.has(machineId)) machines.set(machineId, machines.size + 1);
            row.machineIndex = machines.get(machineId);
        }
        sessions.push(row);
        totals.activeMs += row.activeMs;
        totals.waitMs += row.waitMs;
        totals.turnCount += row.turnCount;
    }
    sessions.sort((a, b) => b.lastActivityAt - a.lastActivityAt ||
        b.turns[0].start - a.turns[0].start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // Number the unfiltered report once so search, sort and paging keep each label stable.
    sessions.forEach((row, index) => {
        if (!row.title) {
            row.generatedTitle = true;
            row.title = row.directoryName || '窗口 ' + (index + 1);
        }
    });
    return { offline: false, since, until, generatedAt: payload.generatedAt, totals, sessions };
}

function cancelActivityReview(controller) {
    reads.get(controller)?.abort();
    reads.delete(controller);
    reports.delete(controller);
}

function currentReview(controller) {
    const current = reports.get(controller);
    return current?.() ? current : null;
}

async function loadActivityReview(controller, range, until = Date.now(), timeoutMs = REVIEW_TIMEOUT_MS) {
    if (range !== '24h' && range !== '7d') throw new Error('请选择近 24 小时或近 7 天。');
    cancelActivityReview(controller);
    const since = until - (range === '7d' ? 7 : 1) * DAY_MS;
    const { origin, startedAt, hostProcess, token, jwt, managerToken } = controller;
    const tunnelToken = controller.config?.cloudflaredToken;
    const current = () => controller.phase === 'running' && controller.jwt && controller.origin === origin
        && controller.startedAt === startedAt && controller.hostProcess === hostProcess
        && controller.token === token && controller.managerToken === managerToken;
    const offline = () => ({
        offline: true, since, until, generatedAt: until,
        totals: { activeMs: 0, waitMs: 0, turnCount: 0 }, sessions: []
    });
    if (!current() || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) return offline();

    const read = new AbortController();
    reads.set(controller, read);
    const signal = AbortSignal.any([read.signal, AbortSignal.timeout(timeoutMs)]);
    let payload;
    try {
        payload = await controller.api('/api/activity?since=' + since + '&until=' + until, undefined, 'GET', {
            signal, maxResponseBytes: MAX_RESPONSE_BYTES
        });
        signal.throwIfAborted();
    } catch (error) {
        if (read.signal.aborted || !current()) return offline();
        if (error?.code === 'ERR_RESPONSE_TOO_LARGE') throw new Error(TOO_LARGE);
        if (signal.aborted) throw new Error('读取执行记录超时，请刷新或缩短回顾范围。');
        throw new Error('未能读取电脑执行记录，请检查本机服务后重试。');
    } finally {
        if (reads.get(controller) === read) reads.delete(controller);
    }
    if (!current()) return offline();
    const secrets = [jwt, controller.jwt, token, managerToken, tunnelToken, controller.config?.cloudflaredToken];
    const report = summarizeActivity(payload, { since, until }, secrets);
    if (report.sessions.length) reports.set(controller, current);
    return report;
}

module.exports = { loadActivityReview, cancelActivityReview, currentReview, summarizeActivity };

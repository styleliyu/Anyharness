import { describe, expect, test } from 'bun:test';
import {
    deviceDisplayName,
    healthSummary,
    filterWindows,
    matchesDirectory,
    matchesSession,
    matchesSettingFilters,
    pairingMode,
    sanitizeDeviceModel,
    sessionDisplayStatus,
    sessionSettings
} from './logic.js';

describe('desktop ui/logic pure helpers (v0.10.0)', () => {
    test('task filter recognizes product names and familiar aliases but never searches internal identifiers', () => {
        expect(matchesSession({ flavor: 'AgY' }, null, 'ANTIGRAVITY')).toBe(true);
        expect(matchesSession({ flavor: 'agy' }, null, 'AGY')).toBe(true);
        expect(matchesSession({ flavor: 'dsh' }, null, 'deepseek harness')).toBe(true);
        expect(matchesSession({ flavor: 'dsh' }, null, 'DSH')).toBe(true);
        expect(matchesSession({ flavor: 'worker-private' }, null, 'private')).toBe(false);
        expect(matchesSession({ flavor: null }, null, 'unknown')).toBe(false);
    });

    test('pairingMode collapses QR when active phone exists unless user opens add-phone', () => {
        expect(pairingMode([], false)).toBe('pairing');
        expect(pairingMode([{ id: 'd1', revoked_at: 123 }], false)).toBe('pairing');
        expect(pairingMode([{ id: 'd1', revoked_at: null }], false)).toBe('paired');
        expect(pairingMode([{ id: 'd1', revoked_at: null }], true)).toBe('pairing');
    });

    test('deviceDisplayName filters raw okhttp/curl UA and prefers real model', () => {
        expect(sanitizeDeviceModel('okhttp/4.12.0')).toBe('');
        expect(deviceDisplayName({ id: '835a72b6', name: 'okhttp/4.12.0', device_model: 'okhttp/4.12.0' })).toBe('已配对手机 835a72');
        expect(deviceDisplayName({ id: '835a72b6', name: '', device_model: 'Xiaomi 14' })).toBe('Xiaomi 14');
    });

    test('healthSummary requires level===ok so warnings never show as all green', () => {
        const res = healthSummary([
            { ok: true, level: 'ok' },
            { ok: true, level: 'warn' },
        ]);
        expect(res.okCount).toBe(1);
        expect(res.allOk).toBe(false);
        expect(res.level).toBe('warn');
    });

    test('sessionDisplayStatus distinguishes turn completion from task completion', () => {
        expect(sessionDisplayStatus({ active: true, thinking: true }).label).toBe('运行中');
        expect(sessionDisplayStatus({ active: true, thinking: false }).label).toBe('本轮结束');
        expect(sessionDisplayStatus({ active: false, thinking: false }).label).toBe('已停止');
        expect(sessionDisplayStatus({ active: true, pendingRequestsCount: 2 }).label).toBe('等待审批');
    });
});

test('a thinking window with several prompts counts as one waiting window', () => {
    const ask = { active: true, thinking: true, pendingCount: 6 };
    const run = { active: true, thinking: true, pendingCount: 0 };
    const sessions = [ask, run, { active: false, thinking: true, pendingCount: 0, hasConversationContent: true }];
    expect(filterWindows(sessions, 'pending')).toEqual({
        counts: { all: 3, pending: 1, running: 1, history: 1 },
        focusCounts: { pinned: 0, background: 0, scheduled: 0 },
        rows: [ask]
    });
    expect(filterWindows(sessions, 'running').rows).toEqual([run]);
    expect(sessionDisplayStatus({ active: true, pendingRequestsCount: 1, pendingRequestKinds: ['input'] }).label).toBe('等待回答');
});

describe('recorded session settings', () => {
    const row = {
        flavor: 'codex', model: ' Provider/name-v2 ', modelReasoningEffort: 'xhigh', effort: 'medium', serviceTier: 'fast'
    };

    test('search uses the same recorded effort as the details for each agent', () => {
        expect(sessionSettings(row).map(field => field.value)).toEqual(['Provider/name-v2', '极高', 'Fast']);
        expect(sessionSettings(row).map(field => field.raw)).toEqual(['Provider/name-v2', 'xhigh', 'fast']);
        for (const term of [' NAME-v2 ', 'XHIGH', '极高', 'Fast', '快速']) expect(matchesSession(row, null, term)).toBe(true);
        for (const term of ['medium', '标准', 'standard']) expect(matchesSession(row, null, term)).toBe(false);
        for (const flavor of ['agy', 'dsh']) {
            const other = { ...row, flavor };
            expect(matchesSession(other, null, 'Medium')).toBe(true);
            expect(matchesSession(other, null, 'xhigh')).toBe(false);
            expect(matchesSession({ ...other, effort: '' }, null, 'xhigh')).toBe(true);
        }
        expect(matchesSession({ ...row, modelReasoningEffort: '  ' }, null, 'medium')).toBe(true);
    });

    test('unknown values stay literal and absent settings do not imply standard service', () => {
        const empty = { model: ' ', effort: {}, modelReasoningEffort: null, metadata: row };
        expect(sessionSettings(empty)).toEqual([]);
        expect(matchesSession(empty, null, 'standard')).toBe(false);
        expect(matchesSession(empty, null, 'Fast')).toBe(false);
        const explicit = { serviceTier: 'standard' };
        expect(matchesSession(explicit, null, 'STANDARD')).toBe(true);
        expect(matchesSession(explicit, null, '标准')).toBe(true);
        const custom = { effort: 'extra-effort', serviceTier: 'custom-preview' };
        expect(sessionSettings(custom).map(field => field.value)).toEqual(['extra-effort', 'custom-preview']);
        expect(matchesSession(custom, null, 'CUSTOM-preview')).toBe(true);
        expect(matchesSession({ serviceTier: 'priority' }, null, 'fast')).toBe(false);
    });

    test('setting filters match exact recorded values only, with all selected fields required', () => {
        const fields = sessionSettings(row);
        const model = fields.filter(field => field.key === 'model');
        const tier = fields.filter(field => field.key === 'serviceTier');
        expect(matchesSettingFilters({}, [])).toBe(true);
        expect(matchesSettingFilters({ ...row, model: 'Provider/name-v2' }, fields)).toBe(true);
        expect(matchesSettingFilters({ ...row, model: 'Provider/name-v2-plus', title: row.model }, model)).toBe(false);
        expect(matchesSettingFilters({ ...row, serviceTier: null, title: 'Fast' }, tier)).toBe(false);
        expect(matchesSettingFilters({ ...row, serviceTier: 'fast-preview' }, tier)).toBe(false);
        expect(matchesSettingFilters({ ...row, serviceTier: 'standard' }, model)).toBe(true);
        expect(matchesSettingFilters({ ...row, serviceTier: 'standard' }, fields)).toBe(false);
        expect(matchesSettingFilters({ ...row, flavor: 'agy' }, fields)).toBe(false);
        expect(matchesSettingFilters({ ...row, flavor: 'agy', effort: 'xhigh' }, fields)).toBe(true);
        expect(matchesSettingFilters({ ...row, modelReasoningEffort: 'high' }, fields)).toBe(false);
    });

    test('existing directory, title, worktree and scratch matches survive', () => {
        const owner = { name: 'My repo', path: 'D:/Root' };
        const item = { ...row, title: '改布局', path: 'D:/Branch', basePath: 'D:/Main' };
        for (const term of ['repo', 'ROOT', '布局', 'branch', 'main', '']) expect(matchesSession(item, owner, term)).toBe(true);
        expect(matchesSession(item, owner, '未归类')).toBe(false);
        expect(matchesSession(item, null, '未归类')).toBe(true);
        expect(matchesSession({ ...row, workspaceKind: 'scratch' }, null, '自由对话')).toBe(true);
    });

    test('path search accepts both Windows separators without rewriting titles or model names', () => {
        const owner = { name: '展示目录', path: 'D:\\team\\demo' };
        const item = { title: 'one/two', path: '//server/share/work', basePath: 'd:/team/demo', model: 'vendor/main' };
        for (const term of ['D:/TEAM/demo/', 'd:\\team/demo', 'd:/team\\demo\\']) {
            expect(matchesDirectory(owner, term)).toBe(true);
            expect(matchesSession(item, null, term)).toBe(true);
        }
        expect(matchesSession(item, null, '\\\\SERVER\\share\\work\\')).toBe(true);
        expect(matchesDirectory({ path: 'D:/team/demo-copy' }, 'D:/team/demo/')).toBe(false);
        expect(matchesSession(item, owner, 'one\\two')).toBe(false);
        expect(matchesSession(item, owner, 'vendor\\main')).toBe(false);
        expect(matchesSession(item, owner, 'vendor/main')).toBe(true);
    });
});

test('only substantive unarchived windows enter task counts, including disconnected work', () => {
    const lost = { active: false, pendingCount: 6, hasConversationContent: false };
    const stub = { active: false, hasConversationContent: false };
    const scheduled = { ...stub, futureScheduledMessageCount: 1 };
    const job = { ...stub, backgroundTaskCount: 1 };
    const idle = { active: true };
    const rows = [stub, lost, scheduled, job, { active: true, lifecycleState: 'archived' }, idle];
    expect(filterWindows(rows, 'history')).toEqual({
        counts: { all: 4, pending: 0, running: 0, history: 4 },
        focusCounts: { pinned: 0, background: 1, scheduled: 1 },
        rows: [lost, scheduled, job, idle]
    });
    expect(sessionDisplayStatus({ active: false, pendingRequestsCount: 6 }).label).toBe('待核对');
});

test('quick filters count windows, combine with phase, and exclude archived and empty sessions', () => {
    const waiting = { active: true, pendingCount: 4, pinned: true, backgroundTaskCount: 3 };
    const running = { active: true, thinking: true, pinned: true, futureScheduledMessageCount: 2 };
    const stopped = { active: false, backgroundTaskCount: 2, futureScheduledMessageCount: 1 };
    const ignored = [{ ...running, lifecycleState: 'archived' }, { active: false, pinned: true }];
    const sessions = [waiting, running, stopped, ...ignored];
    expect(filterWindows(sessions, 'all', 'pinned')).toEqual({
        counts: { all: 2, pending: 1, running: 1, history: 0 },
        focusCounts: { pinned: 2, background: 2, scheduled: 2 },
        rows: [waiting, running]
    });
    expect(filterWindows(sessions, 'running', 'background')).toEqual({
        counts: { all: 2, pending: 1, running: 0, history: 1 },
        focusCounts: { pinned: 1, background: 0, scheduled: 1 },
        rows: []
    });
    expect(filterWindows(sessions, 'history', 'scheduled')).toEqual({
        counts: { all: 2, pending: 0, running: 1, history: 1 },
        focusCounts: { pinned: 0, background: 1, scheduled: 1 },
        rows: [stopped]
    });
});

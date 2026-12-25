import { describe, expect, test } from 'bun:test';
import {
    deviceDisplayName,
    healthSummary,
    filterWindows,
    pairingMode,
    sanitizeDeviceModel,
    sessionDisplayStatus
} from './logic.js';

describe('desktop ui/logic pure helpers (v0.10.0)', () => {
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
    expect(filterWindows(sessions, 'pending')).toEqual({ counts: { all: 3, pending: 1, running: 1, history: 1 }, rows: [ask] });
    expect(filterWindows(sessions, 'running').rows).toEqual([run]);
    expect(sessionDisplayStatus({ active: true, pendingRequestsCount: 1, pendingRequestKinds: ['input'] }).label).toBe('等待回答');
});

test('only substantive unarchived windows enter task counts, including disconnected work', () => {
    const lost = { active: false, pendingCount: 6, hasConversationContent: false };
    const stub = { active: false, hasConversationContent: false };
    const scheduled = { ...stub, futureScheduledMessageCount: 1 };
    const job = { ...stub, backgroundTaskCount: 1 };
    const idle = { active: true };
    const rows = [stub, lost, scheduled, job, { active: true, lifecycleState: 'archived' }, idle];
    expect(filterWindows(rows, 'history')).toEqual({
        counts: { all: 4, pending: 0, running: 0, history: 4 }, rows: [lost, scheduled, job, idle]
    });
    expect(sessionDisplayStatus({ active: false, pendingRequestsCount: 6 }).label).toBe('待核对');
});

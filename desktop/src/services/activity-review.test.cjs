const { describe, expect, test } = require('bun:test');
const { Controller } = require('../controller.cjs');
const { loadActivityReview, summarizeActivity } = require('./activity-review.cjs');
const { response } = require('../../../shared/fixtures/activity/turns-and-waits.json');

const DAY = 86_400_000;
const span = (start, end) => ({ start, end });
const sample = (turns, waits = []) => ({ id: 's1', turns, waits });
const review = (payload) => summarizeActivity(payload, payload);
const controller = (api) => ({
    phase: 'running', origin: 'http://127.0.0.1:12345', startedAt: 234,
    token: 'cli-private', managerToken: 'manager-private', jwt: 'before-refresh',
    config: { cloudflaredToken: 'tunnel-private' }, api
});

describe('desktop activity review', () => {
    test('Hub day and week windows keep valid mixed waits when another request has an unusable timestamp', async () => {
        const { Store } = await import('../../../hub/src/store/index.ts');
        const { getAgentActivity } = await import('../../../hub/src/sync/activityService.ts');
        const until = response.until;
        const now = until - 100;
        const done = (tool, createdAt, completedAt) => ({ tool, arguments: {}, status: 'approved', createdAt, completedAt });
        for (const days of [1, 7]) {
            const store = new Store(':memory:');
            try {
                const since = until - days * DAY;
                const session = store.sessions.getOrCreateSession('review', { host: 'sample', path: 'D:/demo' }, {
                    requests: {
                        active: { tool: 'AskUserQuestion', arguments: {}, createdAt: now - 400 },
                        unplaceable: { tool: 'Edit', arguments: {}, createdAt: since + 0.5 }
                    },
                    completedRequests: {
                        expired: done('Edit', since - 500, since),
                        left: done('AskUserQuestion', since - 500, since + 300),
                        approval: done('Edit', since + 200, since + 500),
                        gap: done('Edit', since + 1_000, now - 1_000),
                        last: done('Edit', now - 600, now - 300),
                        future: done('Edit', now, until + 500),
                        fractional: done('Edit', now - 800, now - 100.25),
                        unsafe: done('Edit', since + 850, Number.MAX_SAFE_INTEGER + 1)
                    }
                }, 'default');
                store.turns.open(session.id, 'default', since - 100, 'agent');
                store.turns.close(session.id, since + 1_000, 'idle');
                store.turns.open(session.id, 'default', since + 1_200.5, 'agent');
                store.turns.close(session.id, since + 1_300, 'idle');
                store.turns.open(session.id, 'default', now - 1_000, 'hub_prompt');
                const raw = getAgentActivity(store, 'default', since, until, now);
                const report = review(JSON.parse(JSON.stringify(raw)));
                expect(raw.sessions[0].waits.map(wait => wait.start)).toEqual([since - 500, since + 200, now - 600, now - 400]);
                expect(report.totals).toEqual({ activeMs: 900, waitMs: 1_100, turnCount: 2 });
                expect(report.sessions[0].turns).toEqual([
                    { start: now - 1_000, end: now, open: true, activeMs: 400, waitMs: 600, waitKinds: ['permission', 'input'] },
                    { start: since, end: since + 1_000, open: false, activeMs: 500, waitMs: 500, waitKinds: ['permission', 'input'] }
                ]);
            } finally {
                store.close();
            }
        }
    });

    test('shares the Android window, time and wait results for the Hub fixture', () => {
        const report = review(response);
        expect(report).toMatchObject({
            offline: false, since: response.since, until: response.until, generatedAt: response.generatedAt,
            totals: { activeMs: 6_000, waitMs: 4_000, turnCount: 3 }
        });
        expect(report.sessions.map(row => [row.id, row.activeMs, row.waitMs, row.open])).toEqual([
            ['session-1', 4_000, 4_000, true], ['session-2', 2_000, 0, false]
        ]);
        expect(report.sessions[0]).toMatchObject({
            title: '核对改动', path: 'D:/demo', flavor: 'codex', machineName: '工作电脑',
            lastActivityAt: response.until, turnCount: 2,
            turns: [
                { start: response.until - 3_000, end: response.until, open: true, activeMs: 2_000, waitMs: 1_000 },
                { start: response.since, end: response.since + 5_000, open: false, activeMs: 2_000, waitMs: 3_000 }
            ]
        });
        expect(report.sessions[1].title).toBeTruthy();
        expect(report.sessions.map(row => row.machineIndex)).toEqual([1, null]);
        expect(report.sessions[0].turns.map(turn => turn.waitKinds)).toEqual([['permission'], ['permission', 'input']]);
        expect(report.sessions[1].turns[0].waitKinds).toEqual([]);
        expect(JSON.stringify(report)).not.toMatch(/AskUserQuestion|Bash|Edit|tool/);
    });

    test('labels anonymous windows once by report order and suppresses identifiers without eating real titles', () => {
        const entry = (id, end, fields) => ({ ...sample([span(1, end)]), id, ...fields });
        const sessions = [
            entry('session-secret', 4, { title: '窗口 session-', path: 'C:/' }),
            entry('recent', 8, { title: null, path: 'D:/private/demo/' }),
            entry('build', 6, { machineId: 'a', machineName: 'Laptop', title: 'Build UI (2) 2026/12/26' }),
            entry('middle', 5, { machineId: 'device-a', machineName: 'device-a', title: '来自 device-a' }),
            entry('older', 3, { agentSessionId: 'native-123', title: '检查 native-123' }),
            entry('oldest', 2, { title: '更新 D:\\private\\demo' })
        ];
        const report = review({ since: 0, until: 10, generatedAt: 10, sessions });
        expect(report.sessions.map(row => row.title)).toEqual([
            'demo', 'Build UI (2) 2026/12/26', '窗口 3', '窗口 4', '窗口 5', '窗口 6'
        ]);
        expect(report.sessions[0]).toMatchObject({ directoryName: 'demo', generatedTitle: true });
        expect(report.sessions[1].machineName).toBe('Laptop');
        expect(report.sessions[2].machineName).toBeNull();
        expect(JSON.stringify(report)).not.toMatch(/device-a|native-123|窗口 session-/);
    });

    test('groups by machine id only inside one report without exposing ids or guessing from a shared name', () => {
        const session = { ...sample([span(1, 10)]), path: 'D:/demo', machineName: '同名电脑' };
        const snapshot = ids => review({
            since: 0, until: 20, generatedAt: 20,
            sessions: ids.map((machineId, i) => ({ ...session, id: String(i), machineId }))
        }).sessions;
        const first = snapshot(['device-a', 'device-b', 'device-a', '', null, ' device-a', 'Bearer credential']);
        expect(first.map(row => row.machineIndex)).toEqual([1, 2, 1, null, null, null, null]);
        expect(JSON.stringify(first)).not.toMatch(/machineId|device-a|device-b|credential/);
        expect(snapshot(['device-b', 'device-a']).map(row => row.machineIndex)).toEqual([1, 2]);
    });

    test('measures only the union per session while keeping all overlapping turns inspectable', () => {
        const row = sample(
            [span(10, 60), span(40, 80), span(15, 35), span(80, 120)],
            [span(55, 95), span(20, 55), span(17, 24)]
        );
        const result = review({ since: 10, until: 100, generatedAt: 150, sessions: [row, { ...row, id: 'a' }] });
        expect(result.sessions.map(s => s.id)).toEqual(['a', 's1']);
        expect(result.sessions[0]).toMatchObject({ activeMs: 12, waitMs: 78, turnCount: 4, open: true });
        expect(result.sessions[0].turns.map(t => [t.end, t.waitMs])).toEqual([[100, 15], [80, 40], [60, 43], [35, 18]]);
        expect(result.totals).toEqual({ activeMs: 24, waitMs: 156, turnCount: 8 });
    });

    test('clips to the requested interval and observed time and skips empty turns and gaps', () => {
        const row = sample(
            [span(100, 200), span(340, null), span(420, 460), span(220, 220), span(250, 230)],
            [span(325, 365), span(160, 180), span(175, 215), span(235, 250), span(380, null), span(405, null)]
        );
        const report = summarizeActivity(
            { since: 0, until: 450, generatedAt: 400, sessions: [row] }, { since: 150, until: 420 }
        );
        expect(report).toMatchObject({ since: 150, until: 400, totals: { activeMs: 25, waitMs: 85, turnCount: 2 } });
        expect(report.sessions[0].turns[0]).toEqual({
            start: 340, end: 400, open: true, activeMs: 15, waitMs: 45, waitKinds: ['other']
        });
        const earlier = summarizeActivity(
            { since: 0, until: 450, generatedAt: 500, sessions: [row] }, { since: 200, until: 340 }
        );
        expect(earlier.sessions).toEqual([]);
    });

    test('shows only the clipped wait kinds intersecting each turn without carrying expired kinds forward', () => {
        const wait = (start, end, kind) => ({ start, end, kind, tool: 'private-tool', arguments: { value: 'private' } });
        const row = sample(
            [span(20, 80), span(0, 30), span(30, 45), span(45, 50), span(60, 65), span(70, 91), span(88, null)],
            [
                wait(89, null, 'input'), wait(35, 40, 'input'), wait(16, 29, 'input'), wait(19, 20, 'permission'),
                wait(30, 45, 'private-kind'), wait(35, 36, 'permission'), wait(50, 60, 'permission'),
                wait(59, 60, '__proto__'), wait(95, null, 'permission'), wait(77, 77, 'other')
            ]
        );
        const result = summarizeActivity({ since: 0, until: 110, generatedAt: 95, sessions: [row] }, { since: 20, until: 100 });
        expect(result.totals).toEqual({ activeMs: 35, waitMs: 40, turnCount: 7 });
        expect(result.sessions[0].turns.map(t => [t.end, t.waitMs, ...t.waitKinds])).toEqual([
            [95, 6, 'input'], [91, 2, 'input'], [80, 34, 'permission', 'input', 'other'], [65, 0], [50, 0],
            [45, 15, 'permission', 'input', 'other'], [30, 9, 'input']
        ]);
        expect(JSON.stringify(result)).not.toMatch(/private|__proto__|arguments|tool/);
    });

    test('classifies a full 50,000-interval report of alternating disjoint waits and turns', () => {
        const count = 25_000;
        const turns = Array.from({ length: count }, (_, i) => span(i * 4, i * 4 + 3));
        const waits = turns.map(({ start }, i) => ({
            start: start + 1, end: start + 2, kind: i % 2 ? 'input' : 'permission'
        })).reverse();
        const result = review({ since: 0, until: count * 4, generatedAt: count * 4, sessions: [sample(turns, waits)] });
        expect(result.totals).toEqual({ activeMs: count * 2, waitMs: count, turnCount: count });
        const inspected = result.sessions[0].turns;
        expect(inspected).toHaveLength(count);
        expect(inspected.every((turn, i) => turn.waitKinds.length === 1 &&
            turn.waitKinds[0] === (i % 2 ? 'permission' : 'input') && turn.waitMs === 1)).toBe(true);
    });

    test('agrees with a millisecond-by-millisecond count for mixed open, empty and intersecting spans', () => {
        let seed = 27;
        function random(n) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed % n;
        }
        const intervals = () => Array.from({ length: random(12) }, () => span(
            random(71) - 10, random(8) === 0 ? null : random(71) - 10
        ));
        for (let i = 0; i < 300; i++) {
            const row = sample(intervals(), intervals());
            const kinds = ['permission', 'input', 'other'];
            for (const wait of row.waits) wait.kind = kinds[random(3)];
            const report = review({ since: 5, until: 50, generatedAt: 45, sessions: [row] });
            let activeMs = 0, waitMs = 0;
            for (let t = 5; t < 45; t++) {
                const contains = interval => interval.start <= t && t < (interval.end ?? 45);
                if (!row.turns.some(contains)) continue;
                if (row.waits.some(contains)) waitMs++;
                else activeMs++;
            }
            expect([report.totals.activeMs, report.totals.waitMs]).toEqual([activeMs, waitMs]);
            for (const turn of report.sessions[0]?.turns ?? []) {
                const expected = kinds.filter(kind => row.waits.some(wait => wait.kind === kind &&
                    Math.max(wait.start, turn.start) < Math.min(wait.end ?? 45, turn.end)));
                expect(turn.waitKinds).toEqual(expected);
            }
        }
    });

    test('accepts two explicit ranges and uses a single local GET without taking a URL or timestamps from IPC', async () => {
        const calls = [];
        const host = controller(async (...args) => {
            calls.push(args);
            return response;
        });
        for (const invalid of ['30d', '', '/api/activity', null, undefined, { range: '24h' }]) {
            await expect(Controller.prototype.activityReview.call(host, invalid)).rejects.toThrow('请选择');
        }
        expect(calls).toEqual([]);
        for (const range of ['24h', '7d']) await loadActivityReview(host, range, response.until);
        expect(calls.map(([url]) => url)).toEqual([
            '/api/activity?since=' + (response.until - DAY) + '&until=' + response.until,
            '/api/activity?since=' + response.since + '&until=' + response.until
        ]);
        for (const [, body, method, limits] of calls) {
            expect(body).toBeUndefined();
            expect(method).toBe('GET');
            expect(limits.signal).toBeInstanceOf(AbortSignal);
            expect(limits.maxResponseBytes).toBe(8 * 1024 * 1024);
        }
    });

    test('omits raw tools, credentials, arbitrary URLs and diagnostic fields even across a JWT refresh', async () => {
        const host = controller(async () => {
            host.jwt = 'after-refresh';
            return {
                ...response, token: 'cli-private',
                sessions: [
                    {
                        ...response.sessions[0], title: 'before-refresh', command: 'private-command',
                        path: 'D:/tunnel-private', machineName: 'manager-private', host: 'https://external.example/',
                        flavor: 'after-refresh', waits: [{ ...span(response.since, null), arguments: 'private-input' }]
                    },
                    { ...response.sessions[1], title: 'Bearer private-key', path: 'https://example.org', host: 'token=abc' }
                ]
            };
        });
        const report = await loadActivityReview(host, '7d', response.until);
        expect(report.sessions).toHaveLength(2);
        expect(JSON.stringify(report)).not.toMatch(/private|https:|thread-1|refresh|Bearer|token=|arguments|command/);
        expect(report.sessions[0]).toMatchObject({ machineName: null, path: null, flavor: null });
    });

    test('stays offline without a running local connection and discards responses after restart', async () => {
        let calls = 0;
        const host = controller(async () => {
            calls++;
            host.startedAt++;
            return response;
        });
        for (const change of [{ phase: 'stopped' }, { jwt: '' }, { origin: 'https://example.org' }]) {
            expect((await loadActivityReview({ ...host, ...change }, '24h')).offline).toBe(true);
        }
        expect(calls).toBe(0);
        expect(await loadActivityReview(host, '7d', response.until)).toMatchObject({
            offline: true, sessions: [], totals: { activeMs: 0, waitMs: 0, turnCount: 0 }
        });
        expect(calls).toBe(1);
        host.api = async () => {
            host.hostProcess = { pid: 2 };
            return response;
        };
        expect((await loadActivityReview(host, '7d', response.until)).offline).toBe(true);
    });

    test('reports unusable or excessive responses without exposing a raw server error or partial totals', async () => {
        const host = controller(async () => { throw new Error('https://example.org/?token=private'); });
        await expect(loadActivityReview(host, '24h')).rejects.toThrow('未能读取电脑执行记录，请检查本机服务后重试。');
        expect(() => review({ ...response, sessions: 'not an array' })).toThrow('格式');
        expect(() => review({ ...response, sessions: [sample([span('0', null)])] })).toThrow('格式');
        expect(() => review({ ...response, sessions: Array(2).fill(response.sessions[0]) })).toThrow('格式');
        expect(review({ ...response, sessions: [{ ...response.sessions[0], id: ' session-1' }] }).sessions).toEqual([]);
        expect(() => review({ ...response, sessions: Array(2_001).fill(response.sessions[0]) })).toThrow('过多');
        expect(() => review({ ...response, sessions: [sample([], Array(50_001).fill(span(0, 1)))] })).toThrow('过多');
    });
});

const { describe, expect, test } = require('bun:test');
const http = require('node:http');
const { Controller } = require('../controller.cjs');
const { HubClient } = require('../runtime/hub-client.cjs');
const { cancelActivityReview, loadActivityReview } = require('./activity-review.cjs');
const { response } = require('../../../shared/fixtures/activity/turns-and-waits.json');

const LIMIT = 8 * 1024 * 1024;
const encoded = Buffer.from(JSON.stringify(response));
const json = { 'Content-Type': 'application/json' };

async function loopback(serve, verify) {
    const server = http.createServer(serve);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const host = {
        phase: 'running', origin: 'http://127.0.0.1:' + server.address().port,
        startedAt: 1, token: 'test-cli', jwt: 'test-before', managerToken: 'test-manager',
        api: Controller.prototype.api
    };
    host.hubClient = new HubClient({
        getOrigin: () => host.origin, getManagerToken: () => host.managerToken,
        getJwt: () => host.jwt, setJwt: jwt => { host.jwt = jwt; }
    });
    try {
        await verify(host);
    } finally {
        cancelActivityReview(host);
        await new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        });
    }
}

async function withReviewPage(run) {
    const previous = globalThis.window;
    globalThis.window ??= {};
    try {
        const { state } = await import('../ui/store.js');
        const { requestReview, reviewHtml, setReviewDirectory } = await import('../ui/pages/activity.js');
        const { Handoff } = await import('../ui/pages/handoff.js');
        const original = state.activityReview;
        try {
            await run({ state, requestReview, reviewHtml, setReviewDirectory, Handoff });
        } finally {
            state.activityReview = original;
        }
    } finally {
        if (previous === undefined) delete globalThis.window;
    }
}

describe('desktop review loopback reads', () => {
    test('carries a real sanitized review through exact directory selection, wait labels and anonymous handoff', async () => {
        const [main, unknown] = response.sessions;
        const recorded = { ...unknown, path: main.path, machineName: main.machineName, machineId: main.machineId };
        const body = JSON.stringify({
            ...response,
            sessions: [
                { ...main, command: 'private-command', waits: main.waits.map(wait => ({ ...wait, arguments: 'private-input' })) },
                unknown,
                { ...recorded, id: 'same', path: 'd:\\DEMO\\', title: 'test-manager' },
                { ...recorded, id: 'nested', path: 'D:/demo/nested' },
                { ...recorded, id: 'elsewhere', machineId: 'studio-two' }
            ]
        });
        const requests = [];
        await loopback((req, res) => {
            requests.push([req.method, req.url, req.headers.authorization]);
            res.writeHead(200, json);
            res.end(body);
        }, host => withReviewPage(async ({ state, requestReview, reviewHtml, setReviewDirectory, Handoff }) => {
            const read = async range => structuredClone(await loadActivityReview(host, range, response.until));
            expect(await requestReview('7d', read)).toBe(true);
            const view = state.activityReview;
            expect(view.status).toBe('ready');
            const report = view.result;
            expect(report.totals).toEqual({ activeMs: 12_000, waitMs: 4_000, turnCount: 6 });
            expect(JSON.stringify(report)).not.toMatch(/private|test-manager|studio|thread-1|AskUserQuestion|Bash|Edit|arguments|tool/);
            expect(setReviewDirectory(view, unknown.id)).toBe(false);
            expect(setReviewDirectory(view, main.id)).toBe(true);
            view.detailId = main.id;
            const html = reviewHtml(view, '', []);
            expect(Array.from(html.matchAll(/data-review-row="([^"]+)"/g), match => match[1])).toEqual([main.id, 'same']);
            expect(Array.from(html.matchAll(/class="metric-val">([^<]+)/g), match => match[1])).toEqual(['6 秒', '4 秒', '3 轮']);
            expect(Array.from(html.matchAll(/class="review-wait-kind">([^<]+)/g), match => match[1])).toEqual(['审批', '审批', '回答']);
            const writes = [];
            const handoff = new Handoff(() => ({ report, directoryId: view.directoryId, search: '' }), text => {
                writes.push(text);
                return { copied: true };
            });
            handoff.open();
            const { text } = handoff.preview;
            expect(text).toContain('2 个窗口 · 执行 6 秒 · 等待 4 秒 · 3 轮');
            expect(text).not.toMatch(/核对改动|工作电脑|demo|studio|session-|same|审批|回答|permission|input|test-manager|private/i);
            expect(await handoff.confirm(text)).toBe(true);
            expect(writes).toEqual([text]);
            expect(requests).toEqual([['GET', '/api/activity?since=' + response.since + '&until=' + response.until, 'Bearer test-before']]);
        }));
    });

    test('recovers from a read failure and keeps the latest range through delayed delivery and an interrupted stream', async () => {
        const streaming = Promise.withResolvers();
        const closed = Promise.withResolvers();
        const queries = [];
        await loopback((req, res) => {
            queries.push(req.url);
            if (queries.length === 1) {
                res.writeHead(503, json);
                return res.end('{"error":"private-host-error"}');
            }
            res.writeHead(200, json);
            if (queries.length === 3) {
                res.once('close', closed.resolve);
                res.write(encoded.subarray(0, 60));
                streaming.resolve();
                return;
            }
            res.end(encoded);
        }, host => withReviewPage(async ({ state, requestReview, reviewHtml }) => {
            const read = range => loadActivityReview(host, range, response.until);
            await requestReview('7d', read);
            expect(state.activityReview.status).toBe('error');
            expect(reviewHtml(state.activityReview, '', [])).not.toContain('private');

            // A completed service response can still be queued for delivery to the renderer.
            const release = Promise.withResolvers();
            const completed = read('7d');
            const delayed = requestReview('7d', () => Promise.all([completed, release.promise]).then(([report]) => report));
            try {
                expect((await completed).totals.turnCount).toBe(3);
                const interrupted = requestReview('7d', read);
                await streaming.promise;
                expect(await requestReview('24h', read)).toBe(true);
                expect(await interrupted).toBe(false);
                await closed.promise;
                const current = state.activityReview;
                expect(current).toMatchObject({ range: '24h', status: 'ready', directoryId: null });
                expect(current.result.totals).toEqual({ activeMs: 2_000, waitMs: 1_000, turnCount: 1 });
                release.resolve();
                expect(await delayed).toBe(false);
                expect(state.activityReview).toBe(current);
                const html = reviewHtml({ ...current, detailId: 'session-1' }, '', []);
                expect(html).toContain('审批');
                expect(html).not.toMatch(/回答|session-2|private/);
                expect(queries).toHaveLength(4);
                expect(queries.at(-1)).toBe('/api/activity?since=' + (response.until - 86_400_000) + '&until=' + response.until);
            } finally {
                release.resolve();
                await delayed;
            }
        }));
    });

    test('refuses excessive Content-Length before the server finishes and closes the stream', async () => {
        const closed = Promise.withResolvers();
        await loopback((_req, res) => {
            res.once('close', closed.resolve);
            res.writeHead(200, { ...json, 'Content-Length': LIMIT + 1 });
            res.write('private');
        }, async host => {
            await expect(loadActivityReview(host, '7d', response.until, 2_000)).rejects.toThrow('执行记录过多');
            await closed.promise;
        });
    });

    test('counts streamed bytes without Content-Length and does not impose that limit on another request', async () => {
        const closed = Promise.withResolvers();
        await loopback((req, res) => {
            if (req.url === '/api/sessions') {
                res.writeHead(200, json);
                res.end(encoded);
                return;
            }
            res.once('close', closed.resolve);
            res.writeHead(200, { ...json, 'Transfer-Encoding': 'chunked' });
            res.write('a'.repeat(30));
            res.write('字');
        }, async host => {
            await expect(host.api('/api/activity', undefined, 'GET', {
                signal: AbortSignal.timeout(2_000), maxResponseBytes: 32
            })).rejects.toMatchObject({ code: 'ERR_RESPONSE_TOO_LARGE' });
            await closed.promise;
            expect(await host.api('/api/sessions')).toEqual(response);
        });
    });

    test('allows a complete body exactly at the limit and retains multibyte titles', async () => {
        await loopback((_req, res) => {
            res.writeHead(200, { ...json, 'Content-Length': LIMIT });
            res.write(encoded);
            res.end(Buffer.alloc(LIMIT - encoded.byteLength, 32));
        }, async host => {
            const report = await loadActivityReview(host, '7d', response.until);
            expect(report.sessions[0].title).toBe('核对改动');
            expect(report.totals).toEqual({ activeMs: 6_000, waitMs: 4_000, turnCount: 3 });
        });
    });

    test('assembles a growing chunked body with UTF-8 split across fragments', async () => {
        await loopback((_req, res) => {
            const split = encoded.indexOf('核对改动') + 1;
            res.writeHead(200, { ...json, 'Transfer-Encoding': 'chunked' });
            res.write(encoded.subarray(0, split));
            setImmediate(() => {
                res.write(encoded.subarray(split));
                res.end(Buffer.alloc(180_000, 32));
            });
        }, async host => {
            const report = await loadActivityReview(host, '7d', response.until);
            expect(report.sessions[0].title).toBe('核对改动');
        });
    });

    test('applies the same read limit after a 401 and a single manager refresh', async () => {
        const received = [];
        await loopback((req, res) => {
            received.push([req.url.split('?')[0], req.headers.authorization]);
            if (req.url === '/api/manager/auth') {
                res.writeHead(200, json);
                res.end('{"token":"test-new"}');
            } else if (received.length === 1) {
                res.writeHead(401, json);
                res.end('{}');
            } else {
                res.writeHead(200, { ...json, 'Content-Length': LIMIT + 1 });
                res.write('private');
            }
        }, async host => {
            await expect(loadActivityReview(host, '7d', response.until, 2_000)).rejects.toThrow('执行记录过多');
            expect(received).toEqual([
                ['/api/activity', 'Bearer test-before'],
                ['/api/manager/auth', 'Bearer test-before'],
                ['/api/activity', 'Bearer test-new']
            ]);
        });
    });

    test('cancelling a review abandons its retry without cancelling the shared manager refresh', async () => {
        const refreshing = Promise.withResolvers();
        let activityReads = 0;
        await loopback((req, res) => {
            if (req.url === '/api/manager/auth') return refreshing.resolve(res);
            if (req.url === '/api/sessions' && req.headers.authorization === 'Bearer test-new') {
                res.writeHead(200, json);
                return res.end('{"sessions":[]}');
            }
            activityReads++;
            res.writeHead(401, json);
            res.end('{}');
        }, async host => {
            const review = loadActivityReview(host, '7d', response.until);
            const manager = await refreshing.promise;
            const refresh = host.hubClient.refreshingManager;
            cancelActivityReview(host);
            expect((await review).offline).toBe(true);
            manager.writeHead(200, json);
            manager.end('{"token":"test-new"}');
            await refresh;
            expect(await host.api('/api/sessions')).toEqual({ sessions: [] });
            expect(activityReads).toBe(1);
        });
    });

    test('an old pending manager response cannot replace the credentials of a restarted service', async () => {
        const refreshing = Promise.withResolvers();
        await loopback((req, res) => {
            if (req.url === '/api/manager/auth') return refreshing.resolve(res);
            res.writeHead(401, json);
            res.end('{}');
        }, async host => {
            const review = loadActivityReview(host, '7d', response.until);
            const manager = await refreshing.promise;
            const refresh = host.hubClient.refreshingManager;
            cancelActivityReview(host);
            host.startedAt++;
            host.jwt = 'test-after-restart';
            manager.writeHead(200, json);
            manager.end('{"token":"test-outdated"}');
            await refresh;
            expect((await review).offline).toBe(true);
            expect(host.jwt).toBe('test-after-restart');
        });
    });

    test('rejects a truncated body even when the received prefix is valid JSON', async () => {
        await loopback((_req, res) => {
            res.writeHead(200, { ...json, 'Content-Length': encoded.byteLength + 1 });
            res.write(encoded);
            setImmediate(() => res.destroy());
        }, async host => {
            await expect(loadActivityReview(host, '7d', response.until, 2_000))
                .rejects.toThrow('未能读取电脑执行记录，请检查本机服务后重试。');
        });
    });

    test('bounds a stalled body by the review deadline without passing through raw data', async () => {
        const closed = Promise.withResolvers();
        await loopback((_req, res) => {
            res.once('close', closed.resolve);
            res.writeHead(200, json);
            res.write('private');
        }, async host => {
            await expect(loadActivityReview(host, '7d', response.until, 800)).rejects.toThrow('读取执行记录超时');
            await closed.promise;
        });
    });

    test('a newer review releases the previous socket and a host restart cancels the new one', async () => {
        const pending = Array.from({ length: 2 }, () => ({
            started: Promise.withResolvers(), closed: Promise.withResolvers()
        }));
        let count = 0;
        await loopback((_req, res) => {
            const { started, closed } = pending[count++];
            res.once('close', closed.resolve);
            res.writeHead(200, json);
            res.write('private');
            started.resolve();
        }, async host => {
            const first = loadActivityReview(host, '7d', response.until);
            await pending[0].started.promise;
            const second = loadActivityReview(host, '24h', response.until);
            await pending[1].started.promise;
            expect((await first).offline).toBe(true);
            await pending[0].closed.promise;
            host.hostSupervisor = { scheduleAutoRestart: () => null };
            Controller.prototype.triggerHostCrashRecovery.call(host, 1);
            expect((await second).offline).toBe(true);
            await pending[1].closed.promise;
        });
    });
});

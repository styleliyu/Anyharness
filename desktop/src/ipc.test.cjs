const { describe, expect, test } = require('bun:test');
const fs = require('node:fs');
const path = require('node:path');
const {
    DEFAULT_AGY_CDP_PORT,
    FORBIDDEN_CHROME_PORT,
    validateCdpPort,
    buildAntigravityBridgeArgs,
    isAntigravityProcessRunning,
    launchAntigravityWithBridge,
    relaunchAntigravityWithBridge
} = require('./services/antigravityBridge.cjs');

describe('desktop ipc.cjs launcher hygiene', () => {
    test('spawnDetached hides windows by default and awaits spawn event before resolving', () => {
        const src = fs.readFileSync(path.join(__dirname, 'main', 'ipc.cjs'), 'utf8');
        expect(src).toContain("child.once('spawn'");
        expect(src).toContain("child.once('error'");
        expect(src).toContain('windowsHide: !showWindow');
        expect(src).not.toContain("'code.cmd'");
        expect(src).toContain("'launch-antigravity-bridge'");
        expect(src).not.toMatch(/taskkill/i);
    });
});

describe('Antigravity Desktop CDP bridge launcher & single-instance lock guard (v0.13.0 Stage 1)', () => {
    test('defaults to port 9333 and rejects forbidden Chrome port 9222', async () => {
        expect(DEFAULT_AGY_CDP_PORT).toBe(9333);
        expect(validateCdpPort().port).toBe(9333);
        expect(validateCdpPort(FORBIDDEN_CHROME_PORT).ok).toBe(false);

        const res = await launchAntigravityWithBridge({
            port: 9222,
            spawnFn: async () => { throw new Error('must not spawn on 9222'); }
        });
        expect(res.ok).toBe(false);
        expect(res.status).toBe('invalid_port');
        expect(res.message).toContain('9222');
    });

    test('detects Windows single-instance lock (Antigravity.exe already running) without killing or spawning', async () => {
        const spawnCalls = [];
        const execCalls = [];
        const mockExecFile = (cmd, args, _opts, cb) => {
            execCalls.push({ cmd, args });
            cb(null, '"Antigravity.exe","14280","Console","1","195,212 K"\r\n', '');
        };
        const closedFetch = async () => { throw new Error('ECONNREFUSED'); };

        const running = await isAntigravityProcessRunning({ platform: 'win32', execFileFn: mockExecFile });
        expect(running).toBe(true);

        const res = await launchAntigravityWithBridge({
            port: 9333,
            directory: 'D:\\AIdeas\\AnyHarness',
            execFileFn: mockExecFile,
            fetchImpl: closedFetch,
            spawnFn: async (cmd, args) => { spawnCalls.push({ cmd, args }); }
        });

        expect(res.ok).toBe(false);
        expect(res.status).toBe('single_instance_locked');
        expect(res.processRunning).toBe(true);
        expect(res.message).toContain('单实例锁');
        expect(res.message).toContain('托盘');
        expect(spawnCalls).toHaveLength(0);
        // RL-6: Strictly never invokes taskkill
        expect(execCalls.some(c => /taskkill/i.test(c.cmd))).toBe(false);
    });

    test('rejects port occupied by regular Chrome rather than Electron host', async () => {
        const chromeFetch = async (url) => ({
            ok: true,
            status: 200,
            json: async () => (String(url).includes('/json/version')
                ? { Browser: 'Chrome/134.0.6998.89', 'User-Agent': 'Mozilla/5.0 Chrome/134.0.6998.89' }
                : [])
        });

        const res = await launchAntigravityWithBridge({
            port: 9333,
            fetchImpl: chromeFetch,
            spawnFn: async () => { throw new Error('must not spawn when Chrome occupies port'); }
        });

        expect(res.ok).toBe(false);
        expect(res.status).toBe('port_conflict_chrome');
        expect(res.message).toContain('Chrome');
    });

    test('launches Antigravity with strict loopback CDP args and verifies /json/version within 2s', async () => {
        const args = buildAntigravityBridgeArgs({
            directory: 'D:\\AIdeas\\AnyHarness',
            port: 9444,
            disableBackgroundThrottle: true
        });
        expect(args).toEqual([
            '--remote-debugging-port=9444',
            '--remote-debugging-address=127.0.0.1',
            '--disable-renderer-backgrounding',
            'D:\\AIdeas\\AnyHarness'
        ]);

        const argsNoThrottle = buildAntigravityBridgeArgs({
            port: 9333,
            disableBackgroundThrottle: false
        });
        expect(argsNoThrottle).toEqual([
            '--remote-debugging-port=9333',
            '--remote-debugging-address=127.0.0.1'
        ]);

        const spawned = [];
        let versionCallCount = 0;
        const mockExecNotRunning = (_cmd, _args, _opts, cb) => cb(null, 'INFO: No tasks are running.\r\n', '');
        const mockFetch = async (url) => {
            const s = String(url);
            if (s.endsWith('/json/version')) {
                versionCallCount += 1;
                // Call 1 (pre-probe) and call 2 (first poll): not ready yet; call 3: Electron ready!
                if (versionCallCount < 3) throw new Error('ECONNREFUSED');
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        Browser: 'Electron/35.0.0',
                        'User-Agent': 'Mozilla/5.0 Antigravity/2.0 Electron/35.0.0'
                    })
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => [{ id: '1', type: 'page', url: 'app://antigravity/index.html', title: 'Antigravity' }]
            };
        };

        const res = await launchAntigravityWithBridge({
            directory: 'D:\\AIdeas\\AnyHarness',
            port: 9444,
            disableBackgroundThrottle: true,
            execFileFn: mockExecNotRunning,
            fetchImpl: mockFetch,
            existsSyncFn: () => false,
            sleepFn: async () => {},
            pollTimeoutMs: 2000,
            pollIntervalMs: 10,
            spawnFn: async (cmd, launchArgs, cwd) => {
                spawned.push({ cmd, launchArgs, cwd });
            }
        });

        expect(res.ok).toBe(true);
        expect(res.status).toBe('launched_ready');
        expect(res.ready).toBe(true);
        expect(res.port).toBe(9444);
        expect(res.pageCount).toBe(1);
        expect(spawned).toHaveLength(1);
        expect(spawned[0].launchArgs).toEqual([
            '--remote-debugging-port=9444',
            '--remote-debugging-address=127.0.0.1',
            '--disable-renderer-backgrounding',
            'D:\\AIdeas\\AnyHarness'
        ]);
    });

    test('relaunchAntigravityWithBridge enforces confirmation, toggle, port 9222 ban, active turn block, graceful close, and optional force cleanup (RL-4)', async () => {
        // 1. Missing confirmation
        const unconfirmed = await relaunchAntigravityWithBridge({ confirmed: false });
        expect(unconfirmed).toMatchObject({ ok: false, httpStatus: 400, code: 'confirmation_required' });

        // 2. Remote relaunch disabled in desktop settings
        const disabled = await relaunchAntigravityWithBridge({ confirmed: true, allowRemote: false });
        expect(disabled).toMatchObject({ ok: false, httpStatus: 403, code: 'remote_relaunch_disabled' });

        // 3. Forbidden Chrome port 9222
        const badPort = await relaunchAntigravityWithBridge({ confirmed: true, port: 9222 });
        expect(badPort).toMatchObject({ ok: false, httpStatus: 400, code: 'invalid_port' });

        // 4. Active AGY desktop turn blocks unprotected restart
        const activeTurn = await relaunchAntigravityWithBridge({ confirmed: true, port: 9333, hasActiveAgyTurn: true });
        expect(activeTurn).toMatchObject({ ok: false, httpStatus: 409, code: 'agy_turn_active' });

        // 5. Running process refuses graceful exit -> returns requiresForceConfirm without calling /F
        const killCalls = [];
        const hungExec = (cmd, args, _opts, cb) => {
            if (cmd === 'tasklist.exe') {
                cb(null, '"Antigravity.exe","1234","Console","1","100,000 K"\r\n');
                return;
            }
            if (cmd === 'taskkill.exe') {
                killCalls.push(args);
                cb(null, 'SUCCESS');
                return;
            }
            cb(new Error('unexpected'));
        };
        const offlineFetch = async () => { throw new Error('ECONNREFUSED'); };

        const timeoutRes = await relaunchAntigravityWithBridge({
            confirmed: true,
            port: 9333,
            platform: 'win32',
            gracefulTimeoutMs: 20,
            pollIntervalMs: 5,
            sleepFn: async () => {},
            execFileFn: hungExec,
            fetchImpl: offlineFetch,
            spawnFn: async () => {}
        });
        expect(timeoutRes).toMatchObject({
            ok: false,
            httpStatus: 409,
            code: 'graceful_exit_timeout',
            requiresForceConfirm: true
        });
        expect(killCalls).toEqual([['/IM', 'Antigravity.exe']]);

        // 6. Explicit forceHungTray=true escalates to /F /T, then relaunches with 9333 and verifies Electron host
        let running = true;
        let launched = false;
        const escalatedCalls = [];
        const spawned = [];
        const forceExec = (cmd, args, _opts, cb) => {
            if (cmd === 'tasklist.exe') {
                cb(null, running ? '"Antigravity.exe","1234","Console","1","100,000 K"\r\n' : 'INFO: No tasks');
                return;
            }
            if (cmd === 'taskkill.exe') {
                escalatedCalls.push(args);
                if (args.includes('/F')) running = false;
                cb(null, 'SUCCESS');
                return;
            }
            cb(new Error('unexpected'));
        };
        const recoverFetch = async (url) => {
            if (!launched) throw new Error('ECONNREFUSED');
            if (String(url).endsWith('/json/version')) {
                return { ok: true, status: 200, json: async () => ({ Browser: 'Electron/35.0.0' }) };
            }
            return { ok: true, status: 200, json: async () => [{ id: 'p1', type: 'page', url: 'http://127.0.0.1:4000/c/abc' }] };
        };

        const recovered = await relaunchAntigravityWithBridge({
            confirmed: true,
            forceHungTray: true,
            port: 9333,
            platform: 'win32',
            gracefulTimeoutMs: 15,
            forceTimeoutMs: 50,
            pollTimeoutMs: 100,
            pollIntervalMs: 5,
            sleepFn: async () => {},
            execFileFn: forceExec,
            fetchImpl: recoverFetch,
            existsSyncFn: () => false,
            spawnFn: async (cmd, args) => {
                launched = true;
                spawned.push({ cmd, args });
            }
        });
        expect(recovered).toMatchObject({
            ok: true,
            httpStatus: 200,
            ready: true,
            port: 9333,
            forcedCleanupUsed: true
        });
        expect(escalatedCalls).toEqual([
            ['/IM', 'Antigravity.exe'],
            ['/F', '/T', '/IM', 'Antigravity.exe']
        ]);
        expect(spawned[0].args).toContain('--remote-debugging-port=9333');
        expect(spawned[0].args).toContain('--remote-debugging-address=127.0.0.1');
    });
});

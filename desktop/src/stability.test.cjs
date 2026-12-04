const { describe, expect, test } = require('bun:test');
const { EventEmitter } = require('node:events');
const { LogRing } = require('./runtime/log-ring.cjs');
const { PowerGuard } = require('./runtime/power-guard.cjs');
const { HubClient, isManagerRoute } = require('./runtime/hub-client.cjs');
const { HubSupervisor, AUTO_RESTART_BACKOFF_MS, MAX_AUTO_RESTARTS } = require('./runtime/hub-supervisor.cjs');
const { RunnerSupervisor } = require('./runtime/runner-supervisor.cjs');
const { discoverAgents } = require('./services/discovery.cjs');

describe('Desktop Stage 2: LogRing, PowerGuard, Backoff Self-Heal, RL-5 Routing & dsh Discovery', () => {
    test('LogRing caps at 1000 entries, redacts secrets (RL-2), and batches IPC pushes', async () => {
        const ring = new LogRing({
            maxEntries: 50,
            batchIntervalMs: 30,
            getSecrets: () => ['my-super-secret-manager-token']
        });

        const batches = [];
        const unsub = ring.subscribeBatch(batch => batches.push(batch));

        const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig12345';
        for (let i = 0; i < 65; i++) {
            ring.push({
                source: i % 2 === 0 ? 'hub' : 'runner',
                text: `msg-${i} Bearer tok123 ${jwt} ahd.1234.sec999 my-super-secret-manager-token sk-1234567890abcdef12345`
            });
        }

        expect(ring.entries.length).toBe(50);
        const latest = ring.entries[ring.entries.length - 1];
        expect(latest.text).not.toContain('tok123');
        expect(latest.text).not.toContain(jwt);
        expect(latest.text).not.toContain('sec999');
        expect(latest.text).not.toContain('my-super-secret-manager-token');
        expect(latest.text).not.toContain('sk-1234567890abcdef12345');
        expect(latest.text).toContain('[JWT]');
        expect(latest.text).toContain('[HAPI_TOKEN]');
        expect(latest.text).toContain('[凭据已隐藏]');

        await new Promise(resolve => setTimeout(resolve, 60));
        expect(batches.length).toBe(1);
        expect(batches[0].length).toBe(65);

        const hubOnly = ring.query({ source: 'hub' });
        expect(hubOnly.every(e => e.source === 'hub')).toBe(true);

        const bundle = ring.exportRedactedBundle({ appVersion: '0.7.0', secretLeak: 'ahp.abc.xyz123' });
        expect(bundle).not.toContain('xyz123');
        expect(bundle).toContain('[HAPI_TOKEN]');

        unsub();
        ring.stop();
    });

    test('PowerGuard acquires blocker while activeSessions > 0, releases within delay on 0, and fires resume hook', async () => {
        let nextId = 1;
        const activeIds = new Set();
        const fakeBlocker = {
            start: type => {
                expect(type).toBe('prevent-app-suspension');
                const id = nextId++;
                activeIds.add(id);
                return id;
            },
            stop: id => { activeIds.delete(id); },
            isStarted: id => activeIds.has(id)
        };

        const guard = new PowerGuard({ powerSaveBlocker: fakeBlocker, releaseDelayMs: 50 });
        expect(guard.isBlocking()).toBe(false);

        guard.update({ activeSessions: 2, preventSleep: true });
        expect(guard.isBlocking()).toBe(true);
        expect(activeIds.size).toBe(1);

        // Active sessions drop to 0 -> released within 50ms (<= 5s NFR-1.2)
        guard.update({ activeSessions: 0 });
        expect(guard.isBlocking()).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(guard.isBlocking()).toBe(false);
        expect(activeIds.size).toBe(0);

        // Turning preventSleep off releases immediately
        guard.update({ activeSessions: 1, preventSleep: true });
        expect(guard.isBlocking()).toBe(true);
        guard.update({ preventSleep: false });
        expect(guard.isBlocking()).toBe(false);

        // powerMonitor resume event triggers callback
        const pm = new EventEmitter();
        let resumed = 0;
        guard.attachPowerMonitor(pm, () => { resumed += 1; });
        pm.emit('resume');
        expect(resumed).toBe(1);

        guard.stop();
        pm.emit('resume');
        expect(resumed).toBe(1);
    });

    test('HubClient routes Manager endpoints exclusively to dedicated 127.0.0.1 managerOrigin (RL-5)', async () => {
        expect(isManagerRoute('/api/manager/auth')).toBe(true);
        expect(isManagerRoute('/api/pairing-grants')).toBe(true);
        expect(isManagerRoute('/api/access-devices')).toBe(true);
        expect(isManagerRoute('/api/access-devices/abc/revoke')).toBe(true);
        expect(isManagerRoute('/api/sessions')).toBe(false);
        expect(isManagerRoute('/api/diagnostics')).toBe(false);

        const requestedUrls = [];
        const client = new HubClient({
            getOrigin: () => 'http://127.0.0.1:3006',
            getManagerOrigin: () => 'http://127.0.0.1:43006',
            getManagerToken: () => 't'.repeat(40),
            getJwt: () => 'jwt-token',
            setJwt: () => {},
            fetchImpl: async url => {
                requestedUrls.push(String(url));
                return new Response(JSON.stringify({ ok: true, token: 'new-jwt' }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' }
                });
            }
        });

        await client.authenticateManager();
        await client.request('/api/pairing-grants', {});
        await client.request('/api/access-devices');
        await client.request('/api/sessions');

        expect(requestedUrls).toEqual([
            'http://127.0.0.1:43006/api/manager/auth',
            'http://127.0.0.1:43006/api/pairing-grants',
            'http://127.0.0.1:43006/api/access-devices',
            'http://127.0.0.1:3006/api/sessions'
        ]);
    });

    test('HubSupervisor & RunnerSupervisor exponential backoff self-heal caps at 5 attempts and cancels on stop', async () => {
        expect(AUTO_RESTART_BACKOFF_MS).toEqual([2000, 5000, 15000, 30000]);
        expect(MAX_AUTO_RESTARTS).toBe(5);

        const attempts = [];
        let exhaustedCount = 0;
        const hubSup = new HubSupervisor({
            spawnChild: () => null,
            waitFor: async () => true,
            checkHealth: async () => true,
            backoffMs: [10, 15, 20],
            maxAutoRestarts: 3
        });

        for (let i = 0; i < 3; i++) {
            const info = hubSup.scheduleAutoRestart(
                attempt => attempts.push(attempt),
                count => { exhaustedCount = count; }
            );
            expect(info).not.toBeNull();
            await new Promise(resolve => setTimeout(resolve, 35));
        }
        expect(attempts).toEqual([1, 2, 3]);
        const fourth = hubSup.scheduleAutoRestart(() => {}, count => { exhaustedCount = count; });
        expect(fourth).toBeNull();
        expect(exhaustedCount).toBe(3);

        // Intentional stop cancels pending backoff
        const runnerSup = new RunnerSupervisor({
            spawnChild: () => null,
            api: async () => ({}),
            waitFor: async () => ({}),
            hasActiveHub: () => false,
            backoffMs: [50],
            maxAutoRestarts: 5
        });
        let runnerFired = false;
        runnerSup.scheduleAutoRestart(() => { runnerFired = true; });
        await runnerSup.stop();
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(runnerFired).toBe(false);
    });

    test('Windows dsh discovery probes standard install paths without hardcoded developer paths', () => {
        const fakeExe = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd';
        const results = discoverAgents(
            { agents: {} },
            {
                platform: 'win32',
                home: 'C:\\Users\\Alice',
                env: {
                    PATH: '',
                    LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
                    PROGRAMFILES: 'C:\\Program Files'
                },
                locations: [],
                isFile: p => p.toLowerCase() === fakeExe.toLowerCase(),
                exists: () => false
            }
        );
        const dsh = results.find(a => a.id === 'dsh');
        expect(dsh.found).toBe(true);
        expect(dsh.executable).toBe(fakeExe);

        // Ensure hardcoded developer drive path D:\DLH\... is never probed as found even if simulated absent elsewhere
        const noDevPath = discoverAgents(
            { agents: {} },
            {
                platform: 'win32',
                home: 'C:\\Users\\Alice',
                env: { PATH: '' },
                locations: [],
                isFile: p => p.toLowerCase() === 'd:\\dlh\\resources\\runtime\\cli\\bin\\dsh.cmd',
                exists: () => false
            }
        );
        expect(noDevPath.find(a => a.id === 'dsh').found).toBe(false);
    });
});

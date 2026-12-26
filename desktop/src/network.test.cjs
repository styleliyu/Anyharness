const { describe, test, expect } = require('bun:test');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildEnvironment, validateConfig } = require('./config.cjs');
const { LanIngress, detectLanIpv4Candidates, isPrivateIpv4 } = require('./network/lan-ingress.cjs');
const { TunnelIngress } = require('./network/tunnel-ingress.cjs');
const { IngressManager } = require('./network/ingress-manager.cjs');
const { classifyLatency, probeEndpoint, resolveFetchForUrl, directHttpFetch } = require('./health/endpoint-probe.cjs');
const { Controller } = require('./controller.cjs');
const { discoverAgentsAsync } = require('./services/discovery.cjs');

function networkController(home) {
    const controller = new Controller(home, 'hapi.exe');
    controller.port = 62546;
    controller.phase = 'running';
    controller.publicUrl = 'https://relay.example.com';
    // Diagnostics also checks tools. Keep those probes in the temporary profile.
    controller.discoverAgentsAsyncFn = (config, options) => discoverAgentsAsync(config, {
        ...options, platform: 'win32', home, env: {}, locations: []
    });
    return controller;
}

describe('Stage 1 · multi-user zero-config network ingress & health monitor', () => {
    test('LanIngress selects physical Wi-Fi/Ethernet private IPv4 and excludes virtual NICs', () => {
        const mockIfaces = () => ({
            Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
            'vEthernet (WSL (Hyper-V firewall))': [{ family: 'IPv4', internal: false, address: '172.25.160.1' }],
            'DockerNAT': [{ family: 'IPv4', internal: false, address: '10.0.75.1' }],
            'Tailscale': [{ family: 'IPv4', internal: false, address: '100.64.0.12' }],
            'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.184.1' }],
            'WLAN': [
                { family: 'IPv6', internal: false, address: 'fe80::1' },
                { family: 'IPv4', internal: false, address: '192.168.31.88' }
            ],
            'Ethernet 2': [{ family: 'IPv4', internal: false, address: '169.254.10.2' }]
        });

        const candidates = detectLanIpv4Candidates(mockIfaces);
        expect(candidates).toHaveLength(1);
        expect(candidates[0]).toMatchObject({ interfaceName: 'WLAN', ip: '192.168.31.88' });

        const lan = new LanIngress({ networkInterfaces: mockIfaces });
        const status = lan.refresh({ port: 62546, enabled: true });
        expect(status).toMatchObject({
            ready: true,
            ip: '192.168.31.88',
            interfaceName: 'WLAN',
            url: 'http://192.168.31.88:62546'
        });

        expect(isPrivateIpv4('192.168.1.5')).toBe(true);
        expect(isPrivateIpv4('10.20.30.40')).toBe(true);
        expect(isPrivateIpv4('172.16.0.1')).toBe(true);
        expect(isPrivateIpv4('172.32.0.1')).toBe(false);
        expect(isPrivateIpv4('8.8.8.8')).toBe(false);
    });

    test('buildEnvironment binds Hub to 0.0.0.0 when lanEnabled is true (default) and 127.0.0.1 when disabled', () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-net-cfg-'));
        try {
            const cfgDefault = validateConfig({ projects: [] });
            expect(cfgDefault.lanEnabled).toBe(true);
            expect(cfgDefault.ingressMode).toBe('auto');

            const envLan = buildEnvironment(home, cfgDefault, 'tok', 62546, {});
            expect(envLan.HAPI_LISTEN_HOST).toBe('0.0.0.0');
            expect(envLan.HAPI_API_URL).toBe('http://127.0.0.1:62546');

            const cfgLocalOnly = validateConfig({ projects: [], lanEnabled: false });
            const envLocal = buildEnvironment(home, cfgLocalOnly, 'tok', 62546, {});
            expect(envLocal.HAPI_LISTEN_HOST).toBe('127.0.0.1');
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    test('IngressManager builds dual-endpoint QR URI and falls back to LAN-only when public is absent', () => {
        const mgr = new IngressManager();
        const dual = mgr.buildPairingPayload({
            publicUrl: 'https://relay-abc.example.com',
            lanUrl: 'http://192.168.31.88:62546',
            accessToken: 'grant-123'
        });
        expect(dual.uri).toContain('hapicompanion://bind?');
        const parsedDual = new URL(dual.uri);
        expect(parsedDual.searchParams.get('hub')).toBe('https://relay-abc.example.com');
        expect(parsedDual.searchParams.get('lan')).toBe('http://192.168.31.88:62546');
        expect(parsedDual.searchParams.get('code')).toBe('grant-123');

        const lanOnly = mgr.buildPairingPayload({
            publicUrl: '',
            lanUrl: 'http://192.168.31.88:62546',
            accessToken: 'grant-456'
        });
        const parsedLan = new URL(lanOnly.uri);
        expect(parsedLan.searchParams.get('hub')).toBe('http://192.168.31.88:62546');
        expect(parsedLan.searchParams.get('lan')).toBeNull();
        expect(parsedLan.searchParams.get('code')).toBe('grant-456');
    });

    test('TunnelIngress extracts Quick Tunnel URL, redacts tokens (RL-2), and self-heals with exponential backoff', async () => {
        const logs = [];
        const urls = [];
        const spawns = [];
        const scheduledDelays = [];
        const pendingTimers = [];

        const mockSpawn = opts => {
            const proc = new EventEmitter();
            proc.exitCode = null;
            proc.kill = () => { proc.exitCode = 0; proc.emit('exit', 0); };
            spawns.push({ opts, proc });
            return proc;
        };

        const tunnel = new TunnelIngress({
            log: line => logs.push(line),
            onUrlChange: url => urls.push(url),
            spawnImpl: mockSpawn,
            findBinary: () => 'C:\\Tools\\cloudflared.exe',
            backoffDelaysMs: [2000, 5000, 15000],
            setTimer: (fn, ms) => {
                scheduledDelays.push(ms);
                const handle = { fn, cancelled: false };
                pendingTimers.push(handle);
                return handle;
            },
            clearTimer: handle => { if (handle) handle.cancelled = true; }
        });

        // 1. Quick Tunnel mode (no token)
        await tunnel.start({ port: 62546 });
        expect(spawns).toHaveLength(1);
        expect(spawns[0].opts.args).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:62546']);
        spawns[0].opts.onLine('2026-12-03T00:00:00Z INF |  https://warm-cedar-demo.trycloudflare.com  |');
        expect(tunnel.status()).toMatchObject({
            state: 'running',
            ready: true,
            url: 'https://warm-cedar-demo.trycloudflare.com'
        });
        expect(urls).toEqual(['https://warm-cedar-demo.trycloudflare.com']);

        // Simulate crash -> schedules 2000ms backoff retry and clears stale quick URL
        spawns[0].opts.onExit(1);
        expect(tunnel.status().state).toBe('reconnecting');
        expect(scheduledDelays).toEqual([2000]);
        expect(urls.at(-1)).toBe('');

        // Fire first retry, then crash again -> schedules 5000ms backoff
        pendingTimers[0].fn();
        expect(spawns).toHaveLength(2);
        spawns[1].opts.onExit(1);
        expect(scheduledDelays).toEqual([2000, 5000]);
        await tunnel.stop();

        // 2. Token mode: token passed ONLY via TUNNEL_TOKEN env, never in args or logs (RL-2)
        spawns.length = 0;
        logs.length = 0;
        const secretToken = 'eyJhbGciOiJIUzI1NiJ9.supersecretpayload.signaturetokenvalue';
        await tunnel.start({ port: 62546, token: secretToken, publicUrl: 'https://hub.example.com' });
        expect(spawns).toHaveLength(1);
        expect(spawns[0].opts.args).toEqual(['tunnel', '--no-autoupdate', 'run']);
        expect(spawns[0].opts.env.TUNNEL_TOKEN).toBe(secretToken);
        spawns[0].opts.onLine(`Connecting with --token ${secretToken}`);
        expect(logs.join('\n')).not.toContain(secretToken);
        await tunnel.stop();
    });

    test('HealthMonitor grades RTT latency into 4 tiers and aggregates LAN + Public in diagnostics', async () => {
        expect(classifyLatency(true, 12)).toBe('excellent');
        expect(classifyLatency(true, 79)).toBe('excellent');
        expect(classifyLatency(true, 80)).toBe('good');
        expect(classifyLatency(true, 250)).toBe('good');
        expect(classifyLatency(true, 251)).toBe('degraded');
        expect(classifyLatency(false, 10)).toBe('offline');

        const lanProbe = await probeEndpoint('http://192.168.1.25:62546', {
            allowPrivateHttp: true,
            category: 'lan',
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({ status: 'ok', protocolVersion: 1 })
            })
        });
        expect(lanProbe).toMatchObject({ ok: true, state: 'reachable', grade: 'excellent', category: 'lan' });

        // Reject public HTTP even when allowPrivateHttp is true (RL-7)
        const rejectedPublicHttp = await probeEndpoint('http://example.com:62546', {
            allowPrivateHttp: true,
            category: 'lan'
        });
        expect(rejectedPublicHttp).toMatchObject({ ok: false, state: 'invalid_url', grade: 'offline' });

        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-health-'));
        try {
            const controller = networkController(home);
            controller.ingress.lan.url = 'http://192.168.1.25:62546';
            controller.ingress.lan.ip = '192.168.1.25';
            controller.ingress.lan.enabled = true;

            const probed = await controller.probeAllChannels(async () => ({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({ status: 'ok', protocolVersion: 1 })
            }));
            expect(probed.lan.ok).toBe(true);
            expect(probed.remote.ok).toBe(true);
            expect(probed.summary).toMatchObject({
                activeChannel: 'lan',
                grade: 'excellent',
                gradeLabel: '极速'
            });
            const diag = await controller.diagnostics();
            const netItem = diag.items.find(i => i.id === 'remote');
            expect(netItem.ok).toBe(true);
            expect(netItem.message).toContain('局域网直连');
            expect(netItem.message).toContain('公网通道');
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    test('LanIngress blocks Tailscale/WireGuard by default and allows them only when allowOverlayVpn is enabled (RL-7)', () => {
        const fakeIfaces = () => ({
            Tailscale: [{ family: 'IPv4', internal: false, address: '100.88.12.34' }],
            wg0: [{ family: 'IPv4', internal: false, address: '10.66.0.2' }],
            'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.20.0.1' }]
        });

        // Default: overlay VPN disabled -> returns empty
        const lan = new LanIngress({ networkInterfaces: fakeIfaces });
        const defaultStatus = lan.refresh({ port: 62546, enabled: true });
        expect(defaultStatus.allowOverlayVpn).toBe(false);
        expect(defaultStatus.ready).toBe(false);
        expect(defaultStatus.candidates).toEqual([]);

        // Explicitly enabled: accepts Tailscale CGNAT & WireGuard while still blocking WSL vEthernet
        const enabledStatus = lan.refresh({ port: 62546, enabled: true, allowOverlayVpn: true });
        expect(enabledStatus.allowOverlayVpn).toBe(true);
        expect(enabledStatus.ready).toBe(true);
        expect(enabledStatus.candidates.map(c => c.interfaceName)).toEqual(['Tailscale', 'wg0']);
        expect(enabledStatus.candidates.every(c => c.overlayVpn === true)).toBe(true);
    });

    test('resolveFetchForUrl bypasses system proxy for loopback and private LAN HTTP only', () => {
        expect(resolveFetchForUrl('http://127.0.0.1:62546/health', fetch)).toBe(directHttpFetch);
        expect(resolveFetchForUrl('http://localhost:62546/health', fetch)).toBe(directHttpFetch);
        expect(resolveFetchForUrl('http://192.168.31.88:62546/health', fetch)).toBe(directHttpFetch);
        expect(resolveFetchForUrl('https://hub.example.com/health', fetch)).toBe(fetch);
        const customFetch = async () => ({ ok: true });
        expect(resolveFetchForUrl('http://127.0.0.1:62546/health', customFetch)).toBe(customFetch);
    });

    test('HealthMonitor surfaces cloudflared.exe Direct proxy hint only after 2 consecutive >800ms public probes', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-slow-remote-'));
        const originalNow = Date.now;
        try {
            const controller = networkController(home);

            let fakeNow = 10_000;
            Date.now = () => fakeNow;
            const slowFetch = async () => {
                fakeNow += 950;
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => 'application/json' },
                    json: async () => ({ status: 'ok', protocolVersion: 1 })
                };
            };

            // 1st slow probe -> no proxy hint yet
            await controller.health.probePublic('https://relay.example.com', slowFetch);
            expect(controller.health.networkSummary().remoteHighLatencyProxyHint).toBeNull();

            // 2nd consecutive slow probe -> emits cloudflared.exe Direct guidance in diagnostics
            await controller.health.probePublic('https://relay.example.com', slowFetch);
            const summary = controller.health.networkSummary();
            expect(summary.remoteHighLatencyProxyHint).toContain('cloudflared.exe');
            expect(summary.remoteHighLatencyProxyHint).toContain('Direct');

            const diag = await controller.diagnostics();
            const remoteItem = diag.items.find(i => i.id === 'remote');
            expect(remoteItem.hint).toContain('cloudflared.exe');
            expect(remoteItem.hint).toContain('950ms');

            // Fast recovery probe resets consecutive counter
            const fastFetch = async () => {
                fakeNow += 120;
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => 'application/json' },
                    json: async () => ({ status: 'ok', protocolVersion: 1 })
                };
            };
            await controller.health.probePublic('https://relay.example.com', fastFetch);
            expect(controller.health.networkSummary().remoteHighLatencyProxyHint).toBeNull();
        } finally {
            Date.now = originalNow;
            fs.rmSync(home, { recursive: true, force: true });
        }
    });
});

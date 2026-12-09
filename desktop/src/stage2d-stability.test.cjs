const { afterEach, describe, expect, it } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hotSwapBackendExecutable } = require('./services/hotSwapBackend.cjs');
const { probeEndpoint } = require('./health/endpoint-probe.cjs');
const { installDshBridge, scanDshProfileEntries, uninstallDshBridge } = require('./services/dshBridgeInstaller.cjs');
const { Controller } = require('./controller.cjs');

describe('Stage 2D Desktop rollback, Tailscale VPN, DSH plugin & cache regressions', () => {
    const tempDirs = [];
    function mkTemp(prefix) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    }

    afterEach(() => {
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('FR-2D.1: hotSwapBackendExecutable rolls back .bak when rename(tmp->target) fails after rename(target->bak)', async () => {
        const dir = mkTemp('stage2d-bak-');
        const targetExePath = path.join(dir, 'hapi.exe');
        const stagedExePath = path.join(dir, 'staging', 'hapi.exe');
        fs.mkdirSync(path.dirname(stagedExePath), { recursive: true });
        fs.writeFileSync(targetExePath, 'ORIGINAL_BINARY', 'utf8');
        fs.writeFileSync(stagedExePath, 'NEW_BINARY', 'utf8');

        const origRename = fs.renameSync;
        let renameCalls = 0;
        fs.renameSync = (from, to) => {
            renameCalls += 1;
            // Call 1: target -> .bak succeeds. Call 2: .tmp -> target fails!
            if (renameCalls === 2) {
                throw new Error('EPERM simulated rename failure');
            }
            return origRename.call(fs, from, to);
        };
        try {
            const res = await hotSwapBackendExecutable({
                targetExePath,
                stagedExePath,
                stopHost: async () => {},
                startHost: async () => {},
                checkHealth: async () => true,
            });
            expect(res.ok).toBe(false);
            expect(res.rolledBack).toBe(true);
            expect(fs.existsSync(targetExePath)).toBe(true);
            expect(fs.readFileSync(targetExePath, 'utf8')).toBe('ORIGINAL_BINARY');
        } finally {
            fs.renameSync = origRename;
        }
    });

    it('FR-2D.2: probeEndpoint allows Tailscale 100.100.1.2 only when allowOverlayVpn is true', async () => {
        const mockFetch = async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            text: async () => JSON.stringify({ status: 'ok', protocolVersion: 1 }),
            json: async () => ({ status: 'ok', protocolVersion: 1 }),
        });

        const denied = await probeEndpoint('http://100.100.1.2:3006', {
            allowPrivateHttp: true,
            allowOverlayVpn: false,
            category: 'lan',
            fetchImpl: mockFetch,
        });
        expect(denied.ok).toBe(false);

        const allowed = await probeEndpoint('http://100.100.1.2:3006', {
            allowPrivateHttp: true,
            allowOverlayVpn: true,
            category: 'lan',
            fetchImpl: mockFetch,
        });
        expect(allowed.ok).toBe(true);
    });

    it('FR-2D.2: Controller.hubConfigChanged detects allowOverlayVpn toggle', () => {
        const changed = Controller.prototype.hubConfigChanged(
            { relay: true, relayForceTcp: false, publicUrl: '', lanEnabled: true, allowOverlayVpn: false, ingressMode: 'auto' },
            { relay: true, relayForceTcp: false, publicUrl: '', lanEnabled: true, allowOverlayVpn: true, ingressMode: 'auto' }
        );
        expect(changed).toBe(true);
    });

    it('FR-2D.2: dshBridgeInstaller rejects missing pluginDir, strips unmanaged - id entry, and fails closed on bad package.json', () => {
        const dir = mkTemp('stage2d-dsh-');
        const profileDir = path.join(dir, 'profile');
        const stateFile = path.join(dir, 'state.json');
        const pluginDir = path.join(dir, 'plugin');
        fs.mkdirSync(profileDir, { recursive: true });

        // 1. Missing pluginDir must throw before writing cordis.patch.yml
        expect(() => installDshBridge({
            profileDir,
            stateFile,
            pluginDir: path.join(dir, 'does-not-exist'),
        })).toThrow();
        expect(fs.existsSync(path.join(profileDir, 'cordis.patch.yml'))).toBe(false);

        // 2. Corrupted package.json must fail closed
        fs.mkdirSync(pluginDir, { recursive: true });
        fs.writeFileSync(path.join(profileDir, 'package.json'), '{not valid json', 'utf8');
        const badScan = scanDshProfileEntries(profileDir);
        expect(badScan.packageJsonMalformed).toBe(true);
        expect(() => installDshBridge({ profileDir, stateFile, pluginDir })).toThrow();

        // 3. Unmanaged - id: anyharness-dsh-bridge must be stripped so install never leaves duplicates
        fs.writeFileSync(path.join(profileDir, 'package.json'), '{}', 'utf8');
        fs.writeFileSync(
            path.join(profileDir, 'cordis.patch.yml'),
            '- id: other-plugin\n  name: "foo"\n- id: anyharness-dsh-bridge\n  name: "/old/path"\n  config:\n    hostOrigin: "http://127.0.0.1:3006"\n',
            'utf8'
        );
        const res = installDshBridge({ profileDir, stateFile, pluginDir });
        expect(res.ok).toBe(true);
        const afterInstall = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
        const idMatches = afterInstall.match(/^\s*-\s+id:\s*["']?anyharness-dsh-bridge["']?\s*$/gm) || [];
        expect(idMatches.length).toBe(1);
        expect(afterInstall).toContain('- id: other-plugin');

        uninstallDshBridge({ profileDir, stateFile });
        const afterUninstall = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
        expect(afterUninstall).not.toContain('anyharness-dsh-bridge');
        expect(afterUninstall).toContain('- id: other-plugin');
    });
});

const { afterEach, describe, expect, it } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    inspectDshBridgeStatus,
    installDshBridge,
    uninstallDshBridge,
    restoreDshBridgeBackup
} = require('./dshBridgeInstaller.cjs');

const tempDirs = [];

function createMockDshEnv({ withPackageConflict = false, initialPatch = '- id: ui-theme\n  name: "@deepseek-ai/dsh-client-ui-theme"\n' } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-dsh-inst-'));
    tempDirs.push(root);
    const profileDir = path.join(root, '.dsh', 'profiles', 'desktop');
    const stateFile = path.join(root, '.anyharness', 'dsh-bridge-state.json');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(
        path.join(profileDir, 'package.json'),
        JSON.stringify({
            name: 'dsh-profile-desktop',
            private: true,
            dependencies: withPackageConflict ? { 'anyharness-dsh-bridge': '0.12.0' } : {},
            dsh: {
                profile: {
                    bundles: withPackageConflict ? ['@deepseek-ai/dsh-base', 'anyharness-dsh-bridge'] : ['@deepseek-ai/dsh-base']
                }
            }
        }, null, 2),
        'utf8'
    );
    fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), initialPatch, 'utf8');
    return { root, profileDir, stateFile };
}

afterEach(() => {
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('dshBridgeInstaller (v0.12.0 Stage 1 Pitfall #7)', () => {
    it('installs strictly as single-entry with timestamped backup, detects overwrite, and restores backup cleanly', () => {
        const originalPatch = '- id: ui-theme\n  name: "@deepseek-ai/dsh-client-ui-theme"\n';
        const { profileDir, stateFile } = createMockDshEnv({ initialPatch: originalPatch });

        const before = inspectDshBridgeStatus({ profileDir, stateFile });
        expect(before.installed).toBe(false);
        expect(before.overwritten).toBe(false);
        expect(before.hasDuplicateConflict).toBe(false);

        const installed = installDshBridge({
            profileDir,
            stateFile,
            pluginDir: 'D:\\AIdeas\\AnyHarness\\cli\\src\\connectors\\dsh\\anyharness-dsh-plugin',
            hostOrigin: 'http://127.0.0.1:3006',
            now: 1700000000000
        });
        expect(installed.ok).toBe(true);
        expect(installed.backupPath).toContain('.anyharness.bak');
        expect(fs.existsSync(installed.backupPath)).toBe(true);
        expect(installed.status.installed).toBe(true);
        expect(installed.status.hasDuplicateConflict).toBe(false);

        // Simulate DSH auto-update wiping cordis.patch.yml
        fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), originalPatch, 'utf8');
        const afterUpdate = inspectDshBridgeStatus({ profileDir, stateFile });
        expect(afterUpdate.installed).toBe(false);
        expect(afterUpdate.overwritten).toBe(true);

        // Re-install cleanly, then test emergency restore ("救砖")
        installDshBridge({ profileDir, stateFile, now: 1700000001000 });
        expect(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8')).toContain('anyharness-dsh-bridge');

        const restored = restoreDshBridgeBackup({ profileDir, stateFile });
        expect(restored.ok).toBe(true);
        expect(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(originalPatch);
        expect(restored.status.installed).toBe(false);
    });

    it('blocks installation immediately when package.json already registers the plugin (prevents duplicate loader entry id)', () => {
        const { profileDir, stateFile } = createMockDshEnv({ withPackageConflict: true });
        expect(() => installDshBridge({ profileDir, stateFile })).toThrow(/单入口铁律|duplicate/i);
    });

    it('detects duplicate conflict when both package.json and cordis.patch.yml contain the id', () => {
        const { profileDir, stateFile } = createMockDshEnv({
            withPackageConflict: true,
            initialPatch: '- id: anyharness-dsh-bridge\n  name: anyharness-dsh-bridge\n'
        });
        const status = inspectDshBridgeStatus({ profileDir, stateFile });
        expect(status.hasDuplicateConflict).toBe(true);
        expect(() => installDshBridge({ profileDir, stateFile })).toThrow(/duplicate loader entry id/);
    });

    it('uninstalls cleanly and leaves user entries intact', () => {
        const originalPatch = '- id: ui-theme\n  name: "@deepseek-ai/dsh-client-ui-theme"\n';
        const { profileDir, stateFile } = createMockDshEnv({ initialPatch: originalPatch });
        installDshBridge({ profileDir, stateFile, now: 1700000000000 });

        const removed = uninstallDshBridge({ profileDir, stateFile, now: 1700000005000 });
        expect(removed.ok).toBe(true);
        expect(removed.status.installed).toBe(false);
        expect(removed.status.userEnabled).toBe(false);
        const content = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
        expect(content).toContain('ui-theme');
        expect(content).not.toContain('anyharness-dsh-bridge');
    });
});

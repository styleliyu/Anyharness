const { describe, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    sha256File,
    hotSwapBackendExecutable,
    atomicPublishAndroidUpdate
} = require('./services/hotSwapBackend.cjs');

describe('Stage 3 · hotSwapBackendExecutable & atomicPublishAndroidUpdate (RL-7)', () => {
    test('swaps hapi.exe atomically with .bak backup and preserves user desktop.json & hapi.db', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-hotswap-ok-'));
        try {
            const targetExe = path.join(tmpRoot, 'resources', 'runtime', 'hapi.exe');
            const stagedExe = path.join(tmpRoot, 'staged-hapi.exe');
            const userConfig = path.join(tmpRoot, 'desktop.json');
            const userDb = path.join(tmpRoot, 'hapi.db');

            fs.mkdirSync(path.dirname(targetExe), { recursive: true });
            fs.writeFileSync(targetExe, 'OLD_BINARY_V13');
            fs.writeFileSync(stagedExe, 'NEW_BINARY_V14');
            fs.writeFileSync(userConfig, JSON.stringify({ hubPort: 3006 }));
            fs.writeFileSync(userDb, 'SQLITE_USER_DATA');

            const events = [];
            const { sha256 } = sha256File(stagedExe);
            const res = await hotSwapBackendExecutable({
                targetExePath: targetExe,
                stagedExePath: stagedExe,
                expectedSha256: sha256,
                stopHost: async () => { events.push('stop'); },
                startHost: async () => { events.push('start'); },
                checkHealth: async () => { events.push('health'); return true; },
                healthTimeoutMs: 500,
                healthPollIntervalMs: 10
            });

            expect(res.ok).toBe(true);
            expect(res.swapped).toBe(true);
            expect(res.rolledBack).toBe(false);
            expect(events).toEqual(['stop', 'start', 'health']);
            expect(fs.readFileSync(targetExe, 'utf8')).toBe('NEW_BINARY_V14');
            expect(fs.readFileSync(`${targetExe}.bak`, 'utf8')).toBe('OLD_BINARY_V13');
            expect(fs.readFileSync(userConfig, 'utf8')).toBe(JSON.stringify({ hubPort: 3006 }));
            expect(fs.readFileSync(userDb, 'utf8')).toBe('SQLITE_USER_DATA');
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    test('automatically rolls back to .bak when health verification times out', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-hotswap-rb-'));
        try {
            const targetExe = path.join(tmpRoot, 'hapi.exe');
            const stagedExe = path.join(tmpRoot, 'broken-hapi.exe');
            fs.writeFileSync(targetExe, 'KNOWN_GOOD_BINARY');
            fs.writeFileSync(stagedExe, 'BROKEN_BINARY');

            let startCount = 0;
            const res = await hotSwapBackendExecutable({
                targetExePath: targetExe,
                stagedExePath: stagedExe,
                stopHost: async () => {},
                startHost: async () => { startCount += 1; },
                checkHealth: async () => false,
                healthTimeoutMs: 40,
                healthPollIntervalMs: 10
            });

            expect(res.ok).toBe(false);
            expect(res.rolledBack).toBe(true);
            expect(startCount).toBe(2);
            expect(fs.readFileSync(targetExe, 'utf8')).toBe('KNOWN_GOOD_BINARY');
            expect(fs.existsSync(`${targetExe}.tmp`)).toBe(false);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    test('rejects swap immediately on SHA-256 mismatch without touching target', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-hotswap-sha-'));
        try {
            const targetExe = path.join(tmpRoot, 'hapi.exe');
            const stagedExe = path.join(tmpRoot, 'new-hapi.exe');
            fs.writeFileSync(targetExe, 'ORIGINAL');
            fs.writeFileSync(stagedExe, 'MODIFIED');

            await expect(hotSwapBackendExecutable({
                targetExePath: targetExe,
                stagedExePath: stagedExe,
                expectedSha256: '0'.repeat(64)
            })).rejects.toThrow(/SHA-256/);
            expect(fs.readFileSync(targetExe, 'utf8')).toBe('ORIGINAL');
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    test('atomicPublishAndroidUpdate writes APK + strict manifest.json with builtAt and notes', () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-apk-pub-'));
        try {
            const srcDir = path.join(tmpRoot, 'apk-out');
            const targetUpdatesDir = path.join(tmpRoot, 'updates');
            fs.mkdirSync(srcDir, { recursive: true });
            const apkPath = path.join(srcDir, 'app-debug.apk');
            fs.writeFileSync(apkPath, Buffer.from('FAKE_APK_PAYLOAD_BYTES'));
            fs.writeFileSync(path.join(srcDir, 'output-metadata.json'), JSON.stringify({
                applicationId: 'run.hapi.companion',
                variantName: 'debug',
                elements: [{ outputFile: 'app-debug.apk', versionName: '0.14.0', versionCode: 14 }]
            }));

            const builtAt = '2026-12-06T06:00:00.000Z';
            const manifest = atomicPublishAndroidUpdate({
                targetUpdatesDir,
                apkPath,
                notes: 'LAN OTA hotfix',
                builtAt
            });

            expect(manifest.updateProtocol).toBe(1);
            expect(manifest.packageName).toBe('run.hapi.companion');
            expect(manifest.versionName).toBe('0.14.0');
            expect(manifest.versionCode).toBe(14);
            expect(manifest.builtAt).toBe(builtAt);
            expect(manifest.notes).toBe('LAN OTA hotfix');
            expect(fs.existsSync(path.join(targetUpdatesDir, 'android.apk'))).toBe(true);
            const diskManifest = JSON.parse(fs.readFileSync(path.join(targetUpdatesDir, 'manifest.json'), 'utf8'));
            expect(diskManifest.sha256).toBe(manifest.sha256);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});

const { afterEach, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publishAndroidUpdate } = require('../scripts/android-update.ts');

const scratch = [];
afterEach(() => {
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-notes-'));
    scratch.push(root);
    const apk = path.join(root, 'app-debug.apk');
    const updates = path.join(root, 'updates');
    fs.writeFileSync(apk, 'synthetic APK');
    function metadata(versionName = '0.20.0', versionCode = 21) {
        fs.writeFileSync(path.join(root, 'output-metadata.json'), JSON.stringify({
            applicationId: 'run.hapi.companion', variantName: 'debug',
            elements: [{ outputFile: 'app-debug.apk', versionName, versionCode }]
        }));
    }
    metadata();
    function publish(notes, envNotes) {
        const env = { ANYHARNESS_ANDROID_APK: apk, ANYHARNESS_UPDATE_NOTES: envNotes };
        const manifest = publishAndroidUpdate(updates, notes, env);
        const saved = JSON.parse(fs.readFileSync(path.join(updates, 'manifest.json'), 'utf8'));
        expect(saved).toEqual(manifest);
        return saved;
    }
    return { root, apk, metadata, publish };
}

test('a matching release describes user-visible changes when overrides are omitted or blank', () => {
    const { publish } = fixture();
    const { notes } = publish();
    expect(notes.split('\n')).toHaveLength(3);
    expect(notes).toMatch(/稍后跟进.*回顾/);
    expect(notes).toMatch(/对话.*源码.*批注.*审阅进度/);
    expect(notes).toMatch(/草稿.*按需展开/);
    expect(notes).not.toMatch(/https?:|:\\|TOKEN|HAPI_|APK|protocol|localhost/i);
    expect(publish('  ', ' \n ').notes).toBe(notes);
});

test('an explicit note wins over the environment, and unmatched releases never inherit old notes', () => {
    const { metadata, publish } = fixture();
    expect(publish(' 命令说明 ', '环境说明').notes).toBe('命令说明');
    expect(publish('   ', ' 环境说明 ').notes).toBe('环境说明');
    for (const [name, code] of [['0.20.1', 21], ['0.20.0', 22], ['0.20.0', '21']]) {
        metadata(name, code);
        expect(publish()).not.toHaveProperty('notes');
        expect(publish(' ', '\n')).not.toHaveProperty('notes');
        expect(publish(undefined, ' 新版本 ').notes).toBe('新版本');
    }
});

test('both override sources stop at 500 UTF-16 units without splitting the last character', () => {
    const { publish } = fixture();
    expect(publish('甲'.repeat(499) + '🌱末尾').notes).toBe('甲'.repeat(499));
    expect(publish('', '乙'.repeat(498) + '🌱末尾').notes).toBe('乙'.repeat(498) + '🌱');
    expect(publish('🌱'.repeat(251)).notes).toBe('🌱'.repeat(250));
});

test('packaging and hot-update commands publish through the same release-note rules in a disposable project', () => {
    const { root, apk } = fixture();
    const repo = path.resolve(__dirname, '../..');
    for (const entry of [
        'desktop/scripts/prepare-resources.ts', 'desktop/scripts/hot-sync.ts', 'desktop/scripts/android-update.ts',
        'desktop/src/services/hotSwapBackend.cjs', 'shared/src/version.ts'
    ]) {
        const destination = path.join(root, entry);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(repo, entry), destination);
    }
    fs.writeFileSync(path.join(root, 'desktop/package.json'), '{"version":"0.20.0"}');
    fs.writeFileSync(path.join(root, 'LICENSE'), 'fixture');
    const env = { ...process.env, ANYHARNESS_ANDROID_APK: apk, ANYHARNESS_UPDATE_NOTES: ' 环境说明 ' };
    function run(script, args, output) {
        const result = Bun.spawnSync([process.execPath, 'run', 'desktop/scripts/' + script, ...args], {
            cwd: root, env, windowsHide: true, timeout: 15_000
        });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        return JSON.parse(fs.readFileSync(path.join(root, output, 'updates/manifest.json'), 'utf8'));
    }
    const packaged = run('prepare-resources.ts', [], 'desktop/.runtime/distribution');
    expect(packaged.notes).toBe('环境说明');
    const hot = run('hot-sync.ts', [
        '--target', path.join(root, 'temporary host'), '--apk', '--notes', ' 命令说明 '
    ], 'temporary host/resources');
    expect(hot.notes).toBe('命令说明');
    expect(hot.sha256).toBe(packaged.sha256);
}, 45_000);

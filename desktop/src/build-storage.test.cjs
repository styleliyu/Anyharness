const { afterEach, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cacheRoots, externalPath } = require('../scripts/build-storage.cjs');
const { prepareRuntime } = require('../scripts/dev.cjs');
const { withPackageOutput } = require('../scripts/package.cjs');

const owned = [];
function fixture() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-storage-test-')));
    owned.push(root);
    const dist = path.join(root, 'distribution');
    const cache = path.join(root, 'cache');
    const version = '43.2.1';
    const files = ['electron.exe', 'icudtl.dat', 'resources.pak', 'resources/default_app.asar', 'locales/en-US.pak', 'locales/zh-CN.pak'];
    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
        fs.writeFileSync(path.join(dist, file), file);
    }
    fs.writeFileSync(path.join(dist, 'version'), version);
    fs.writeFileSync(path.join(dist, 'debug.log'), 'not a runtime dependency');
    return { root, dist, cache, version };
}

afterEach(() => {
    for (const root of owned.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test.skipIf(process.platform !== 'win32')('cache order respects explicit storage and relocated TEMP before falling back', () => {
    const project = 'D:\\work\\app';
    const local = 'C:\\Users\\demo\\Temp';
    const toolCache = 'D:\\Tools\\AnyHarnessBuildCache';
    expect(cacheRoots('F:\\runtime', local, project, 'C:')).toEqual([
        'F:\\runtime', toolCache, path.join(local, 'anyharness-electron')
    ]);
    for (const temp of ['D:\\delivery\\tmp', 'E:\\custom']) {
        expect(cacheRoots(null, temp, project, 'C:')[0]).toBe(path.join(temp, 'anyharness-electron'));
    }
});

test('incomplete and wrong-version caches are left intact and never selected', () => {
    const { dist, cache, version } = fixture();
    const partial = path.join(cache, 'dev-runtime-' + version);
    fs.mkdirSync(partial, { recursive: true });
    fs.writeFileSync(path.join(partial, 'electron.exe'), 'electron.exe');
    const changed = partial + '-1';
    fs.cpSync(dist, changed, { recursive: true });
    fs.writeFileSync(path.join(changed, 'version'), '43.2.0');
    const truncated = partial + '-2';
    fs.cpSync(dist, truncated, { recursive: true });
    fs.writeFileSync(path.join(truncated, 'locales/zh-CN.pak'), 'x');

    const exe = prepareRuntime(dist, version, [cache]);
    expect(exe).toBe(path.join(partial + '-3', 'electron.exe'));
    expect(prepareRuntime(dist, version, [cache])).toBe(exe);
    expect(fs.readdirSync(cache)).toHaveLength(4);
    expect(fs.readdirSync(partial)).toEqual(['electron.exe']);
    expect(fs.readFileSync(path.join(changed, 'version'), 'utf8')).toBe('43.2.0');
    expect(fs.readFileSync(path.join(truncated, 'locales/zh-CN.pak'), 'utf8')).toBe('x');
    expect(fs.existsSync(path.join(path.dirname(exe), 'debug.log'))).toBe(false);
});

test('the launcher rejects a mismatched distribution and skips unwritable or in-project caches', () => {
    const { root, dist, cache, version } = fixture();
    expect(() => prepareRuntime(dist, '43.2.2', [cache])).toThrow(/version/);
    expect(fs.existsSync(cache)).toBe(false);
    const file = path.join(root, 'not-a-directory');
    fs.writeFileSync(file, 'preserved');
    expect(() => externalPath(path.join(__dirname, 'unused'))).toThrow(/outside/);
    expect(() => externalPath('relative')).toThrow(/absolute/);
    const exe = prepareRuntime(dist, version, [__dirname, file, cache]);
    expect(path.dirname(path.dirname(exe))).toBe(cache);
    expect(fs.readFileSync(file, 'utf8')).toBe('preserved');
});

test('standalone packages have unique scratch space and release it on success or failure', async () => {
    const { cache } = fixture();
    const roots = [cache];
    await withPackageOutput(async (outer, temp) => {
        expect(fs.statSync(temp).isDirectory()).toBe(true);
        fs.mkdirSync(outer);
        await expect(withPackageOutput(async inner => {
            expect(inner).not.toBe(outer);
            fs.mkdirSync(inner);
            throw new Error('interrupted build');
        }, null, roots)).rejects.toThrow('interrupted build');
        expect(fs.existsSync(outer)).toBe(true);
        expect(fs.readdirSync(cache)).toHaveLength(1);
    }, null, roots);
    expect(fs.readdirSync(cache)).toEqual([]);
});

test('delivery retains its own unpacked files and refuses any existing output directory', async () => {
    const { root } = fixture();
    const requested = path.join(root, 'delivery', 'AnyHarness-desktop-package');
    await withPackageOutput(async (output, temp) => {
        expect(temp).toBeUndefined();
        expect(output).toBe(requested);
        fs.mkdirSync(path.join(output, 'win-unpacked'));
    }, requested);
    await expect(withPackageOutput(async () => {}, requested)).rejects.toThrow(/EEXIST/);
    expect(fs.readdirSync(requested)).toEqual(['win-unpacked']);
});

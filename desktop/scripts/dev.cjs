const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { cacheRoots, useCache, removeStage } = require('./build-storage.cjs');

function runtimeFiles(dist, version) {
    if (!/^[\w.-]+$/.test(version) || fs.readFileSync(path.join(dist, 'version'), 'utf8').trim() !== version) {
        throw new Error('Electron distribution does not match the installed package version');
    }
    const files = new Map();
    for (const file of fs.readdirSync(dist, { recursive: true })) {
        if (file.endsWith('.log')) continue;
        const stat = fs.lstatSync(path.join(dist, file));
        if (!stat.isFile() && !stat.isDirectory()) throw new Error(`Unsupported Electron distribution entry: ${file}`);
        files.set(file, stat.isDirectory() ? null : stat.size);
    }
    for (const file of ['electron.exe', 'icudtl.dat', 'resources.pak', path.join('locales', 'en-US.pak'), path.join('resources', 'default_app.asar')]) {
        if (!files.get(file)) throw new Error(`Incomplete Electron distribution: ${file}`);
    }
    return files;
}

function matchesRuntime(dir, files, version) {
    try {
        if (!fs.lstatSync(dir).isDirectory()) return false;
        for (const [name, size] of files) {
            const stat = fs.lstatSync(path.join(dir, name));
            if (size === null ? !stat.isDirectory() : !stat.isFile() || stat.size !== size) return false;
        }
        return fs.readFileSync(path.join(dir, 'version'), 'utf8').trim() === version;
    } catch {
        return false;
    }
}

function prepareRuntime(dist, version, roots = cacheRoots(process.env.ELECTRON_CACHE)) {
    const files = runtimeFiles(dist, version);
    return useCache(roots, cache => {
        const prefix = path.join(cache, `dev-runtime-${version}`);
        let stage;
        try {
            // Leave incomplete caches untouched, including a copy another process is still preparing.
            for (let i = 0; i < 16; i++) {
                const runtime = i ? prefix + '-' + i : prefix;
                const exe = path.join(runtime, 'electron.exe');
                if (fs.existsSync(runtime)) {
                    if (matchesRuntime(runtime, files, version)) return exe;
                    continue;
                }
                if (!stage) {
                    stage = fs.mkdtempSync(path.join(cache, 'electron-stage-'));
                    const copy = path.join(stage, 'runtime');
                    fs.cpSync(dist, copy, { recursive: true, filter: file => !file.endsWith('.log') });
                    if (!matchesRuntime(copy, files, version)) throw new Error('Incomplete Electron runtime copy');
                }
                try {
                    fs.renameSync(path.join(stage, 'runtime'), runtime);
                    return exe;
                } catch (error) {
                    if (!fs.existsSync(runtime)) throw error;
                    if (matchesRuntime(runtime, files, version)) return exe;
                }
            }
            throw new Error('No free Electron runtime directory');
        } finally {
            if (stage) removeStage(stage);
        }
    });
}

if (require.main === module) {
    const exe = prepareRuntime(path.dirname(require('electron')), require('electron/package.json').version);
    const child = spawn(exe, [path.resolve(__dirname, '..'), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
    child.on('exit', code => { process.exitCode = code ?? 1; });
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { prepareRuntime };

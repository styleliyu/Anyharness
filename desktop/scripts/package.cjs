const path = require('node:path');
const fs = require('node:fs');
const { cacheRoots, externalPath, useCache, removeStage } = require('./build-storage.cjs');
const root = path.resolve(__dirname, '..');

async function withPackageOutput(action, explicit = process.env.ANYHARNESS_PACKAGE_OUTPUT, roots = cacheRoots()) {
    if (explicit) {
        // The caller needs win-unpacked after the builder exits and owns this directory.
        const output = externalPath(explicit);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.mkdirSync(output);
        return action(output);
    }
    const stage = useCache(roots, cache => fs.mkdtempSync(path.join(cache, 'desktop-package-')));
    try {
        const temp = path.join(stage, 'tmp');
        fs.mkdirSync(temp);
        await action(path.join(stage, 'output'), temp);
    } finally {
        removeStage(stage);
    }
}

async function packageDesktop(output, temp) {
    if (temp) Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp });
    const { build, Platform, Arch } = require('electron-builder');
    const electron = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
    const distDir = path.join(root, 'dist');
    const config = { directories: { output }, ...(fs.existsSync(path.join(electron, 'electron.exe')) ? { electronDist: electron } : {}) };
    const artifacts = await build({ projectDir: root, targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), config, publish: 'never' });
    fs.mkdirSync(distDir, { recursive: true });
    for (const artifact of artifacts) {
        if (fs.existsSync(artifact)) {
            const target = path.join(distDir, path.basename(artifact));
            fs.copyFileSync(artifact, target);
            console.log(`Copied installer artifact -> ${target}`);
        }
    }
}

if (require.main === module) {
    withPackageOutput(packageDesktop).catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { withPackageOutput };

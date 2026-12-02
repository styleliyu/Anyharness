const { build, Platform, Arch } = require('electron-builder');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const electron = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
// NSIS executes intermediate installer stubs. Build outside a potentially
// Low-integrity agent workspace so these inherit normal user permissions.
const output = path.join(os.tmpdir(), 'AnyHarness-desktop-package');
const distDir = path.join(root, 'dist');
const config = { directories: { output }, ...(fs.existsSync(path.join(electron, 'electron.exe')) ? { electronDist: electron } : {}) };
build({ projectDir: root, targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), config, publish: 'never' })
    .then(artifacts => {
        fs.mkdirSync(distDir, { recursive: true });
        for (const artifact of artifacts) {
            if (fs.existsSync(artifact)) {
                const target = path.join(distDir, path.basename(artifact));
                fs.copyFileSync(artifact, target);
                console.log(`Copied installer artifact -> ${target}`);
            }
        }
    })
    .catch(error => { console.error(error); process.exitCode = 1; });

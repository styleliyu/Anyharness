const { build, Platform, Arch } = require('electron-builder');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const electron = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
// NSIS executes intermediate installer stubs. Build outside a potentially
// Low-integrity agent workspace so these inherit normal user permissions.
const output = path.join(os.tmpdir(), 'AnyHarness-desktop-package');
const config = { directories: { output }, ...(fs.existsSync(path.join(electron, 'electron.exe')) ? { electronDist: electron } : {}) };
build({ projectDir: root, targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), config, publish: 'never' }).catch(error => { console.error(error); process.exitCode = 1; });

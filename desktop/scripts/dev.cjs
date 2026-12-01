const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const electron = require('electron');
const version = require('electron/package.json').version;
// Launch all Chromium runtime files from outside an agent-labelled workspace.
// Updating only electron.exe's label leaves its subprocess/resources restricted.
const cache = process.env.ELECTRON_CACHE || path.join(os.tmpdir(), 'anyharness-electron');
const runtime = path.join(cache, `dev-runtime-${version}`);
if (!fs.existsSync(path.join(runtime, 'electron.exe'))) fs.cpSync(path.dirname(electron), runtime, { recursive: true });
const child = spawn(path.join(runtime, 'electron.exe'), [path.resolve(__dirname, '..'), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
child.on('exit', code => { process.exitCode = code ?? 1; });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });

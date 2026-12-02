import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const buildTmp = resolve(root, 'desktop/.runtime/build-tmp');
mkdirSync(buildTmp, { recursive: true });

async function run(cmd: string[], cwd = root) {
    const child = Bun.spawn(cmd, {
        cwd,
        stdout: 'inherit',
        stderr: 'inherit',
        env: { ...process.env, TEMP: buildTmp, TMP: buildTmp },
    });
    if (await child.exited !== 0) throw new Error(`Build failed: ${cmd.join(' ')}`);
}
const tool = resolve(root, 'shared/tools/tunwg/tunwg-x64-win32.exe');
if (!existsSync(tool)) {
    const response = await fetch('https://github.com/tiann/tunwg/releases/latest/download/tunwg.exe', { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`Cannot download Windows HTTPS relay: HTTP ${response.status}`);
    mkdirSync(resolve(root, 'shared/tools/tunwg'), { recursive: true });
    writeFileSync(tool, new Uint8Array(await response.arrayBuffer()));
}
const viteBin = resolve(root, 'web/node_modules/vite/bin/vite.js');
await run(['node', viteBin, 'build'], resolve(root, 'web'));
copyFileSync(resolve(root, 'web/dist/index.html'), resolve(root, 'web/dist/404.html'));
await run([process.execPath, 'run', 'generate:embedded-web-assets'], resolve(root, 'hub'));
await run([process.execPath, 'run', 'scripts/build-executable.ts', '--target', 'bun-windows-x64', '--with-web-assets'], resolve(root, 'cli'));
await run([process.execPath, 'run', 'scripts/prepare-resources.ts'], resolve(root, 'desktop'));
const { default: executableIntegrity } = await import('./artifact-integrity.cjs');
executableIntegrity(resolve(root, 'cli/dist-exe/bun-windows-x64/hapi.exe'));
rmSync(buildTmp, { recursive: true, force: true });

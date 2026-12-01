import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
async function run(args: string[], cwd = root) {
    const child = Bun.spawn([process.execPath, ...args], { cwd, stdout: 'inherit', stderr: 'inherit' });
    if (await child.exited !== 0) throw new Error(`Build failed: ${args.join(' ')}`);
}
const tool = resolve(root, 'shared/tools/tunwg/tunwg-x64-win32.exe');
if (!existsSync(tool)) {
    const response = await fetch('https://github.com/tiann/tunwg/releases/latest/download/tunwg.exe', { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`Cannot download Windows HTTPS relay: HTTP ${response.status}`);
    mkdirSync(resolve(root, 'shared/tools/tunwg'), { recursive: true });
    writeFileSync(tool, new Uint8Array(await response.arrayBuffer()));
}
await run(['run', 'build:web']);
await run(['run', 'generate:embedded-web-assets'], resolve(root, 'hub'));
await run(['run', 'scripts/build-executable.ts', '--target', 'bun-windows-x64', '--with-web-assets'], resolve(root, 'cli'));
await run(['run', 'scripts/prepare-resources.ts'], resolve(root, 'desktop'));
const { default: executableIntegrity } = await import('./artifact-integrity.cjs');
executableIntegrity(resolve(root, 'cli/dist-exe/bun-windows-x64/hapi.exe'));

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveWindowsCmdShim, withHiddenWindowsOptions } from './safeSpawn';

describe('safeSpawn', () => {
    it('enforces windowsHide on win32 without mutating non-win32 options', () => {
        const opts = withHiddenWindowsOptions({ cwd: process.cwd() });
        if (process.platform === 'win32') {
            expect(opts.windowsHide).toBe(true);
        } else {
            expect(opts.cwd).toBe(process.cwd());
        }
    });

    it('resolves npm .cmd shims to underlying node script when present', () => {
        if (process.platform !== 'win32') return;
        const dir = mkdtempSync(join(tmpdir(), 'anyharness-shim-'));
        try {
            const scriptPath = join(dir, 'tool.js');
            const cmdPath = join(dir, 'tool.cmd');
            writeFileSync(scriptPath, 'console.log("ok")', 'utf8');
            writeFileSync(cmdPath, '@ECHO off\r\n"%dp0%\\tool.js" %*\r\n', 'utf8');

            const resolved = resolveWindowsCmdShim(cmdPath, ['--version']);
            expect(resolved.needsShell).toBe(false);
            expect(resolved.command.toLowerCase()).toContain('node');
            expect(resolved.args[0]).toBe(scriptPath);
            expect(resolved.args[1]).toBe('--version');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('guards primary Windows spawn points against missing windowsHide', () => {
        const agyDriver = readFileSync(resolve(__dirname, '../agy/headless/agyHeadlessDriver.ts'), 'utf8');
        expect(agyDriver).toContain('spawnHidden(');
        expect(agyDriver).not.toMatch(/\bspawn\s*\(\s*getAgentLaunchCommand/);

        const cliSpawn = readFileSync(resolve(__dirname, './spawnHappyCLI.ts'), 'utf8');
        expect(cliSpawn).toContain("process.platform === 'win32'");
        expect(cliSpawn).toContain('finalOptions.windowsHide = true');
        expect(cliSpawn).not.toMatch(/options\.detached\)\s*\{\s*finalOptions\.windowsHide = true/);
    });
});

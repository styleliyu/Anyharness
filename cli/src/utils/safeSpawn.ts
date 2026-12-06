import {
    execFile,
    execFileSync,
    spawn,
    type ChildProcess,
    type ExecFileOptions,
    type ExecFileSyncOptions,
    type SpawnOptions
} from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';

export interface ResolvedCommand {
    command: string;
    args: string[];
    needsShell: boolean;
    env?: Record<string, string>;
}

/**
 * Resolves a Windows npm/CLI `.cmd` shim into its underlying executable + script args
 * when possible so we can spawn with `shell: false` and `windowsHide: true` without
 * popping a cmd.exe console window.
 */
export function resolveWindowsCmdShim(command: string, args: readonly string[]): ResolvedCommand {
    if (process.platform !== 'win32') {
        return { command, args: [...args], needsShell: false };
    }
    const ext = extname(command).toLowerCase();
    if (ext !== '.cmd' && ext !== '.bat') {
        return { command, args: [...args], needsShell: false };
    }
    if (!existsSync(command)) {
        return { command, args: [...args], needsShell: true };
    }
    try {
        const shimDir = dirname(command);
        const content = readFileSync(command, 'utf8');

        // Match Electron-as-Node CLI shims (e.g. DeepSeek Harness `dsh.cmd`):
        //   set "ELECTRON_RUN_AS_NODE=1"
        //   "%~dp0..\..\..\..\DeepSeek Harness.exe" --expose-internals "%~dp0..\..\..\app.asar\...\cli.js" %*
        if (/set\s+"?ELECTRON_RUN_AS_NODE=1"?/i.test(content)) {
            const electronLineMatch = content.match(
                /"(?:%~?dp0%?\\?)([^"\r\n]+\.exe)"\s+([^\r\n]*?)"(?:%~?dp0%?\\?)([^"\r\n]+\.(?:[cm]?js))"\s+%\*/i
            );
            if (electronLineMatch?.[1] && electronLineMatch[3]) {
                const exePath = resolve(shimDir, electronLineMatch[1]);
                const scriptPath = resolve(shimDir, electronLineMatch[3]);
                const middleFlags = (electronLineMatch[2] ?? '')
                    .trim()
                    .split(/\s+/)
                    .filter(Boolean);
                if (existsSync(exePath)) {
                    return {
                        command: exePath,
                        args: [...middleFlags, scriptPath, ...args],
                        needsShell: false,
                        env: { ELECTRON_RUN_AS_NODE: '1' }
                    };
                }
            }
            // Never strip ELECTRON_RUN_AS_NODE or fixed args from an unrecognized Electron shim.
            return { command, args: [...args], needsShell: true };
        }

        // Match standard npm-generated shims: "%dp0%\node_modules\...\cli.js" %*
        const jsMatch = content.match(/"(?:%~?dp0%?\\?)([^"\r\n]+\.(?:[cm]?js))"/i);
        if (jsMatch?.[1]) {
            const scriptPath = resolve(shimDir, jsMatch[1]);
            if (existsSync(scriptPath)) {
                const localNode = resolve(shimDir, 'node.exe');
                const runtime = existsSync(localNode) ? localNode : 'node.exe';
                return {
                    command: runtime,
                    args: [scriptPath, ...args],
                    needsShell: false
                };
            }
        }
        // Match direct .exe wrapper shims ONLY when there are no extra fixed args between .exe and %*:
        // e.g. `"%~dp0\..\bin\tool.exe" %*`
        const directExeMatch = content.match(/"(?:%~?dp0%?\\?)([^"\r\n]+\.exe)"\s+%\*\s*(?:\r?\n|$)/i);
        if (directExeMatch?.[1]) {
            const exePath = resolve(shimDir, directExeMatch[1]);
            if (existsSync(exePath)) {
                return {
                    command: exePath,
                    args: [...args],
                    needsShell: false
                };
            }
        }
    } catch {
        // Fall through to shell execution with windowsHide: true
    }
    return { command, args: [...args], needsShell: true };
}

export function withHiddenWindowsOptions<T extends object>(
    options?: T & { windowsHide?: boolean }
): T & { windowsHide?: boolean } {
    if (process.platform !== 'win32') {
        return (options ?? {}) as T & { windowsHide?: boolean };
    }
    return {
        ...(options ?? {}),
        windowsHide: options?.windowsHide ?? true
    } as T & { windowsHide?: boolean };
}

function mergeResolvedEnv(
    baseEnv: NodeJS.ProcessEnv | undefined,
    extraEnv: Record<string, string> | undefined
): NodeJS.ProcessEnv | undefined {
    if (!extraEnv) return baseEnv;
    return {
        ...(baseEnv ?? process.env),
        ...extraEnv
    };
}

export function spawnHidden(
    command: string,
    args: readonly string[] = [],
    options: SpawnOptions = {}
): ChildProcess {
    const resolved = resolveWindowsCmdShim(command, args);
    const finalOptions: SpawnOptions = {
        ...options,
        ...(resolved.env ? { env: mergeResolvedEnv(options.env, resolved.env) } : {}),
        ...(process.platform === 'win32' ? { windowsHide: true } : {}),
        ...(resolved.needsShell && options.shell === undefined ? { shell: true } : {})
    };
    return spawn(resolved.command, resolved.args, finalOptions);
}

export function execFileHidden(
    file: string,
    args: readonly string[] = [],
    options?: ExecFileOptions,
    callback?: (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => void
): ChildProcess {
    const resolved = resolveWindowsCmdShim(file, args);
    const finalOptions: ExecFileOptions = {
        ...withHiddenWindowsOptions(options ?? {}),
        ...(resolved.env ? { env: mergeResolvedEnv(options?.env, resolved.env) } : {}),
        ...(resolved.needsShell && options?.shell === undefined ? { shell: true } : {})
    };
    if (callback) {
        return execFile(resolved.command, resolved.args, finalOptions, callback as never);
    }
    return execFile(resolved.command, resolved.args, finalOptions, undefined);
}

export function execFileSyncHidden(
    file: string,
    args: readonly string[] = [],
    options?: ExecFileSyncOptions
): string | Buffer {
    const resolved = resolveWindowsCmdShim(file, args);
    const finalOptions: ExecFileSyncOptions = {
        ...withHiddenWindowsOptions(options ?? {}),
        ...(resolved.env ? { env: mergeResolvedEnv(options?.env, resolved.env) } : {}),
        ...(resolved.needsShell && options?.shell === undefined ? { shell: true } : {})
    };
    return execFileSync(resolved.command, resolved.args, finalOptions);
}

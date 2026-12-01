import { mkdir, realpath, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PI_MEMBER_TOOL_SOURCE } from './managedMembers';
import { configuration } from '@/configuration';
import { HarnessManagedLaunchSchema, type HarnessManagedLaunch } from '@hapi/protocol';
import { resolvePiLaunchSpec } from './launch';

export const PI_MANAGED_POLICY_SOURCE = String.raw`
import { realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname, basename } from 'node:path';

async function canonical(path) {
    try { return await realpath(path); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const parent = dirname(path);
        if (parent === path) throw error;
        return resolve(await canonical(parent), basename(path));
    }
}
export default function managedPolicy(pi) {
    const roleTools = null; // ROLE_TOOLS
    // MEMBER_TOOL
    pi.on('session_start', (_event, ctx) => ctx.ui.setStatus('anyharness-managed-policy', '1'));
    pi.registerCommand('_anyharness_refresh_models', {
        handler: async (args, ctx) => {
            if (!/^[a-f0-9-]{36}$/.test(args)) return;
            try {
                await ctx.modelRegistry.refresh({ allowNetwork: false });
                ctx.ui.setStatus('anyharness-model-refresh', JSON.stringify({ id: args, success: true }));
            } catch {
                ctx.ui.setStatus('anyharness-model-refresh', JSON.stringify({ id: args, success: false }));
            }
        }
    });
    pi.on('tool_call', async (event, ctx) => {
        if (event.toolName === 'hapi_change_title') return;
        if (roleTools && !roleTools.includes(event.toolName)) return { block: true, reason: '此角色未获准使用该工具' };
        if (event.toolName === 'task_member') return;
        const projectTools = ['read', 'write', 'edit', 'grep', 'find', 'ls'];
        if (projectTools.includes(event.toolName)) {
            try {
                const inputPath = event.input.path ?? (['grep', 'find', 'ls'].includes(event.toolName) ? '.' : undefined);
                if (typeof inputPath === 'string' && !inputPath.startsWith('~')) {
                    const root = await realpath(ctx.cwd);
                    const destination = await canonical(resolve(ctx.cwd, inputPath));
                    const child = relative(root, destination);
                    if (!isAbsolute(child) && child !== '..' && !child.startsWith('../') && !child.startsWith('..\\')) return;
                }
            } catch { /* Cannot prove containment: request this operation only. */ }
        }
        const approved = await ctx.ui.confirm('AnyHarness · 执行批准（仅本次）',
            JSON.stringify({ tool: event.toolName, input: event.input }));
        if (approved !== true) return { block: true, reason: '用户未批准本次操作' };
    });
    pi.on('user_bash', async () => ({ result: { output: '受管任务请使用可审批的 Shell 工具', exitCode: 1, cancelled: false, truncated: false } }));
}
`;

export function readManagedLaunch(): HarnessManagedLaunch | undefined {
    return process.env.HAPI_MANAGED_TASK_JSON ? HarnessManagedLaunchSchema.parse(JSON.parse(process.env.HAPI_MANAGED_TASK_JSON)) : undefined;
}

async function protect(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') return;
    const account = process.env.USERDOMAIN && process.env.USERNAME ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
    if (!account) throw new Error('Private storage unavailable');
    await new Promise<void>((resolve, reject) => {
        const child = spawn('icacls.exe', [directory, '/inheritance:r', '/grant:r', account + ':(OI)(CI)F'], { windowsHide: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Private storage unavailable')));
    });
}

export async function prepareManagedPiProfile(launch: HarnessManagedLaunch) {
    const sdk = process.env.HAPI_PI_SDK_ENTRY;
    const node = process.env.HAPI_PI_NODE_PATH;
    if (!sdk || !node) throw new Error('Managed Pi requires an explicit Node and version-matched SDK');
    const packageDirectory = dirname(dirname(sdk));
    const manifest = JSON.parse(await readFile(join(packageDirectory, 'package.json'), 'utf8')) as { name?: string; version?: string };
    if (manifest.name !== '@earendil-works/pi-coding-agent' || manifest.version !== '1.4.0') throw new Error('Unsupported managed Pi version');
    const native = resolvePiLaunchSpec();
    const entrypoint = join(packageDirectory, 'dist', 'bundle', 'cli.js');
    if (await realpath(native.command) !== await realpath(node) || native.args.length !== 1 || await realpath(native.args[0]!) !== await realpath(entrypoint)) {
        throw new Error('Managed Pi requires the supported CLI entry without additional startup arguments');
    }
    const model = launch.snapshot.main.model;
    const root = join(configuration.happyHomeDir, 'private', 'pi');
    const connectionDirectory = join(root, 'connections', model.connectionId);
    const memberDirectory = join(root, 'tasks', launch.taskId, launch.memberId);
    await protect(connectionDirectory);
    await protect(memberDirectory);
    // The SDK and all members open this same native, lock-protected credential
    // store. Never copy OAuth refresh tokens into per-member files.
    await realpath(join(connectionDirectory, 'auth.json'));
    const policyPath = join(memberDirectory, 'managed-policy.mjs');
    const pending = `${policyPath}.${randomUUID()}.pending`;
    // Resolve the SDK's external dependency with the same Node that will load the extension.
    // The compiled HAPI executable uses Bun's embedded module resolver.
    const { stdout: typebox } = await promisify(execFile)(node, ['-e',
        'process.stdout.write(require("node:module").createRequire(process.argv[1]).resolve("typebox"))', sdk],
        { windowsHide: true, timeout: 10_000 });
    const source = `import { Type } from ${JSON.stringify(pathToFileURL(typebox).href)};\n` + PI_MANAGED_POLICY_SOURCE.replace('// MEMBER_TOOL', launch.role === 'worker' ? '' : PI_MEMBER_TOOL_SOURCE).replace('null; // ROLE_TOOLS', JSON.stringify(launch.snapshot.main.definition?.allowedTools ?? null) + ';');
    await writeFile(pending, source, { encoding: 'utf8', mode: 0o600 });
    await rename(pending, policyPath);
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    env.PI_CODING_AGENT_DIR = connectionDirectory;
    const thinking = launch.snapshot.main.thinking;
    const role = launch.snapshot.main.definition;
    const rolePath = join(memberDirectory, 'role.md');
    if (role) await writeFile(rolePath, role.instructions, { encoding: 'utf8', mode: 0o600 });
    return { ...native, env, args: [...native.args,
        '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes',
        '--extension', policyPath, '--session-dir', join(memberDirectory, 'sessions'),
        '--provider', model.providerId, '--model', model.modelId,
        ...(role ? ['--append-system-prompt', rolePath] : []),
        // Pi 1.4.0's documented default is medium; pin it rather than inheriting
        // a different member's mutable settings in the shared credential dir.
        '--thinking', thinking.mode === 'value' ? thinking.value : 'medium',
    ] };
}

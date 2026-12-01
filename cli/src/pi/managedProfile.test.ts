import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, symlink, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { PI_MANAGED_POLICY_SOURCE } from './managedProfile';

describe('managed Pi permission boundary', () => {
    it('approves project paths directly, but waits for each Shell decision before execution', async () => {
        const source = 'data:text/javascript;base64,' + Buffer.from(PI_MANAGED_POLICY_SOURCE).toString('base64');
        const extension = await import(/* @vite-ignore */ source) as { default: (pi: unknown) => void };
        type Handler = (event: unknown, context: unknown) => Promise<unknown>;
        const handlers = new Map<string, Handler>();
        extension.default({ on: (name: string, handler: Handler) => handlers.set(name, handler), registerCommand: vi.fn() });
        const directory = await mkdtemp(join(tmpdir(), 'pi-policy-'));
        const root = await realpath(directory);
        try {
            await mkdir(join(root, 'project'));
            await mkdir(join(root, 'outside'));
            // Junctions do not need Windows developer-mode symlink permission.
            await symlink(join(root, 'outside'), join(root, 'project', 'link'), process.platform === 'win32' ? 'junction' : 'dir');
            let decide!: (value: boolean) => void;
            const confirm = vi.fn(() => new Promise<boolean>(resolve => { decide = resolve; }));
            const context = { cwd: join(root, 'project'), ui: { confirm } };
            const toolCall = handlers.get('tool_call')!;
            await expect(toolCall({ toolName: 'write', input: { path: 'new/file.txt' } }, context)).resolves.toBeUndefined();
            expect(confirm).not.toHaveBeenCalled();
            const external = toolCall({ toolName: 'read', input: { path: 'link/private.txt' } }, context);
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
            decide(false);
            await expect(external).resolves.toMatchObject({ block: true });
            const shell = toolCall({ toolName: 'bash', input: { command: 'echo approved' } }, context);
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
            decide(true);
            await expect(shell).resolves.toBeUndefined();
            const secondShell = toolCall({ toolName: 'bash', input: { command: 'echo second' } }, context);
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(3));
            decide(false);
            await expect(secondShell).resolves.toMatchObject({ block: true });
        } finally {
            const child = relative(await realpath(tmpdir()), root);
            if (child && !child.startsWith('..') && !isAbsolute(child)) await rm(root, { recursive: true, force: true });
        }
    });
});

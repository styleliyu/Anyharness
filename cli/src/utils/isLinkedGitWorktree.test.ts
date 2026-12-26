import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readWorktreeFromGit } from './worktreeEnv';

vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));

describe('linked Git worktree detection', () => {
    let root: string;
    let primary: string;
    let linked: string;
    const probeOptions = { timeout: process.platform === 'win32' ? 8_000 : 5_000 };

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-linked-worktree-'));
        primary = join(root, 'primary');
        linked = join(root, 'feature');
        for (const key of Object.keys(process.env)) {
            if (key.startsWith('GIT_')) vi.stubEnv(key, undefined);
        }
        vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
        vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-config'));
        vi.stubEnv('GIT_CEILING_DIRECTORIES', root);
        const git = (...args: string[]) => promisify(execFile)('git', args, {
            cwd: root, windowsHide: true, timeout: 8_000
        });
        await git('init', '--quiet', primary);
        await git('-C', primary, '-c', 'user.name=test', '-c', 'user.email=test@example.com',
            'commit', '--quiet', '--allow-empty', '-m', 'init');
        await git('-C', primary, 'worktree', 'add', '--quiet', '-b', 'feature', linked);
    }, process.platform === 'win32' ? 30_000 : 10_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (root) await rm(root, { recursive: true, force: true });
    });

    it('excludes the primary working tree even when it has linked checkouts', probeOptions, async () => {
        expect(await readWorktreeFromGit(primary)).toBeNull();
    });

    it('identifies a linked checkout and its original repository', probeOptions, async () => {
        expect(await readWorktreeFromGit(linked)).toMatchObject({
            basePath: await realpath(primary), worktreePath: await realpath(linked), branch: 'feature'
        });
    });

    it('excludes a non-git directory', probeOptions, async () => {
        expect(await readWorktreeFromGit(root)).toBeNull();
    });
});

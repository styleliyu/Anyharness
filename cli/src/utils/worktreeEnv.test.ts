import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readWorktreeEnv } from './worktreeEnv';

vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));

describe('worktree discovery for session metadata', () => {
    let root: string;
    let primary: string;
    let linked: string;
    let detached: string;
    let unborn: string;
    let redirected: string;

    // Six Git launches can exceed the default setup budget on Windows. Individual probes keep the normal limit.
    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'hapi-worktree-env-'));
        primary = join(root, 'primary');
        linked = join(root, 'review tree');
        detached = join(root, 'detached');
        unborn = join(root, 'unborn');
        redirected = join(root, 'redirected');
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
        const git = (...args: string[]) => promisify(execFile)('git', args, {
            cwd: root,
            windowsHide: true,
            timeout: 8_000,
            env: {
                ...env,
                GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-global-config'),
                GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
                GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com'
            }
        });
        await git('init', '--quiet', primary);
        await git('-C', primary, 'commit', '--quiet', '--allow-empty', '-m', 'base');
        await git('-C', primary, 'worktree', 'add', '--quiet', '-b', 'review/check', linked);
        await git('-C', primary, 'worktree', 'add', '--quiet', '--detach', detached);
        await git('-C', primary, 'worktree', 'add', '--quiet', '--detach', unborn);
        await git('-C', unborn, 'symbolic-ref', 'HEAD', 'refs/heads/new-feature');
        await mkdir(join(primary, 'src'));
        await mkdir(join(linked, 'src'));
        await mkdir(redirected);
        await writeFile(join(redirected, '.git'), 'gitdir: ../primary/.git\n');
    }, process.platform === 'win32' ? 30_000 : 10_000);

    afterAll(async () => {
        if (root) await rm(root, { recursive: true, force: true });
    });

    beforeEach(() => {
        for (const name of ['HAPI_WORKTREE_BASE_PATH', 'HAPI_WORKTREE_BRANCH', 'HAPI_WORKTREE_NAME',
            'HAPI_WORKTREE_PATH', 'HAPI_WORKTREE_CREATED_AT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) {
            vi.stubEnv(name, undefined);
        }
        vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
        vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-config'));
    });

    afterEach(() => { vi.unstubAllEnvs(); });

    it('prefers a complete runner record even when git is unavailable', async () => {
        vi.stubEnv('PATH', root);
        vi.stubEnv('HAPI_INVOKED_CWD', root);
        vi.stubEnv('HAPI_WORKTREE_BASE_PATH', primary);
        vi.stubEnv('HAPI_WORKTREE_NAME', 'preset');
        vi.stubEnv('HAPI_WORKTREE_PATH', linked);
        vi.stubEnv('HAPI_WORKTREE_BRANCH', 'preset-branch');
        vi.stubEnv('HAPI_WORKTREE_CREATED_AT', '123');
        expect(await readWorktreeEnv()).toEqual({
            basePath: primary, name: 'preset', worktreePath: linked, branch: 'preset-branch', createdAt: 123
        });
        vi.stubEnv('HAPI_WORKTREE_CREATED_AT', 'invalid');
        expect(await readWorktreeEnv()).toBeNull();
    });

    it('ignores non-Git folders', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', root);
        expect(await readWorktreeEnv()).toBeNull();
    });

    it('stops discovery without failing session creation when the probe budget expires', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', linked);
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort());
        try {
            expect(await readWorktreeEnv()).toBeNull();
            expect(timeout).toHaveBeenCalledWith(5_000);
        } finally {
            timeout.mockRestore();
        }
    });

    it('recognizes the primary checkout from a nested directory', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', join(primary, 'src'));
        expect(await readWorktreeEnv()).toBeNull();
    });

    it('does not treat a .git file pointing directly at the common store as a linked checkout', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', redirected);
        expect(await readWorktreeEnv()).toBeNull();
    });

    it('resolves a linked worktree root, parent and branch from a subdirectory', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', join(linked, 'src'));
        const result = await readWorktreeEnv();
        expect(result).toMatchObject({
            basePath: await realpath(primary), worktreePath: await realpath(linked),
            branch: 'review/check', name: 'review tree'
        });
        expect(result?.createdAt).toBeGreaterThan(0);
    });

    it('keeps the abbreviated commit for detached worktrees', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', detached);
        const result = await readWorktreeEnv();
        expect(result?.branch).toMatch(/^[a-f0-9]{7,}$/);
        expect(result?.worktreePath).toBe(await realpath(detached));
    });

    it('keeps a linked branch name before it has a commit', async () => {
        vi.stubEnv('HAPI_INVOKED_CWD', unborn);
        expect(await readWorktreeEnv()).toMatchObject({
            branch: 'new-feature', worktreePath: await realpath(unborn)
        });
    });
});

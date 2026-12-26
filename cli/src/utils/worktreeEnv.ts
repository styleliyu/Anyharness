import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { WorktreeInfo } from '@/runner/worktree';
import { logger } from '@/ui/logger';
import { getInvokedCwd } from '@/utils/invokedCwd';

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 5_000;

export async function readWorktreeEnv(): Promise<WorktreeInfo | null> {
    return readWorktreeFromEnv() ?? readWorktreeFromGit(getInvokedCwd());
}

function readWorktreeFromEnv(): WorktreeInfo | null {
    const basePath = process.env.HAPI_WORKTREE_BASE_PATH?.trim();
    const branch = process.env.HAPI_WORKTREE_BRANCH?.trim();
    const name = process.env.HAPI_WORKTREE_NAME?.trim();
    const worktreePath = process.env.HAPI_WORKTREE_PATH?.trim();
    const createdAtRaw = process.env.HAPI_WORKTREE_CREATED_AT?.trim();

    if (!basePath || !branch || !name || !worktreePath || !createdAtRaw) {
        return null;
    }

    const createdAt = Number(createdAtRaw);
    if (!Number.isFinite(createdAt)) {
        return null;
    }

    return {
        basePath,
        branch,
        name,
        worktreePath,
        createdAt
    };
}

export async function readWorktreeFromGit(cwd: string): Promise<WorktreeInfo | null> {
    const start = Date.now();
    let result: WorktreeInfo | null = null;

    try {
        const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
        const git = async (args: string[]) => {
            signal.throwIfAborted();
            const { stdout } = await execFileAsync('git', args, {
                cwd, encoding: 'utf8', windowsHide: true, signal, maxBuffer: 64 * 1024
            });
            return stdout.trim();
        };
        const output = await git([
            'rev-parse', '--is-inside-work-tree', '--git-dir', '--git-common-dir',
            '--show-toplevel', '--abbrev-ref', '--verify', '--quiet', 'HEAD'
        ]).catch((error: { code?: number | string; stdout?: string }) => {
            // An unborn branch still has a symbolic name. Git emits the four
            // directory fields before --verify --quiet returns status 1.
            if (error.code === 1 && typeof error.stdout === 'string') return error.stdout.trim();
            throw error;
        });
        const [inside, gitDir, commonDir, root, ref, ...extra] = output.split(/\r?\n/);
        if (inside !== 'true' || !gitDir || !commonDir || !root || extra.length || gitDir === commonDir) {
            return null;
        }

        const [resolvedGitDir, resolvedGitCommonDir] = await Promise.all([
            normalizePath(gitDir, cwd), normalizePath(commonDir, cwd)
        ]);
        if (resolvedGitDir === resolvedGitCommonDir) {
            return null;
        }

        const branch = ref === 'HEAD' ? await git(['rev-parse', '--short', 'HEAD'])
            : ref || await git(['symbolic-ref', '--short', 'HEAD']);
        if (!branch || /[\r\n]/.test(branch)) {
            return null;
        }

        const worktreePath = await normalizePath(root, cwd);
        result = {
            basePath: dirname(resolvedGitCommonDir),
            branch,
            name: basename(worktreePath),
            worktreePath,
            createdAt: await readCreatedAt(worktreePath)
        };
        return result;
    } catch {
        return null;
    } finally {
        const elapsedMs = Date.now() - start;
        logger.debug(`[WORKTREE] Git probe ${result ? 'hit' : 'miss'} in ${elapsedMs}ms`);
    }
}

async function normalizePath(rawPath: string, cwd: string): Promise<string> {
    const resolved = resolve(cwd, rawPath);
    try {
        return await realpath(resolved);
    } catch {
        return resolved;
    }
}

async function readCreatedAt(worktreePath: string): Promise<number> {
    try {
        const info = await stat(worktreePath);
        const birthtimeMs = Math.round(info.birthtimeMs);
        if (Number.isFinite(birthtimeMs) && birthtimeMs > 0) {
            return birthtimeMs;
        }
        const ctimeMs = Math.round(info.ctimeMs);
        if (Number.isFinite(ctimeMs) && ctimeMs > 0) {
            return ctimeMs;
        }
    } catch {
        return Date.now();
    }
    return Date.now();
}

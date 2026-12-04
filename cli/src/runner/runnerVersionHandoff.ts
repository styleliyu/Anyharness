import type fs from 'fs/promises';

import { logger } from '@/ui/logger';
import {
  acquireRunnerLock,
  readRunnerState,
  releaseRunnerLock,
  writeRunnerState,
  type RunnerLocallyPersistedState,
} from '@/persistence';
import { getCliArgs } from '@/utils/cliArgs';
import { isProcessAlive } from '@/utils/process';
import { spawnHappyCLI } from '@/utils/spawnHappyCLI';
import { getInstalledCliMtimeMs, waitForRunnerHandoff } from './controlClient';

const HANDOFF_RETRY_BACKOFF_MS = 5 * 60_000;

export async function detectAuthorizedHandoff(): Promise<boolean> {
  const handoffFromPidRaw = process.env.HAPI_RUNNER_HANDOFF_FROM_PID;
  const handoffFromPid = handoffFromPidRaw ? Number(handoffFromPidRaw) : NaN;
  if (!Number.isFinite(handoffFromPid) || handoffFromPid <= 0) {
    return false;
  }
  const existingState = await readRunnerState();
  if (existingState?.pid === handoffFromPid && isProcessAlive(handoffFromPid)) {
    logger.debug(`[RUNNER RUN] Authorized handoff from parent runner PID ${handoffFromPid}; skipping stopRunner() and version-match short-circuit`);
    return true;
  }
  logger.debug(`[RUNNER RUN] HAPI_RUNNER_HANDOFF_FROM_PID=${handoffFromPidRaw} set but no matching live parent in state (state.pid=${existingState?.pid ?? 'none'}); ignoring handoff signal`);
  return false;
}

export function resolveStartedArgv(): string[] {
  const rawStartedWithArgv = getCliArgs();
  return rawStartedWithArgv[0] === 'runner'
    ? rawStartedWithArgv
    : ['runner', 'start-sync'];
}

export interface RunnerHeartbeatHandoffOptions {
  fileState: RunnerLocallyPersistedState;
  startedWithCliMtimeMs: number | undefined;
  startedWithArgv: string[];
  getLockHandle: () => fs.FileHandle;
  setLockHandle: (handle: fs.FileHandle) => void;
  pruneStaleProcesses: () => Promise<void>;
  requestShutdown: (source: 'hapi-app' | 'hapi-cli' | 'os-signal' | 'exception', errorMessage?: string) => void;
}

export function startRunnerHeartbeatAndVersionHandoff(
  opts: RunnerHeartbeatHandoffOptions
): { stop: () => void } {
  const heartbeatIntervalMs = parseInt(process.env.HAPI_RUNNER_HEARTBEAT_INTERVAL || '60000');
  let heartbeatRunning = false;
  // Leave startedWithCliMtimeMs immutable so runner.state.json stays honest;
  // throttle failed handoff retries via this timestamp instead.
  let nextHandoffAttemptAt = 0;

  const tryVersionHandoff = async (timer: NodeJS.Timeout): Promise<'continued' | 'deferred' | 'exited'> => {
    if (process.env.HAPI_DISABLE_VERSION_HANDOFF === '1') {
      if (process.env.DEBUG) {
        logger.debug('[RUNNER RUN] HAPI_DISABLE_VERSION_HANDOFF=1 set, skipping mtime/version drift self-restart');
      }
      return 'continued';
    }
    const installedCliMtimeMs = getInstalledCliMtimeMs();
    if (
      typeof installedCliMtimeMs !== 'number' ||
      typeof opts.startedWithCliMtimeMs !== 'number' ||
      installedCliMtimeMs === opts.startedWithCliMtimeMs ||
      Date.now() < nextHandoffAttemptAt
    ) {
      return 'continued';
    }

    logger.debug('[RUNNER RUN] Runner is outdated, triggering self-restart with latest version');
    const handoffArgv = opts.startedWithArgv;

    try {
      spawnHappyCLI(handoffArgv, {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          HAPI_RUNNER_HANDOFF_FROM_PID: String(process.pid),
        },
      });
    } catch (error) {
      logger.debug(`[RUNNER RUN] Failed to spawn replacement runner; staying alive to avoid an offline machine. Next handoff attempt in ${Math.round(HANDOFF_RETRY_BACKOFF_MS / 1000)}s.`, error);
      nextHandoffAttemptAt = Date.now() + HANDOFF_RETRY_BACKOFF_MS;
      return 'deferred';
    }

    try {
      await releaseRunnerLock(opts.getLockHandle());
    } catch (error) {
      logger.debug('[RUNNER RUN] Failed to release lock for child handoff; continuing wait anyway', error);
    }

    logger.debug(`[RUNNER RUN] Spawned replacement runner with argv: ${JSON.stringify(handoffArgv)}; released lock; waiting for handoff`);

    const handoffOk = await waitForRunnerHandoff(process.pid, { timeoutMs: 30_000 });
    if (!handoffOk) {
      logger.debug('[RUNNER RUN] Replacement runner did not register within 30s; attempting to re-acquire lock and stay alive to avoid leaving the machine offline.');
      const reacquired = await acquireRunnerLock(60, 500);
      if (!reacquired) {
        logger.debug('[RUNNER RUN] Could not re-acquire runner lock after failed handoff; another process holds it. Exiting cleanly.');
        clearInterval(timer);
        process.exit(0);
        return 'exited';
      }
      opts.setLockHandle(reacquired);
      nextHandoffAttemptAt = Date.now() + HANDOFF_RETRY_BACKOFF_MS;
      return 'deferred';
    }

    logger.debug('[RUNNER RUN] Handoff confirmed; clearing heartbeat and exiting cleanly');
    clearInterval(timer);
    process.exit(0);
    return 'exited';
  };

  const timer = setInterval(async () => {
    if (heartbeatRunning) return;
    heartbeatRunning = true;

    try {
      if (process.env.DEBUG) {
        logger.debug(`[RUNNER RUN] Health check started at ${new Date().toLocaleString()}`);
      }

      await opts.pruneStaleProcesses();

      const handoffOutcome = await tryVersionHandoff(timer);
      if (handoffOutcome !== 'continued') {
        return;
      }

      const runnerState = await readRunnerState();
      if (runnerState && runnerState.pid !== process.pid) {
        logger.debug('[RUNNER RUN] Somehow a different runner was started without killing us. We should kill ourselves.');
        opts.requestShutdown('exception', 'A different runner was started without killing us. We should kill ourselves.');
      }

      try {
        const updatedState: RunnerLocallyPersistedState = {
          ...opts.fileState,
          lastHeartbeat: new Date().toLocaleString(),
        };
        writeRunnerState(updatedState);
        if (process.env.DEBUG) {
          logger.debug(`[RUNNER RUN] Health check completed at ${updatedState.lastHeartbeat}`);
        }
      } catch (error) {
        logger.debug('[RUNNER RUN] Failed to write heartbeat', error);
      }
    } finally {
      heartbeatRunning = false;
    }
  }, heartbeatIntervalMs);

  return {
    stop: () => {
      clearInterval(timer);
      logger.debug('[RUNNER RUN] Health check interval cleared');
    },
  };
}

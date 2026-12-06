import { ApiClient } from '@/api/api';
import type { RunnerState } from '@/api/types';
import { logger } from '@/ui/logger';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';
import { configuration } from '@/configuration';
import packageJson from '../../package.json';
import { getEnvironmentInfo } from '@/ui/doctor';
import {
  acquireRunnerLock,
  releaseRunnerLock,
  writeRunnerState,
  type RunnerLocallyPersistedState,
} from '@/persistence';
import { isWindows } from '@/utils/process';
import { RUNNER_CAPABILITIES } from '@hapi/protocol';
import { withRetry } from '@/utils/time';
import { isRetryableConnectionError } from '@/utils/errorUtils';
import { buildMachineMetadata } from '@/agent/sessionFactory';
import { resolveWorkspaceRoots } from '@/utils/workspaceRoot';

import {
  cleanupRunnerState,
  getInstalledCliMtimeMs,
  isRunnerRunningCurrentlyInstalledHappyVersion,
  stopRunner,
} from './controlClient';
import { startRunnerControlServer } from './controlServer';
import { hashRunnerCliApiToken, hashRunnerExtraHeaders } from './runnerIdentity';
import {
  classifyRecoveredProcessGeneration,
  probeRecoveredProcessGeneration,
  RunnerStateStore,
} from './runnerStateStore';
import {
  buildCliArgs,
  createSpawnDeduplicator,
  releaseRecoveredSpawnDedupe,
  SessionProcessManager,
  type SpawnDeduplicator,
} from './sessionProcessManager';
import {
  detectAuthorizedHandoff,
  resolveStartedArgv,
  startRunnerHeartbeatAndVersionHandoff,
} from './runnerVersionHandoff';

export {
  buildCliArgs,
  classifyRecoveredProcessGeneration,
  createSpawnDeduplicator,
  probeRecoveredProcessGeneration,
  releaseRecoveredSpawnDedupe,
  type SpawnDeduplicator,
};

type ShutdownSource = 'hapi-app' | 'hapi-cli' | 'os-signal' | 'exception';

function installSignalHandlers(
  requestShutdown: (source: ShutdownSource, errorMessage?: string) => void
): void {
  process.on('SIGINT', () => {
    logger.debug('[RUNNER RUN] Received SIGINT');
    requestShutdown('os-signal');
  });

  process.on('SIGTERM', () => {
    logger.debug('[RUNNER RUN] Received SIGTERM');
    requestShutdown('os-signal');
  });

  if (isWindows()) {
    process.on('SIGBREAK', () => {
      logger.debug('[RUNNER RUN] Received SIGBREAK');
      requestShutdown('os-signal');
    });
  }

  process.on('uncaughtException', (error) => {
    logger.debug('[RUNNER RUN] FATAL: Uncaught exception', error);
    logger.debug(`[RUNNER RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.debug('[RUNNER RUN] FATAL: Unhandled promise rejection', reason);
    logger.debug('[RUNNER RUN] Rejected promise:', promise);
    const error = reason instanceof Error ? reason : new Error(`Unhandled promise rejection: ${reason}`);
    logger.debug(`[RUNNER RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('exit', (code) => {
    logger.debug(`[RUNNER RUN] Process exiting with code: ${code}`);
  });

  process.on('beforeExit', (code) => {
    logger.debug(`[RUNNER RUN] Process about to exit with code: ${code}`);
  });
}

export async function startRunner(options: { workspaceRoots?: string[] } = {}): Promise<void> {
  let requestShutdown!: (source: ShutdownSource, errorMessage?: string) => void;
  const resolvesWhenShutdownRequested = new Promise<{ source: ShutdownSource; errorMessage?: string }>((resolve) => {
    requestShutdown = (source, errorMessage) => {
      logger.debug(`[RUNNER RUN] Requesting shutdown (source: ${source}, errorMessage: ${errorMessage})`);
      setTimeout(async () => {
        logger.debug('[RUNNER RUN] Startup malfunctioned, forcing exit with code 1');
        await new Promise((r) => setTimeout(r, 100));
        process.exit(1);
      }, 1_000);
      resolve({ source, errorMessage });
    };
  });

  installSignalHandlers(requestShutdown);

  logger.debug('[RUNNER RUN] Starting runner process...');
  logger.debugLargeJson('[RUNNER RUN] Environment', getEnvironmentInfo());

  const isAuthorizedHandoff = await detectAuthorizedHandoff();
  if (!isAuthorizedHandoff) {
    const runningRunnerVersionMatches = await isRunnerRunningCurrentlyInstalledHappyVersion();
    if (!runningRunnerVersionMatches) {
      logger.debug('[RUNNER RUN] Runner version mismatch detected, restarting runner with current CLI version');
      await stopRunner();
    } else {
      logger.debug('[RUNNER RUN] Runner version matches, keeping existing runner');
      console.log('Runner already running with matching version');
      process.exit(0);
    }
  }

  const lockMaxAttempts = isAuthorizedHandoff ? 60 : 5;
  const lockDelayIncrementMs = isAuthorizedHandoff ? 500 : 200;
  const initialLockHandle = await acquireRunnerLock(lockMaxAttempts, lockDelayIncrementMs);
  if (!initialLockHandle) {
    logger.debug('[RUNNER RUN] Runner lock file already held, another runner is running');
    process.exit(0);
  }
  let runnerLockHandle = initialLockHandle;

  try {
    const { machineId } = await authAndSetupMachineIfNeeded();
    logger.debug('[RUNNER RUN] Auth and machine setup complete');

    const stateStore = new RunnerStateStore(configuration.runnerStateFile);
    const processManager = new SessionProcessManager(stateStore);

    const { port: controlPort, stop: stopControlServer } = await startRunnerControlServer({
      getChildren: processManager.getCurrentChildren,
      stopSession: processManager.stopSession,
      spawnSession: processManager.spawnSession,
      requestShutdown: () => requestShutdown('hapi-cli'),
      onHappySessionWebhook: processManager.onHappySessionWebhook,
    });

    const startedWithCliMtimeMs = getInstalledCliMtimeMs();
    const startedWithArgv = resolveStartedArgv();
    const startedWithVersionHandoffDisabled = process.env.HAPI_DISABLE_VERSION_HANDOFF === '1';

    const fileState: RunnerLocallyPersistedState = {
      sharedCodexRuntime: true,
      pid: process.pid,
      httpPort: controlPort,
      startTime: new Date().toLocaleString(),
      startedWithCliVersion: packageJson.version,
      startedWithCliMtimeMs,
      startedWithApiUrl: configuration.apiUrl,
      startedWithMachineId: machineId,
      startedWithCliApiTokenHash: hashRunnerCliApiToken(configuration.cliApiToken),
      startedWithExtraHeadersHash: hashRunnerExtraHeaders(configuration.extraHeaders),
      startedWithArgv,
      startedWithVersionHandoffDisabled,
      runnerLogPath: logger.logFilePath,
    };
    writeRunnerState(fileState);
    logger.debug('[RUNNER RUN] Runner state written');

    const initialRunnerState: RunnerState = {
      status: 'offline',
      pid: process.pid,
      httpPort: controlPort,
      startedAt: Date.now(),
      capabilities: { ...RUNNER_CAPABILITIES },
    };

    const api = await ApiClient.create();
    const workspaceRoots = resolveWorkspaceRoots(options.workspaceRoots);
    logger.debug(`[RUNNER RUN] Workspace roots: ${workspaceRoots?.join(', ') ?? '(not set)'}`);

    const machine = await withRetry(
      () => api.getOrCreateMachine({
        machineId,
        metadata: buildMachineMetadata({
          workspaceRoots,
          startedCliMtimeMs: startedWithCliMtimeMs,
          asRunner: true,
        }),
        runnerState: initialRunnerState,
      }),
      {
        maxAttempts: 60,
        minDelay: 1000,
        maxDelay: 30000,
        shouldRetry: isRetryableConnectionError,
        onRetry: (error, attempt, nextDelayMs) => {
          const errorMsg = error instanceof Error ? error.message : String(error);
          logger.debug(`[RUNNER RUN] Failed to register machine (attempt ${attempt}), retrying in ${nextDelayMs}ms: ${errorMsg}`);
        },
      }
    );
    logger.debug(`[RUNNER RUN] Machine registered: ${machine.id}`);

    const apiMachine = api.machineSyncClient(machine, { workspaceRoots });
    apiMachine.setRPCHandlers({
      spawnSession: processManager.spawnSession,
      stopSession: processManager.stopSession,
      requestShutdown: () => requestShutdown('hapi-app'),
    });

    apiMachine.connect();
    if (process.env.ANYHARNESS_ENABLE_NON_PRIMARY_PROBES === '1') {
        // Keep runner startup lightweight without deprecated Cursor model prewarm.
    }

    console.log('');
    console.log('Hapi runner started.');
    console.log(`  Workspace roots: ${workspaceRoots?.join(', ') ?? '(not set — browsing and spawning are unrestricted)'}`);
    console.log(`  Hub URL:        ${configuration.apiUrl}`);
    console.log(`  Machine ID:     ${machine.id}`);
    console.log(`  Control port:   ${controlPort}`);
    console.log('Waiting for sessions. Press Ctrl+C to stop.');
    console.log('');

    processManager.setReportSpawnOutcomeToHub((outcome) => {
      void apiMachine.updateRunnerState((state: RunnerState | null) => {
        const baseState: RunnerState = state ? { ...state } : { status: 'running' };
        if (typeof baseState.pid !== 'number') baseState.pid = process.pid;
        if (typeof baseState.httpPort !== 'number') baseState.httpPort = controlPort;
        if (typeof baseState.startedAt !== 'number') baseState.startedAt = Date.now();
        if (outcome.type === 'success') {
          return { ...baseState, lastSpawnError: null };
        }
        return {
          ...baseState,
          lastSpawnError: {
            message: outcome.details.message,
            pid: outcome.details.pid,
            exitCode: outcome.details.exitCode ?? null,
            signal: outcome.details.signal ?? null,
            at: Date.now(),
          },
        };
      }).catch((error) => {
        logger.debug('[RUNNER RUN] Failed to update runner state with spawn outcome', error);
      });
    });

    const heartbeat = startRunnerHeartbeatAndVersionHandoff({
      fileState,
      startedWithCliMtimeMs,
      startedWithArgv,
      getLockHandle: () => runnerLockHandle,
      setLockHandle: (handle) => { runnerLockHandle = handle; },
      pruneStaleProcesses: () => processManager.pruneStaleProcesses(),
      requestShutdown,
    });

    const cleanupAndShutdown = async (source: ShutdownSource, errorMessage?: string) => {
      logger.debug(`[RUNNER RUN] Starting proper cleanup (source: ${source}, errorMessage: ${errorMessage})...`);
      heartbeat.stop();

      await apiMachine.updateRunnerState((state: RunnerState | null) => ({
        ...state,
        status: 'shutting-down',
        shutdownRequestedAt: Date.now(),
        shutdownSource: source,
      }));
      await new Promise((resolve) => setTimeout(resolve, 100));

      apiMachine.shutdown();
      await stopControlServer();
      await cleanupRunnerState();
      await releaseRunnerLock(runnerLockHandle);

      logger.debug('[RUNNER RUN] Cleanup completed, exiting process');
      process.exit(0);
    };

    logger.debug('[RUNNER RUN] Runner started successfully, waiting for shutdown request');
    const shutdownRequest = await resolvesWhenShutdownRequested;
    await cleanupAndShutdown(shutdownRequest.source, shutdownRequest.errorMessage);
  } catch (error) {
    logger.debug('[RUNNER RUN][FATAL] Failed somewhere unexpectedly - exiting with code 1', error);
    process.exit(1);
  }
}

export interface EmbeddedRunnerHandle {
  machineId: string;
  controlPort: number;
  getWorkspaceRoots: () => string[] | undefined;
  updateWorkspaceRoots: (roots?: string[]) => Promise<string[] | undefined>;
  stop: (source?: ShutdownSource) => Promise<void>;
}

/**
 * Start the runner inside the same Bun process as Hub (`hapi host`, v0.11.0 Stage 2).
 * Does not install fatal `process.exit` handlers so transient errors stay isolated
 * and workspaceRoots can be hot-reloaded in-process with zero client disconnect.
 */
export async function startEmbeddedRunner(options: {
  workspaceRoots?: string[];
  onShutdownRequested?: (source: ShutdownSource) => void;
} = {}): Promise<EmbeddedRunnerHandle> {
  logger.debug('[HOST RUNNER] Starting embedded runner inside unified hapi host...');

  const initialLockHandle = await acquireRunnerLock(10, 200);
  if (!initialLockHandle) {
    throw new Error('Runner lock file already held by another process');
  }
  let runnerLockHandle = initialLockHandle;
  let currentWorkspaceRoots = resolveWorkspaceRoots(options.workspaceRoots);

  const { machineId } = await authAndSetupMachineIfNeeded();
  const stateStore = new RunnerStateStore(configuration.runnerStateFile);
  const processManager = new SessionProcessManager(stateStore);

  const { port: controlPort, stop: stopControlServer } = await startRunnerControlServer({
    getChildren: processManager.getCurrentChildren,
    stopSession: processManager.stopSession,
    spawnSession: processManager.spawnSession,
    requestShutdown: () => options.onShutdownRequested?.('hapi-cli'),
    onHappySessionWebhook: processManager.onHappySessionWebhook,
  });

  const startedWithCliMtimeMs = getInstalledCliMtimeMs();
  const startedWithArgv = resolveStartedArgv();

  const fileState: RunnerLocallyPersistedState = {
    sharedCodexRuntime: true,
    pid: process.pid,
    httpPort: controlPort,
    startTime: new Date().toLocaleString(),
    startedWithCliVersion: packageJson.version,
    startedWithCliMtimeMs,
    startedWithApiUrl: configuration.apiUrl,
    startedWithMachineId: machineId,
    startedWithCliApiTokenHash: hashRunnerCliApiToken(configuration.cliApiToken),
    startedWithExtraHeadersHash: hashRunnerExtraHeaders(configuration.extraHeaders),
    startedWithArgv,
    startedWithVersionHandoffDisabled: true,
    runnerLogPath: logger.logFilePath,
  };
  writeRunnerState(fileState);

  const initialRunnerState: RunnerState = {
    status: 'offline',
    pid: process.pid,
    httpPort: controlPort,
    startedAt: Date.now(),
    capabilities: { ...RUNNER_CAPABILITIES },
  };

  const api = await ApiClient.create();
  const machine = await withRetry(
    () => api.getOrCreateMachine({
      machineId,
      metadata: buildMachineMetadata({
        workspaceRoots: currentWorkspaceRoots,
        startedCliMtimeMs: startedWithCliMtimeMs,
        asRunner: true,
      }),
      runnerState: initialRunnerState,
    }),
    {
      maxAttempts: 30,
      minDelay: 250,
      maxDelay: 3000,
      shouldRetry: isRetryableConnectionError,
    }
  );

  const apiMachine = api.machineSyncClient(machine, { workspaceRoots: currentWorkspaceRoots });
  apiMachine.setRPCHandlers({
    spawnSession: processManager.spawnSession,
    stopSession: processManager.stopSession,
    requestShutdown: () => options.onShutdownRequested?.('hapi-app'),
  });
  apiMachine.connect();

  processManager.setReportSpawnOutcomeToHub((outcome) => {
    void apiMachine.updateRunnerState((state: RunnerState | null) => {
      const baseState: RunnerState = state ? { ...state } : { status: 'running' };
      if (typeof baseState.pid !== 'number') baseState.pid = process.pid;
      if (typeof baseState.httpPort !== 'number') baseState.httpPort = controlPort;
      if (typeof baseState.startedAt !== 'number') baseState.startedAt = Date.now();
      if (outcome.type === 'success') {
        return { ...baseState, lastSpawnError: null };
      }
      return {
        ...baseState,
        lastSpawnError: {
          message: outcome.details.message,
          pid: outcome.details.pid,
          exitCode: outcome.details.exitCode ?? null,
          signal: outcome.details.signal ?? null,
          at: Date.now(),
        },
      };
    }).catch((error) => {
      logger.debug('[HOST RUNNER] Failed to report spawn outcome', error);
    });
  });

  const heartbeat = startRunnerHeartbeatAndVersionHandoff({
    fileState,
    startedWithCliMtimeMs,
    startedWithArgv,
    getLockHandle: () => runnerLockHandle,
    setLockHandle: (handle) => { runnerLockHandle = handle; },
    pruneStaleProcesses: () => processManager.pruneStaleProcesses(),
    requestShutdown: (source) => options.onShutdownRequested?.(source),
  });

  console.log(`[Host] Embedded runner ready (machine=${machine.id}, controlPort=${controlPort})`);

  let stopped = false;
  return {
    machineId: machine.id,
    controlPort,
    getWorkspaceRoots: () => currentWorkspaceRoots,
    updateWorkspaceRoots: async (roots?: string[]) => {
      currentWorkspaceRoots = resolveWorkspaceRoots(roots);
      await apiMachine.updateWorkspaceRoots(currentWorkspaceRoots);
      return currentWorkspaceRoots;
    },
    stop: async (source: ShutdownSource = 'os-signal') => {
      if (stopped) return;
      stopped = true;
      heartbeat.stop();
      try {
        await apiMachine.updateRunnerState((state: RunnerState | null) => ({
          ...state,
          status: 'shutting-down',
          shutdownRequestedAt: Date.now(),
          shutdownSource: source,
        }));
      } catch {
        // Best-effort offline state update on shutdown
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
      apiMachine.shutdown();
      await stopControlServer();
      await cleanupRunnerState();
      await releaseRunnerLock(runnerLockHandle);
    },
  };
}

import fs from 'fs/promises';
import os from 'os';
import { join } from 'path';

import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/rpcTypes';
import { spawnHappyCLI } from '@/utils/spawnHappyCLI';
import {
  getProcessStartMarker,
  getProcessThreadGroupId,
  getSystemBootId,
  isProcessAlive,
  isWindows,
  killProcess,
  killProcessByChildProcess,
  killProcessTreeByPid,
} from '@/utils/process';
import { readWindowsProcessTable } from '@/utils/windowsProcessStop';
import { isLinkedGitWorktree } from '@/utils/isLinkedGitWorktree';
import { agentUnavailableMessage, getAgentAvailability } from '@/agent/agentAvailability';
import { copyCodexConfigFile, resolveCodexHome } from '@/codex/utils/codexHome';
import { findRuntime, readRuntimes, runtimeAuthHash, runtimeMayBeAlive } from '@/codex/shared/registry';
import { PERMISSION_MODES } from '@hapi/protocol/modes';
import { findStopSessionOrphanTargets, reapRunnerSpawnedOrphans } from '@/runner/orphanReap';
import { decideUntrackedRunnerWebhook } from '@/runner/lateRunnerWebhook';
import {
  decideKeepWrapperArchive,
  decideRawPidStop,
  detachSharedRootFromWrapper,
  keepWrapperForSharedSiblings,
  pidHasActiveSharedRoots,
  sessionRegistryBindingState,
  sessionRuntimeHasActiveSiblings,
  trackedSharedWrapperPidsWithSiblings,
  wrapperHasActiveSiblingRoots,
} from '@/runner/sharedSessionStop';
import { cleanupFailedStartupAfterExit, sessionStartupTimeout, waitForRecoverableStartup } from './sessionStartup';
import { coalesceStopRequests } from './stopSessionRequests';
import { createWorktree, removeWorktree, type WorktreeInfo } from './worktree';
import { validateWorkspaceDirectory } from './validateWorkspaceDirectory';
import { probeRecoveredProcessGeneration, type RunnerStateStore } from './runnerStateStore';
import type { TrackedSession } from './types';

export type SpawnFailureDetails = {
  message: string;
  pid?: number;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
};

export type SpawnOutcomeReport =
  | { type: 'success' }
  | { type: 'error'; details: SpawnFailureDetails };

export type StopSessionStatus = 'stopped' | 'already_gone' | 'still_alive' | 'unknown';

/**
 * Deduplicates a preallocated HAPI-row spawn only while its child is alive.
 * A lost acknowledgement can retry safely, but a later resume after that
 * child exits must be allowed to start a new child for the same HAPI row.
 */
export type SpawnDeduplicator = ((options: SpawnSessionOptions) => Promise<SpawnSessionResult>) & {
  recoverChild: (existingSessionId: string, result: SpawnSessionResult) => void;
  markChildAlive: (existingSessionId: string) => void;
  markChildStopping: (existingSessionId: string) => void;
  onChildExited: (existingSessionId: string) => void;
};

export function createSpawnDeduplicator(
  spawnOnce: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>
): SpawnDeduplicator {
  const completedOrInFlight = new Map<string, Promise<SpawnSessionResult>>();
  const childState = new Map<string, 'alive' | 'stopping'>();

  const dedupe = async (options: SpawnSessionOptions): Promise<SpawnSessionResult> => {
    const key = options.existingSessionId ?? options.reservedSessionId;
    if (!key) {
      return await spawnOnce(options);
    }
    const existing = completedOrInFlight.get(key);
    if (existing) {
      return await existing;
    }

    const task = spawnOnce(options);
    completedOrInFlight.set(key, task);
    task.then((result) => {
      if (result.type !== 'success' && !childState.has(key) && completedOrInFlight.get(key) === task) {
        completedOrInFlight.delete(key);
      }
    }, () => {
      if (!childState.has(key) && completedOrInFlight.get(key) === task) {
        completedOrInFlight.delete(key);
      }
    });
    return await task;
  };
  dedupe.recoverChild = (existingSessionId: string, result: SpawnSessionResult) => {
    childState.set(existingSessionId, 'alive');
    completedOrInFlight.set(existingSessionId, Promise.resolve(result));
  };
  dedupe.markChildAlive = (existingSessionId: string) => {
    childState.set(existingSessionId, 'alive');
  };
  dedupe.markChildStopping = (existingSessionId: string) => {
    if (childState.has(existingSessionId)) {
      childState.set(existingSessionId, 'stopping');
    }
  };
  dedupe.onChildExited = (existingSessionId: string) => {
    childState.delete(existingSessionId);
    completedOrInFlight.delete(existingSessionId);
  };
  return dedupe;
}

export function releaseRecoveredSpawnDedupe(
  pid: number,
  existingSessionIdByChildPid: Map<number, string>,
  spawnSession: SpawnDeduplicator
): void {
  const existingSessionId = existingSessionIdByChildPid.get(pid);
  if (!existingSessionId) return;
  spawnSession.onChildExited(existingSessionId);
  existingSessionIdByChildPid.delete(pid);
}

const AGENT_COMMANDS: Record<string, string> = {
  codex: 'codex',
  cursor: 'cursor',
  grok: 'grok',
  kimi: 'kimi',
  copilot: 'copilot',
  opencode: 'opencode',
  dsh: 'dsh',
  pi: 'pi',
  agy: 'agy',
};

const EFFORT_AGENTS = new Set(['claude', 'grok', 'pi', 'agy', 'dsh']);
const HUB_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function buildCliArgs(
  agent: string,
  options: SpawnSessionOptions,
  yolo?: boolean
): string[] {
  if (agent === 'gemini') {
    throw new Error('Gemini CLI is no longer supported and cannot be launched (Google sunset the consumer Gemini CLI on 2026-06-18).');
  }
  const agentCommand = AGENT_COMMANDS[agent] ?? 'claude';
  const args = [agentCommand];

  if (options.resumeSessionId) {
    if (agent === 'codex') {
      args.push('resume', options.resumeSessionId);
    } else if (agent === 'pi') {
      args.push('--session-id', options.resumeSessionId);
    } else {
      args.push('--resume', options.resumeSessionId);
    }
  }
  if (options.forkSession && agentCommand === 'claude') {
    args.push('--fork-session');
  }

  const startingMode = options.startingMode || 'remote';
  if (agent !== 'codex') args.push('--hapi-starting-mode', startingMode);
  args.push('--started-by', 'runner');

  if (options.existingSessionId) {
    args.push('--existing-session-id', options.existingSessionId);
  } else if (options.reservedSessionId) {
    args.push('--hapi-session-id', options.reservedSessionId);
  } else if (options.sessionId && !HUB_UUID_RE.test(options.sessionId)) {
    args.push('--hapi-session-id', options.sessionId);
  }

  if (options.model) args.push('--model', options.model);
  if (options.effort && EFFORT_AGENTS.has(agent)) args.push('--effort', options.effort);
  if (options.modelReasoningEffort && (agent === 'codex' || agent === 'opencode')) {
    args.push('--model-reasoning-effort', options.modelReasoningEffort);
  }
  if (options.serviceTier && agent === 'codex') args.push('--service-tier', options.serviceTier);
  if (options.collaborationMode && options.collaborationMode !== 'default' && agent === 'codex') {
    args.push('--collaboration-mode', options.collaborationMode);
  }
  if (options.copilotAgentMode && options.copilotAgentMode !== 'interactive' && agent === 'copilot') {
    args.push('--copilot-agent-mode', options.copilotAgentMode);
  }

  if (agent !== 'pi' && agent !== 'dsh') {
    if (options.permissionMode && (PERMISSION_MODES as readonly string[]).includes(options.permissionMode)) {
      args.push('--permission-mode', options.permissionMode);
    } else if (yolo) {
      args.push('--yolo');
    }
  }

  if (agent === 'cursor' && options.sessionType === 'worktree' && !isLinkedGitWorktree(options.directory)) {
    args.push('--cursor-worktree');
    const name = options.worktreeName?.trim();
    if (name) args.push(name);
  }

  return args;
}

function formatSpawnError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Owns child process tracking, session spawning, webhook reconciliation,
 * stopSession orphan reaping, and periodic stale PID pruning.
 */
export class SessionProcessManager {
  private readonly pidToTrackedSession = new Map<number, TrackedSession>();
  private readonly pidToRequestedSessionId = new Map<number, string>();
  private readonly pidToConfirmedSessionId = new Map<number, string>();
  private readonly webhookTimeoutOrphanPids = new Set<number>();
  private readonly pidToAwaiter = new Map<number, (session: TrackedSession) => void>();
  private readonly pidToErrorAwaiter = new Map<number, (errorMessage: string) => void>();
  private readonly existingSessionIdByChildPid = new Map<number, string>();
  private reportSpawnOutcomeToHub: ((outcome: SpawnOutcomeReport) => void) | null = null;

  readonly spawnSession: SpawnDeduplicator;
  readonly stopSession: (
    sessionId: string,
    opts?: { processStartMarker?: string }
  ) => Promise<StopSessionStatus>;

  constructor(private readonly stateStore: RunnerStateStore) {
    this.stateStore.reconcileRecoveredProcesses((pid, record) => {
      this.pidToRequestedSessionId.set(pid, record.requestedSessionId);
      if (record.confirmedSessionId) this.pidToConfirmedSessionId.set(pid, record.confirmedSessionId);
    });

    this.spawnSession = createSpawnDeduplicator((options) => this.spawnSessionOnce(options));
    for (const [pid, record] of this.stateStore.persistedResumeProcesses) {
      const verified = this.pidToRequestedSessionId.get(pid) === record.requestedSessionId;
      this.existingSessionIdByChildPid.set(pid, record.requestedSessionId);
      this.spawnSession.recoverChild(
        record.requestedSessionId,
        verified && record.confirmedSessionId
          ? { type: 'success', sessionId: record.confirmedSessionId }
          : { type: 'error', errorMessage: `Session ${record.requestedSessionId} process verification is pending` }
      );
    }

    this.stopSession = coalesceStopRequests(
      (sessionId, opts) => this.stopSessionUnlocked(sessionId, opts)
    );
  }

  setReportSpawnOutcomeToHub(reporter: (outcome: SpawnOutcomeReport) => void): void {
    this.reportSpawnOutcomeToHub = reporter;
  }

  readonly getCurrentChildren = (): TrackedSession[] =>
    Array.from(this.pidToTrackedSession.values()).flatMap((session) =>
      session.sharedSessions
        ? Object.entries(session.sharedSessions).map(([happySessionId, metadata]) => ({
          ...session,
          happySessionId,
          happySessionMetadataFromLocalWebhook: metadata,
        }))
        : [session]
    );

  readonly onHappySessionWebhook = (sessionId: string, sessionMetadata: Metadata): void => {
    logger.debugLargeJson('[RUNNER RUN] Session reported', sessionMetadata);

    const pid = sessionMetadata.hostPid;
    if (!pid) {
      logger.debug(`[RUNNER RUN] Session webhook missing hostPid for sessionId: ${sessionId}`);
      return;
    }

    const threadGroupId = getProcessThreadGroupId(pid);
    if (threadGroupId !== null && threadGroupId !== pid) {
      logger.debug(`[RUNNER RUN] Ignoring session webhook for non-leader thread ${pid}`);
      return;
    }

    logger.debug(`[RUNNER RUN] Session webhook: ${sessionId}, PID: ${pid}, started by: ${sessionMetadata.startedBy || 'unknown'}`);
    logger.debug(`[RUNNER RUN] Current tracked sessions before webhook: ${Array.from(this.pidToTrackedSession.keys()).join(', ')}`);

    const existingSession = this.pidToTrackedSession.get(pid);
    if (existingSession && sessionMetadata.capabilities?.concurrentClients) {
      existingSession.sharedSessions ??= {};
      if (sessionMetadata.lifecycleState === 'archived') {
        delete existingSession.sharedSessions[sessionId];
        return;
      }
      existingSession.sharedSessions[sessionId] = sessionMetadata;
      this.stateStore.invalidateVerifiedExit(sessionId);
      if (this.pidToAwaiter.has(pid) && existingSession.requestedHappySessionId
        && existingSession.requestedHappySessionId !== sessionId) return;
      if (existingSession.happySessionId && existingSession.happySessionId !== sessionId) return;
    }

    if (existingSession && existingSession.startedBy === 'runner') {
      this.confirmTrackedRunnerWebhook(pid, sessionId, existingSession, sessionMetadata);
      return;
    }

    if (!existingSession) {
      this.handleUntrackedWebhook(pid, sessionId, sessionMetadata);
    }
  };

  private confirmTrackedRunnerWebhook(
    pid: number,
    sessionId: string,
    existingSession: TrackedSession,
    sessionMetadata: Metadata
  ): void {
    this.stateStore.invalidateVerifiedExit(sessionId);
    this.stateStore.invalidateVerifiedExit(`PID-${pid}`);
    existingSession.happySessionId = sessionId;
    this.pidToConfirmedSessionId.set(pid, sessionId);

    const persisted = this.stateStore.persistedResumeProcesses.get(pid);
    if (persisted) {
      persisted.confirmedSessionId = sessionId;
      this.stateStore.persistResumeProcesses();
    } else {
      const processStartMarker = getProcessStartMarker(pid);
      if (processStartMarker) {
        this.stateStore.setResumeProcess(pid, {
          requestedSessionId: existingSession.requestedHappySessionId ?? sessionId,
          confirmedSessionId: sessionId,
          pid,
          processStartMarker,
          bootId: getSystemBootId() ?? undefined,
        });
      }
    }

    existingSession.happySessionMetadataFromLocalWebhook = sessionMetadata;
    logger.debug(`[RUNNER RUN] Updated runner-spawned session ${sessionId} with metadata`);

    const awaiter = this.pidToAwaiter.get(pid);
    if (awaiter) {
      this.pidToAwaiter.delete(pid);
      this.pidToErrorAwaiter.delete(pid);
      awaiter(existingSession);
      logger.debug(`[RUNNER RUN] Resolved session awaiter for PID ${pid}`);
    }
  }

  private handleUntrackedWebhook(pid: number, sessionId: string, sessionMetadata: Metadata): void {
    if (sessionMetadata.startedBy !== 'runner') {
      const trackedSession: TrackedSession = {
        ...(sessionMetadata.capabilities?.concurrentClients ? { sharedSessions: { [sessionId]: sessionMetadata } } : {}),
        startedBy: 'hapi directly - likely by user from terminal',
        happySessionId: sessionId,
        happySessionMetadataFromLocalWebhook: sessionMetadata,
        pid,
      };
      this.stateStore.invalidateVerifiedExit(sessionId);
      this.stateStore.invalidateVerifiedExit(`PID-${pid}`);
      this.pidToTrackedSession.set(pid, trackedSession);
      logger.debug(`[RUNNER RUN] Registered externally-started session ${sessionId}`);
      return;
    }

    const timedOutByThisRunner = this.webhookTimeoutOrphanPids.has(pid);
    const processStartMarker = getProcessStartMarker(pid);
    const decision = decideUntrackedRunnerWebhook({
      concurrentClients: Boolean(sessionMetadata.capabilities?.concurrentClients),
      timedOutByThisRunner,
      reportedStartMarker: sessionMetadata.hostStartMarker,
      currentStartMarker: processStartMarker,
    });
    if (decision === 'ignore') {
      logger.debug(
        `[RUNNER RUN] Untracked runner-spawned PID ${pid} (session ${sessionId}) did not prove its process generation (reported ${sessionMetadata.hostStartMarker ?? 'none'}, live ${processStartMarker ?? 'none'}); leaving it alone`
      );
      return;
    }

    this.webhookTimeoutOrphanPids.delete(pid);
    if (decision === 'kill') {
      logger.debug(`[RUNNER RUN] Ignoring late webhook from orphaned runner-spawned PID ${pid} (session ${sessionId}). Terminating child.`);
      void killProcess(pid);
      return;
    }

    const adopted: TrackedSession = {
      ...(sessionMetadata.capabilities?.concurrentClients ? { sharedSessions: { [sessionId]: sessionMetadata } } : {}),
      startedBy: 'runner',
      happySessionId: sessionId,
      happySessionMetadataFromLocalWebhook: sessionMetadata,
      pid,
    };
    this.stateStore.invalidateVerifiedExit(sessionId);
    this.stateStore.invalidateVerifiedExit(`PID-${pid}`);
    this.pidToTrackedSession.set(pid, adopted);
    this.pidToConfirmedSessionId.set(pid, sessionId);
    if (processStartMarker) {
      this.stateStore.setResumeProcess(pid, {
        requestedSessionId: sessionId,
        confirmedSessionId: sessionId,
        pid,
        processStartMarker,
        bootId: getSystemBootId() ?? undefined,
      });
    }
    logger.debug(`[RUNNER RUN] Adopted untracked runner-spawned session ${sessionId} (PID ${pid}) after restart or shared recovery`);
  }

  private async prepareWorkspaceForSpawn(
    options: SpawnSessionOptions,
    agent: string
  ): Promise<
    | { ok: true; spawnDirectory: string; directoryCreated: boolean; worktreeInfo: WorktreeInfo | null }
    | { ok: false; result: SpawnSessionResult }
  > {
    const { directory, approvedNewDirectoryCreation = true } = options;
    const sessionType = options.sessionType ?? 'simple';
    let directoryCreated = false;
    let spawnDirectory = directory;
    let worktreeInfo: WorktreeInfo | null = null;

    if (sessionType === 'simple') {
      const validation = await validateWorkspaceDirectory(directory, { approvedNewDirectoryCreation });
      if (validation.type === 'requestApproval') {
        logger.debug(`[RUNNER RUN] Directory creation not approved for: ${directory}`);
        return { ok: false, result: { type: 'requestToApproveDirectoryCreation', directory, childStarted: false } };
      }
      if (validation.type === 'error') {
        logger.debug(`[RUNNER RUN] Workspace directory validation failed: ${validation.errorMessage}`);
        return { ok: false, result: { type: 'error', errorMessage: validation.errorMessage, childStarted: false } };
      }
      directoryCreated = validation.created;
      logger.debug(validation.created
        ? `[RUNNER RUN] Successfully created directory: ${directory}`
        : `[RUNNER RUN] Directory exists: ${directory}`);
    } else {
      try {
        await fs.access(directory);
        logger.debug(`[RUNNER RUN] Worktree base directory exists: ${directory}`);
      } catch {
        logger.debug(`[RUNNER RUN] Worktree base directory missing: ${directory}`);
        return {
          ok: false,
          result: {
            type: 'error',
            errorMessage: `Worktree sessions require an existing Git repository. Directory not found: ${directory}`,
            childStarted: false,
          },
        };
      }
    }

    if (options.validateDirectory && !(await options.validateDirectory(directory))) {
      logger.debug(`[RUNNER RUN] Workspace directory escaped roots during validation: ${directory}`);
      return {
        ok: false,
        result: {
          type: 'error',
          errorMessage: 'Directory is outside this machine\'s workspace roots',
          code: 'outside_workspace_roots',
          childStarted: false,
        },
      };
    }

    if (sessionType === 'worktree') {
      if (agent === 'cursor') {
        logger.debug(isLinkedGitWorktree(directory)
          ? `[RUNNER RUN] Directory is already a linked git worktree; skipping Cursor --worktree (cwd=${directory})`
          : `[RUNNER RUN] Cursor-native worktree requested (nameHint=${options.worktreeName ?? '(auto)'})`);
      } else {
        const worktreeResult = await createWorktree({ basePath: directory, nameHint: options.worktreeName });
        if (!worktreeResult.ok) {
          logger.debug(`[RUNNER RUN] Worktree creation failed: ${worktreeResult.error}`);
          return { ok: false, result: { type: 'error', errorMessage: worktreeResult.error, childStarted: false } };
        }
        worktreeInfo = worktreeResult.info;
        spawnDirectory = worktreeInfo.worktreePath;
        logger.debug(`[RUNNER RUN] Created worktree ${worktreeInfo.worktreePath} (branch ${worktreeInfo.branch})`);
      }
    }

    return { ok: true, spawnDirectory, directoryCreated, worktreeInfo };
  }

  private async buildSpawnExtraEnv(
    options: SpawnSessionOptions,
    worktreeInfo: WorktreeInfo | null
  ): Promise<{ extraEnv: Record<string, string>; copiedCodexConfigPath: string | null }> {
    let extraEnv: Record<string, string> = {};
    let copiedCodexConfigPath: string | null = null;

    if (options.token) {
      if (options.agent === 'codex') {
        const codexHomeDir = await fs.mkdtemp(join(os.tmpdir(), 'hapi-codex-'));
        copiedCodexConfigPath = await copyCodexConfigFile(resolveCodexHome(), codexHomeDir);
        await fs.writeFile(join(codexHomeDir, 'auth.json'), options.token);
        extraEnv = { CODEX_HOME: codexHomeDir };
      } else if (options.agent === 'claude' || !options.agent) {
        extraEnv = { CLAUDE_CODE_OAUTH_TOKEN: options.token };
      }
    }

    if (worktreeInfo) {
      extraEnv = {
        ...extraEnv,
        HAPI_WORKTREE_BASE_PATH: worktreeInfo.basePath,
        HAPI_WORKTREE_BRANCH: worktreeInfo.branch,
        HAPI_WORKTREE_NAME: worktreeInfo.name,
        HAPI_WORKTREE_PATH: worktreeInfo.worktreePath,
        HAPI_WORKTREE_CREATED_AT: String(worktreeInfo.createdAt),
      };
    }

    if (options.managedTask) extraEnv.HAPI_MANAGED_TASK_JSON = JSON.stringify(options.managedTask);
    return { extraEnv, copiedCodexConfigPath };
  }

  private async spawnSessionOnce(options: SpawnSessionOptions): Promise<SpawnSessionResult> {
    logger.debugLargeJson('[RUNNER RUN] Spawning session', options);

    const { directory } = options;
    const agent = options.agent ?? 'claude';
    const availability = getAgentAvailability(agent);
    if (!availability.available) {
      const errorMessage = agentUnavailableMessage(availability);
      logger.debug(`[RUNNER RUN] Agent preflight failed: ${errorMessage}`);
      this.reportSpawnOutcomeToHub?.({ type: 'error', details: { message: errorMessage } });
      return { type: 'error', errorMessage, code: 'agent_unavailable', agent, childStarted: false };
    }
    if (options.validateDirectory && !(await options.validateDirectory(directory))) {
      return {
        type: 'error',
        errorMessage: 'Directory is outside this machine\'s workspace roots',
        code: 'outside_workspace_roots',
        childStarted: false,
      };
    }

    const prepared = await this.prepareWorkspaceForSpawn(options, agent);
    if (!prepared.ok) return prepared.result;
    const { spawnDirectory, directoryCreated, worktreeInfo } = prepared;

    let happyProcess: ReturnType<typeof spawnHappyCLI> | null = null;
    let copiedCodexConfigPath: string | null = null;

    const cleanupCopiedCodexConfig = async (reason: string): Promise<void> => {
      const configPath = copiedCodexConfigPath;
      copiedCodexConfigPath = null;
      if (!configPath) return;
      try {
        await fs.rm(configPath, { force: true });
        logger.debug(`[RUNNER RUN] Removed temporary Codex config after ${reason}`);
      } catch (error) {
        logger.debug(`[RUNNER RUN] Failed to remove temporary Codex config after ${reason}`, error);
      }
    };

    const cleanupWorktree = async (): Promise<void> => {
      if (!worktreeInfo) return;
      const result = await removeWorktree({ repoRoot: worktreeInfo.basePath, worktreePath: worktreeInfo.worktreePath });
      if (!result.ok) {
        logger.debug(`[RUNNER RUN] Failed to remove worktree ${worktreeInfo.worktreePath}: ${result.error}`);
      }
    };

    const maybeCleanupWorktree = async (reason: string): Promise<void> => {
      if (!worktreeInfo) return;
      const pid = happyProcess?.pid;
      if (pid && isProcessAlive(pid)) {
        logger.debug(`[RUNNER RUN] Skipping worktree cleanup after ${reason}; child still running`, {
          pid,
          worktreePath: worktreeInfo.worktreePath,
        });
        return;
      }
      await cleanupWorktree();
    };

    try {
      const envSetup = await this.buildSpawnExtraEnv(options, worktreeInfo);
      copiedCodexConfigPath = envSetup.copiedCodexConfigPath;
      const args = buildCliArgs(agent, options, options.yolo === true);

      const MAX_TAIL_CHARS = 4000;
      let stderrTail = '';
      const logStderrTail = () => {
        const trimmed = stderrTail.trim();
        if (trimmed) logger.debug('[RUNNER RUN] Child stderr tail', trimmed);
      };

      happyProcess = spawnHappyCLI(args, {
        cwd: spawnDirectory,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...envSetup.extraEnv },
      });
      happyProcess.once('exit', () => { void cleanupCopiedCodexConfig('child-exit'); });
      happyProcess.stderr?.on('data', (data) => {
        const text = data.toString();
        if (!text) return;
        const combined = stderrTail + text;
        stderrTail = combined.length > MAX_TAIL_CHARS ? combined.slice(-MAX_TAIL_CHARS) : combined;
      });

      let spawnErrorBeforePidCheck: Error | null = null;
      const captureSpawnErrorBeforePidCheck = (error: Error) => { spawnErrorBeforePidCheck = error; };
      happyProcess.once('error', captureSpawnErrorBeforePidCheck);

      if (!happyProcess.pid) {
        await new Promise((resolve) => setImmediate(resolve));
        const details = [`cwd=${spawnDirectory}`];
        if (spawnErrorBeforePidCheck) details.push(formatSpawnError(spawnErrorBeforePidCheck));
        const errorMessage = `Failed to spawn HAPI process - no PID returned (${details.join('; ')})`;
        logger.debug('[RUNNER RUN] Failed to spawn process - no PID returned', spawnErrorBeforePidCheck ?? null);
        this.reportSpawnOutcomeToHub?.({ type: 'error', details: { message: errorMessage } });
        await cleanupCopiedCodexConfig('no-pid');
        await maybeCleanupWorktree('no-pid');
        return { type: 'error', errorMessage };
      }
      happyProcess.removeListener('error', captureSpawnErrorBeforePidCheck);

      for (const id of [options.sessionId, options.existingSessionId, options.reservedSessionId]) {
        if (id) this.stateStore.invalidateVerifiedExit(id);
      }

      const pid = happyProcess.pid;
      const trackHubId = options.existingSessionId ?? options.reservedSessionId;
      if (trackHubId) {
        this.existingSessionIdByChildPid.set(pid, trackHubId);
        this.spawnSession.markChildAlive(trackHubId);
      }
      this.stateStore.invalidateVerifiedExit(`PID-${pid}`);
      logger.debug(`[RUNNER RUN] Spawned process with PID ${pid}`);

      const webhookTimeoutMs = sessionStartupTimeout(options.agent, process.env.HAPI_RUNNER_WEBHOOK_TIMEOUT_MS);
      let observedExitCode: number | null = null;
      let observedExitSignal: NodeJS.Signals | null = null;

      const buildWebhookFailureMessage = (reason: 'timeout' | 'exit-before-webhook' | 'process-error-before-webhook'): string => {
        let message = reason === 'exit-before-webhook'
          ? `Session process exited before webhook for PID ${pid}`
          : reason === 'process-error-before-webhook'
            ? `Session process error before webhook for PID ${pid}`
            : `Session webhook timeout for PID ${pid} after ${webhookTimeoutMs}ms`;
        if (observedExitCode !== null) message += ` (exit code ${observedExitCode})`;
        else if (observedExitSignal) message += ` (signal ${observedExitSignal})`;
        if (reason === 'timeout') {
          message += '. Adjust HAPI_RUNNER_WEBHOOK_TIMEOUT_MS on the runner host and restart the runner to change this wait';
        }
        const trimmedTail = stderrTail.trim();
        if (trimmedTail) {
          const compactTail = trimmedTail.replace(/\s+/g, ' ');
          message += `. stderr: ${compactTail.length > 800 ? compactTail.slice(-800) : compactTail}`;
        }
        return message;
      };

      const trackedSession: TrackedSession = {
        startedBy: 'runner',
        pid,
        requestedHappySessionId: options.existingSessionId ?? options.reservedSessionId ?? options.sessionId,
        childProcess: happyProcess,
        directoryCreated,
        message: directoryCreated
          ? `The path '${directory}' did not exist. We created a new folder and spawned a new session there.`
          : undefined,
      };
      this.pidToTrackedSession.set(pid, trackedSession);

      if (trackedSession.requestedHappySessionId) {
        this.pidToRequestedSessionId.set(pid, trackedSession.requestedHappySessionId);
        const processStartMarker = getProcessStartMarker(pid);
        if (processStartMarker) {
          this.stateStore.setResumeProcess(pid, {
            requestedSessionId: trackedSession.requestedHappySessionId,
            pid,
            processStartMarker,
            bootId: getSystemBootId() ?? undefined,
          });
        }
      }

      happyProcess.on('exit', (code, signal) => {
        observedExitCode = typeof code === 'number' ? code : null;
        observedExitSignal = signal ?? null;
        logger.debug(`[RUNNER RUN] Child PID ${pid} exited with code ${code}, signal ${signal}`);
        if (code !== 0 || signal) logStderrTail();
        const errorAwaiter = this.pidToErrorAwaiter.get(pid);
        if (errorAwaiter) {
          this.pidToErrorAwaiter.delete(pid);
          this.pidToAwaiter.delete(pid);
          errorAwaiter(buildWebhookFailureMessage('exit-before-webhook'));
        }
        this.onChildExited(pid);
      });

      happyProcess.on('error', (error) => {
        logger.debug('[RUNNER RUN] Child process error:', error);
        const errorAwaiter = this.pidToErrorAwaiter.get(pid);
        if (errorAwaiter) {
          this.pidToErrorAwaiter.delete(pid);
          this.pidToAwaiter.delete(pid);
          errorAwaiter(buildWebhookFailureMessage('process-error-before-webhook'));
        }
        if (!isProcessAlive(pid)) this.onChildExited(pid);
      });

      logger.debug(`[RUNNER RUN] Waiting for session webhook for PID ${pid}`);
      const spawnResult = await this.awaitSpawnWebhook({
        pid,
        options,
        trackHubId,
        webhookTimeoutMs,
        happyProcess,
        trackedSession,
        worktreeInfo,
        getObservedExit: () => ({ code: observedExitCode, signal: observedExitSignal }),
        buildWebhookFailureMessage,
        logStderrTail,
        cleanupCopiedCodexConfig,
        cleanupWorktree,
      });

      if (spawnResult.type === 'error') {
        this.reportSpawnOutcomeToHub?.({
          type: 'error',
          details: { message: spawnResult.errorMessage, pid, exitCode: observedExitCode, signal: observedExitSignal },
        });
        await maybeCleanupWorktree('spawn-error');
      } else {
        this.reportSpawnOutcomeToHub?.({ type: 'success' });
      }
      return spawnResult;
    } catch (error) {
      const errorMessage = formatSpawnError(error);
      logger.debug('[RUNNER RUN] Failed to spawn session:', error);
      await cleanupCopiedCodexConfig('exception');
      await maybeCleanupWorktree('exception');
      this.reportSpawnOutcomeToHub?.({
        type: 'error',
        details: { message: `Failed to spawn session: ${errorMessage}` },
      });
      return { type: 'error', errorMessage: `Failed to spawn session: ${errorMessage}` };
    }
  }

  private async awaitSpawnWebhook(params: {
    pid: number;
    options: SpawnSessionOptions;
    trackHubId: string | undefined;
    webhookTimeoutMs: number;
    happyProcess: ReturnType<typeof spawnHappyCLI>;
    trackedSession: TrackedSession;
    worktreeInfo: WorktreeInfo | null;
    getObservedExit: () => { code: number | null; signal: NodeJS.Signals | null };
    buildWebhookFailureMessage: (reason: 'timeout' | 'exit-before-webhook' | 'process-error-before-webhook') => string;
    logStderrTail: () => void;
    cleanupCopiedCodexConfig: (reason: string) => Promise<void>;
    cleanupWorktree: () => Promise<void>;
  }): Promise<SpawnSessionResult> {
    const { pid, options, trackHubId, webhookTimeoutMs, happyProcess, trackedSession, worktreeInfo } = params;

    if (options.agent === 'codex') {
      const recoverableStartup = waitForRecoverableStartup<TrackedSession>({
        timeoutMs: webhookTimeoutMs,
        timeoutMessage: `Codex startup is still unconfirmed for PID ${pid}; the process remains tracked. Wait for the existing session instead of creating another, or stop it explicitly.`,
        sessionId: (session) => session.happySessionId!,
        onLateReady: (session) => {
          if (trackHubId) this.spawnSession.recoverChild(trackHubId, { type: 'success', sessionId: session.happySessionId! });
          this.reportSpawnOutcomeToHub?.({ type: 'success' });
          logger.debug(`[RUNNER RUN] Late startup confirmed for PID ${pid}`);
        },
        onLateFailure: (message) => {
          this.reportSpawnOutcomeToHub?.({ type: 'error', details: { message, pid } });
          if (worktreeInfo) {
            cleanupFailedStartupAfterExit(
              happyProcess,
              () => !trackedSession.happySessionId,
              () => { void params.cleanupWorktree().catch((error) => logger.debug('[RUNNER RUN] Late startup worktree cleanup failed', error)); }
            );
          }
        },
      });
      this.pidToAwaiter.set(pid, (session) => {
        this.pidToAwaiter.delete(pid);
        this.pidToErrorAwaiter.delete(pid);
        recoverableStartup.confirm(session);
      });
      this.pidToErrorAwaiter.set(pid, (message) => {
        this.pidToAwaiter.delete(pid);
        this.pidToErrorAwaiter.delete(pid);
        recoverableStartup.fail(message);
      });
      return await recoverableStartup.result;
    }

    return await new Promise<SpawnSessionResult>((resolve) => {
      const timeout = setTimeout(() => {
        void this.handleWebhookTimeout(params).then(resolve);
      }, webhookTimeoutMs);

      this.pidToAwaiter.set(pid, (completedSession) => {
        clearTimeout(timeout);
        this.pidToErrorAwaiter.delete(pid);
        logger.debug(`[RUNNER RUN] Session ${completedSession.happySessionId} fully spawned with webhook`);
        resolve({ type: 'success', sessionId: completedSession.happySessionId! });
      });
      this.pidToErrorAwaiter.set(pid, (errorMessage) => {
        clearTimeout(timeout);
        const exit = params.getObservedExit();
        resolve({
          type: 'error',
          errorMessage,
          ...(options.managedTask && (exit.code !== null || exit.signal !== null)
            ? { childExited: true as const } : {}),
        });
      });
    });
  }

  private async handleWebhookTimeout(params: {
    pid: number;
    happyProcess: ReturnType<typeof spawnHappyCLI>;
    trackedSession: TrackedSession;
    worktreeInfo: WorktreeInfo | null;
    buildWebhookFailureMessage: (reason: 'timeout' | 'exit-before-webhook' | 'process-error-before-webhook') => string;
    logStderrTail: () => void;
    cleanupCopiedCodexConfig: (reason: string) => Promise<void>;
    cleanupWorktree: () => Promise<void>;
  }): Promise<SpawnSessionResult> {
    const { pid, happyProcess, trackedSession, worktreeInfo } = params;
    this.pidToAwaiter.delete(pid);
    this.pidToErrorAwaiter.delete(pid);
    this.pidToTrackedSession.delete(pid);
    this.webhookTimeoutOrphanPids.add(pid);

    let treeDead = false;
    try {
      treeDead = await killProcessByChildProcess(happyProcess);
    } catch (error) {
      logger.debug(`[RUNNER RUN] Webhook-timeout tree-kill failed for PID ${pid}:`, error);
    }
    if (!treeDead && isProcessAlive(pid)) {
      try {
        treeDead = await killProcessTreeByPid(pid);
      } catch (error) {
        logger.debug(`[RUNNER RUN] Webhook-timeout PID tree-kill failed for ${pid}:`, error);
      }
    }

    if (!isProcessAlive(pid)) {
      if (trackedSession.requestedHappySessionId) this.stateStore.rememberVerifiedExit(trackedSession.requestedHappySessionId);
      this.stateStore.rememberVerifiedExit(`PID-${pid}`);
      this.pidToRequestedSessionId.delete(pid);
      this.pidToConfirmedSessionId.delete(pid);
      this.webhookTimeoutOrphanPids.delete(pid);
      this.stateStore.deleteResumeProcess(pid);
      releaseRecoveredSpawnDedupe(pid, this.existingSessionIdByChildPid, this.spawnSession);
    }

    await params.cleanupCopiedCodexConfig('webhook-timeout');
    if (worktreeInfo) {
      happyProcess.once('exit', () => { void params.cleanupWorktree(); });
      if (!isProcessAlive(pid)) void params.cleanupWorktree();
    }

    logger.debug(`[RUNNER RUN] Session webhook timeout for PID ${pid}`);
    params.logStderrTail();
    return { type: 'error', errorMessage: params.buildWebhookFailureMessage('timeout') };
  }

  private async stopSessionUnlocked(
    sessionId: string,
    opts?: { processStartMarker?: string }
  ): Promise<StopSessionStatus> {
    logger.debug(`[RUNNER RUN] Attempting to stop session ${sessionId}`);

    const possiblyLiveGenerations = new Set<string>();
    const isCodexStopContext = (): boolean => {
      for (const [, session] of this.pidToTrackedSession) {
        if (session.sharedSessions?.[sessionId]) return true;
      }
      return false;
    };

    const readLiveRuntimesForStop = async () => {
      try {
        const scanStarted = Date.now();
        const records = (await readRuntimes({ strict: true })).filter((runtime) =>
          runtime.hub === configuration.apiUrl && runtime.authHash === runtimeAuthHash()
        );
        if (!records.length) return records;
        const generationKey = (r: typeof records[number]) => JSON.stringify([r.pid, r.marker, r.serverPid, r.serverMarker]);
        const unchecked = records.filter((record) => !possiblyLiveGenerations.has(generationKey(record)));
        const table = isWindows() && unchecked.length
          ? await readWindowsProcessTable(
            10_000,
            [...new Set(unchecked.flatMap((record) => [record.pid, ...(record.serverPid ? [record.serverPid] : [])]))]
          )
          : undefined;
        const live = records.filter((runtime) => {
          const key = generationKey(runtime);
          if (possiblyLiveGenerations.has(key)) return true;
          const alive = runtimeMayBeAlive(runtime, table);
          if (alive && table !== null) possiblyLiveGenerations.add(key);
          return alive;
        });
        logger.debug('[RUNNER RUN] Runtime stop scan', { sessionId, records: records.length, live: live.length, elapsedMs: Date.now() - scanStarted });
        return live;
      } catch (error) {
        logger.warn(
          `[RUNNER RUN] Codex runtime registry unreadable during stop of ${sessionId}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        if (sessionId.startsWith('PID-')) return null;
        try {
          if (await findRuntime(sessionId) || isCodexStopContext()) return null;
        } catch {
          if (isCodexStopContext()) return null;
        }
        return [];
      }
    };

    const finishWithOrphanSweep = async (base: 'stopped' | 'already_gone' | 'unknown'): Promise<StopSessionStatus> => {
      const liveRuntimes = await readLiveRuntimesForStop();
      if (liveRuntimes === null) return 'still_alive';
      const protectedTrackedPids = trackedSharedWrapperPidsWithSiblings(this.pidToTrackedSession.entries(), sessionId);
      const orphanStatus = await reapRunnerSpawnedOrphans(sessionId, {
        findTargets: (id) => findStopSessionOrphanTargets(
          id,
          (sid, pid) => protectedTrackedPids.has(pid) || wrapperHasActiveSiblingRoots(liveRuntimes, sid, pid)
        ),
      });
      if (orphanStatus === 'still_alive') {
        logger.debug(`[RUNNER RUN] Orphan argv sweep left live PIDs for session ${sessionId}`);
        return 'still_alive';
      }
      if (orphanStatus === 'stopped') {
        this.stateStore.rememberVerifiedExit(sessionId);
        return 'stopped';
      }
      return base;
    };

    const sharedRuntime = await findRuntime(sessionId);
    if (sharedRuntime) {
      try {
        const { runtimeControl } = await import('@/codex/shared/frontend');
        await runtimeControl(sharedRuntime, 'hapi/stopSession', sessionId);
        const tracked = this.pidToTrackedSession.get(sharedRuntime.pid);
        if (tracked) {
          const detach = detachSharedRootFromWrapper(tracked, sessionId);
          if (detach.kind === 'keep_wrapper' || keepWrapperForSharedSiblings(tracked, sessionId)) {
            logger.debug(`[RUNNER RUN] Shared runtime stopped root ${sessionId}; wrapper PID ${sharedRuntime.pid} kept`);
            return await finishWithOrphanSweep('stopped');
          }
        }
        const liveAfterStop = await readLiveRuntimesForStop();
        if (liveAfterStop === null) return 'still_alive';
        if (wrapperHasActiveSiblingRoots(liveAfterStop, sessionId, sharedRuntime.pid)) {
          logger.debug(`[RUNNER RUN] Shared runtime stopped root ${sessionId}; registry siblings keep PID ${sharedRuntime.pid}`);
        }
        return await finishWithOrphanSweep('stopped');
      } catch {
        return 'still_alive';
      }
    }

    const probeRuntimes = await readLiveRuntimesForStop();
    if (probeRuntimes === null) return 'still_alive';
    if (probeRuntimes.some((runtime) => runtime.sessions[sessionId]?.active)) return 'still_alive';

    if (sessionId.startsWith('PID-')) {
      return await this.stopRawPidFallback(sessionId, opts, readLiveRuntimesForStop, finishWithOrphanSweep);
    }

    const registrySiblingsKeepPid = async (pid: number): Promise<boolean | 'unreadable'> => {
      const live = await readLiveRuntimesForStop();
      return live === null ? 'unreadable' : wrapperHasActiveSiblingRoots(live, sessionId, pid);
    };

    const finishKeepWrapperDetach = async (pid: number): Promise<StopSessionStatus> => {
      const live = await readLiveRuntimesForStop();
      if (live === null) return 'still_alive';
      const binding = sessionRegistryBindingState(live, sessionId, pid);
      if (binding === 'active') return 'still_alive';
      const orphan = await finishWithOrphanSweep('unknown');
      if (orphan === 'still_alive' || orphan === 'stopped') return orphan;
      const decision = decideKeepWrapperArchive(binding);
      logger.debug(decision === 'stopped'
        ? `[RUNNER RUN] Detached shared root ${sessionId}; inactive registry binding confirms stop; PID ${pid} kept`
        : `[RUNNER RUN] Detached shared root ${sessionId} from PID ${pid}; stop unconfirmed without registry evidence`);
      return decision;
    };

    const trackedStatus = await this.stopTrackedSession(
      sessionId,
      registrySiblingsKeepPid,
      finishKeepWrapperDetach,
      finishWithOrphanSweep
    );
    if (trackedStatus !== null) return trackedStatus;

    const fallbackStatus = await this.stopPersistedFallbackPids(
      sessionId,
      readLiveRuntimesForStop,
      finishWithOrphanSweep
    );
    if (fallbackStatus !== null) return fallbackStatus;

    return await this.stopViaOrphanSweepAndTombstone(sessionId, readLiveRuntimesForStop);
  }

  private async stopRawPidFallback(
    sessionId: string,
    opts: { processStartMarker?: string } | undefined,
    readLiveRuntimesForStop: () => Promise<Awaited<ReturnType<typeof readRuntimes>> | null>,
    finishWithOrphanSweep: (base: 'stopped' | 'already_gone' | 'unknown') => Promise<StopSessionStatus>
  ): Promise<StopSessionStatus> {
    const pid = parseInt(sessionId.slice(4), 10);
    if (!Number.isFinite(pid) || pid <= 0) return 'unknown';

    const liveForPid = await readLiveRuntimesForStop();
    if (liveForPid === null) return 'still_alive';
    const decision = decideRawPidStop({
      alive: isProcessAlive(pid),
      expectedMarker: opts?.processStartMarker,
      currentMarker: getProcessStartMarker(pid),
      hasActiveSharedRoots: pidHasActiveSharedRoots(liveForPid, pid),
    });
    if (decision === 'already_gone') {
      this.stateStore.rememberVerifiedExit(sessionId);
      return 'already_gone';
    }
    if (decision === 'unknown') {
      logger.debug(`[RUNNER RUN] Raw PID ${pid} stop unconfirmed (missing/mismatched start marker or probe failed)`);
      return 'unknown';
    }
    if (decision === 'keep_shared') {
      logger.debug(`[RUNNER RUN] PID ${pid} still hosts active shared roots; not tree-killing`);
      return await finishWithOrphanSweep('stopped');
    }
    if (!(await killProcessTreeByPid(pid))) return 'still_alive';
    this.stateStore.rememberVerifiedExit(sessionId);
    return await finishWithOrphanSweep('stopped');
  }

  private async stopTrackedSession(
    sessionId: string,
    registrySiblingsKeepPid: (pid: number) => Promise<boolean | 'unreadable'>,
    finishKeepWrapperDetach: (pid: number) => Promise<StopSessionStatus>,
    finishWithOrphanSweep: (base: 'stopped' | 'already_gone' | 'unknown') => Promise<StopSessionStatus>
  ): Promise<StopSessionStatus | null> {
    for (const [pid, session] of this.pidToTrackedSession.entries()) {
      if (!session.sharedSessions?.[sessionId]) continue;
      if (detachSharedRootFromWrapper(session, sessionId).kind === 'keep_wrapper') {
        return await finishKeepWrapperDetach(pid);
      }
      if (await registrySiblingsKeepPid(pid) !== false) {
        return await finishKeepWrapperDetach(pid);
      }
      break;
    }

    for (const [pid, session] of this.pidToTrackedSession.entries()) {
      if (session.happySessionId !== sessionId && session.requestedHappySessionId !== sessionId) continue;

      if (keepWrapperForSharedSiblings(session, sessionId)) {
        return await finishKeepWrapperDetach(pid);
      }
      if (await registrySiblingsKeepPid(pid) !== false) {
        detachSharedRootFromWrapper(session, sessionId);
        return await finishKeepWrapperDetach(pid);
      }

      const termination = await this.terminateTrackedPid(pid, sessionId, session, finishWithOrphanSweep);
      if (termination === 'continue') continue;
      if (termination !== 'terminated_verified' && termination !== 'terminated_unverified') return termination;

      const existingSessionId = this.existingSessionIdByChildPid.get(pid);
      if (existingSessionId) this.spawnSession.markChildStopping(existingSessionId);

      const treeTerminationVerified = termination === 'terminated_verified';
      const deadline = Date.now() + 5_000;
      while (!treeTerminationVerified && isProcessAlive(pid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!treeTerminationVerified && isProcessAlive(pid)) {
        logger.debug(`[RUNNER RUN] Session ${sessionId} process ${pid} is still alive after stop request`);
        return 'still_alive';
      }

      if (session.happySessionId) this.stateStore.rememberVerifiedExit(session.happySessionId);
      if (session.requestedHappySessionId) this.stateStore.rememberVerifiedExit(session.requestedHappySessionId);
      this.stateStore.rememberVerifiedExit(`PID-${pid}`);
      this.pidToTrackedSession.delete(pid);
      this.pidToRequestedSessionId.delete(pid);
      this.pidToConfirmedSessionId.delete(pid);
      this.stateStore.deleteResumeProcess(pid);
      logger.debug(`[RUNNER RUN] Removed terminated session ${sessionId} from tracking`);
      return await finishWithOrphanSweep('stopped');
    }

    return null;
  }

  private async terminateTrackedPid(
    pid: number,
    sessionId: string,
    session: TrackedSession,
    finishWithOrphanSweep: (base: 'stopped' | 'already_gone' | 'unknown') => Promise<StopSessionStatus>
  ): Promise<'terminated_verified' | 'terminated_unverified' | 'continue' | StopSessionStatus> {
    if (session.startedBy !== 'runner') {
      try {
        if (!(await killProcess(pid))) return 'still_alive';
        logger.debug(`[RUNNER RUN] Requested termination for external session PID ${pid}`);
        return 'terminated_unverified';
      } catch (error) {
        logger.debug(`[RUNNER RUN] Failed to kill external session PID ${pid}:`, error);
        return 'still_alive';
      }
    }

    if (!session.childProcess) {
      const persisted = this.stateStore.persistedResumeProcesses.get(pid);
      if (!persisted?.processStartMarker) {
        logger.debug(`[RUNNER RUN] Adopted PID ${pid} has no start marker; refusing tracked kill for ${sessionId}`);
        const orphan = await finishWithOrphanSweep('unknown');
        return orphan === 'still_alive' || orphan === 'stopped' ? orphan : 'unknown';
      }
      const generation = probeRecoveredProcessGeneration(pid, persisted);
      if (generation === 'quarantined') return 'still_alive';
      if (generation === 'exited') {
        logger.debug(`[RUNNER RUN] Adopted PID ${pid} generation mismatch; dropping stale tracking for ${sessionId}`);
        this.discardStaleProcess(pid);
        return 'continue';
      }
    }

    try {
      const reportStop: Parameters<typeof killProcessTreeByPid>[2] = (report) => {
        logger.debug('[RUNNER RUN] Windows tree stop confirmation', { sessionId, pid, ...report });
      };
      const treeStopped = session.childProcess
        ? await killProcessByChildProcess(session.childProcess, false, reportStop)
        : await killProcessTreeByPid(pid, false, reportStop);
      if (!treeStopped) {
        logger.debug(`[RUNNER RUN] Process tree for session ${sessionId} is still alive after stop request`);
        return 'still_alive';
      }
      logger.debug(`[RUNNER RUN] Requested termination for runner-spawned session ${sessionId}`);
      return 'terminated_verified';
    } catch (error) {
      logger.debug(`[RUNNER RUN] Failed to kill session ${sessionId}:`, error);
      return 'still_alive';
    }
  }

  private async stopPersistedFallbackPids(
    sessionId: string,
    readLiveRuntimesForStop: () => Promise<Awaited<ReturnType<typeof readRuntimes>> | null>,
    finishWithOrphanSweep: (base: 'stopped' | 'already_gone' | 'unknown') => Promise<StopSessionStatus>
  ): Promise<StopSessionStatus | null> {
    const fallbackPids = new Set([
      ...this.pidToRequestedSessionId.keys(),
      ...this.pidToConfirmedSessionId.keys(),
      ...this.stateStore.persistedResumeProcesses.keys(),
    ]);
    for (const pid of fallbackPids) {
      const persisted = this.stateStore.persistedResumeProcesses.get(pid);
      const requestedSessionId = this.pidToRequestedSessionId.get(pid) ?? persisted?.requestedSessionId;
      const confirmedSessionId = this.pidToConfirmedSessionId.get(pid) ?? persisted?.confirmedSessionId;
      if (requestedSessionId !== sessionId && confirmedSessionId !== sessionId) continue;

      if (isProcessAlive(pid)) {
        if (!persisted) return 'still_alive';
        const generation = probeRecoveredProcessGeneration(pid, persisted);
        if (generation === 'quarantined') return 'still_alive';
        if (generation === 'exited') {
          this.discardStaleProcess(pid);
          continue;
        }
        const liveForPid = await readLiveRuntimesForStop();
        if (liveForPid === null) return 'still_alive';
        if (wrapperHasActiveSiblingRoots(liveForPid, sessionId, pid)) {
          const binding = sessionRegistryBindingState(liveForPid, sessionId, pid);
          if (binding === 'active') return 'still_alive';
          const orphan = await finishWithOrphanSweep('unknown');
          if (orphan === 'still_alive' || orphan === 'stopped') return orphan;
          const decision = decideKeepWrapperArchive(binding);
          logger.debug(`[RUNNER RUN] Persisted PID ${pid} hosts active shared siblings for ${sessionId}; archive=${decision}`);
          return decision;
        }
        if (!(await killProcessTreeByPid(pid))) return 'still_alive';
        this.clearVerifiedFallbackPid(pid, requestedSessionId, confirmedSessionId);
        return await finishWithOrphanSweep('stopped');
      }

      this.clearVerifiedFallbackPid(pid, requestedSessionId, confirmedSessionId);
      return await finishWithOrphanSweep('already_gone');
    }
    return null;
  }

  private clearVerifiedFallbackPid(
    pid: number,
    requestedSessionId: string | undefined,
    confirmedSessionId: string | undefined
  ): void {
    if (requestedSessionId) this.stateStore.rememberVerifiedExit(requestedSessionId);
    if (confirmedSessionId) this.stateStore.rememberVerifiedExit(confirmedSessionId);
    this.stateStore.rememberVerifiedExit(`PID-${pid}`);
    this.pidToRequestedSessionId.delete(pid);
    this.pidToConfirmedSessionId.delete(pid);
    this.stateStore.deleteResumeProcess(pid);
    releaseRecoveredSpawnDedupe(pid, this.existingSessionIdByChildPid, this.spawnSession);
  }

  private async stopViaOrphanSweepAndTombstone(
    sessionId: string,
    readLiveRuntimesForStop: () => Promise<Awaited<ReturnType<typeof readRuntimes>> | null>
  ): Promise<StopSessionStatus> {
    const liveRuntimes = await readLiveRuntimesForStop();
    if (liveRuntimes === null) return 'still_alive';
    const protectedTrackedPids = trackedSharedWrapperPidsWithSiblings(this.pidToTrackedSession.entries(), sessionId);
    const orphanStatus = await reapRunnerSpawnedOrphans(sessionId, {
      findTargets: (id) => findStopSessionOrphanTargets(
        id,
        (sid, pid) => protectedTrackedPids.has(pid) || wrapperHasActiveSiblingRoots(liveRuntimes, sid, pid)
      ),
    });
    if (orphanStatus === 'still_alive') {
      logger.debug(`[RUNNER RUN] Orphan argv reap still_alive for session ${sessionId} (scan_failed or kill left live PIDs)`);
      return 'still_alive';
    }
    if (orphanStatus === 'stopped') {
      this.stateStore.rememberVerifiedExit(sessionId);
      logger.debug(`[RUNNER RUN] Reaped argv-orphan PID(s) for session ${sessionId}`);
      return 'stopped';
    }

    const binding = sessionRegistryBindingState(liveRuntimes, sessionId);
    if (binding !== 'absent' || sessionRuntimeHasActiveSiblings(liveRuntimes, sessionId) || protectedTrackedPids.size > 0) {
      const decision = decideKeepWrapperArchive(binding);
      logger.debug(`[RUNNER RUN] Session ${sessionId}; shared binding=${binding}; archive=${decision}`);
      return decision;
    }

    if (this.stateStore.hasVerifiedExit(sessionId)) {
      logger.debug(`[RUNNER RUN] Session ${sessionId} was previously observed exited`);
      return 'already_gone';
    }

    logger.debug(`[RUNNER RUN] Session ${sessionId} not found without verified exit`);
    return 'unknown';
  }

  discardStaleProcess(pid: number): void {
    this.pidToErrorAwaiter.get(pid)?.(`Session process PID ${pid} generation changed before startup was confirmed`);
    this.pidToTrackedSession.delete(pid);
    this.pidToAwaiter.delete(pid);
    this.pidToErrorAwaiter.delete(pid);
    this.pidToRequestedSessionId.delete(pid);
    this.pidToConfirmedSessionId.delete(pid);
    this.stateStore.deleteResumeProcess(pid);
    releaseRecoveredSpawnDedupe(pid, this.existingSessionIdByChildPid, this.spawnSession);
  }

  onChildExited(pid: number): void {
    this.pidToErrorAwaiter.get(pid)?.(`Session process PID ${pid} exited before startup was confirmed`);
    const session = this.pidToTrackedSession.get(pid);
    for (const id of Object.keys(session?.sharedSessions ?? {})) this.stateStore.rememberVerifiedExit(id);
    const requestedSessionId = session?.requestedHappySessionId ?? this.pidToRequestedSessionId.get(pid);
    if (requestedSessionId) this.stateStore.rememberVerifiedExit(requestedSessionId);
    const confirmedSessionId = session?.happySessionId ?? this.pidToConfirmedSessionId.get(pid);
    if (confirmedSessionId) this.stateStore.rememberVerifiedExit(confirmedSessionId);
    this.stateStore.rememberVerifiedExit(`PID-${pid}`);
    logger.debug(`[RUNNER RUN] Removing exited process PID ${pid} from tracking`);

    const existingSessionId = this.existingSessionIdByChildPid.get(pid);
    if (existingSessionId) {
      this.spawnSession.onChildExited(existingSessionId);
      this.existingSessionIdByChildPid.delete(pid);
    }
    this.pidToTrackedSession.delete(pid);
    this.pidToAwaiter.delete(pid);
    this.pidToErrorAwaiter.delete(pid);
    this.pidToRequestedSessionId.delete(pid);
    this.pidToConfirmedSessionId.delete(pid);
    this.webhookTimeoutOrphanPids.delete(pid);
    this.stateStore.deleteResumeProcess(pid);
  }

  async pruneStaleProcesses(): Promise<void> {
    const pidsToCheck = new Set([
      ...this.pidToTrackedSession.keys(),
      ...this.existingSessionIdByChildPid.keys(),
    ]);
    const heartbeatTable = isWindows() && pidsToCheck.size
      ? await readWindowsProcessTable(10_000, [...pidsToCheck])
      : undefined;

    for (const pid of pidsToCheck) {
      if (heartbeatTable === null) continue;
      if (heartbeatTable ? !heartbeatTable.has(pid) : !isProcessAlive(pid)) {
        logger.debug(`[RUNNER RUN] Removing stale session with PID ${pid} (process no longer exists)`);
        this.onChildExited(pid);
        continue;
      }
      const persisted = this.stateStore.persistedResumeProcesses.get(pid);
      if (!persisted) continue;

      const currentMarker = heartbeatTable ? heartbeatTable.get(pid)?.marker ?? null : undefined;
      const generation = probeRecoveredProcessGeneration(pid, persisted, currentMarker);
      if (generation === 'exited') {
        logger.debug(`[RUNNER RUN] Removing stale session with reused PID ${pid}`);
        this.discardStaleProcess(pid);
      } else if (generation === 'verified' && this.pidToRequestedSessionId.get(pid) !== persisted.requestedSessionId) {
        this.pidToRequestedSessionId.set(pid, persisted.requestedSessionId);
        if (persisted.confirmedSessionId) this.pidToConfirmedSessionId.set(pid, persisted.confirmedSessionId);
        this.spawnSession.recoverChild(
          persisted.requestedSessionId,
          persisted.confirmedSessionId
            ? { type: 'success', sessionId: persisted.confirmedSessionId }
            : { type: 'error', errorMessage: `Session ${persisted.requestedSessionId} is still starting` }
        );
      }
    }
  }
}

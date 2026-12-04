import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { logger } from '@/ui/logger';
import {
  getProcessStartMarker,
  getProcessThreadGroupId,
  getSystemBootId,
  isProcessAlive,
  normalizeBootId,
} from '@/utils/process';

export type PersistedResumeProcess = {
  requestedSessionId: string;
  confirmedSessionId?: string;
  pid: number;
  processStartMarker: string;
  bootId?: string;
};

export function classifyRecoveredProcessGeneration(
  processAlive: boolean,
  currentMarker: string | null,
  persistedMarker: string,
  evidence?: { pid: number; threadGroupId: number | null; currentBootId: string | null; persistedBootId?: string }
): 'verified' | 'quarantined' | 'exited' {
  if (!processAlive) return 'exited';
  if (evidence?.persistedBootId && evidence.currentBootId && evidence.persistedBootId !== evidence.currentBootId) return 'exited';
  // A runner child is a process leader. kill(pid, 0) also succeeds for Linux
  // thread IDs, while ps -p does not report their start time.
  if (evidence?.threadGroupId != null && evidence.threadGroupId !== evidence.pid) return 'exited';
  if (currentMarker === null) return 'quarantined';
  return currentMarker === persistedMarker ? 'verified' : 'exited';
}

export function probeRecoveredProcessGeneration(
  pid: number,
  record: { processStartMarker: string; bootId?: string },
  currentMarker?: string | null
): 'verified' | 'quarantined' | 'exited' {
  if (!isProcessAlive(pid)) return 'exited';
  const evidence = {
    pid,
    threadGroupId: getProcessThreadGroupId(pid),
    currentBootId: getSystemBootId(),
    persistedBootId: record.bootId,
  };
  if (classifyRecoveredProcessGeneration(true, null, record.processStartMarker, evidence) === 'exited') return 'exited';
  return classifyRecoveredProcessGeneration(
    true,
    currentMarker !== undefined ? currentMarker : getProcessStartMarker(pid),
    record.processStartMarker,
    evidence
  );
}

function loadVerifiedExitTombstones(filePath: string): Set<string> {
  try {
    if (!existsSync(filePath)) return new Set<string>();
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return new Set<string>(
      Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === 'string' && !value.startsWith('PID-'))
        : []
    );
  } catch (error) {
    logger.debug('[RUNNER RUN] Failed to load verified exit tombstones:', error);
    return new Set<string>();
  }
}

function loadPersistedResumeProcesses(filePath: string): Map<number, PersistedResumeProcess> {
  try {
    if (!existsSync(filePath)) return new Map<number, PersistedResumeProcess>();
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    const records = Array.isArray(parsed) ? parsed : [];
    return new Map<number, PersistedResumeProcess>(
      records.flatMap((record): Array<[number, PersistedResumeProcess]> => {
        const requestedSessionId = typeof record?.requestedSessionId === 'string'
          ? record.requestedSessionId
          : typeof record?.sessionId === 'string'
            ? record.sessionId
            : null;
        if (!requestedSessionId || typeof record.pid !== 'number' || typeof record.processStartMarker !== 'string') {
          return [];
        }
        return [[record.pid, {
          requestedSessionId,
          confirmedSessionId: typeof record.confirmedSessionId === 'string' ? record.confirmedSessionId : undefined,
          pid: record.pid,
          processStartMarker: record.processStartMarker,
          bootId: normalizeBootId(record.bootId) ?? undefined,
        }]];
      })
    );
  } catch (error) {
    logger.debug('[RUNNER RUN] Failed to load persisted resume processes:', error);
    return new Map<number, PersistedResumeProcess>();
  }
}

/**
 * Persists runner verified-exit tombstones and durable PID-to-session resume records.
 * Only actual observed child exits may create a stop-session tombstone; tracking
 * loss (notably webhook timeout) is deliberately not exit evidence.
 */
export class RunnerStateStore {
  private readonly exitTombstoneFile: string;
  private readonly resumeProcessFile: string;
  private readonly verifiedExitTombstones: Set<string>;
  // PID aliases are generation-local and must not survive runner restart,
  // because the OS may reuse a PID for an unrelated process.
  private readonly verifiedPidExitTombstones = new Set<string>();
  readonly persistedResumeProcesses: Map<number, PersistedResumeProcess>;

  constructor(runnerStateFile: string) {
    this.exitTombstoneFile = `${runnerStateFile}.verified-exits.json`;
    this.resumeProcessFile = `${runnerStateFile}.resume-processes.json`;
    this.verifiedExitTombstones = loadVerifiedExitTombstones(this.exitTombstoneFile);
    this.persistedResumeProcesses = loadPersistedResumeProcesses(this.resumeProcessFile);
  }

  private persistVerifiedExits(): void {
    const tmp = `${this.exitTombstoneFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify([...this.verifiedExitTombstones]));
      renameSync(tmp, this.exitTombstoneFile);
    } catch (error) {
      logger.debug('[RUNNER RUN] Failed to persist verified exit tombstones:', error);
    }
  }

  persistResumeProcesses(): void {
    const tmp = `${this.resumeProcessFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify([...this.persistedResumeProcesses.values()]));
      renameSync(tmp, this.resumeProcessFile);
    } catch (error) {
      logger.debug('[RUNNER RUN] Failed to persist resume processes:', error);
    }
  }

  rememberVerifiedExit(id: string): void {
    if (id.startsWith('PID-')) {
      this.verifiedPidExitTombstones.add(id);
      return;
    }
    // Refresh insertion order so capacity eviction removes the oldest generation.
    this.verifiedExitTombstones.delete(id);
    this.verifiedExitTombstones.add(id);
    this.persistVerifiedExits();
  }

  hasVerifiedExit(id: string): boolean {
    return id.startsWith('PID-')
      ? this.verifiedPidExitTombstones.has(id)
      : this.verifiedExitTombstones.has(id);
  }

  invalidateVerifiedExit(id: string): void {
    if (id.startsWith('PID-')) {
      this.verifiedPidExitTombstones.delete(id);
    } else if (this.verifiedExitTombstones.delete(id)) {
      this.persistVerifiedExits();
    }
  }

  setResumeProcess(pid: number, record: PersistedResumeProcess): void {
    this.persistedResumeProcesses.set(pid, record);
    this.persistResumeProcesses();
  }

  deleteResumeProcess(pid: number): boolean {
    if (!this.persistedResumeProcesses.delete(pid)) return false;
    this.persistResumeProcesses();
    return true;
  }

  reconcileRecoveredProcesses(
    onVerified: (pid: number, record: PersistedResumeProcess) => void
  ): void {
    for (const [pid, record] of [...this.persistedResumeProcesses]) {
      const alive = isProcessAlive(pid);
      const generation = probeRecoveredProcessGeneration(pid, record);
      if (generation === 'verified') {
        onVerified(pid, record);
        continue;
      }
      if (generation === 'exited') {
        this.persistedResumeProcesses.delete(pid);
        if (!alive) {
          this.rememberVerifiedExit(record.requestedSessionId);
          if (record.confirmedSessionId) this.rememberVerifiedExit(record.confirmedSessionId);
        }
        continue;
      }
      // PID is live but generation probing failed: keep the durable record and
      // fail closed instead of manufacturing verified-exit evidence.
      logger.debug(`[RUNNER RUN] Could not verify process generation for PID ${pid}; keeping persisted resume quarantine`);
    }
    this.persistResumeProcesses();
  }
}

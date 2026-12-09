import React from 'react';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { spawnHidden } from '@/utils/safeSpawn';
import { logger } from '@/ui/logger';
import { RemoteModeDisplay } from '@/ui/ink/RemoteModeDisplay';
import { AgyPlannerAccumulator, parseAgyNdjsonLine } from './agyNdjsonParser';
import type { AgySession } from '../session';
import type { AgyMode, PermissionMode } from '../types';
import type { AgyTranscriptEntry, AgyToolCall } from '../utils/agyTranscriptTypes';
import {
    RemoteLauncherBase,
    type RemoteLauncherDisplayContext,
    type RemoteLauncherExitReason,
} from '@/modules/common/remote/RemoteLauncherBase';
import { createNativeSessionTitleMetadataSync } from '@/agent/nativeSessionTitle';
import { readAgyConversationTitle } from '../utils/agySessionTitle';
import { resolveAgyTurnModels } from '../utils/agyConversationModel';
import { AgyStreamProcess } from './agyStreamProcess';
import { AGY_EFFORT_LEVELS, AGY_MODEL_LABELS, APP_ERROR_CODES, normalizeAgyModelId, splitAgyModelSelection, type AgyEffortLevel, type AgyExecutionMode } from '@hapi/protocol';
import { getAgentLaunchCommand } from '@/agent/agentLaunchCommand';
import { formatMessageWithAttachments } from '@/utils/attachmentFormatter';
import { startIdleSleepMonitor, type IdleSleepMonitor } from '@/agent/runnerLifecycle';
import { AGY_CDP_BRIDGE_TARGET, AgyCdpBridge } from '@/connectors/agy/agyCdpBridge';
import { AgyTranscriptWatcher, type AgyTranscriptWatchEvent } from '@/connectors/agy/agyTranscriptWatcher';
import type { ConnectorRealtimeEvent } from '@/connectors/types';

const AGY_PRINT_TIMEOUT = '30m';
const AGY_STREAM_THROTTLE_MS = 100;
const DESKTOP_TURN_IDLE_SETTLE_MS = 1_500;
const DESKTOP_TURN_POST_THINKING_SETTLE_MS = 1_200;
const DESKTOP_TURN_MAX_WAIT_MS = 30 * 60 * 1000;

export const AGY_DESKTOP_BRIDGE_OFFLINE_CODE = 'AGY_DESKTOP_BRIDGE_OFFLINE' as const;

export const AGY_SOFT_DENY_TOOL_RE = /\b(run_command|edit_file|write_file|delete_file)\s+(?:was\s+)?auto-denied\b/i;

export function matchAgySoftDenyTool(stderr: string): string | null {
    const match = AGY_SOFT_DENY_TOOL_RE.exec(stderr);
    return match?.[1] ?? null;
}

export interface AgyDesktopBridgeOfflineDetails {
    port: number;
    processRunning: boolean;
    reason: string;
}

export class AgyDesktopBridgeOfflineError extends Error {
    readonly code = AGY_DESKTOP_BRIDGE_OFFLINE_CODE;
    readonly details: AgyDesktopBridgeOfflineDetails;

    constructor(message: string, details: AgyDesktopBridgeOfflineDetails) {
        super(message);
        this.name = 'AgyDesktopBridgeOfflineError';
        this.details = details;
    }
}

export function isDesktopPinnedSession(
    metadata: {
        sessionOrigin?: string | null;
        bridgeTarget?: string | null;
        localSessionMirror?: { file?: string | null } | null;
    } | null | undefined,
    conversationId?: string | null,
    homeDir: string = homedir(),
): boolean {
    const origin = metadata?.sessionOrigin;
    if (origin === 'desktop' || origin === 'local-gui') {
        return true;
    }
    if (metadata?.bridgeTarget === AGY_CDP_BRIDGE_TARGET) {
        return true;
    }
    const mirrorFile = metadata?.localSessionMirror?.file;
    if (typeof mirrorFile === 'string' && mirrorFile.trim()) {
        const normalized = mirrorFile.replaceAll('\\', '/').toLowerCase();
        if (normalized.includes('/.gemini/antigravity/') && !normalized.includes('/.gemini/antigravity-cli/')) {
            return true;
        }
    }
    if (conversationId) {
        const inDesktop = existsSync(join(homeDir, '.gemini', 'antigravity', 'conversations', `${conversationId}.db`))
            || existsSync(join(homeDir, '.gemini', 'antigravity', 'brain', conversationId));
        if (inDesktop) return true;
    }
    return false;
}

function defaultCheckAntigravityProcessRunning(): Promise<boolean> {
    return new Promise((resolve) => {
        if (process.platform === 'win32') {
            execFile(
                'tasklist.exe',
                ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'],
                { encoding: 'utf8', timeout: 1500, windowsHide: true },
                (error, stdout) => {
                    if (error) {
                        resolve(false);
                        return;
                    }
                    resolve(/"antigravity\.exe"/i.test(String(stdout || '')));
                },
            );
            return;
        }
        execFile('pgrep', ['-f', 'Antigravity'], { encoding: 'utf8', timeout: 1500 }, (error, stdout) => {
            resolve(!error && Boolean(String(stdout || '').trim()));
        });
    });
}

function isCliOnlyAgyConversation(conversationId: string | null, homeDir: string = homedir()): boolean {
    if (!conversationId) return false;
    const inDesktop = existsSync(join(homeDir, '.gemini', 'antigravity', 'conversations', `${conversationId}.db`))
        || existsSync(join(homeDir, '.gemini', 'antigravity', 'conversations', `${conversationId}.pb`))
        || existsSync(join(homeDir, '.gemini', 'antigravity', 'brain', conversationId));
    if (inDesktop) return false;
    const inCli = existsSync(join(homeDir, '.gemini', 'antigravity-cli', 'conversations', `${conversationId}.db`))
        || existsSync(join(homeDir, '.gemini', 'antigravity-cli', 'conversations', `${conversationId}.pb`))
        || existsSync(join(homeDir, '.gemini', 'antigravity-cli', 'brain', conversationId));
    return inCli;
}

function isTrajectoryNotFoundError(message: string | null | undefined): boolean {
    if (!message) return false;
    return /trajectory\s+not\s+found/i.test(message);
}

// Bound on consecutive turns agy fails to accept (spawn error, crash, exit
// before any transcript output). Beyond this the prompt is restored to the
// composer rather than retried indefinitely.
const MAX_UNACCEPTED_RETRIES = 3;

/** Build the persistent process arguments. Prompts travel only over stdin. */
export function buildAgyHeadlessArgs(opts: {
    conversationId?: string;
    model?: string;
    permissionMode: PermissionMode;
    mode?: AgyExecutionMode;
    effort?: AgyEffortLevel;
    sandbox?: boolean;
}): string[] {
    const selection = splitAgyModelSelection(opts.model);
    if (selection.effort && opts.effort && selection.effort !== opts.effort) {
        throw new Error(`Antigravity model ${opts.model} conflicts with effort ${opts.effort}`);
    }
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
    if (opts.conversationId) {
        args.push('--conversation', opts.conversationId);
    }
    if (opts.model) {
        args.push('--model', opts.model);
    }
    if (opts.mode) {
        args.push('--mode', opts.mode);
    }
    if (opts.effort && !selection.effort) {
        args.push('--effort', opts.effort);
    }
    if (opts.sandbox) {
        args.push('--sandbox');
    }
    args.push('--print-timeout', AGY_PRINT_TIMEOUT);
    if (opts.permissionMode === 'always-proceed') {
        args.push('--dangerously-skip-permissions');
    }
    return args;
}

/**
 * Build the spawn env for the persistent agy process. Mirrors the model-probe
 * hardening (agyModels.ts): GEMINI_FORCE_FILE_STORAGE makes agy read the saved
 * OAuth file token directly instead of the keyring.
 *
 * SSH handling differs from the removed PTY wrapper: the TUI path stripped
 * EVERY SSH_* var (the keyring auth path degraded on SSH sessions), but the
 * headless process executes workspace tools (run_command, git, …) that may need
 * the forwarded SSH agent. Only the session markers are removed (so agy does not
 * classify the run as an SSH session and switch auth paths); SSH_AUTH_SOCK and
 * SSH_AGENT_PID are kept for tool subprocesses.
 */
function buildAgySpawnEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, GEMINI_FORCE_FILE_STORAGE: 'true' }
    for (const key of ['SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY']) {
        delete env[key]
    }
    return env
}

export type AgyHeadlessDriverOptions = {
    session: AgySession;
    /** Injectable for tests; production spawns the real agy binary. */
    spawnAgy?: (args: string[], cwd: string) => ChildProcessWithoutNullStreams;
    /** Injectable desktop CDP bridge; null disables CDP probing (default when spawnAgy is mocked). */
    cdpBridge?: AgyCdpBridge | null;
    /** Override settle delay for deterministic desktop bridge tests. */
    desktopTurnSettleMs?: number;
    /** Injectable check for whether Antigravity.exe is running when reporting bridge offline. */
    checkDesktopProcessRunning?: () => Promise<boolean>;
    /** Override home dir when checking desktop brain/db pinning (for tests). */
    homeDir?: string;
};

/** Persistent NDJSON transport with optional Antigravity Desktop 2.0 CDP live-sync bridge.
 * Prefers loopback CDP (port 9333) for Desktop conversations and falls back cleanly to headless agy CLI. */
export class AgyHeadlessDriver extends RemoteLauncherBase {
    private readonly session: AgySession;
    private readonly spawnAgy: (args: string[], cwd: string) => ChildProcessWithoutNullStreams;
    private readonly syncNativeTitle: (title: unknown) => void;
    /** Aborted on exit/switch/kill so an idle queue wait resolves immediately. */
    private readonly loopAbortController = new AbortController();
    private process: AgyStreamProcess | null = null;
    private turnAbortController: AbortController | null = null;
    /** Brain conversation UUID — from resume seed or the first turn's init event. */
    private conversationId: string | null;
    private readonly cdpBridge: AgyCdpBridge | null;
    private readonly cdpBridgeExplicit: boolean;
    private readonly desktopTurnSettleMs: number;
    private readonly checkDesktopProcessRunning: () => Promise<boolean>;
    private readonly homeDir: string;
    private lastBridgeFailureReason: string | null = null;
    private desktopBridgeActive = false;
    private idleSleepMonitor: IdleSleepMonitor | null = null;
    private transcriptWatcher: AgyTranscriptWatcher | null = null;
    private activeDesktopPreviewLocalId: string | null = null;
    private unsubscribeDesktopBridge: (() => void) | null = null;
    private desktopTurnState: {
        turnKey: string;
        liveTextByStreamId: Map<string, string>;
        sawThinking: boolean;
        sawDelta: boolean;
        settleTimer: ReturnType<typeof setTimeout> | null;
        maxTimer: ReturnType<typeof setTimeout> | null;
        resolve: () => void;
        settled: boolean;
    } | null = null;

    constructor(opts: AgyHeadlessDriverOptions) {
        super(process.env.DEBUG ? opts.session.logPath : undefined);
        this.session = opts.session;
        this.spawnAgy = opts.spawnAgy ?? ((args, cwd) => {
            const child = spawnHidden(getAgentLaunchCommand('agy'), args, {
                cwd,
                stdio: ['pipe', 'pipe', 'pipe'],
                env: buildAgySpawnEnv(),
            }) as ChildProcessWithoutNullStreams;
            return child;
        });
        this.cdpBridgeExplicit = opts.cdpBridge !== undefined;
        this.cdpBridge = opts.cdpBridge !== undefined
            ? opts.cdpBridge
            : (opts.spawnAgy ? null : new AgyCdpBridge());
        this.desktopTurnSettleMs = opts.desktopTurnSettleMs ?? DESKTOP_TURN_IDLE_SETTLE_MS;
        this.checkDesktopProcessRunning = opts.checkDesktopProcessRunning ?? defaultCheckAntigravityProcessRunning;
        this.homeDir = opts.homeDir ?? homedir();
        this.syncNativeTitle = createNativeSessionTitleMetadataSync(this.session.client);
        this.conversationId = this.session.sessionId;
        this.session.setKillHandler(() => this.abort());
        this.session.cancelRetryDelivery = this.cancelRetryItem;
        this.session.onConfigChange = (change) => this.handleMobileConfigChange(change);
    }

    protected createDisplay(context: RemoteLauncherDisplayContext): React.ReactElement {
        return React.createElement(RemoteModeDisplay, context);
    }

    /**
     * A requeued (unaccepted) delivery waiting out the retry backoff. Finalization
     * clears activeWebPrompt/activeLocalIds when a turn finishes, so whole-session
     * shutdown during the backoff would otherwise find nothing to restore and the
     * session-end sweep would stamp the unacknowledged row invoked. Items keep
     * per-message localIds so a Cancel during the backoff can remove individual
     * messages even though the batch is outside MessageQueue2.
     */
    private retryDelivery: {
        text: string;
        localIds: string[];
        items: Array<{ message: string; localId?: string }>;
        mode: AgyMode;
        isolate: boolean;
    } | null = null;
    /** Set when every retry item was canceled during the backoff. */
    private retryFullyCancelled = false;

    /** Cancel a message held in retry backoff (returns false when not found). */
    private cancelRetryItem = (localId: string): boolean => {
        const retry = this.retryDelivery;
        if (!retry) return false;
        const remaining = retry.items.filter((item) => item.localId !== localId);
        if (remaining.length === retry.items.length) return false;
        if (remaining.length === 0) {
            this.retryDelivery = null;
            // Fully canceled: the requeue-after-backoff must not resurrect it.
            this.retryFullyCancelled = true;
            return true;
        }
        this.retryDelivery = {
            ...retry,
            items: remaining,
            text: remaining.map((item) => item.message).join('\n'),
            localIds: remaining
                .map((item) => item.localId)
                .filter((id): id is string => Boolean(id)),
        };
        return true;
    };

    private restoreRetryDelivery(): void {
        const delivery = this.retryDelivery;
        this.retryDelivery = null;
        this.retryFullyCancelled = false;
        if (!delivery) return;
        if (delivery.localIds.length > 0) {
            this.session.client.emitMessagesConsumed(delivery.localIds);
        }
        this.session.client.sendSessionEvent({ type: 'abort-restore', text: delivery.text });
    }

    /**
     * Retry backoff that honors an interrupt: resolves true after the delay, or
     * false immediately when the turn controller is aborted (Stop pressed).
     */
    private waitForRetryBackoff(signal: AbortSignal): Promise<boolean> {
        return new Promise((resolve) => {
            if (signal.aborted) {
                resolve(false);
                return;
            }
            const onAbort = () => {
                clearTimeout(timer);
                resolve(false);
            };
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', onAbort);
                resolve(true);
            }, 1500);
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }

    /**
     * Snapshot the in-flight delivery and restore it to the composer (consuming
     * the hub row so it is neither replayed nor swept). Must run BEFORE any kill:
     * turn finalization clears both fields via resetTurn.
     */
    private snapshotAndRestoreDelivery(): void {
        const prompt = this.activeWebPrompt;
        const localIds = [...this.activeLocalIds];
        this.activeWebPrompt = null;
        this.activeLocalIds = [];
        if (!prompt) return;
        if (localIds.length > 0) {
            this.session.client.emitMessagesConsumed(localIds);
        }
        this.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
    }

    /** True while an accepted turn is finalizing its record and awaiting
     * model resolution / transcript sends. During this
     * window the delivery is already accepted, so Stop/kill must not restore or
     * abort it. */
    private turnFinalizing = false;
    /** True once the authoritative result envelope was parsed (before close). */
    private turnCompleted = false;

    /** The in-flight turn promise; awaited during finalization so teardown cannot
     * close the API session before transcript/ack sends finish. */
    private activeTurn: Promise<boolean> | null = null;

    /**
     * Whole-session teardown (exit/switch/kill). Also consumes + restores any
     * in-flight prompt: runTurn already removed the batch from the queue, and the
     * session-end sweep would otherwise stamp the unacknowledged row invoked with
     * no replayable or restored copy.
     */
    private async abort(): Promise<void> {
        this.loopAbortController.abort();
        if (this.desktopTurnState) {
            this.finishDesktopTurn();
        }
        if (this.turnCompleted || this.turnFinalizing) {
            if (this.turnCompleted) {
                this.turnAbortController?.abort();
            }
            await this.terminateChild();
            await this.activeTurn;
            await this.disconnectDesktopBridge();
            return;
        }
        this.snapshotAndRestoreDelivery();
        this.restoreRetryDelivery();
        this.turnAbortController?.abort();
        await this.terminateChild();
        await this.activeTurn;
        await this.disconnectDesktopBridge();
    }

    protected getCurrentSessionId(): string | null {
        return this.conversationId;
    }

    private async syncTitleIfKnown(): Promise<void> {
        if (!this.conversationId) return;
        try {
            this.syncNativeTitle(await readAgyConversationTitle(this.conversationId));
        } catch {
            // Title sync is best-effort; the conversation DB may not exist yet.
        }
    }

    /**
     * Terminate the child AND its process tree (agy tool subprocesses such as
     * run_command may outlive the direct child; a bare SIGTERM would leave them
     * mutating the workspace after the turn is reported aborted). Awaits the
     * TERM-to-KILL escalation so session shutdown cannot exit before the tree is
     * actually gone.
     */
    private async terminateChild(graceful = false): Promise<void> {
        const process = this.process;
        if (!process) return;
        await process.retire(graceful);
        if (this.process === process) this.process = null;
    }

    private async getOrStartProcess(args: string[], signal: AbortSignal): Promise<AgyStreamProcess | null> {
        // Conversation ids are discovered after launch and are deliberately not
        // part of the config key: adopting init must not restart the warm process.
        const configKey = JSON.stringify(args);
        if (this.process && (this.process.configKey !== configKey || !this.process.reusable)) {
            await this.terminateChild(true);
        }
        if (signal.aborted || this.loopAbortController.signal.aborted || this.exitReason) return null;
        if (!this.process) {
            const spawnArgs = this.conversationId ? [...args, '--conversation', this.conversationId] : args;
            // Prompts are never included in args or debug logs.
            logger.debug(`[agy-headless] spawn: agy ${spawnArgs.join(' ')}`);
            this.process = new AgyStreamProcess(this.spawnAgy(spawnArgs, this.session.path), configKey);
        }
        return this.process;
    }

    private async handleAbortRequest(): Promise<void> {
        logger.debug('[agy-headless]: handleAbortRequest (interrupt)');
        if (this.desktopBridgeActive && this.cdpBridge && this.desktopTurnState) {
            try {
                await this.cdpBridge.abortTurnFromMobile({
                    sessionId: this.session.client.sessionId ?? this.conversationId ?? 'agy',
                    expectedConversation: this.conversationId ? { conversationId: this.conversationId } : undefined,
                });
            } catch (error) {
                logger.debug('[agy-cdp] abortTurnFromMobile failed:', error);
            }
            this.turnAbortController?.abort();
            this.finishDesktopTurn();
            return;
        }
        // A turn that already parsed its result envelope or is in finalization has
        // accepted its delivery — do not restore or abort it (resending could
        // repeat tool side effects).
        if (this.turnCompleted || this.turnFinalizing) {
            // Mark the interrupt on the controller so turn finalization reports
            // 'Turn aborted' (or nothing when the result already landed) instead
            // of a process failure. Do NOT restore — the prompt completed.
            this.turnAbortController?.abort();
            await this.terminateChild();
            return;
        }
        // Snapshot BEFORE the kill: turn finalization (triggered by process
        // termination) resolves the turn and clears activeWebPrompt/activeLocalIds
        // via resetTurn — reading them after the wait would find nothing.
        this.snapshotAndRestoreDelivery();

        this.turnAbortController?.abort();
        await this.terminateChild();
    }

    private isPinnedDesktopConversation(): boolean {
        const meta = typeof this.session.client.getMetadata === 'function'
            ? this.session.client.getMetadata()
            : null;
        return isDesktopPinnedSession(meta, this.conversationId, this.homeDir);
    }

    private shouldPreferDesktopBridge(): boolean {
        if (!this.cdpBridge) return false;
        if (!this.conversationId) {
            return true;
        }
        if (this.isPinnedDesktopConversation()) return true;
        if (!this.cdpBridgeExplicit && isCliOnlyAgyConversation(this.conversationId, this.homeDir)) {
            return false;
        }
        return true;
    }

    private async buildDesktopBridgeOfflineError(reason?: string | null): Promise<AgyDesktopBridgeOfflineError> {
        const port = this.cdpBridge?.port ?? 9333;
        const processRunning = await this.checkDesktopProcessRunning().catch(() => false);
        const detailReason = reason?.trim()
            || (processRunning
                ? `Antigravity 正在运行但未开启 127.0.0.1:${port} 调试端口`
                : `Antigravity 未运行（127.0.0.1:${port} 不可达）`);
        const message = processRunning
            ? `${AGY_DESKTOP_BRIDGE_OFFLINE_CODE}: Antigravity 正在运行但未开启 ${port} 调试端口，已锁定原桌面会话身份（未新建 CLI 副本），请点击「在电脑上重挂调试端口（${port}）」恢复直连。`
            : `${AGY_DESKTOP_BRIDGE_OFFLINE_CODE}: Antigravity 桌面端未运行（端口 ${port} 不可达），已锁定原桌面会话身份（未新建 CLI 副本），请点击「在电脑上重挂调试端口（${port}）」启动直连。`;
        return new AgyDesktopBridgeOfflineError(message, {
            port,
            processRunning,
            reason: detailReason,
        });
    }

    private updateBridgeMetadata(channel: 'desktop-bridge' | 'cli-headless', target?: string): void {
        this.session.client.updateMetadata((metadata) => ({
            ...metadata,
            bridgeChannel: channel,
            bridgeTarget: channel === 'desktop-bridge' ? (target ?? AGY_CDP_BRIDGE_TARGET) : undefined,
        }));
    }

    private async tryConnectDesktopBridge(): Promise<boolean> {
        if (!this.shouldPreferDesktopBridge() || !this.cdpBridge) {
            return false;
        }
        if (this.desktopBridgeActive && this.cdpBridge.transport.isConnected) {
            return true;
        }
        try {
            const sessionKey = this.session.client.sessionId ?? this.conversationId ?? 'agy';
            const res = await this.cdpBridge.connectWithFallback({
                sessionId: sessionKey,
                startObserver: true,
                allowDeferredObserver: true,
            });
            if (res.mode === 'electron-cdp') {
                this.desktopBridgeActive = true;
                if (this.unsubscribeDesktopBridge) {
                    this.unsubscribeDesktopBridge();
                }
                this.unsubscribeDesktopBridge = this.cdpBridge.subscribe((event) => {
                    this.handleDesktopBridgeEvent(event);
                });
                // Defer stamping bridgeTarget until a desktop conversation is actually attached/created
                // so a new session that fails desktop creation isn't falsely pinned as desktop-only.
                if (this.conversationId || this.isPinnedDesktopConversation()) {
                    this.updateBridgeMetadata('desktop-bridge', res.bridgeTarget ?? AGY_CDP_BRIDGE_TARGET);
                }
                this.startDesktopTranscriptWatcher();
                void this.syncDesktopUiState();
                logger.debug(`[agy-cdp] Connected to Antigravity Desktop on 127.0.0.1:${this.cdpBridge.port}`);
                return true;
            }
            logger.debug(`[agy-cdp] Desktop bridge unavailable (${res.reason ?? 'port closed'})`);
            this.lastBridgeFailureReason = res.reason ?? 'port closed';
            this.desktopBridgeActive = false;
            if (!this.isPinnedDesktopConversation()) {
                this.updateBridgeMetadata('cli-headless');
            }
            return false;
        } catch (error) {
            logger.debug('[agy-cdp] Failed to connect desktop bridge:', error);
            this.lastBridgeFailureReason = error instanceof Error ? error.message : String(error);
            this.desktopBridgeActive = false;
            if (!this.isPinnedDesktopConversation()) {
                this.updateBridgeMetadata('cli-headless');
            }
            return false;
        }
    }

    private startDesktopTranscriptWatcher(): void {
        if (!this.conversationId) return;
        this.stopDesktopTranscriptWatcher();
        const watcher = new AgyTranscriptWatcher({
            conversationId: this.conversationId,
            homeDir: this.homeDir,
            startFromEnd: true,
            onEvent: (event) => this.handleTranscriptWatchEvent(event),
        });
        this.transcriptWatcher = watcher;
        void watcher.start();
    }

    private stopDesktopTranscriptWatcher(): void {
        if (this.transcriptWatcher) {
            this.transcriptWatcher.stop();
            this.transcriptWatcher = null;
        }
        this.activeDesktopPreviewLocalId = null;
    }

    private async syncDesktopUiState(): Promise<void> {
        if (!this.cdpBridge || !this.cdpBridge.transport.isConnected) return;
        try {
            const [rawLabel, perm] = await Promise.all([
                this.cdpBridge.transport.readActiveModelLabel().catch(() => null),
                this.cdpBridge.readDesktopPermissionMode().catch(() => ({ mode: null, label: null })),
            ]);
            const normalizedModel = normalizeAgyModelId(rawLabel);
            if (normalizedModel || perm.label) {
                this.session.client.updateMetadata((metadata) => ({
                    ...metadata,
                    ...(normalizedModel ? { agySelectedModel: normalizedModel } : {}),
                    ...(perm.label ? { agyDesktopPermissionLabel: perm.label } : {}),
                }));
            }
            if (perm.mode && perm.mode !== this.session.getPermissionMode()) {
                this.session.setPermissionMode(perm.mode);
                this.session.pushKeepAlive();
            }
        } catch { /* best-effort UI state sync */ }
    }

    private async handleMobileConfigChange(change: {
        permissionMode?: PermissionMode;
        model?: unknown;
        effort?: unknown;
    }): Promise<void> {
        if (!change.permissionMode) return;
        if (!this.cdpBridge || !this.desktopBridgeActive || !this.cdpBridge.transport.isConnected) {
            return;
        }
        try {
            const res = await this.cdpBridge.setDesktopPermissionMode(change.permissionMode);
            if (res.label) {
                this.session.client.updateMetadata((metadata) => ({
                    ...metadata,
                    agyDesktopPermissionLabel: res.label ?? undefined,
                }));
            }
            if (!res.ok) {
                if (res.mode && res.mode !== this.session.getPermissionMode()) {
                    this.session.setPermissionMode(res.mode);
                    this.session.pushKeepAlive();
                }
                if (res.reason) {
                    this.session.client.sendSessionEvent({
                        type: 'message',
                        message: res.reason,
                    });
                }
            }
        } catch (error) {
            logger.debug('[agy-cdp] Failed to apply desktop permission mode:', error);
        }
    }

    private handleTranscriptWatchEvent(event: AgyTranscriptWatchEvent): void {
        if (!this.conversationId) return;
        if (event.type === 'planner_response') {
            if (event.model) {
                this.session.client.updateMetadata((metadata) => ({
                    ...metadata,
                    agySelectedModel: event.model,
                }));
            }
            // Supersede any temporary DOM preview in place with authoritative complete Markdown
            // from transcript.jsonl (RL-3: live: true only, zero SQLite double storage).
            const previewLocalId = this.activeDesktopPreviewLocalId;
            const localId = previewLocalId ?? `local:agy:${this.conversationId}:${event.stepIndex}`;
            if (previewLocalId) {
                this.activeDesktopPreviewLocalId = null;
            }
            void this.session.client.sendAgySessionMessage(
                {
                    step_index: event.stepIndex,
                    type: 'PLANNER_RESPONSE',
                    status: event.status || 'DONE',
                    content: event.content,
                    ...(event.model ? { model: event.model } : {}),
                },
                this.conversationId,
                undefined,
                { localId, replace: true, live: true },
            );
            return;
        }
        if (event.type === 'update_steps') {
            void this.session.client.sendAgySessionMessage(
                {
                    step_index: event.stepIndex,
                    type: 'UPDATE_STEPS',
                    status: 'DONE',
                    content: JSON.stringify({ steps: event.steps }),
                },
                this.conversationId,
                { name: 'update_steps', args: { steps: event.steps } },
                { localId: `local:agy:${this.conversationId}:steps`, replace: true, live: true },
            );
        }
    }

    private async disconnectDesktopBridge(): Promise<void> {
        this.stopDesktopTranscriptWatcher();
        this.finishDesktopTurn();
        if (this.unsubscribeDesktopBridge) {
            this.unsubscribeDesktopBridge();
            this.unsubscribeDesktopBridge = null;
        }
        this.desktopBridgeActive = false;
        if (this.cdpBridge) {
            try {
                await this.cdpBridge.disconnect();
            } catch { /* ignore */ }
        }
    }

    private scheduleDesktopTurnSettle(delayMs: number): void {
        const turn = this.desktopTurnState;
        if (!turn || turn.settled) return;
        if (turn.settleTimer) clearTimeout(turn.settleTimer);
        turn.settleTimer = setTimeout(() => {
            void this.verifyAndFinishDesktopTurn(turn);
        }, delayMs);
        turn.settleTimer.unref?.();
    }

    private async verifyAndFinishDesktopTurn(turn: NonNullable<AgyHeadlessDriver['desktopTurnState']>): Promise<void> {
        if (turn.settled || this.desktopTurnState !== turn) return;
        if (this.cdpBridge && this.cdpBridge.transport.isConnected) {
            try {
                const busy = await this.cdpBridge.transport.readTurnBusyState();
                if (turn.settled || this.desktopTurnState !== turn) return;
                if (busy.thinking || busy.approvalVisible) {
                    if (busy.thinking) turn.sawThinking = true;
                    // Still actively streaming or awaiting approval — extend instead of settling early.
                    this.scheduleDesktopTurnSettle(Math.max(this.desktopTurnSettleMs, 2_000));
                    return;
                }
            } catch {
                // Fall through to finish on probe error
            }
        }
        this.finishDesktopTurn();
    }

    private finishDesktopTurn(): void {
        const turn = this.desktopTurnState;
        if (!turn || turn.settled) return;
        turn.settled = true;
        if (turn.settleTimer) {
            clearTimeout(turn.settleTimer);
            turn.settleTimer = null;
        }
        if (turn.maxTimer) {
            clearTimeout(turn.maxTimer);
            turn.maxTimer = null;
        }
        // RL-3: NEVER persist CDP snapshots with live: false into Hub SQLite.
        // Authoritative history lives strictly in native transcript.jsonl; trigger an immediate watcher poll.
        void this.transcriptWatcher?.pollNow();
        this.desktopTurnState = null;
        turn.resolve();
    }

    private handleDesktopBridgeEvent(event: ConnectorRealtimeEvent): void {
        if (event.type === 'user_message' && event.origin === 'desktop') {
            if (event.text.trim()) {
                this.session.sendUserMessage(event.text);
            }
            return;
        }

        if (event.type === 'assistant_delta') {
            const streamId = event.streamId ?? 'main';
            // RL-3 / FR-2.1: Always replace with clean full DOM snapshot (never prev + delta concatenation).
            const snapshot = (event.fullText ?? event.delta ?? '').trim();
            if (!snapshot) return;
            const turn = this.desktopTurnState;
            if (turn) {
                const prev = turn.liveTextByStreamId.get(streamId);
                if (prev === snapshot) return;
                turn.liveTextByStreamId.set(streamId, snapshot);
                turn.sawDelta = true;
                const localId = `agy-cdp:${turn.turnKey}:${streamId}`;
                this.activeDesktopPreviewLocalId = localId;
                void this.session.client.sendAgySessionMessage(
                    {
                        step_index: 0,
                        type: 'PLANNER_RESPONSE',
                        status: 'ACTIVE',
                        content: snapshot,
                    },
                    this.conversationId ?? undefined,
                    undefined,
                    { localId, replace: true, live: true },
                );
                if (!turn.sawThinking) {
                    this.scheduleDesktopTurnSettle(this.desktopTurnSettleMs);
                }
            } else {
                // Unsolicited desktop-initiated turn streaming back to mobile (live preview only)
                this.idleSleepMonitor?.touch();
                const localId = `agy-cdp:desktop:${streamId}`;
                this.activeDesktopPreviewLocalId = localId;
                void this.session.client.sendAgySessionMessage(
                    {
                        step_index: 0,
                        type: 'PLANNER_RESPONSE',
                        status: 'ACTIVE',
                        content: snapshot,
                    },
                    this.conversationId ?? undefined,
                    undefined,
                    { localId, replace: true, live: true },
                );
            }
            return;
        }

        if (event.type === 'turn_state') {
            this.idleSleepMonitor?.touch();
            const turn = this.desktopTurnState;
            if (event.state === 'started') {
                this.session.onThinkingChange(true);
                if (turn) {
                    turn.sawThinking = true;
                    if (turn.settleTimer) {
                        clearTimeout(turn.settleTimer);
                        turn.settleTimer = null;
                    }
                }
            } else if (event.state === 'completed' || event.state === 'aborted') {
                this.session.onThinkingChange(false);
                if (turn) {
                    this.scheduleDesktopTurnSettle(Math.min(DESKTOP_TURN_POST_THINKING_SETTLE_MS, this.desktopTurnSettleMs));
                } else {
                    this.session.client.sendSessionEvent({ type: 'ready' });
                }
            }
            return;
        }

        if (event.type === 'approval_request') {
            const turn = this.desktopTurnState;
            if (turn?.settleTimer) {
                clearTimeout(turn.settleTimer);
                turn.settleTimer = null;
            }
            this.session.client.sendSessionEvent({
                type: 'message',
                message: 'Antigravity 桌面端正在等待工具审批，请在桌面端确认或取消。',
            });
        }
    }

    private async runDesktopBridgeTurn(
        prompt: string,
        localIds: string[],
        mode: AgyMode,
        signal: AbortSignal,
    ): Promise<'handled' | 'fallback_cli'> {
        if (!this.cdpBridge) {
            if (this.isPinnedDesktopConversation()) {
                const offlineErr = await this.buildDesktopBridgeOfflineError('桌面直连桥接未初始化');
                if (localIds.length > 0) this.session.client.emitMessagesConsumed(localIds);
                this.session.client.sendSessionEvent({ type: 'error', message: offlineErr.message });
                this.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                return 'handled';
            }
            return 'fallback_cli';
        }
        const connected = await this.tryConnectDesktopBridge();
        if (!connected) {
            if (this.isPinnedDesktopConversation()) {
                // RL-2: NEVER fall back to agy.exe or overwrite agySessionId for desktop-pinned sessions.
                const offlineErr = await this.buildDesktopBridgeOfflineError(this.lastBridgeFailureReason);
                if (localIds.length > 0) this.session.client.emitMessagesConsumed(localIds);
                this.session.client.sendSessionEvent({ type: 'error', message: offlineErr.message });
                this.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                return 'handled';
            }
            return 'fallback_cli';
        }

        this.session.onThinkingChange(true);
        this.activeWebPrompt = prompt;
        this.activeLocalIds = localIds;
        this.turnFinalizing = false;
        this.turnCompleted = false;

        let expectedTitle: string | null = null;
        if (this.conversationId) {
            try {
                expectedTitle = await readAgyConversationTitle(this.conversationId);
            } catch { /* best-effort title lookup */ }
        }

        let resolveTurn!: () => void;
        const turnDone = new Promise<void>((resolve) => { resolveTurn = resolve; });
        const turnKey = randomUUID().slice(0, 8);
        const turnState = {
            turnKey,
            liveTextByStreamId: new Map<string, string>(),
            sawThinking: false,
            sawDelta: false,
            settleTimer: null as ReturnType<typeof setTimeout> | null,
            maxTimer: null as ReturnType<typeof setTimeout> | null,
            resolve: resolveTurn,
            settled: false,
        };
        this.desktopTurnState = turnState;

        const onAbort = () => {
            void this.cdpBridge?.abortTurnFromMobile({
                sessionId: this.session.client.sessionId ?? this.conversationId ?? 'agy',
                expectedConversation: this.conversationId ? { conversationId: this.conversationId } : undefined,
            });
            this.finishDesktopTurn();
        };
        signal.addEventListener('abort', onAbort, { once: true });

        const filePaths = (mode.attachments ?? [])
            .map((item) => item.path)
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
        try {
            let sendResult: Awaited<ReturnType<AgyCdpBridge['sendPromptFromMobile']>>;
            if (!this.conversationId) {
                const created = await this.cdpBridge.createConversationFromMobile({
                    sessionId: this.session.client.sessionId ?? 'agy',
                    prompt,
                    filePaths,
                    localId: localIds[0],
                    submitMode: 'button',
                });
                if (created.ok && created.conversationId) {
                    this.conversationId = created.conversationId;
                    this.session.onSessionFound(created.conversationId);
                    this.updateBridgeMetadata('desktop-bridge', AGY_CDP_BRIDGE_TARGET);
                    this.session.client.emitSessionReady();
                    this.startDesktopTranscriptWatcher();
                    if (created.initialThinking) {
                        turnState.sawThinking = true;
                    }
                    void this.syncDesktopUiState();
                    sendResult = { delivered: true };
                } else {
                    sendResult = {
                        delivered: false,
                        errorCode: created.errorCode ?? APP_ERROR_CODES.BRIDGE_UI_MISMATCH,
                        mismatchKind: created.mismatchKind,
                        message: created.message,
                    };
                }
            } else {
                sendResult = await this.cdpBridge.sendPromptFromMobile({
                    sessionId: this.session.client.sessionId ?? this.conversationId ?? 'agy',
                    text: prompt,
                    filePaths,
                    localId: localIds[0],
                    expectedConversation: {
                        conversationId: this.conversationId,
                        title: expectedTitle,
                    },
                    allowSafeSwitch: true,
                    submitMode: 'button',
                });
                if (sendResult.delivered) {
                    this.updateBridgeMetadata('desktop-bridge', AGY_CDP_BRIDGE_TARGET);
                }
            }

            if (!sendResult.delivered) {
                this.finishDesktopTurn();
                if (sendResult.errorCode === 'CDP_DISCONNECTED') {
                    await this.disconnectDesktopBridge();
                    if (this.isPinnedDesktopConversation()) {
                        // RL-2: keep desktop agySessionId pinned, surface AGY_DESKTOP_BRIDGE_OFFLINE and restore draft.
                        const offlineErr = await this.buildDesktopBridgeOfflineError(sendResult.message);
                        if (localIds.length > 0) {
                            this.session.client.emitMessagesConsumed(localIds);
                        }
                        this.session.client.sendSessionEvent({ type: 'error', message: offlineErr.message });
                        this.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                        return 'handled';
                    }
                    this.updateBridgeMetadata('cli-headless');
                    return 'fallback_cli';
                }
                if (localIds.length > 0) {
                    this.session.client.emitMessagesConsumed(localIds);
                }
                this.session.client.sendSessionEvent({
                    type: 'error',
                    message: sendResult.message || `${APP_ERROR_CODES.BRIDGE_UI_MISMATCH}: 目标对话与 Antigravity 桌面端当前窗口不匹配，已阻止发送。`,
                });
                this.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                return 'handled';
            }

            if (localIds.length > 0) {
                this.session.client.emitMessagesConsumed(localIds);
            }
            this.turnCompleted = true;

            // Bound waiting time so a quiet desktop turn can never hang indefinitely.
            turnState.maxTimer = setTimeout(() => {
                this.finishDesktopTurn();
            }, DESKTOP_TURN_MAX_WAIT_MS);
            turnState.maxTimer.unref?.();

            // Only schedule grace settle if thinking wasn't already confirmed; verifyAndFinishDesktopTurn
            // will re-check readTurnBusyState() before settling.
            if (!turnState.sawThinking) {
                this.scheduleDesktopTurnSettle(Math.max(this.desktopTurnSettleMs * 3, 4_500));
            }

            await turnDone;
            void this.syncTitleIfKnown();
            void this.syncDesktopUiState();
            return 'handled';
        } finally {
            signal.removeEventListener('abort', onAbort);
            this.finishDesktopTurn();
            this.session.onThinkingChange(false);
            this.activeWebPrompt = null;
            this.activeLocalIds = [];
            this.turnFinalizing = false;
            this.turnCompleted = false;
        }
    }

    private async handleExitFromUi(): Promise<void> {
        logger.debug('[agy-headless]: Exiting via Ctrl-C');
        await this.requestExit('exit', async () => {
            await this.abort();
        });
    }

    public async launch(): Promise<RemoteLauncherExitReason> {
        // AGY is remote-only: no local mode exists, so no double-space switch
        // action is exposed (an active turn would be aborted without the
        // interrupt handler's abort-restore recovery).
        return this.start({
            onExit: () => this.handleExitFromUi(),
        });
    }

    private describeFailure(code: number | null, stderrTail: string): string {
        const stderr = stderrTail.trim();
        if (/authentication|not signed in|keyring/i.test(stderr)) {
            return 'Antigravity 登录态已失效，请在电脑端重新登录后重试。';
        }
        if (/quota|rate.?limit|429/i.test(stderr)) {
            return 'Antigravity 当前配额或频率受限，请稍后重试。';
        }
        return `Antigravity 执行进程异常退出（退出码 ${code ?? '未知'}），请重试或在诊断页查看日志。`;
    }

    /**
     * Per-turn prompt currently in flight; surfaced to the web via an
     * abort-restore event so the composer can bring it back after an interrupt.
     */
    private activeWebPrompt: string | null = null;
    /** Local ids of the in-flight delivery (for abort-time acknowledgement). */
    private activeLocalIds: string[] = [];

    /** Serve one queued delivery; enforces desktop session identity lock (RL-2) for Antigravity Desktop conversations. */
    private async runTurn(
        prompt: string,
        localIds: string[],
        mode: AgyMode,
        signal: AbortSignal,
        allowFreshCliFallback = true,
    ): Promise<boolean> {
        if ((this.shouldPreferDesktopBridge() || this.isPinnedDesktopConversation()) && !signal.aborted) {
            const desktopOutcome = await this.runDesktopBridgeTurn(prompt, localIds, mode, signal);
            if (desktopOutcome === 'handled') {
                return true;
            }
        }
        const cliPrompt = mode.attachments && mode.attachments.length > 0
            ? formatMessageWithAttachments(prompt, [...mode.attachments])
            : prompt;
        return await this.runCliTurn(cliPrompt, localIds, mode, signal, allowFreshCliFallback);
    }

    /** Serve one queued delivery over headless agy CLI; only native activity/result proves acceptance. */
    private async runCliTurn(
        prompt: string,
        localIds: string[],
        mode: AgyMode,
        signal: AbortSignal,
        allowFreshCliFallback = true,
    ): Promise<boolean> {
        const onAbort = () => { void this.terminateChild(); };
        signal.addEventListener('abort', onAbort, { once: true });
        const sessionModel = mode.model ?? undefined;
        const sessionEffort = mode.effort ?? undefined;
        const variantModel = sessionModel && sessionEffort && !splitAgyModelSelection(sessionModel).effort
            ? `${sessionModel}-${sessionEffort}` : sessionModel;
        const variantLabel = variantModel ? AGY_MODEL_LABELS[variantModel as keyof typeof AGY_MODEL_LABELS] : undefined;
        const turnModel = typeof sessionModel === 'string' && sessionModel
            ? variantLabel ?? AGY_MODEL_LABELS[sessionModel as keyof typeof AGY_MODEL_LABELS]
                ?? (splitAgyModelSelection(variantModel).effort ? variantModel : sessionModel)
            : undefined;
        let args: string[];
        try {
            if (!prompt.trim()) throw new Error('Antigravity requires a non-empty prompt');
            args = buildAgyHeadlessArgs({
                model: sessionModel,
                permissionMode: mode.permissionMode,
                mode: mode.executionMode,
                effort: (AGY_EFFORT_LEVELS as readonly unknown[]).includes(sessionEffort)
                    ? sessionEffort as AgyEffortLevel : undefined,
                sandbox: mode.sandbox,
            });
        } catch (error) {
            if (localIds.length > 0) this.session.client.emitMessagesConsumed(localIds);
            this.session.client.sendSessionEvent({ type: 'error', message: error instanceof Error ? error.message : String(error) });
            this.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
            signal.removeEventListener('abort', onAbort);
            return true;
        }

        this.session.onThinkingChange(true);
        this.activeWebPrompt = prompt;
        this.activeLocalIds = localIds;
        this.turnFinalizing = false;
        this.turnCompleted = false;
        const resetTurn = () => {
            this.session.onThinkingChange(false);
            this.activeWebPrompt = null;
            this.activeLocalIds = [];
            this.turnFinalizing = false;
            this.turnCompleted = false;
            signal.removeEventListener('abort', onAbort);
        };
        let stream: AgyStreamProcess;
        try {
            const process = await this.getOrStartProcess(args, signal);
            if (!process) {
                this.snapshotAndRestoreDelivery();
                resetTurn();
                return false;
            }
            stream = process;
        } catch (error) {
            this.session.client.sendSessionEvent({ type: 'error', message: `Failed to start agy: ${error instanceof Error ? error.message : String(error)}` });
            resetTurn();
            return false;
        }

        stream.stderrTail = '';
        const planner = new AgyPlannerAccumulator();
        let deliveryAcked = false;
        let accepted = false;
        let resultFailure: string | null = null;
        let sawResult = false;
        let retryFreshCliConversation = false;
        // Flush every pending planner step (result envelope AND turn close, so
        // prose emitted before a pre-result crash is not lost).
        let lastPlannerContent: string | null = null;
        // Best-effort model resolution for default-model turns: when no explicit
        // --model was selected, the actual generation model is read from agy's
        // conversation DB (mirrors the removed scanner's enrichment).
        const modelByStep = new Map<number, string | null>();
        const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        const resolveModel = async (entry: AgyTranscriptEntry): Promise<string | undefined> => {
            if (turnModel) return turnModel;
            if (entry.step_index !== undefined && entry.step_index >= 0 && this.conversationId) {
                if (!modelByStep.has(entry.step_index)) {
                    // agy's SQLite metadata can settle AFTER the transcript event
                    // (the removed scanner retried 100/200/300 ms for this): retry
                    // before caching a permanent null. Only meaningful for real
                    // brain UUIDs (invalid ids resolve null instantly).
                    let model: string | null = null;
                    const canRetry = CANONICAL_UUID_RE.test(this.conversationId);
                    for (const delayMs of [0, 100, 200, 300]) {
                        if (delayMs && canRetry) {
                            await new Promise((resolve) => setTimeout(resolve, delayMs));
                        }
                        const resolved = await resolveAgyTurnModels(this.conversationId, [entry.step_index]);
                        model = resolved.get(entry.step_index) ?? null;
                        if (model || !canRetry) break;
                    }
                    modelByStep.set(entry.step_index, model);
                }
                return modelByStep.get(entry.step_index) ?? undefined;
            }
            return undefined;
        };
        // Serialize ALL transcript emissions (planner AND tool entries) through one
        // promise chain: model resolution is async, so fire-and-forget would
        // reorder entries (a step with no DB lookup resolves before an earlier one
        // that queries the conversation DB; a tool emit could overtake a pending
        // planner emit from the same stdout chunk). The chain preserves the event
        // order on the wire, and turn finalization awaits it before resolving.
        let sendChain: Promise<void> = Promise.resolve();
        const enqueueTranscript = (send: () => void | Promise<void>): void => {
            sendChain = sendChain.then(send);
        };
        const sendPlanner = (entry: AgyTranscriptEntry, streamOpts?: { localId?: string; replace?: boolean; live?: boolean }) => {
            if (!streamOpts?.live && typeof entry.content === 'string') lastPlannerContent = entry.content;
            enqueueTranscript(async () => {
                // Live streaming frames skip the slow SQLite model lookup so tokens
                // reach SSE within milliseconds; the settled DONE frame resolves and
                // attaches the exact generation model in place.
                const model = streamOpts?.live ? turnModel : await resolveModel(entry);
                const payload = model ? { ...entry, model } : entry;
                if (streamOpts?.localId || streamOpts?.replace || streamOpts?.live) {
                    await this.session.client.sendAgySessionMessage(
                        payload,
                        this.conversationId ?? undefined,
                        undefined,
                        streamOpts,
                    );
                } else {
                    await this.session.client.sendAgySessionMessage(
                        payload,
                        this.conversationId ?? undefined,
                    );
                }
            });
        };
        const sendTool = (entry: AgyTranscriptEntry, toolCall: AgyToolCall, streamOpts?: { localId?: string; replace?: boolean }) => {
            enqueueTranscript(() => {
                if (streamOpts?.localId || streamOpts?.replace) {
                    return this.session.client.sendAgySessionMessage(entry, this.conversationId ?? undefined, toolCall, streamOpts);
                }
                return this.session.client.sendAgySessionMessage(entry, this.conversationId ?? undefined, toolCall);
            });
        };
        const turnStreamKey = randomUUID().slice(0, 8);
        const stepLocalId = (stepIndex: number): string =>
            `agy:${turnStreamKey}:step:${stepIndex}`;
        const toolLocalId = (stepIndex: number): string =>
            `agy:${turnStreamKey}:tool:${stepIndex}`;
        const plannerThrottleTimers = new Map<number, ReturnType<typeof setTimeout>>();
        const plannerLastSentAt = new Map<number, number>();
        const plannerStreamedSteps = new Set<number>();
        const clearPlannerTimer = (stepIndex: number) => {
            const timer = plannerThrottleTimers.get(stepIndex);
            if (timer) {
                clearTimeout(timer);
                plannerThrottleTimers.delete(stepIndex);
            }
        };
        const clearAllPlannerTimers = () => {
            for (const timer of plannerThrottleTimers.values()) clearTimeout(timer);
            plannerThrottleTimers.clear();
        };
        const emitLivePlannerSnapshot = (stepIndex: number) => {
            clearPlannerTimer(stepIndex);
            const snap = planner.snapshot(stepIndex);
            if (!snap) return;
            plannerLastSentAt.set(stepIndex, Date.now());
            plannerStreamedSteps.add(stepIndex);
            sendPlanner(snap, { localId: stepLocalId(stepIndex), replace: true, live: true });
        };
        const scheduleLivePlannerSnapshot = (stepIndex: number) => {
            const now = Date.now();
            const lastSent = plannerLastSentAt.get(stepIndex);
            if (lastSent === undefined || now - lastSent >= AGY_STREAM_THROTTLE_MS) {
                emitLivePlannerSnapshot(stepIndex);
                return;
            }
            if (plannerThrottleTimers.has(stepIndex)) return;
            const remaining = Math.max(10, AGY_STREAM_THROTTLE_MS - (now - lastSent));
            const timer = setTimeout(() => {
                plannerThrottleTimers.delete(stepIndex);
                emitLivePlannerSnapshot(stepIndex);
            }, remaining);
            timer.unref?.();
            plannerThrottleTimers.set(stepIndex, timer);
        };
        const flushPlanner = async () => {
            clearAllPlannerTimers();
            for (const entry of planner.flushAll()) {
                await sendChain;
                const streamed = entry.step_index !== undefined && plannerStreamedSteps.has(entry.step_index);
                sendPlanner(
                    entry,
                    streamed && entry.step_index !== undefined
                        ? { localId: stepLocalId(entry.step_index), replace: true }
                        : undefined,
                );
            }
            await sendChain;
        };
        let softDenyReported = false;
        const reportSoftDeny = () => {
            if (softDenyReported || !/auto-denied|permissions\.allow|allow-rule/i.test(stream.stderrTail)) return;
            const matchedTool = matchAgySoftDenyTool(stream.stderrTail);
            if (!matchedTool && !/permissions\.allow|allow-rule/i.test(stream.stderrTail)) return;
            softDenyReported = true;
            const toolLabel = matchedTool ? `（${matchedTool}）` : '';
            this.session.client.sendSessionEvent({
                type: 'message',
                message: `Antigravity 无头模式自动拒绝了工具调用${toolLabel}。请在配置面板将权限切换为「自动执行（Always Proceed）」后重发。`,
            });
        };
        let finalization: Promise<void> | null = null;
        let resolveTurn!: () => void;
        let rejectTurn!: (error: unknown) => void;
        const completed = new Promise<void>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
        const finalize = (code?: number | null): void => {
            if (finalization) return;
            // Accepted close/result finalization is a barrier: Stop cannot
            // restore it, and neither a later prompt nor API teardown may pass it.
            this.turnFinalizing = accepted;
            finalization = (async () => {
                await flushPlanner();
                if (!deliveryAcked && accepted && localIds.length > 0) {
                    deliveryAcked = true;
                    this.session.client.emitMessagesConsumed(localIds);
                }
                if (signal.aborted) {
                    if (!sawResult) this.session.client.sendSessionEvent({ type: 'message', message: 'Turn aborted' });
                } else if (resultFailure) {
                    this.session.client.sendSessionEvent({ type: 'error', message: resultFailure });
                } else if (!sawResult && stream.failure) {
                    this.session.client.sendSessionEvent({ type: 'error', message: stream.failure });
                } else if (!sawResult && code !== undefined && code !== 0) {
                    this.session.client.sendSessionEvent({ type: 'error', message: this.describeFailure(code, stream.stderrTail) });
                } else if (accepted && !sawResult) {
                    this.session.client.sendSessionEvent({ type: 'error', message: 'agy exited before returning a result' });
                } else reportSoftDeny();
                // Failed results may be followed by the native process exiting.
                // Retire before releasing the turn so the next write cannot race it.
                if (stream.retiring) await stream.retire(true);
            })();
            void finalization.then(resolveTurn, rejectTurn);
        };
        const handleLine = (line: string): void => {
            if (!line.trim() || sawResult || finalization) return;
            const event = parseAgyNdjsonLine(line);
            // Resume can silently fail: agy may create a REPLACEMENT
            // conversation when the seeded --conversation id is stale.
            // The streamed id is authoritative then — adopt it so later
            // turns stop passing the stale value (the old PTY recovery
            // handled this explicitly).
            const adoptStreamConversationId = (id: string): void => {
                if (!id || id === this.conversationId) return;
                this.conversationId = id;
                this.session.onSessionFound(id);
                // emitSessionReady signals transport/session readiness (hub
                // row resolvable); the user-facing 'ready' chat event is
                // sent AFTER the turn completes (see runMainLoop) — sending
                // it here fires while thinking is still active and would
                // never fire on later turns (same conversation id).
                this.session.client.emitSessionReady();
                void this.syncTitleIfKnown();
            };
            switch (event.kind) {
                case 'init': {
                    // The conversation id is known from the very first
                    // envelope — adopt it immediately (and replace a
                    // stale resume seed when agy started fresh).
                    if (event.conversationId) {
                        adoptStreamConversationId(event.conversationId);
                    }
                    break;
                }
                case 'user-input': {
                    // NDJSON's user_input step is the authoritative
                    // delivery confirmation (replaces PTY echo matching).
                    if (event.conversationId) {
                        adoptStreamConversationId(event.conversationId);
                    }
                    accepted = true;
                    if (!deliveryAcked && localIds.length > 0) {
                        deliveryAcked = true;
                        this.session.client.emitMessagesConsumed(localIds);
                    }
                    break;
                }
                case 'planner-delta': {
                    if (event.conversationId) {
                        adoptStreamConversationId(event.conversationId);
                    }
                    // Any emitted prose/tool activity proves the prompt
                    // was accepted and the turn is running — a later
                    // pre-result failure must NOT trigger a retry that
                    // re-executes destructive tool effects.
                    accepted = true;
                    const entry = planner.feedDelta(event.stepIndex, event.delta, event.isDone);
                    if (entry) {
                        clearPlannerTimer(event.stepIndex);
                        const streamed = plannerStreamedSteps.has(event.stepIndex);
                        void sendPlanner(
                            entry,
                            streamed ? { localId: stepLocalId(event.stepIndex), replace: true } : undefined,
                        );
                    } else if (event.delta) {
                        scheduleLivePlannerSnapshot(event.stepIndex);
                    }
                    break;
                }
                case 'tool': {
                    if (event.conversationId) {
                        adoptStreamConversationId(event.conversationId);
                    }
                    accepted = true;
                    const localId = event.entry.step_index !== undefined && event.entry.step_index >= 0
                        ? toolLocalId(event.entry.step_index)
                        : undefined;
                    if (!event.isDone) {
                        // Emit ACTIVE immediately so mobile renders a live "running" tool card.
                        sendTool(event.entry, event.toolCall, localId ? { localId, replace: true } : undefined);
                    } else {
                        // Upsert DONE onto the same localId so the running card transitions cleanly in place.
                        sendTool(event.entry, event.toolCall, localId ? { localId, replace: true } : undefined);
                    }
                    break;
                }
                case 'checkpoint':
                case 'ignored':
                    break;
                case 'result': {
                    sawResult = true;
                    // Fallback conversation-id adoption: if the init
                    // line was absent/malformed, the result envelope is
                    // authoritative — without it the next turn would
                    // start a fresh agy conversation and lose context.
                    // (adoptStreamConversationId also replaces a stale
                    // resume seed here.)
                    if (event.conversationId) {
                        adoptStreamConversationId(event.conversationId);
                    }
                    // Flush any planner text that never reached a DONE
                    // line (stream ended / response truncated). A
                    // SUCCESS result carries the authoritative complete
                    // answer: when unfinished deltas were force-flushed,
                    // the last pending step is replaced by the result
                    // response instead of discarding it or leaving a
                    // partial ("hel" → "hello").
                    clearAllPlannerTimers();
                    const pending = planner.flushAll();
                    if (event.status === 'SUCCESS' && event.response?.trim() && pending.length > 0) {
                        for (const entry of pending.slice(0, -1)) {
                            const streamed = entry.step_index !== undefined && plannerStreamedSteps.has(entry.step_index);
                            void sendPlanner(entry, streamed && entry.step_index !== undefined ? { localId: stepLocalId(entry.step_index), replace: true } : undefined);
                        }
                        const last = pending[pending.length - 1]!;
                        const lastStreamed = last.step_index !== undefined && plannerStreamedSteps.has(last.step_index);
                        void sendPlanner(
                            { ...last, content: event.response },
                            lastStreamed && last.step_index !== undefined ? { localId: stepLocalId(last.step_index), replace: true } : undefined,
                        );
                    } else {
                        for (const entry of pending) {
                            const streamed = entry.step_index !== undefined && plannerStreamedSteps.has(entry.step_index);
                            void sendPlanner(entry, streamed && entry.step_index !== undefined ? { localId: stepLocalId(entry.step_index), replace: true } : undefined);
                        }
                    }
                    if (event.status !== 'SUCCESS') {
                        const rawError = event.error?.trim()
                            || `agy turn failed: ${event.status}`;
                        if (allowFreshCliFallback && this.conversationId && !this.isPinnedDesktopConversation() && isTrajectoryNotFoundError(rawError)) {
                            // Antigravity Desktop (~/.gemini/antigravity) and agy CLI (~/.gemini/antigravity-cli)
                            // keep isolated trajectory stores. When a Desktop conversation is opened in CLI fallback
                            // mode, clear the unreachable Desktop UUID and seamlessly continue in a new CLI thread.
                            logger.warn(`[agy-headless] conversation ${this.conversationId} not found in agy CLI store; retrying as fresh CLI continuation`);
                            this.conversationId = null;
                            retryFreshCliConversation = true;
                            stream.retiring = true;
                            finalize();
                            break;
                        }
                        accepted = true;
                        this.turnCompleted = true;
                        // The reason lives in `error`; `response` is the
                        // answer field and stays filled on a failed turn,
                        // so reading it here repeated the whole answer in
                        // the chat as if it were the failure text.
                        resultFailure = rawError;
                    } else {
                        accepted = true;
                        // The authoritative result arrived: seal the turn so
                        // a Stop/kill during finalization cannot restore it.
                        this.turnCompleted = true;
                        if (event.response?.trim()) {
                            const response = event.response.trim();
                            // Deliver the authoritative final answer unless
                            // it was already emitted verbatim (trimmed — the
                            // envelope often carries a trailing newline the
                            // delta stream does not): a tool turn with
                            // completed pre-tool narration but no final
                            // agent_response would otherwise lose it.
                            if (lastPlannerContent?.trim() !== response) {
                                void sendPlanner({
                                    step_index: -1,
                                    source: 'MODEL',
                                    type: 'PLANNER_RESPONSE',
                                    status: 'DONE',
                                    created_at: '',
                                    content: response,
                                });
                            }
                        }
                    }
                    void this.syncTitleIfKnown();
                    if (event.status !== 'SUCCESS') stream.retiring = true;
                    finalize();
                    break;
                }
            }
        };

        stream.onLine = handleLine;
        // stdout/stderr are independent pipes. A warning can arrive just after
        // result; keep this reporter while idle, replacing it on the next turn.
        stream.onStderr = reportSoftDeny;
        const handleClose = (code: number | null) => finalize(code);
        stream.onClose = handleClose;
        try {
            if (stream.closed) finalize(stream.closeCode);
            else if (signal.aborted || stream.retiring) await stream.retire();
            else stream.writePrompt(prompt);
            await completed;
        } finally {
            clearAllPlannerTimers();
            if (stream.onLine === handleLine) stream.onLine = null;
            if (stream.onClose === handleClose) stream.onClose = null;
            resetTurn();
        }
        if (retryFreshCliConversation && !signal.aborted && !this.loopAbortController.signal.aborted) {
            await this.terminateChild(true);
            this.session.client.sendSessionEvent({
                type: 'message',
                message: '该会话创建于 Antigravity 桌面端，后台 agy CLI 无法直接读取桌面端隔离会话库；已自动在后台 CLI 新建续聊会话（如需与原桌面会话实时同步，请在电脑端以直连模式启动 Antigravity）。',
            });
            return await this.runCliTurn(prompt, localIds, mode, signal, false);
        }
        return accepted;
    }

    protected async runMainLoop(): Promise<void> {
        logger.debug('[agy-headless] Starting headless driver');

        const session = this.session;
        const messageBuffer = this.messageBuffer;

        this.setupAbortHandlers(session.client.rpcHandlerManager, {
            onAbort: () => this.handleAbortRequest(),
            // AGY is remote-only: a web-initiated switch to local has no target
            // mode; ignore it instead of aborting the session.
            onSwitch: () => {},
        });

        if (this.conversationId) {
            messageBuffer.addMessage('Resuming agy session...', 'status');
        } else {
            messageBuffer.addMessage('Starting agy session...', 'status');
        }

        if (this.shouldPreferDesktopBridge()) {
            await this.tryConnectDesktopBridge();
        }

        if (this.session.startedBy === 'runner') {
            this.idleSleepMonitor = startIdleSleepMonitor({
                logTag: 'agy-headless',
                isBusy: () => Boolean(
                    this.activeTurn ||
                    this.desktopTurnState ||
                    this.activeDesktopPreviewLocalId ||
                    this.session.thinking ||
                    session.queue.size() > 0 ||
                    this.retryDelivery
                ),
                onIdleSleep: () => {
                    this.loopAbortController.abort();
                },
            });
        }

        try {
            let consecutiveUnaccepted = 0;
            while (!this.exitReason && !this.loopAbortController.signal.aborted) {
                const msg = await session.queue.waitForMessagesAndGetAsString(this.loopAbortController.signal);
                if (!msg) break;
                this.idleSleepMonitor?.touch();
                const localIds = (msg.items ?? [])
                    .map((item) => item.localId)
                    .filter((localId): localId is string => Boolean(localId));
                // Each turn gets its own controller: an RPC abort interrupts the
                // in-flight turn only and the loop keeps serving later messages.
                const turnController = new AbortController();
                this.turnAbortController = turnController;
                const onLoopAbort = () => turnController.abort();
                this.loopAbortController.signal.addEventListener('abort', onLoopAbort, { once: true });
                if (this.loopAbortController.signal.aborted) turnController.abort();
                try {
                    const turn = this.runTurn(msg.message, localIds, msg.mode, turnController.signal);
                    this.activeTurn = turn;
                    let accepted: boolean;
                    try {
                        accepted = await turn;
                    } finally {
                        if (this.activeTurn === turn) this.activeTurn = null;
                    }
                    // agy never accepted the prompt (spawn error, crash, or exit
                    // before the user_input step/result envelope): collectBatch
                    // already removed it from the queue and the hub delivery stays
                    // unacked — requeue it so the user's message is retried, not
                    // silently stuck until session end. Bound the retries so a
                    // persistently broken spawn (ENOENT, auth loop) cannot spin
                    // forever; the message stays queued for the next session.
                    if (!accepted && !turnController.signal.aborted) {
                        consecutiveUnaccepted += 1;
                        if (consecutiveUnaccepted >= MAX_UNACCEPTED_RETRIES) {
                            // Give up on this prompt: ack it (so the hub's
                            // session-end sweep does not force-invoke an
                            // uninvoked row) and restore it to the composer so
                            // the user can resend. Ending the session with the
                            // batch requeued would lose it: runAgy's normal
                            // session-end force-invokes every immediate queued
                            // row, and the in-memory queue dies with the process.
                            logger.warn(`[agy-headless] agy did not accept ${MAX_UNACCEPTED_RETRIES} consecutive prompts; restoring prompt to the composer`);
                            if (localIds.length > 0) {
                                this.session.client.emitMessagesConsumed(localIds);
                            }
                            this.session.client.sendSessionEvent({ type: 'abort-restore', text: msg.message });
                            consecutiveUnaccepted = 0;
                            continue;
                        }
                        // Hold the failed batch OUTSIDE the queue during the retry
                        // backoff: Stop cancellation must not depend on localId
                        // (SendMessageRequestSchema permits id-less deliveries, and
                        // cancelByLocalId removes nothing for them). Requeue only
                        // after the delay wins.
                        this.retryDelivery = {
                            text: msg.message,
                            localIds,
                            items: msg.items ?? [],
                            mode: msg.mode,
                            isolate: msg.isolate,
                        };
                        this.retryFullyCancelled = false;
                        // Give the user a moment to read the failure event before
                        // the retry spawns (avoids a tight crash-retry loop). An
                        // interrupt (Stop) during the wait cancels the retry: the
                        // prompt is consumed + restored and never respawned.
                        const retry = await this.waitForRetryBackoff(turnController.signal);
                        if (!retry) {
                            // Interrupted during the backoff: consume + restore the
                            // delivery and do NOT requeue/respawn (id-less batches
                            // included — nothing was put back on the queue yet).
                            this.restoreRetryDelivery();
                            continue;
                        }
                        // Requeue the batch for the retry, unless the session is
                        // already shutting down or the queue is closed.
                        let requeued = false;
                        if (!this.retryFullyCancelled && !this.loopAbortController.signal.aborted && !this.exitReason) {
                            try {
                                const restore = msg.isolate
                                    ? session.queue.unshiftIsolated.bind(session.queue)
                                    : session.queue.unshift.bind(session.queue);
                                // Requeue from the (possibly partially canceled)
                                // retry state, preserving each item's localId.
                                const remaining = this.retryDelivery
                                    ? this.retryDelivery.items
                                    : (msg.items ?? []);
                                for (const item of [...remaining].reverse()) {
                                    restore(item.message, msg.mode, item.localId);
                                }
                                requeued = true;
                            } catch {
                                // Queue already closed — the delivery stays with the hub.
                            }
                        }
                        if (this.retryFullyCancelled) {
                            // A user canceled every retry item: treat the batch as
                            // a completed queue item — stay alive for newer
                            // messages instead of breaking the whole session.
                            this.retryFullyCancelled = false;
                            consecutiveUnaccepted = 0;
                            continue;
                        }
                        if (!requeued) {
                            break;
                        }
                        this.retryDelivery = null;
                        this.retryFullyCancelled = false;
                    } else {
                        consecutiveUnaccepted = 0;
                        // Turn completed: the user-facing ready signal (waiting
                        // for input) fires once thinking has stopped and the queue
                        // is empty — NOT at conversation-id discovery.
                        if (accepted && session.queue.size() === 0 && !turnController.signal.aborted) {
                            session.client.sendSessionEvent({ type: 'ready' });
                        }
                    }
                } finally {
                    this.loopAbortController.signal.removeEventListener('abort', onLoopAbort);
                    if (this.turnAbortController === turnController) {
                        this.turnAbortController = null;
                    }
                }
            }
        } finally {
            this.idleSleepMonitor?.stop();
            this.idleSleepMonitor = null;
            this.clearAbortHandlers(session.client.rpcHandlerManager);
            this.restoreRetryDelivery();
            await this.terminateChild(true);
            await this.disconnectDesktopBridge();
        }
        logger.debug('[agy-headless]: main loop ended');
    }

    protected async cleanup(): Promise<void> {
        this.clearAbortHandlers(this.session.client.rpcHandlerManager);
        await this.terminateChild(true);
        await this.disconnectDesktopBridge();
        logger.debug('[agy-headless]: cleanup done');
    }
}

export async function agyHeadlessDriver(session: AgySession): Promise<'switch' | 'exit'> {
    const driver = new AgyHeadlessDriver({ session });
    return driver.launch();
}

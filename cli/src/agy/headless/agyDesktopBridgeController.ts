import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { APP_ERROR_CODES, normalizeAgyModelId } from '@hapi/protocol';
import { AGY_CDP_BRIDGE_TARGET, type AgyCdpBridge } from '@/connectors/agy/agyCdpBridge';
import { AgyTranscriptWatcher, type AgyTranscriptWatchEvent } from '@/connectors/agy/agyTranscriptWatcher';
import type { ConnectorRealtimeEvent } from '@/connectors/types';
import { logger } from '@/ui/logger';
import type { AgySession } from '../session';
import type { AgyMode, PermissionMode } from '../types';
import { readAgyConversationTitle } from '../utils/agySessionTitle';

const DESKTOP_TURN_IDLE_SETTLE_MS = 1_500;
const DESKTOP_TURN_POST_THINKING_SETTLE_MS = 1_200;
const DESKTOP_TURN_MAX_WAIT_MS = 30 * 60 * 1000;

export const AGY_DESKTOP_BRIDGE_OFFLINE_CODE = 'AGY_DESKTOP_BRIDGE_OFFLINE' as const;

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

export interface AgyDesktopBridgeHost {
    readonly session: Pick<AgySession,
        'client' | 'getPermissionMode' | 'setPermissionMode' | 'pushKeepAlive' | 'onThinkingChange' | 'sendUserMessage'>;
    getConversationId(): string | null;
    adoptConversation(conversationId: string): void;
    beginDelivery(prompt: string, localIds: string[]): void;
    markDeliveryCompleted(): void;
    clearDelivery(): void;
    touchIdleMonitor(): void;
    syncTitleIfKnown(): Promise<void>;
}

type AgyDesktopBridgeOptions = {
    bridge: AgyCdpBridge | null;
    bridgeExplicit: boolean;
    desktopTurnSettleMs?: number;
    checkDesktopProcessRunning?: () => Promise<boolean>;
    homeDir?: string;
};

type AgyDesktopTurn = {
    turnKey: string;
    liveTextByStreamId: Map<string, string>;
    sawThinking: boolean;
    settleTimer: ReturnType<typeof setTimeout> | null;
    maxTimer: ReturnType<typeof setTimeout> | null;
    resolve: () => void;
    settled: boolean;
};

export class AgyDesktopBridgeController {
    private readonly cdpBridge: AgyCdpBridge | null;
    private readonly cdpBridgeExplicit: boolean;
    private readonly desktopTurnSettleMs: number;
    private readonly checkDesktopProcessRunning: () => Promise<boolean>;
    private readonly homeDir: string;
    private lastBridgeFailureReason: string | null = null;
    private desktopBridgeActive = false;
    private transcriptWatcher: AgyTranscriptWatcher | null = null;
    private activeDesktopPreviewLocalId: string | null = null;
    private unsubscribeDesktopBridge: (() => void) | null = null;
    private desktopTurnState: AgyDesktopTurn | null = null;

    constructor(
        private readonly host: AgyDesktopBridgeHost,
        options: AgyDesktopBridgeOptions,
    ) {
        this.cdpBridge = options.bridge;
        this.cdpBridgeExplicit = options.bridgeExplicit;
        this.desktopTurnSettleMs = options.desktopTurnSettleMs ?? DESKTOP_TURN_IDLE_SETTLE_MS;
        this.checkDesktopProcessRunning = options.checkDesktopProcessRunning ?? defaultCheckAntigravityProcessRunning;
        this.homeDir = options.homeDir ?? homedir();
    }

    private get conversationId(): string | null {
        return this.host.getConversationId();
    }

    get busy(): boolean {
        return this.desktopTurnState !== null || this.activeDesktopPreviewLocalId !== null;
    }

    interruptTurn(abortDelivery: () => void): Promise<void> | null {
        if (!this.desktopBridgeActive || !this.cdpBridge || !this.desktopTurnState) return null;
        return this.abortBridgeTurn(this.cdpBridge, abortDelivery);
    }

    private async abortBridgeTurn(bridge: AgyCdpBridge, abortDelivery: () => void): Promise<void> {
        try {
            await bridge.abortTurnFromMobile({
                sessionId: this.host.session.client.sessionId ?? this.conversationId ?? 'agy',
                expectedConversation: this.conversationId ? { conversationId: this.conversationId } : undefined,
            });
        } catch (error) {
            logger.debug('[agy-cdp] abortTurnFromMobile failed:', error);
        }
        abortDelivery();
        this.finishTurn();
    }

    isPinnedDesktopConversation(): boolean {
        const meta = typeof this.host.session.client.getMetadata === 'function'
            ? this.host.session.client.getMetadata()
            : null;
        return isDesktopPinnedSession(meta, this.conversationId, this.homeDir);
    }

    shouldPreferDesktopBridge(): boolean {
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
        this.host.session.client.updateMetadata((metadata) => ({
            ...metadata,
            bridgeChannel: channel,
            bridgeTarget: channel === 'desktop-bridge' ? (target ?? AGY_CDP_BRIDGE_TARGET) : undefined,
        }));
    }

    async connect(): Promise<boolean> {
        if (!this.shouldPreferDesktopBridge() || !this.cdpBridge) {
            return false;
        }
        if (this.desktopBridgeActive && this.cdpBridge.transport.isConnected) {
            return true;
        }
        try {
            const sessionKey = this.host.session.client.sessionId ?? this.conversationId ?? 'agy';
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
                this.host.session.client.updateMetadata((metadata) => ({
                    ...metadata,
                    ...(normalizedModel ? { agySelectedModel: normalizedModel } : {}),
                    ...(perm.label ? { agyDesktopPermissionLabel: perm.label } : {}),
                }));
            }
            if (perm.mode && perm.mode !== this.host.session.getPermissionMode()) {
                this.host.session.setPermissionMode(perm.mode);
                this.host.session.pushKeepAlive();
            }
        } catch { /* best-effort UI state sync */ }
    }

    async applyMobileConfig(change: {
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
                this.host.session.client.updateMetadata((metadata) => ({
                    ...metadata,
                    agyDesktopPermissionLabel: res.label ?? undefined,
                }));
            }
            if (!res.ok) {
                if (res.mode && res.mode !== this.host.session.getPermissionMode()) {
                    this.host.session.setPermissionMode(res.mode);
                    this.host.session.pushKeepAlive();
                }
                if (res.reason) {
                    this.host.session.client.sendSessionEvent({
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
                this.host.session.client.updateMetadata((metadata) => ({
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
            void this.host.session.client.sendAgySessionMessage(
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
            void this.host.session.client.sendAgySessionMessage(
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

    async disconnect(): Promise<void> {
        this.stopDesktopTranscriptWatcher();
        this.finishTurn();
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

    private async verifyAndFinishDesktopTurn(turn: AgyDesktopTurn): Promise<void> {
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
        this.finishTurn();
    }

    finishTurn(): void {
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
                this.host.session.sendUserMessage(event.text);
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
                const localId = `agy-cdp:${turn.turnKey}:${streamId}`;
                this.activeDesktopPreviewLocalId = localId;
                void this.host.session.client.sendAgySessionMessage(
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
                this.host.touchIdleMonitor();
                const localId = `agy-cdp:desktop:${streamId}`;
                this.activeDesktopPreviewLocalId = localId;
                void this.host.session.client.sendAgySessionMessage(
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
            this.host.touchIdleMonitor();
            const turn = this.desktopTurnState;
            if (event.state === 'started') {
                this.host.session.onThinkingChange(true);
                if (turn) {
                    turn.sawThinking = true;
                    if (turn.settleTimer) {
                        clearTimeout(turn.settleTimer);
                        turn.settleTimer = null;
                    }
                }
            } else if (event.state === 'completed' || event.state === 'aborted') {
                this.host.session.onThinkingChange(false);
                if (turn) {
                    this.scheduleDesktopTurnSettle(Math.min(DESKTOP_TURN_POST_THINKING_SETTLE_MS, this.desktopTurnSettleMs));
                } else {
                    this.host.session.client.sendSessionEvent({ type: 'ready' });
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
            this.host.session.client.sendSessionEvent({
                type: 'message',
                message: 'Antigravity 桌面端正在等待工具审批，请在桌面端确认或取消。',
            });
        }
    }

    async runTurn(
        prompt: string,
        localIds: string[],
        mode: AgyMode,
        signal: AbortSignal,
    ): Promise<'handled' | 'fallback_cli'> {
        if (!this.cdpBridge) {
            if (this.isPinnedDesktopConversation()) {
                const offlineErr = await this.buildDesktopBridgeOfflineError('桌面直连桥接未初始化');
                if (localIds.length > 0) this.host.session.client.emitMessagesConsumed(localIds);
                this.host.session.client.sendSessionEvent({ type: 'error', message: offlineErr.message });
                this.host.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                return 'handled';
            }
            return 'fallback_cli';
        }
        const connected = await this.connect();
        if (!connected) {
            if (this.isPinnedDesktopConversation()) {
                // RL-2: NEVER fall back to agy.exe or overwrite agySessionId for desktop-pinned sessions.
                const offlineErr = await this.buildDesktopBridgeOfflineError(this.lastBridgeFailureReason);
                if (localIds.length > 0) this.host.session.client.emitMessagesConsumed(localIds);
                this.host.session.client.sendSessionEvent({ type: 'error', message: offlineErr.message });
                this.host.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                return 'handled';
            }
            return 'fallback_cli';
        }

        this.host.session.onThinkingChange(true);
        this.host.beginDelivery(prompt, localIds);

        let expectedTitle: string | null = null;
        if (this.conversationId) {
            try {
                expectedTitle = await readAgyConversationTitle(this.conversationId);
            } catch { /* best-effort title lookup */ }
        }

        let resolveTurn!: () => void;
        const turnDone = new Promise<void>((resolve) => { resolveTurn = resolve; });
        const turnKey = randomUUID().slice(0, 8);
        const turnState: AgyDesktopTurn = {
            turnKey,
            liveTextByStreamId: new Map<string, string>(),
            sawThinking: false,
            settleTimer: null,
            maxTimer: null,
            resolve: resolveTurn,
            settled: false,
        };
        this.desktopTurnState = turnState;

        const onAbort = () => {
            void this.cdpBridge?.abortTurnFromMobile({
                sessionId: this.host.session.client.sessionId ?? this.conversationId ?? 'agy',
                expectedConversation: this.conversationId ? { conversationId: this.conversationId } : undefined,
            });
            this.finishTurn();
        };
        signal.addEventListener('abort', onAbort, { once: true });

        const filePaths = (mode.attachments ?? [])
            .map((item) => item.path)
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
        try {
            let sendResult: Awaited<ReturnType<AgyCdpBridge['sendPromptFromMobile']>>;
            if (!this.conversationId) {
                const created = await this.cdpBridge.createConversationFromMobile({
                    sessionId: this.host.session.client.sessionId ?? 'agy',
                    prompt,
                    filePaths,
                    localId: localIds[0],
                    submitMode: 'button',
                });
                if (created.ok && created.conversationId) {
                    this.host.adoptConversation(created.conversationId);
                    this.updateBridgeMetadata('desktop-bridge', AGY_CDP_BRIDGE_TARGET);
                    this.host.session.client.emitSessionReady();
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
                    sessionId: this.host.session.client.sessionId ?? this.conversationId ?? 'agy',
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
                this.finishTurn();
                if (sendResult.errorCode === 'CDP_DISCONNECTED') {
                    await this.disconnect();
                    if (this.isPinnedDesktopConversation()) {
                        // RL-2: keep desktop agySessionId pinned, surface AGY_DESKTOP_BRIDGE_OFFLINE and restore draft.
                        const offlineErr = await this.buildDesktopBridgeOfflineError(sendResult.message);
                        if (localIds.length > 0) {
                            this.host.session.client.emitMessagesConsumed(localIds);
                        }
                        this.host.session.client.sendSessionEvent({ type: 'error', message: offlineErr.message });
                        this.host.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                        return 'handled';
                    }
                    this.updateBridgeMetadata('cli-headless');
                    return 'fallback_cli';
                }
                if (localIds.length > 0) {
                    this.host.session.client.emitMessagesConsumed(localIds);
                }
                this.host.session.client.sendSessionEvent({
                    type: 'error',
                    message: sendResult.message || `${APP_ERROR_CODES.BRIDGE_UI_MISMATCH}: 目标对话与 Antigravity 桌面端当前窗口不匹配，已阻止发送。`,
                });
                this.host.session.client.sendSessionEvent({ type: 'abort-restore', text: prompt });
                return 'handled';
            }

            if (localIds.length > 0) {
                this.host.session.client.emitMessagesConsumed(localIds);
            }
            this.host.markDeliveryCompleted();

            // Bound waiting time so a quiet desktop turn can never hang indefinitely.
            turnState.maxTimer = setTimeout(() => {
                this.finishTurn();
            }, DESKTOP_TURN_MAX_WAIT_MS);
            turnState.maxTimer.unref?.();

            // Only schedule grace settle if thinking wasn't already confirmed; verifyAndFinishDesktopTurn
            // will re-check readTurnBusyState() before settling.
            if (!turnState.sawThinking) {
                this.scheduleDesktopTurnSettle(Math.max(this.desktopTurnSettleMs * 3, 4_500));
            }

            await turnDone;
            void this.host.syncTitleIfKnown();
            void this.syncDesktopUiState();
            return 'handled';
        } finally {
            signal.removeEventListener('abort', onAbort);
            this.finishTurn();
            this.host.session.onThinkingChange(false);
            this.host.clearDelivery();
        }
    }
}

import { CodexRoundDuration } from '../utils/roundDuration';
import { createHash } from 'node:crypto';
import type { ApiSessionClient } from '@/api/apiSession';
import { normalizeSessionDisplayTitle } from '@/agent/sessionDisplayRename';
import { registerGeneratedImageFromPath } from '@/modules/common/generatedImages';
import { AppServerEventConverter } from '../utils/appServerEventConverter';
import { record, string } from './gateway';
import { codexPlanProposalId } from './plan';
import { CodexCompactionSummaryLookup } from '../utils/codexCompactionSummary';
import { asyncQuestionReplies, asyncQuestionsForItem } from './asyncQuestions';

export function inputText(input: unknown): string {
    if (!Array.isArray(input)) return '';
    return input.map(part => {
        const value = record(part);
        return string(value.text) ?? (value.type === 'mention' ? `@"${value.path}"` : value.type === 'skill' ? `$${value.name}`
            : value.type === 'localImage' ? `[Image: ${value.path}]` : value.type === 'image' ? '[Image]' : '');
    }).filter(Boolean).join('\n');
}

function requestedTitle(item: Record<string, unknown>): string | undefined {
    if (item.type !== 'mcpToolCall' || item.server !== 'hapi' || item.tool !== 'change_title') return;
    return normalizeSessionDisplayTitle(string(record(item.arguments).title)) ?? undefined;
}

function successfulTitle(item: Record<string, unknown>, pending?: string): string | undefined {
    if (item.type !== 'mcpToolCall' || (item.status !== undefined && item.status !== 'completed')
        || item.error != null || item.result == null) return;
    const result = record(item.result);
    if ('Err' in result || result.isError === true || record(result.Ok).isError === true) return;
    return requestedTitle(item) ?? pending;
}

function metadataHasDisplayTitle(metadata: { name?: string; summary?: { text: string } } | null | undefined): boolean {
    return Boolean(metadata?.name?.trim() || metadata?.summary?.text?.trim());
}

function taskFailureMessage(info: unknown): string {
    // Some V2 transport errors are externally tagged enums. Their payload and
    // the free-form provider message must never become assistant text.
    const fields = Object.keys(record(info));
    const kind = typeof info === 'string' ? info : fields.length === 1 ? fields[0] : null;
    switch (kind) {
        case 'unauthorized': return '身份验证失败，请在电脑上重新登录。';
        case 'usageLimitExceeded': return '使用额度已用尽，请检查额度或稍后再试。';
        case 'contextWindowExceeded': return '上下文已满，请压缩对话或开启新窗口。';
        case 'responseStreamDisconnected':
        case 'responseStreamConnectionFailed':
        case 'httpConnectionFailed': return '网络连接中断，请检查网络后重试。';
        case 'serverOverloaded':
        case 'internalServerError': return '服务暂时不可用，请稍后再试。';
        case 'cyberPolicy':
        case 'cyber_policy':
        case 'CyberPolicy': return '请求受服务策略限制，请调整内容后重试。';
        default: return '操作未能完成，请在电脑上检查会话状态。';
    }
}

/** Canonical V2 stream only. Stable message IDs also deduplicate snapshot replay at the hub. */
const CODEX_STREAM_THROTTLE_MS = 100;
const MAX_SPAWN_REQUESTS = 64;
type SpawnSettings = { model?: string; reasoning_effort?: string };
type AgentRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'canceled' | 'notFound';

function isSpawnIdentity(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 256 && Boolean(value.trim());
}

function isSpawnLabel(value: string | undefined, limit: number): boolean {
    return !!value && value.length <= limit && /^[\p{L}\p{N}._:/+-]+$/u.test(value);
}

function collaborationStatus(value: unknown): AgentRunStatus | undefined {
    if (typeof value !== 'string' || value.length > 32) return undefined;
    switch (value.trim().toLowerCase()) {
        case 'pending':
        case 'pendinginit':
        case 'pending_init': return 'pending';
        case 'running': return 'running';
        case 'completed':
        case 'complete':
        case 'done': return 'completed';
        case 'failed':
        case 'errored':
        case 'error': return 'failed';
        case 'canceled':
        case 'cancelled':
        case 'interrupted':
        case 'shutdown': return 'canceled';
        case 'notfound':
        case 'not_found': return 'notFound';
        default: return undefined;
    }
}

export class SharedCodexProjection {
    private converter = new AppServerEventConverter();
    private readonly roundDuration = new CodexRoundDuration();
    private readonly emitted = new Set<string>();
    private readonly streamedKeys = new Set<string>();
    private readonly streamLastSentAt = new Map<string, number>();
    private readonly streamTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly turns = new Map<string, string>();
    private readonly turnModels = new Map<string, string>();
    private readonly spawnRequests = new Map<string, SpawnSettings>();
    private spawnSessionId?: string;
    // Unlike transcript emission, title side effects survive reset/replay.
    private readonly pendingTitles = new Map<string, string>();
    private readonly completedTitles = new Set<string>();
    private titleRevision = 0;
    private readonly compactionSummaries: CodexCompactionSummaryLookup;
    private summaryThread: unknown;
    constructor(private readonly session: ApiSessionClient, readonly threadId: string,
        private readonly committed: (id: string) => Promise<void>, private readonly parentThreadId?: string,
        private readonly readSummaryThread?: () => Promise<unknown>,
        private readonly observeItem?: (threadId: string, item: unknown) => void) {
        this.compactionSummaries = new CodexCompactionSummaryLookup(threadId);
        if (!parentThreadId) for (const [id, turn] of Object.entries(session.getMetadata()?.conversationHistoryTurns ?? {})) this.turns.set(id, turn);
    }

    turnFor(id: string): string | undefined { return this.turns.get(id); }
    reset(): void {
        this.clearStreamTimers();
        this.converter = new AppServerEventConverter();
        this.emitted.clear();
        this.streamedKeys.clear();
        this.streamLastSentAt.clear();
    }
    private clearStreamTimer(key: string): void {
        const timer = this.streamTimers.get(key);
        if (timer) {
            clearTimeout(timer);
            this.streamTimers.delete(key);
        }
    }
    private clearStreamTimers(): void {
        for (const timer of this.streamTimers.values()) clearTimeout(timer);
        this.streamTimers.clear();
    }
    private emitMessage(body: Record<string, unknown>, key: string, replace = false): void {
        const id = `codex:${this.threadId}:${key}`;
        const payload = this.parentThreadId && !String(body.type).startsWith('agent-run-') ? {
            type: 'agent-run-trace', agentId: this.threadId, cardId: `codex-agent:${this.threadId}`, message: { ...body, id }, id,
            scope: { role: 'child', threadId: this.threadId, parentThreadId: this.parentThreadId }, scope_role: 'child'
        } : { ...body, id };
        if (replace) {
            this.session.sendAgentMessage(payload, id, { replace: true });
        } else {
            this.session.sendAgentMessage(payload, id);
        }
    }
    private send(body: Record<string, unknown>, key: string): void {
        this.clearStreamTimer(key);
        if (this.emitted.has(key)) return;
        this.emitted.add(key);
        const wasStreamed = this.streamedKeys.delete(key);
        this.streamLastSentAt.delete(key);
        this.emitMessage(body, key, wasStreamed);
    }
    private sendUpsert(body: Record<string, unknown>, key: string): void {
        this.clearStreamTimer(key);
        this.emitMessage(body, key, true);
    }
    private scheduleStreamSnapshot(body: Record<string, unknown>, key: string): void {
        if (this.emitted.has(key)) return;
        const now = Date.now();
        const lastSent = this.streamLastSentAt.get(key);
        if (lastSent === undefined || now - lastSent >= CODEX_STREAM_THROTTLE_MS) {
            this.clearStreamTimer(key);
            this.streamLastSentAt.set(key, now);
            this.streamedKeys.add(key);
            this.emitMessage({ ...body, live: true }, key, true);
            return;
        }
        this.clearStreamTimer(key);
        const remaining = Math.max(10, CODEX_STREAM_THROTTLE_MS - (now - lastSent));
        const timer = setTimeout(() => {
            this.streamTimers.delete(key);
            if (this.emitted.has(key)) return;
            this.streamLastSentAt.set(key, Date.now());
            this.streamedKeys.add(key);
            this.emitMessage({ ...body, live: true }, key, true);
        }, remaining);
        timer.unref?.();
        this.streamTimers.set(key, timer);
    }

    private applyDisplayRename(title: string, revision: number): void {
        this.session.updateMetadata(metadata => {
            if (revision !== this.titleRevision || metadata.titleLocked) return metadata;
            const normalized = normalizeSessionDisplayTitle(title);
            if (!normalized || metadata.name?.trim() === normalized) return metadata;
            return { ...metadata, name: normalized };
        });
    }

    async notification(method: string, params: unknown, modelAtReceipt?: string, receivedAt = Date.now()): Promise<void> {
        const p = record(params);
        const item = record(p.item);
        if (!this.parentThreadId && p.threadId === this.threadId && string(item.id)) {
            const key = `${string(p.turnId) ?? 'thread'}:${item.id}`;
            if (!this.completedTitles.has(key)) {
                const title = requestedTitle(item);
                if (method === 'item/started' && title) this.pendingTitles.set(key, title);
                if (method === 'item/completed') {
                    const completedTitle = successfulTitle(item, this.pendingTitles.get(key));
                    this.pendingTitles.delete(key);
                    if (completedTitle) {
                        this.completedTitles.add(key);
                        const revision = ++this.titleRevision;
                        this.applyDisplayRename(completedTitle, revision);
                    }
                }
            }
        }
        await this.project(method, params, modelAtReceipt);
        if (p.threadId === this.threadId && !this.parentThreadId) {
            const turn = record(p.turn);
            const turnId = string(turn.id);
            if (method === 'turn/started') this.roundDuration.start(turnId, receivedAt);
            if (method === 'turn/completed') {
                const duration = this.roundDuration.finish(turnId, receivedAt, turn.status === 'completed');
                if (duration) this.send(duration, `duration:${turnId}`);
            }
        }
    }

    // A replayed native item can omit its original request. Retain only the two
    // explicit display fields for the lifetime of this thread's projection.
    private spawnInput(input: unknown, item: Record<string, unknown>, threadId: unknown, turnId: string | undefined,
        callId: string, replay: boolean): unknown {
        const sessionId = isSpawnIdentity(this.session.sessionId) ? this.session.sessionId : undefined;
        if (sessionId !== this.spawnSessionId) {
            this.spawnRequests.clear();
            this.spawnSessionId = sessionId;
        }
        if (!sessionId || threadId !== this.threadId || !isSpawnIdentity(threadId) || !isSpawnIdentity(turnId)
            || !isSpawnIdentity(callId) || item.id !== callId) return input;

        const key = JSON.stringify([turnId, callId]);
        const fields = record(input);
        const model = string(fields.model);
        const effort = string(fields.reasoning_effort);
        const previous = this.spawnRequests.get(key);
        if (item.reasoningEffort === null || item.reasoning_effort === null
            || ('model' in item && !isSpawnLabel(model, 160))
            || (('reasoningEffort' in item || 'reasoning_effort' in item) && !isSpawnLabel(effort, 32))
            || (model && previous?.model && model !== previous.model)
            || (effort && previous?.reasoning_effort && effort !== previous.reasoning_effort)) {
            this.spawnRequests.delete(key);
            return input;
        }
        if (replay) return previous ? { ...previous, ...fields } : input;
        if (!previous && (model || effort)) {
            if (this.spawnRequests.size >= MAX_SPAWN_REQUESTS) this.spawnRequests.delete(this.spawnRequests.keys().next().value!);
            this.spawnRequests.set(key, { ...(model ? { model } : {}), ...(effort ? { reasoning_effort: effort } : {}) });
        }
        return input;
    }

    private async project(method: string, params: unknown, modelAtReceipt?: string, fromHistory?: { threadId?: string }): Promise<void> {
        if (method.startsWith('codex/event/')) return;
        const p = record(params);
        const item = record(p.item);
        const turnId = string(p.turnId) ?? string(record(p.turn).id);
        const send = (body: Record<string, unknown>, key: string) => this.send({
            ...body, ...(turnId ? { turn_id: turnId } : {})
        }, key);
        const asyncQuestions = asyncQuestionsForItem(this.threadId, item);
        if (asyncQuestions.length) {
            if (method === 'item/completed') {
                for (const question of asyncQuestions) {
                    send({ type: 'tool-call', name: 'request_user_input', callId: question.id, input: question.input }, question.id);
                }
                this.observeItem?.(this.threadId, item);
            }
            return;
        }
        if (method === 'item/completed') this.observeItem?.(this.threadId, item);
        // Settings may already describe the next turn by the time queued
        // notifications are projected. Never attribute usage to that model.
        if (turnId && method === 'turn/started' && modelAtReceipt && !this.turnModels.has(turnId)) {
            this.turnModels.set(turnId, modelAtReceipt);
        }
        if (turnId && method === 'model/rerouted' && string(p.toModel)) {
            this.turnModels.set(turnId, string(p.toModel)!);
        }
        const itemId = string(item.id) ?? string(p.itemId);
        if (!this.parentThreadId && (method === 'item/started' || method === 'item/completed') && item.type === 'userMessage') {
            const id = string(item.clientId ?? item.clientUserMessageId) ?? (itemId ? `codex:${this.threadId}:user:${itemId}` : undefined);
            if (id) {
                const firstInTurn = turnId ? [...this.turns].find(([, value]) => value === turnId)?.[0] : undefined;
                if (turnId) this.turns.set(id, turnId);
                await this.committed(id);
                const text = inputText(item.content);
                const replies = asyncQuestionReplies(text);
                const displayText = replies.length ? replies.map(reply => [reply.question, reply.answer].filter(Boolean).join('\n')).join('\n\n') : text;
                if (displayText) this.session.sendUserMessage(displayText, undefined, id);
                this.session.updateMetadata(metadata => ({ ...metadata, conversationHistoryTurns: Object.fromEntries(this.turns),
                    ...(turnId && (!firstInTurn || firstInTurn === id) ? { conversationHistoryPoints: { ...metadata.conversationHistoryPoints, [id]: true } } : {})
                }));
            }
        }
        if (this.parentThreadId && (method === 'turn/started' || method === 'turn/completed')) {
            send({ type: 'agent-run-update', agentId: this.threadId, cardId: `codex-agent:${this.threadId}`,
                status: method === 'turn/started' ? 'running' : record(p.turn).status === 'completed' ? 'completed' : 'failed'
            }, `lifecycle:${turnId}:${method}`);
        }
        const events = this.converter.handleNotification(method, params);
        for (const event of events) {
            const callId = string(event.call_id);
            const key = `${turnId ?? 'thread'}:${itemId ?? callId ?? createHash('sha256').update(JSON.stringify(event)).digest('hex')}:${event.type}`;
            if (event.type === 'agent_message_delta' && !fromHistory && typeof event.text === 'string' && event.text.length > 0) {
                const deltaItemId = string(event.item_id) ?? itemId;
                if (deltaItemId) {
                    const streamKey = `${turnId ?? 'thread'}:${deltaItemId}:agent_message`;
                    this.scheduleStreamSnapshot({ type: 'message', message: event.text, ...(turnId ? { turn_id: turnId } : {}) }, streamKey);
                }
            } else if (event.type === 'agent_reasoning_delta' && !fromHistory && typeof event.text === 'string' && event.text.length > 0) {
                const deltaItemId = string(event.item_id) ?? itemId;
                if (deltaItemId) {
                    const streamKey = `${turnId ?? 'thread'}:${deltaItemId}:agent_reasoning`;
                    this.scheduleStreamSnapshot({ type: 'reasoning', message: event.text, ...(turnId ? { turn_id: turnId } : {}) }, streamKey);
                }
            } else if (event.type === 'agent_message') send({ type: 'message', message: event.message }, key);
            else if (event.type === 'agent_reasoning') send({ type: 'reasoning', message: event.text }, key);
            else if (event.type === 'turn_diff' && typeof event.unified_diff === 'string' && event.unified_diff.trim().length > 0) {
                const diffCallId = `codex-turn-diff:${this.threadId}:${turnId ?? 'thread'}`;
                const diffKey = `${turnId ?? 'thread'}:turn_diff`;
                this.sendUpsert(
                    { type: 'tool-call', name: 'CodexDiff', callId: diffCallId, input: { unified_diff: event.unified_diff }, ...(turnId ? { turn_id: turnId } : {}) },
                    diffKey,
                );
                this.sendUpsert(
                    { type: 'tool-call-result', callId: diffCallId, output: { status: 'updated' }, ...(turnId ? { turn_id: turnId } : {}) },
                    `${diffKey}:result`,
                );
            }
            else if (event.type === 'exec_command_begin' && callId) {
                send({ type: 'tool-call', name: 'CodexBash', callId, input: event }, key);
            } else if (event.type === 'exec_command_end' && callId) {
                const failed = ['failed', 'cancelled', 'canceled', 'declined', 'interrupted'].includes(String(event.status))
                    || (typeof event.exit_code === 'number' && event.exit_code !== 0)
                    || Boolean(event.error);
                send({ type: 'tool-call-result', callId, output: { ...event, stdout: event.output }, is_error: failed }, key);
            } else if (event.type === 'patch_apply_begin' && callId) {
                const rawChanges = event.changes && typeof event.changes === 'object' ? event.changes : {};
                send({ type: 'tool-call', name: 'CodexPatch', callId, input: { changes: rawChanges, auto_approved: event.auto_approved } }, key);
            } else if (event.type === 'patch_apply_end' && callId) {
                send({ type: 'tool-call-result', callId, output: { stdout: event.stdout, stderr: event.stderr, success: event.success, ...(event.changes ? { changes: event.changes } : {}) } }, key);
            } else if (event.type === 'mcp_tool_call_begin' && callId) {
                const invocation = record(event.invocation);
                send({ type: 'tool-call', name: `mcp__${invocation.server}__${invocation.tool}`, callId, input: invocation.arguments ?? {} }, key);
            } else if (event.type === 'mcp_tool_call_end' && callId) {
                const result = record(event.result);
                send({ type: 'tool-call-result', callId, output: result.Ok ?? result.Err ?? event.result, is_error: 'Err' in result }, key);
            } else if (event.type === 'codex_tool_call_begin' && callId) {
                const input = event.input ?? event.arguments;
                const request = event.name === 'spawn_agent' && item.type === 'collabAgentToolCall'
                    ? this.spawnInput(input, item, fromHistory ? fromHistory.threadId : p.threadId, turnId, callId, Boolean(fromHistory))
                    : input;
                send({ type: 'tool-call', name: event.name, callId, input: request }, key);
            } else if (event.type === 'codex_tool_call_end' && callId) {
                send({ type: 'tool-call-result', callId, output: event.output, is_error: event.is_error }, key);
            } else if (event.type === 'compaction_started') {
                // History replay re-projects every completed item's start;
                // a finished compaction must not announce a live status.
                if (fromHistory) continue;
                if (this.parentThreadId) {
                    send({ type: 'compaction_started', statusText: '📦 Compaction started' }, key);
                } else {
                    // Status UI listens on session events; an agent message
                    // would render as a normal assistant bubble instead.
                    // Dedup is in-memory only (this.emitted set).
                    if (this.emitted.has(key)) continue;
                    this.emitted.add(key);
                    this.session.sendSessionEvent({ type: 'message', message: '📦 Compaction started' });
                }
            } else if (event.type === 'context_compacted') {
                if (!fromHistory && this.readSummaryThread) {
                    try { this.summaryThread = await this.readSummaryThread(); } catch { this.summaryThread = undefined; }
                }
                const compact = turnId && itemId ? await this.compactionSummaries.find(this.summaryThread, turnId, itemId, fromHistory ? { attempts: 1 } : undefined) : null;
                if (compact) {
                    // A distinct durable ID can enrich a previously stored boundary.
                    // Clients fold it back into that exact compaction's original position.
                    send({ type: 'compact-summary', ...compact, summary: compact.summary ?? '', compactionId: `codex:${this.threadId}:${key}` }, `${key}:summary`);
                } else {
                    send({ ...event, flavor: 'codex', scope: { role: 'parent', threadId: this.threadId }, scope_role: 'parent', thread_id: this.threadId }, key);
                }
            } else if (event.type === 'token_count' || event.type.startsWith('thread_goal_')) {
                const model = event.type === 'token_count' && turnId ? this.turnModels.get(turnId) : undefined;
                send({ ...event, ...(model ? { model } : {}), flavor: 'codex', scope: { role: 'parent', threadId: this.threadId }, scope_role: 'parent', thread_id: this.threadId }, key);
            } else if (event.type === 'proposed_plan' && turnId && itemId) {
                const planId = codexPlanProposalId(this.threadId, turnId, itemId);
                send({ type: 'tool-call', name: 'ExitPlanMode', callId: planId, input: { plan: event.plan } }, key);
                // A proposal is durable content, not a native approval request.
                send({ type: 'tool-call-result', callId: planId, output: null }, `${key}:result`);
            } else if (event.type === 'plan_update') {
                const callId = turnId ? `codex-plan-state:${turnId}` : 'codex-plan-state';
                send({ type: 'tool-call', name: 'update_plan', callId, input: { plan: event.plan, source: 'codex' } }, key);
                send({ type: 'tool-call-result', callId, output: { plan: event.plan, source: 'codex', status: 'updated' } }, `${key}:result`);
            } else if (event.type === 'generated_image' && typeof event.saved_path === 'string') {
                const image = await registerGeneratedImageFromPath({ path: event.saved_path, id: createHash('sha256').update(`${this.threadId}:${key}`).digest('hex'), fileName: string(event.file_name) });
                if (image) send({ type: 'generated-image', imageId: image.id, fileName: image.fileName, mimeType: image.mimeType }, key);
            } else if (event.type === 'viewed_image' && typeof event.path === 'string') {
                const image = await registerGeneratedImageFromPath({ path: event.path, id: createHash('sha256').update(`${this.threadId}:${key}`).digest('hex') });
                if (image) send({
                    type: 'generated-image', imageId: image.id, fileName: image.fileName, mimeType: image.mimeType,
                    source: { ingress: 'tool_result', flavor: 'codex', toolName: 'view_image', ...(callId ? { toolCallId: callId } : {}) }
                }, key);
            } else if (event.type === 'task_failed') {
                const failure = record(p.error ?? record(p.turn).error);
                const info = event.codex_error_info ?? p.codexErrorInfo ?? p.codex_error_info
                    ?? failure.codexErrorInfo ?? failure.codex_error_info;
                send({ type: 'error', message: taskFailureMessage(info) }, key);
            }
        }
        if (item.type !== 'collabAgentToolCall') return;
        // Use the converter's canonical tool name so wait/close cleanup cannot reopen a terminal card.
        const call = events.find(event => event.type === 'codex_tool_call_begin' || event.type === 'codex_tool_call_end');
        const callId = itemId ?? call?.call_id;
        const activityKind = string(call?.name);
        const owner = fromHistory ? fromHistory.threadId : p.threadId ?? p.thread_id;
        const sender = item.senderThreadId ?? item.sender_thread_id;
        if (!activityKind || !isSpawnIdentity(callId) || owner !== this.threadId ||
            (sender != null && sender !== this.threadId)) return;
        const receivers = item.receiverThreadIds ?? item.receiver_thread_ids ?? item.targets;
        if (receivers != null && !Array.isArray(receivers)) return;
        const targets = receivers?.length ? new Set(receivers) : null;
        for (const [agentId, value] of Object.entries(record(item.agentsStates ?? item.agents_states))) {
            if (!isSpawnIdentity(agentId) || agentId === this.threadId || agentId === this.parentThreadId ||
                (targets && !targets.has(agentId))) continue;
            const state = record(value);
            const status = collaborationStatus(state.status ?? state.state);
            if (!status) continue;
            send({ type: 'agent-run-update', agentId, cardId: `codex-agent:${agentId}`,
                status, activityKind, summary: state.message, input: item,
                scope: { role: 'child', threadId: agentId, parentThreadId: this.threadId }, scope_role: 'child', thread_id: agentId
            }, `agent:${agentId}:${callId}:${method}:${JSON.stringify(state)}`);
        }
    }

    async history(thread: unknown): Promise<void> {
        if (record(thread).id === this.threadId) this.summaryThread = thread;
        const source = { threadId: string(record(thread).id) };
        const turns = record(thread).turns;
        if (!Array.isArray(turns)) return;
        const titleRevision = this.titleRevision;
        let latestTitle: string | undefined;
        for (const value of turns) {
            const turn = record(value);
            if (!Array.isArray(turn.items)) continue;
            for (const item of turn.items) {
                const params = { threadId: this.threadId, turnId: turn.id, item };
                const titleKey = `${string(turn.id) ?? 'thread'}:${record(item).id}`;
                const pendingTitle = requestedTitle(record(item));
                if (!this.parentThreadId && string(record(item).id) && pendingTitle && !this.completedTitles.has(titleKey)) {
                    this.pendingTitles.set(titleKey, pendingTitle);
                }
                await this.project('item/started', params, undefined, source);
                // Active snapshots can contain partial assistant text. Do not
                // settle it under the final stable id and suppress completion.
                if (turn.status !== 'inProgress' || record(item).status === 'completed' || record(item).type === 'userMessage'
                    || asyncQuestionsForItem(this.threadId, item).length > 0) {
                    if (!this.parentThreadId) {
                        const title = successfulTitle(record(item));
                        if (title && string(record(item).id)) {
                            latestTitle = title;
                            this.completedTitles.add(titleKey);
                        }
                        this.pendingTitles.delete(titleKey);
                    }
                    await this.project('item/completed', params, undefined, source);
                }
            }
        }
        // Repair sessions created while remote title projection was missing.
        // Recheck inside the metadata lock: live updates may still be queued,
        // and a replay must never replace an existing or newer display title.
        if (latestTitle && titleRevision === this.titleRevision && !metadataHasDisplayTitle(this.session.getMetadata())) {
            const title = latestTitle;
            this.session.updateMetadata(metadata => {
                if (titleRevision !== this.titleRevision || metadataHasDisplayTitle(metadata)) {
                    return metadata;
                }
                const normalized = normalizeSessionDisplayTitle(title);
                if (!normalized) return metadata;
                return { ...metadata, name: normalized };
            });
        }
    }
}

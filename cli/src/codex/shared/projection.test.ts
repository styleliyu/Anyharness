import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { ApiSessionClient } from '@/api/apiSession';
import { SharedCodexProjection, inputText } from './projection';
import { codexPlanProposalId } from './plan';
import { extractNotifySummary } from '@hapi/protocol/messages';
import { asyncQuestionsForItem } from './asyncQuestions';
import spawnRequests from '../../../../shared/fixtures/sessions/spawn-requests.json';
import failures from '../../../../shared/fixtures/sessions/agent-failures.json';

describe('shared history projection', () => {
    it('projects only recognized failure categories, keeps replay IDs and never forwards provider diagnostics', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const diagnostic = 'usageLimitExceeded Bearer synthetic-secret\n    at test (C:/private.ts:9)';
        const ids = new Set<string>();
        for (const entry of failures.cases) {
            for (const codexErrorInfo of entry.codex) {
                const turn = { id: 'turn', status: 'failed', error: { codexErrorInfo, message: diagnostic } };
                const before = send.mock.calls.length;
                await projection.notification('turn/completed', { threadId: 'thread', turn });
                await projection.notification('turn/completed', { threadId: 'thread', turn });
                expect(send.mock.calls).toHaveLength(before + 1);
                const [body, localId] = send.mock.calls[before];
                expect(localId).toMatch(/^codex:thread:turn:[a-f0-9]{64}:task_failed$/);
                expect(ids.has(localId)).toBe(false);
                ids.add(localId);
                expect(body).toEqual({ type: 'error', message: entry.message, turn_id: 'turn', id: localId });
            }
        }
        expect(JSON.stringify(send.mock.calls)).not.toMatch(/synthetic-secret|private\.ts|Bearer/);
    });

    it('keeps child failure scope and suppresses retries without classifying ordinary text', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'child', async () => {}, 'parent');
        const notice = { threadId: 'child', turnId: 'turn', error: {
            message: 'unauthorized Bearer synthetic-secret',
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502, reason: 'synthetic-detail' } }
        } };
        await projection.notification('error', { ...notice, willRetry: true });
        expect(send).not.toHaveBeenCalled();
        await projection.notification('error', { ...notice, willRetry: false });
        expect(send).toHaveBeenCalledOnce();
        const [trace, id] = send.mock.calls[0];
        expect(trace).toMatchObject({
            type: 'agent-run-trace', agentId: 'child', id,
            message: { id, type: 'error', turn_id: 'turn', message: '网络连接中断，请检查网络后重试。' }
        });
        await projection.notification('error', { ...notice, error: { message: notice.error.message } });
        expect(send.mock.calls[1][0].message).toMatchObject({ type: 'error', message: '操作未能完成，请在电脑上检查会话状态。' });
        expect(JSON.stringify(send.mock.calls)).not.toMatch(/synthetic-secret|synthetic-detail|Bearer/);
        const text = 'Codex error: contextWindowExceeded 示例';
        await projection.notification('item/completed', {
            threadId: 'child', turnId: 'turn', item: { type: 'agentMessage', id: 'answer', text }
        });
        expect(send.mock.calls.at(-1)?.[0].message).toMatchObject({ type: 'message', message: text });
    });

    it('does not interpret user-authored diagnostic examples as failures', async () => {
        const sendUserMessage = vi.fn();
        const sendAgentMessage = vi.fn();
        const session = { getMetadata: () => ({}), updateMetadata: vi.fn(), sendUserMessage, sendAgentMessage } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const text = 'Codex error: unauthorized\n如何理解 task_failed？';
        const item = { type: 'userMessage', id: 'prompt', content: [{ type: 'text', text }] };
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
        expect(sendUserMessage).toHaveBeenCalledWith(text, undefined, 'codex:thread:user:prompt');
        expect(sendAgentMessage).not.toHaveBeenCalled();
    });

    it('displays async answers as readable user messages while preserving native IDs', async () => {
        const sendUserMessage = vi.fn(); const committed = vi.fn(async () => {});
        const observe = vi.fn();
        const session = { getMetadata: () => ({}), updateMetadata: vi.fn(), sendUserMessage } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', committed, undefined, undefined, observe);
        const text = `<send_user_message_question_reply>\n${JSON.stringify([{
            questionItemId: '["request_user_input_async","call_async",0]', question: 'Which client?', answer: 'Web'
        }])}\n</send_user_message_question_reply>`;
        const item = { type: 'userMessage', id: 'native-answer', clientId: 'client-answer', content: [{ type: 'text', text }] };
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
        expect(observe).toHaveBeenCalledWith('thread', item);
        expect(committed).toHaveBeenCalledWith('client-answer');
        expect(sendUserMessage).toHaveBeenCalledWith('Which client?\nWeb', undefined, 'client-answer');
    });
    it.each([undefined, 'root'])('projects async questions as actionable cards, including active snapshots (parent: %s)', async parentThreadId => {
        const send = vi.fn();
        const observe = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId, undefined, observe);
        const item = { type: 'agentMessage', id: 'call_async', delivery: 'async', phase: 'final_answer',
            text: 'Which client?\n- Web\n- Terminal', questions: [{ title: 'Which client?', options: ['Web', 'Terminal'] }] };
        await projection.notification('item/started', { threadId: 'thread', turnId: 'turn', item });
        expect(send).not.toHaveBeenCalled();
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
        expect(send).toHaveBeenCalledOnce();
        const question = asyncQuestionsForItem('thread', item)[0];
        const body = parentThreadId ? send.mock.calls[0][0].message : send.mock.calls[0][0];
        expect(body).toMatchObject({ type: 'tool-call', name: 'request_user_input', callId: question.id, input: question.input });
        expect(observe).toHaveBeenCalledWith('thread', item);
        const live = send.mock.calls.slice();
        projection.reset(); send.mockClear();
        await projection.history({ turns: [{ id: 'turn', status: 'inProgress', items: [item] }] });
        expect(send.mock.calls).toEqual(live);
        // Async notifications with no questions still render their ordinary text.
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn',
            item: { ...item, id: 'update', text: 'Still working', questions: null } });
        expect(parentThreadId ? send.mock.lastCall![0].message : send.mock.lastCall![0]).toMatchObject({ type: 'message', message: 'Still working' });
    });
    it('projects viewed images as inline media tied to the view_image call', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hapi-view-image-'));
        try {
            const path = join(dir, 'shot.png');
            await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
            const send = vi.fn();
            const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
            const projection = new SharedCodexProjection(session, 'thread', async () => {});
            const item = { id: 'exec-view', type: 'imageView', path };
            await projection.notification('item/started', { threadId: 'thread', turnId: 'turn', item });
            expect(send).not.toHaveBeenCalled();
            await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
            expect(send).toHaveBeenCalledOnce();
            expect(send.mock.calls[0][0]).toMatchObject({
                type: 'generated-image', fileName: 'shot.png', mimeType: 'image/png',
                source: { ingress: 'tool_result', flavor: 'codex', toolName: 'view_image', toolCallId: 'exec-view' }
            });
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it.each([undefined, 'root'])('projects command outcomes for live output and replay (parent: %s)', async parentThreadId => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId);
        const items = [
            { id: 'failed', type: 'commandExecution', command: 'sleep 100', status: 'failed', exitCode: -1, durationMs: 2000 },
            { id: 'cancelled', type: 'commandExecution', command: 'sleep 100', status: 'cancelled' },
            { id: 'exit', type: 'commandExecution', command: 'exit 2', status: 'completed', exitCode: 2 },
            { id: 'ok', type: 'commandExecution', command: 'echo ok', status: 'completed', exitCode: 0 }
        ];
        for (const item of items) await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
        const results = () => send.mock.calls.map(([body]) => parentThreadId ? body.message : body).filter(body => body.type === 'tool-call-result');
        expect(results().map(body => body.is_error)).toEqual([true, true, true, false]);
        expect(results()[0].output).toMatchObject({ command: 'sleep 100', exit_code: -1, duration_ms: 2000 });
        projection.reset(); send.mockClear();
        await projection.history({ turns: [{ id: 'turn', status: 'completed', items }] });
        expect(results().map(body => body.is_error)).toEqual([true, true, true, false]);
    });
    it.each([undefined, 'root'])('publishes only final summaries in live output and history replay (parent: %s)', async parentThreadId => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId);
        const footer = 'AGENT_NOTIFY_SUMMARY {"status":"done","summary":"Finished"}';
        const items = [
            { id: 'progress', type: 'agentMessage', phase: 'commentary', text: `Still working.\n${footer}` },
            { id: 'partial', type: 'agentMessage', phase: 'partial_answer', text: `More work.\n${footer}` },
            { id: 'footer-only', type: 'agentMessage', phase: 'commentary', text: footer },
            { id: 'final', type: 'agentMessage', phase: 'final_answer', text: `Finished.\n${footer}` }
        ];
        for (const item of items) {
            await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
        }
        const live = send.mock.calls.slice();
        const bodies = live.map(([body]) => parentThreadId ? body.message : body);
        expect(bodies.map(body => body.message)).toEqual(['Still working.', 'More work.', `Finished.\n${footer}`]);
        expect(bodies.filter(body => extractNotifySummary(body.message))).toHaveLength(1);
        projection.reset(); send.mockClear();
        await projection.history({ turns: [{ id: 'turn', status: 'completed', items }] });
        expect(send.mock.calls).toEqual(live);
    });

    it('keeps plan cards distinct across native turns and stable within each turn', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        for (const turnId of ['first', 'second']) {
            for (const status of ['pending', 'completed']) {
                await projection.notification('turn/plan/updated', { threadId: 'thread', turnId,
                    plan: [{ step: 'work', status }] });
            }
        }
        for (const type of ['tool-call', 'tool-call-result']) {
            expect(send.mock.calls.map(([body]) => body).filter(body => body.type === type).map(body => body.callId)).toEqual([
                'codex-plan-state:first', 'codex-plan-state:first',
                'codex-plan-state:second', 'codex-plan-state:second'
            ]);
        }
    });

    it.each([undefined, 'root'])('persists proposals without approval and replays the same IDs (parent: %s)', async parentThreadId => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId);
        const item = { id: 'plan', type: 'plan', text: '# Final plan' };
        const params = { threadId: 'thread', turnId: 'turn', item };
        await projection.notification('item/completed', { ...params, item: { id: 'before', type: 'agentMessage', text: 'Preface' } });
        await projection.notification('item/started', params);
        await projection.notification('item/plan/delta', { ...params, itemId: 'plan', delta: '# Provisional' });
        await projection.notification('item/completed', params);
        await projection.notification('item/completed', params);
        await projection.notification('item/completed', { ...params, item: { id: 'after', type: 'agentMessage', text: 'Postscript' } });
        expect(send).toHaveBeenCalledTimes(4);
        const bodies = send.mock.calls.map(([body]) => parentThreadId ? body.message : body);
        const callId = codexPlanProposalId('thread', 'turn', 'plan');
        expect(bodies).toEqual([
            expect.objectContaining({ type: 'message', message: 'Preface' }),
            expect.objectContaining({ type: 'tool-call', name: 'ExitPlanMode', callId, input: { plan: '# Final plan' } }),
            expect.objectContaining({ type: 'tool-call-result', callId, output: null }),
            expect.objectContaining({ type: 'message', message: 'Postscript' })
        ]);
        const original = send.mock.calls.slice(1, 3);
        projection.reset(); send.mockClear();
        await projection.history({ turns: [{ id: 'turn', status: 'completed', items: [item] }] });
        expect(send.mock.calls).toEqual(original);
    });

    it('waits for final proposal content after an active snapshot', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        await projection.history({ turns: [{ id: 'turn', status: 'inProgress', items: [{ id: 'plan', type: 'plan', text: 'partial' }] }] });
        expect(send).not.toHaveBeenCalled();
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'plan', type: 'plan', text: 'final' } });
        expect(send.mock.calls[0][0]).toMatchObject({ input: { plan: 'final' } });
        expect(send.mock.calls[1][0]).toMatchObject({ output: null });
    });

    it.each([undefined, 'root'])('keeps requested spawn settings distinct from the parent in live calls and history (parent: %s)', async parentThreadId => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId);
        const items = [
            { id: 'explicit', type: 'collabAgentToolCall', tool: 'spawnAgent', model: 'child-model', reasoningEffort: 'high' },
            { id: 'implicit', type: 'collabAgentToolCall', tool: 'spawnAgent', forkContext: true }
        ];
        const calls = () => send.mock.calls.map(([body]) => parentThreadId ? body.message : body)
            .filter(body => body.type === 'tool-call').map(body => [body.callId, body.input]);
        const expected = [
            ['explicit', { model: 'child-model', reasoning_effort: 'high' }],
            ['implicit', { fork_context: true }]
        ];
        for (const item of items) {
            await projection.notification('item/started', { threadId: 'thread', turnId: 'turn', item }, 'parent-model');
        }
        expect(calls()).toEqual(expected);
        projection.reset(); send.mockClear();
        await projection.history({ turns: [{ id: 'turn', status: 'completed', items }] });
        expect(calls()).toEqual(expected);
    });

    it('keeps explicit settings through duplicate spawn events and a sparse history replay of the same call', async () => {
        const send = vi.fn();
        const session = { sessionId: 'session', getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const item = { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent' };
        const requested = { model: 'requested-model', reasoning_effort: 'medium' };
        const params = { threadId: 'thread', turnId: 'turn', item };
        await projection.notification('item/started', {
            ...params, item: { ...item, ...requested, prompt: 'original prompt' }
        });
        await projection.notification('item/started', params);
        await projection.notification('item/completed', { ...params, item: { ...item, model: 'result-only' } });
        await projection.notification('item/completed', params);
        expect(send).toHaveBeenCalledTimes(2);
        projection.reset(); send.mockClear();
        await projection.history({ id: 'thread', turns: [
            { id: 'turn', status: 'completed', items: [item] },
            { id: 'other-turn', status: 'completed', items: [item] }
        ] });
        const calls = send.mock.calls.map(([body]) => body).filter(body => body.type === 'tool-call');
        expect(calls.map(body => body.input)).toEqual([requested, {}]);
    });

    it('never restores spawn settings across ambiguous identities, cleared sessions or explicit nulls', async () => {
        const send = vi.fn();
        let sessionId: string | undefined = 'session';
        const session = { get sessionId() { return sessionId; }, getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const item = { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent' };
        const request = (source: Record<string, unknown> = {}) => projection.notification('item/started', {
            threadId: 'thread', turnId: 'turn', item: { ...item, model: 'requested', reasoningEffort: 'low' }, ...source
        });
        const replay = async (threadId: string | undefined, turnId: string | undefined, extra: Record<string, unknown> = {}) => {
            projection.reset(); send.mockClear();
            await projection.history({ id: threadId, turns: [{ id: turnId, status: 'completed', items: [{ ...item, ...extra }] }] });
            return send.mock.calls.find(([body]) => body.type === 'tool-call')?.[0].input;
        };
        await request({ threadId: undefined });
        await request({ turnId: undefined });
        expect(await replay('thread', 'turn')).toEqual({});
        await request();
        expect(await replay(undefined, 'turn')).toEqual({});
        expect(await replay('wrong-thread', 'turn')).toEqual({});
        expect(await replay('thread', undefined)).toEqual({});
        expect(await replay('thread', 'turn', { id: 'different-call' })).toEqual({});
        expect(await replay('thread', 'turn', { model: null })).toEqual({});
        expect(await replay('thread', 'turn')).toEqual({});
        await request();
        expect(await replay('thread', 'turn', { reasoningEffort: null })).toEqual({});
        await request();
        expect(await replay('thread', 'turn', { model: 'other' })).toEqual({ model: 'other' });
        expect(await replay('thread', 'turn')).toEqual({});
        await request();
        sessionId = undefined;
        expect(await replay('thread', 'turn')).toEqual({});
        sessionId = 'session';
        expect(await replay('thread', 'turn')).toEqual({});
        await request();
        sessionId = 'different-session';
        expect(await replay('thread', 'turn')).toEqual({});
    });

    it('bounds remembered spawn settings and excludes oversized values from sparse replay', async () => {
        const send = vi.fn();
        const session = { sessionId: 'session', getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const spawn = (id: string) => ({ id, type: 'collabAgentToolCall', tool: 'spawnAgent' });
        const request = (id: string, model: string, reasoningEffort: string) => projection.notification('item/started', {
            threadId: 'thread', turnId: 'turn', item: { ...spawn(id), model, reasoningEffort }
        });
        for (let i = 0; i < 65; i++) await request(String(i), 'child-model', 'low');
        await request('long-model', 'm'.repeat(161), 'high');
        await request('long-effort', 'child-model', 'e'.repeat(33));
        await request('structured', '{"not":"a model"}', 'medium');
        projection.reset(); send.mockClear();
        await projection.history({ id: 'thread', turns: [
            { id: 'turn', status: 'completed', items: ['0', '64', 'long-model', 'long-effort', 'structured'].map(spawn) }
        ] });
        const calls = send.mock.calls.map(([body]) => body).filter(body => body.type === 'tool-call');
        expect(calls.map(body => body.input)).toEqual([{}, { model: 'child-model', reasoning_effort: 'low' }, {}, {}, {}]);
    });

    it('projects the shared V1 and V2 spawn fixture with reverse-order V2 completion', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const spawn = { id: 'c1', type: 'collabAgentToolCall', tool: 'spawnAgent' };
        await projection.notification('item/started', {
            threadId: 'thread', turnId: 'turn',
            item: { ...spawn, agentType: 'explorer', forkContext: false, model: 'child-demo', reasoningEffort: 'high' }
        });
        await projection.notification('item/completed', {
            threadId: 'thread', turnId: 'turn',
            item: { ...spawn, status: 'completed', receiverThreadIds: ['a1'] }
        });
        const emit = (item: unknown) => projection.notification('rawResponseItem/completed', {
            threadId: 'thread', turnId: 'turn', item
        }, 'parent-model');
        for (const name of ['review', 'edit']) {
            await emit({
                type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: name,
                arguments: JSON.stringify(name === 'review' ? { task_name: name, model: 'review-model', reasoning_effort: 'low' } : { task_name: name })
            });
        }
        for (const name of ['edit', 'review']) {
            await emit({ type: 'function_call_output', call_id: name, output: JSON.stringify({ agent_id: name }) });
        }
        expect(send.mock.calls.map(([body]) => body)).toEqual(spawnRequests.events);
        expect(send.mock.calls.map(([, id]) => id)).toEqual(spawnRequests.events.map(event => event.id));
    });

    describe('native collaboration run state', () => {
        function fixture(parentThreadId?: string) {
            const send = vi.fn();
            const session = { sessionId: 'session', getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
            const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId);
            const emit = (fields: Record<string, unknown>, threadId = 'thread') => projection.notification('item/completed', {
                threadId, turnId: 'turn', item: { type: 'collabAgentToolCall', id: 'call', tool: 'spawnAgent', ...fields }
            }, 'parent-model');
            const messages = () => send.mock.calls.map(([body]) => body);
            const updates = () => messages().filter(body => body.type === 'agent-run-update');
            const updateIds = () => send.mock.calls.filter(([body]) => body.type === 'agent-run-update').map(([, id]) => id);
            return { emit, messages, updates, updateIds, projection };
        }

        it.each([
            ['pendingInit', 'pending'], ['pending_init', 'pending'], ['pending', 'pending'], ['running', 'running'],
            ['completed', 'completed'], ['complete', 'completed'], ['done', 'completed'],
            ['errored', 'failed'], ['failed', 'failed'], ['error', 'failed'],
            ['cancelled', 'canceled'], ['canceled', 'canceled'], ['interrupted', 'canceled'], ['shutdown', 'canceled'],
            ['notFound', 'notFound'], ['not_found', 'notFound']
        ])('maps %s to %s without editing the native result or borrowing the parent model', async (status, expected) => {
            const { emit, messages, updates } = fixture();
            const agentsStates = { child: { status, message: 'native' } };
            const item = { agentsStates, status: 'completed', model: 'child-model', reasoningEffort: 'high', receiverThreadIds: ['child'] };
            await emit(item);
            await emit(item);
            expect(messages()[0]).toMatchObject({
                type: 'tool-call-result', callId: 'call', output: { agent_id: 'child', status: 'completed', agentsStates }
            });
            expect(updates()).toHaveLength(1);
            expect(updates()[0]).toMatchObject({
                agentId: 'child', cardId: 'codex-agent:child', status: expected, activityKind: 'spawn_agent',
                summary: 'native', input: item, scope: { role: 'child', threadId: 'child', parentThreadId: 'thread' },
                thread_id: 'child', scope_role: 'child', turn_id: 'turn'
            });
            expect(JSON.stringify(updates())).not.toContain('parent-model');
        });

        it('retains tool output but never fabricates a lifecycle from missing or unknown child status', async () => {
            const { emit, messages, updates } = fixture();
            const agentsStates = {
                absent: {}, null: null, scalar: 'running', malformed: { status: { value: 'completed' } },
                unknown: { status: 'completedLater' }, large: { status: ' '.repeat(300) + 'running' },
                inherited: { status: 'constructor' }, hint: { message: 'done' }, boolean: { completed: true }
            };
            await emit({ status: 'completed', agentsStates });
            expect(messages()[0]).toMatchObject({ type: 'tool-call-result', output: { agentsStates } });
            expect(updates()).toEqual([]);
        });

        it('preserves all known wait results with snake case input and no receiver list', async () => {
            const { emit, messages, updates } = fixture();
            await emit({ tool: 'wait', status: 'timedOut', agents_states: {
                a: { status: 'pendingInit' }, b: { state: 'done', message: 'finished' },
                c: { status: 'not_found' }, d: { status: 'unknown' }
            } });
            expect(messages()[0]).toMatchObject({
                type: 'tool-call-result', output: { timed_out: true, status: {
                    a: { status: 'pendingInit' }, b: { completed: 'finished' }, c: { status: 'not_found' }, d: { status: 'unknown' }
                } }
            });
            expect(updates().map(body => [body.agentId, body.status, body.activityKind])).toEqual([
                ['a', 'pending', 'wait_agent'], ['b', 'completed', 'wait_agent'], ['c', 'notFound', 'wait_agent']
            ]);
        });

        it('uses the native pending state during an active replay and keeps stable IDs through resets', async () => {
            const { projection, updates } = fixture();
            const item = {
                id: 'native', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: [],
                agentsStates: { child: { status: 'pendingInit' } }, agents_states: { stale: { status: 'running' } }
            };
            const history = { id: 'thread', turns: [{ id: 'turn', status: 'inProgress', items: [item] }] };
            await projection.history(history);
            await projection.history(history);
            expect(updates()).toEqual([expect.objectContaining({
                agentId: 'child', status: 'pending', activityKind: 'spawn_agent',
                id: 'codex:thread:agent:child:native:item/started:{"status":"pendingInit"}'
            })]);
            projection.reset();
            await projection.history(history);
            expect(updates()[1]).toEqual(updates()[0]);
        });

        it('preserves existing local IDs across long status replays while distinguishing changed results', async () => {
            const { emit, updates, updateIds, messages, projection } = fixture();
            const text = 'long-output-'.repeat(700);
            const report = (message: string) => emit({ tool: 'waitAgent', agentsStates: { child: { status: 'completed', message } } });
            const expected = [text, text + '!'].map(message =>
                'codex:thread:agent:child:call:item/completed:' + JSON.stringify({ status: 'completed', message }));
            for (const message of [text, text, text + '!']) await report(message);
            expect(messages()[0].output.status.child.completed).toBe(text);
            expect(updates().map(body => body.summary)).toEqual([text, text + '!']);
            expect(updates().map(body => body.id)).toEqual(expected);
            expect(updateIds()).toEqual(expected);
            projection.reset();
            await report(text);
            expect(updateIds()).toEqual([...expected, expected[0]]);
        });

        it.each([
            ['waitAgent', 'wait_agent'], ['close_agent', 'close_agent'],
            ['sendInput', 'send_input'], ['resumeAgent', 'resume_agent']
        ])('attaches the normalized %s activity without converting cleanup reports into fresh runs', async (tool, kind) => {
            const { emit, updates } = fixture();
            await emit({ tool, receiver_thread_ids: ['a', 'b'], agentsStates: {
                a: { status: 'running' }, b: { status: 'shutdown' }
            } });
            expect(updates().map(body => [body.agentId, body.status, body.activityKind])).toEqual([
                ['a', 'running', kind], ['b', 'canceled', kind]
            ]);
        });

        it('keeps child updates on the owning thread and never adopts foreign or invalid identities', async () => {
            const { emit, updates, projection } = fixture('root');
            const state = { status: 'completed' };
            const agentsStates = {
                valid: state, root: state, thread: state, ' ': state, ['x'.repeat(257)]: state, unrelated: state
            };
            await emit({ id: 'wrong-source', agentsStates }, 'foreign');
            await emit({ id: 'wrong-sender', sender_thread_id: 'foreign', agentsStates });
            await projection.history({ id: 'foreign', turns: [{ id: 'turn', status: 'completed', items: [{
                type: 'collabAgentToolCall', id: 'old', tool: 'spawnAgent', agentsStates
            }] }] });
            expect(updates()).toEqual([]);
            await emit({ senderThreadId: 'thread', receiverThreadIds: ['valid', 'root', 'thread', ' ', 'x'.repeat(257)], agentsStates });
            expect(updates().map(body => body.agentId)).toEqual(['valid']);
            expect(updates()[0].scope.parentThreadId).toBe('thread');
        });
    });

    it.each([undefined, 'root'])('emits canonical error flags for tools (parent: %s)', async parentThreadId => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {}, parentThreadId);
        for (const failed of [true, false]) {
            for (const type of ['mcpToolCall', 'collabAgentToolCall']) {
                const item = { id: `${type}-${failed}`, type, server: 'test', tool: 'spawnAgent',
                    status: failed ? 'failed' : 'completed', error: failed ? { message: 'failed' } : null,
                    result: { Ok: 'done' } };
                await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
                const body = send.mock.lastCall?.[0];
                const result = parentThreadId ? body.message : body;
                expect(result).toMatchObject({ type: 'tool-call-result', is_error: failed });
                expect(result).not.toHaveProperty('isError');
            }
        }
    });
    it('keeps a preseeded fork title when inherited history replays a successful rename', async () => {
        const summary = { text: 'Fork: Source title', updatedAt: 123 };
        let metadata: { name?: string; summary?: typeof summary } = { summary };
        const session = {
            getMetadata: () => metadata,
            updateMetadata: (fn: (value: typeof metadata) => typeof metadata) => { metadata = fn(metadata) },
            sendAgentMessage: vi.fn()
        } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'child', async () => {});

        await projection.history({
            id: 'child',
            turns: [{
                id: 'turn',
                status: 'completed',
                items: [{
                    id: 'rename', type: 'mcpToolCall', server: 'hapi', tool: 'change_title',
                    status: 'completed', arguments: { title: 'Source title' }, result: { Ok: { title: 'Source title' } }
                }]
            }]
        });

        expect(metadata).toEqual({ summary });
    });

    it('persists a live duration once and never times history snapshots', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        await projection.history({ turns: [{ id: 'old', status: 'completed', items: [{ id: 'old-answer', type: 'agentMessage', text: 'history' }] }] });
        await projection.notification('turn/completed', { threadId: 'thread', turn: { id: 'old', status: 'completed' } }, undefined, 5000);
        await projection.history({ turns: [{ id: 'already-running', status: 'inProgress', items: [] }] });
        await projection.notification('turn/completed', { threadId: 'thread', turn: { id: 'already-running', status: 'completed' } }, undefined, 6000);
        expect(send.mock.calls.map(([body]) => body).filter(body => body.type === 'turn_duration')).toEqual([]);
        await projection.notification('turn/started', { threadId: 'thread', turn: { id: 'live' } }, undefined, 10_000);
        projection.reset();
        await projection.history({ turns: [{ id: 'live', status: 'inProgress', items: [] }] });
        await projection.notification('turn/completed', { threadId: 'thread', turn: { id: 'old', status: 'completed' } }, undefined, 15_000);
        await projection.notification('turn/completed', { threadId: 'thread', turn: { id: 'live', status: 'completed' } }, undefined, 49_426);
        await projection.notification('turn/completed', { threadId: 'thread', turn: { id: 'live', status: 'completed' } }, undefined, 50_000);
        expect(send.mock.calls.map(([body]) => body).filter(body => body.type === 'turn_duration')).toEqual([
            expect.objectContaining({ durationMs: 39_426, turn_id: 'live' })
        ]);
    });

    it('keeps each turn model through settings changes, reconnect replay and rerouting', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        await projection.notification('turn/started', { threadId: 'thread', turn: { id: 'old' } }, 'model-a');
        await projection.notification('turn/started', { threadId: 'thread', turn: { id: 'new' } }, 'model-b');
        projection.reset();
        // A replayed start must not rewrite the executing model either.
        await projection.notification('turn/started', { threadId: 'thread', turn: { id: 'old' } }, 'model-b');
        const usage = async (turnId: string) => projection.notification('thread/tokenUsage/updated', {
            threadId: 'thread', turnId, tokenUsage: { last: { inputTokens: 12, outputTokens: 3 } }
        }, 'model-b');
        await usage('old');
        await projection.notification('model/rerouted', { threadId: 'thread', turnId: 'new', fromModel: 'model-b', toModel: 'model-c', reason: 'test' });
        await usage('new');
        const events = send.mock.calls.map(([body]) => body).filter(body => body.type === 'token_count');
        expect(events.map(body => body.model)).toEqual(['model-a', 'model-c']);
    });
    it('keeps image-only native inputs visible without embedding data URLs', () => {
        expect(inputText([{ type: 'image', url: 'data:image/png;base64,large' }])).toBe('[Image]');
        expect(inputText([{ type: 'localImage', path: '/tmp/image.png' }])).toBe('[Image: /tmp/image.png]');
    });
    it('replays after hub reconnect using the same durable local id', async () => {
        const send = vi.fn(); const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const snapshot = { turns: [{ id: 'turn', status: 'completed', items: [{ id: 'item', type: 'agentMessage', text: 'complete' }] }] };
        await projection.history(snapshot); projection.reset(); await projection.history(snapshot);
        expect(send).toHaveBeenCalledTimes(2); expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    });
    it('does not settle an active snapshot under the final message id', async () => {
        const send = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        await projection.history({ turns: [{ id: 'turn', status: 'inProgress', items: [{ id: 'item', type: 'agentMessage', text: 'partial' }] }] });
        expect(send).not.toHaveBeenCalled();
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'item', type: 'agentMessage', text: 'complete' } });
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', message: 'complete' }), expect.any(String));
    });
    it('routes descendant answers into a scoped agent trace, not a root message', async () => {
        const send = vi.fn(); const user = vi.fn(); const committed = vi.fn(async () => {});
        const session = { getMetadata: () => ({}), sendAgentMessage: send, sendUserMessage: user } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'child', committed, 'root');
        await projection.notification('item/completed', { threadId: 'child', turnId: 'turn', item: { id: 'item', type: 'agentMessage', text: 'child answer' } });
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'agent-run-trace', agentId: 'child', message: expect.objectContaining({ message: 'child answer' }) }), expect.any(String));
        await projection.notification('item/completed', { threadId: 'child', turnId: 'turn', item: { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'child prompt' }], clientId: 'cid' } });
        expect(user).not.toHaveBeenCalled(); expect(committed).not.toHaveBeenCalled();
    });

    it('projects the exact durable summary as a replay-safe enrichment and leaves real output visible', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'codex-project-summary-'));
        try {
            const path = join(directory, 'rollout.jsonl');
            await writeFile(path, [
                { type: 'session_meta', payload: { id: 'thread' } },
                { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } },
                { type: 'compacted', payload: { message: 'Actual native checkpoint body', resume_metadata: { last_started_turn_id: 'turn' } } },
                { type: 'event_msg', payload: { type: 'item_completed', thread_id: 'thread', turn_id: 'turn', item: { type: 'ContextCompaction', id: 'compact' } } }
            ].map(x => JSON.stringify(x) + '\n').join(''));
            const send = vi.fn();
            const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: vi.fn() } as unknown as ApiSessionClient;
            const source = { id: 'thread', path };
            const projection = new SharedCodexProjection(session, 'thread', async () => {}, undefined, async () => source);
            const item = { type: 'contextCompaction', id: 'compact' };
            await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
            expect(send.mock.calls[0][0]).toMatchObject({ type: 'compact-summary', summary: 'Actual native checkpoint body', compactionId: 'codex:thread:turn:compact:context_compacted' });
            const live = send.mock.calls[0];
            projection.reset(); send.mockClear();
            await projection.history({ ...source, turns: [{ id: 'turn', status: 'completed', items: [item] }] });
            expect(send.mock.calls).toEqual([live]);
            await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item });
            expect(send).toHaveBeenCalledTimes(1);
            await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', id: 'final', text: 'Visible final', phase: 'final_answer' } });
            expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'message', message: 'Visible final' });
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
    it('projects a source-proven after estimate without inventing a summary or before delta', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'codex-project-context-'));
        try {
            const path = join(directory, 'rollout.jsonl');
            await writeFile(path, [
                { type: 'session_meta', payload: { id: 'thread' } },
                { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } },
                { type: 'compacted', payload: { message: '', resume_metadata: { last_started_turn_id: 'turn' } } },
                { type: 'turn_context', payload: { turn_id: 'turn' } },
                { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 99999 }, last_usage_includes_reasoning: true,
                    last_token_usage: { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 } } } },
                { type: 'event_msg', payload: { type: 'item_completed', thread_id: 'thread', turn_id: 'turn', item: { type: 'ContextCompaction', id: 'compact' } } }
            ].map(x => JSON.stringify(x) + '\n').join(''));
            const send = vi.fn();
            const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: vi.fn() } as unknown as ApiSessionClient;
            const projection = new SharedCodexProjection(session, 'thread', async () => {}, undefined, async () => ({ id: 'thread', path }));
            await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item: { type: 'contextCompaction', id: 'compact' } });
            expect(send.mock.calls[0][0]).toMatchObject({ type: 'compact-summary', summary: '', estimatedTokensAfter: 0, compactionId: 'codex:thread:turn:compact:context_compacted' });
            expect(send.mock.calls[0][0]).not.toHaveProperty('tokensBefore');
            expect(send.mock.calls[0][0]).not.toHaveProperty('tokensAfter');
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
    it('keeps native completion identity across duplicates, reset and history, preserving adjacent output', async () => {
        const send = vi.fn(); const sendEvent = vi.fn(); const user = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: sendEvent,
            sendUserMessage: user, updateMetadata: vi.fn() } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const item = { type: 'contextCompaction', id: 'compact', startedAtMs: 10, completedAtMs: 20 };
        const params = { threadId: 'thread', turnId: 'turn', item };
        await projection.notification('item/completed', params);
        await projection.notification('item/completed', params);
        expect(send).toHaveBeenCalledTimes(1);
        const live = send.mock.calls[0];
        expect(live[0]).toMatchObject({ type: 'context_compacted' });
        expect(live[0].summary).toBeUndefined();
        projection.reset(); send.mockClear();
        await projection.history({ turns: [{ id: 'turn', status: 'completed', items: [item] }] });
        expect(send.mock.calls).toEqual([live]);
        expect(sendEvent).not.toHaveBeenCalled();
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item: {
            type: 'userMessage', id: 'user', content: [{ type: 'text', text: 'Synthetic context summary.' }]
        } });
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'turn', item: {
            type: 'agentMessage', id: 'answer', text: 'Normal answer preserved.', phase: 'final_answer'
        } });
        expect(user).toHaveBeenCalledWith('Synthetic context summary.', undefined, expect.any(String));
        expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'message', message: 'Normal answer preserved.' });
    });
    it.each(['failed', 'interrupted'])('does not turn a failed or interrupted compaction into a completion (%s)', async status => {
        const send = vi.fn(); const sendEvent = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: sendEvent } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        await projection.notification('item/started', { threadId: 'thread', turnId: 'failed', item: { type: 'contextCompaction', id: 'attempt' } });
        await projection.notification('turn/completed', { threadId: 'thread', turn: { id: 'failed', status } });
        // Native thread/read omits unfinished compaction items from terminal turns.
        await projection.history({ turns: [{ id: 'failed', status, items: [] }] });
        expect(send.mock.calls.some(([body]) => body.type === 'context_compacted')).toBe(false);
        await projection.notification('item/completed', { threadId: 'thread', turnId: 'retry', item: { type: 'contextCompaction', id: 'retry' } });
        expect(send.mock.calls.filter(([body]) => body.type === 'context_compacted')).toHaveLength(1);
    });
    it('announces parent compaction start via session event, deduping repeats', async () => {
        const send = vi.fn(); const sendEvent = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: sendEvent } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        const params = { threadId: 'thread', turnId: 'turn', item: { id: 'c1', type: 'contextCompaction' } };
        await projection.notification('item/started', params);
        await projection.notification('item/started', params);
        await projection.notification('item/started', { threadId: 'thread', turnId: 'turn', item: { id: 'c2', type: 'contextCompaction' } });
        expect(send).not.toHaveBeenCalled();
        expect(sendEvent.mock.calls).toEqual([
            [{ type: 'message', message: '📦 Compaction started' }],
            [{ type: 'message', message: '📦 Compaction started' }]
        ]);
    });
    it('keeps child compaction start as trace with statusText, never a parent status', async () => {
        const send = vi.fn(); const sendEvent = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: sendEvent } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'child', async () => {}, 'root');
        await projection.notification('item/started', { threadId: 'child', turnId: 'turn', item: { id: 'c1', type: 'contextCompaction' } });
        expect(sendEvent).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
        const [body] = send.mock.calls[0];
        expect(body.type).toBe('agent-run-trace');
        expect(body.message.type).toBe('compaction_started');
        expect(body.message.statusText).toBe('📦 Compaction started');
    });
    it('emits live compaction start but not for completed history replay', async () => {
        const send = vi.fn(); const sendEvent = vi.fn();
        const session = { getMetadata: () => ({}), sendAgentMessage: send, sendSessionEvent: sendEvent } as unknown as ApiSessionClient;
        const projection = new SharedCodexProjection(session, 'thread', async () => {});
        await projection.history({ turns: [{ id: 'turn', status: 'completed',
            items: [{ id: 'c1', type: 'contextCompaction' }] }] });
        expect(sendEvent).not.toHaveBeenCalled();
        expect(send.mock.calls.map(([b]) => b).some((b) => b.message === '📦 Compaction started')).toBe(false);
        expect(send.mock.calls.map(([b]) => b)).toContainEqual(expect.objectContaining({ type: 'context_compacted' }));
        send.mockClear();
        await projection.notification('item/started', { threadId: 'thread', turnId: 'live', item: { id: 'c9', type: 'contextCompaction' } });
        expect(send).not.toHaveBeenCalled();
        expect(sendEvent).toHaveBeenCalledWith({ type: 'message', message: '📦 Compaction started' });
    });
});
